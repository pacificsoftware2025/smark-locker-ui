import crypto from 'crypto';
import { pool, query } from '../config/db.js';
import { ENV } from '../config/env.js';
import {
  allocateCompartment,
  markCompartmentOccupied,
  markCompartmentAvailable,
  enqueueRemoteOpenDoor,
} from './lockerService.js';
import { sendSmsForOperator } from './smsService.js';
import { recordStationPaymentLog } from './paymentGatewayService.js';
import { cosineSimilarity } from './faceTestService.js';
import { recordSystemLog, syncOfflineStations } from './systemLogService.js';
import { ensureAdminTables } from './adminAuthService.js';
import { syncExpiredOperators } from './authService.js';
import { getOperatorPricing, calculateServiceLoadCharge, findMatchingService } from './pricingService.js';

// In-memory fallback for local development when PostgreSQL is not yet connected
const inMemoryOrders = [];

let orderTimestampColsEnsured = false;

/**
 * Ensures stage-by-stage process timestamp columns exist on `orders`.
 */
async function ensureOrderTimestampColumns() {
  if (orderTimestampColsEnsured || !ENV.databaseUrl) {
    return;
  }
  await query(`
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS collected_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS in_wash_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS ready_for_delivery_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE SET NULL;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_token VARCHAR(64);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_unit_price NUMERIC(10,2);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_max_kg NUMERIC(10,2);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS billable_loads INT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_charge NUMERIC(10,2);
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE SET NULL;
  `);
  try {
    await query(`
      ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS channel VARCHAR(20) NOT NULL DEFAULT 'kiosk';
    `);
    await query(`
      ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_link TEXT;
    `);
  } catch (chanErr) {
    // Non-blocking if payment_attempts is created later by ensureAdminTables()
  }
  try {
    await query(`
      UPDATE orders o
      SET operator_id = s.operator_id
      FROM locker_stations s
      WHERE o.operator_id IS NULL
        AND UPPER(o.station_id) = UPPER(s.id)
        AND s.operator_id IS NOT NULL;
    `);
    await query(`
      UPDATE payments p
      SET operator_id = COALESCE(o.operator_id, s.operator_id)
      FROM orders o
      LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
      WHERE p.operator_id IS NULL
        AND p.order_id = o.id
        AND COALESCE(o.operator_id, s.operator_id) IS NOT NULL;
    `);
  } catch (backfillErr) {
    console.warn('[OrderService] operator_id backfill warning:', backfillErr.message);
  }
  orderTimestampColsEnsured = true;
}

// ==============================================================================
// SERVICE: Order Management & Pin Verification
// ==============================================================================

// Helper: Generates cryptographically random order id (12 hex chars = 48 bits entropy)
function generateOrderId() {
  return `ORD-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

// Resolves authoritative add-on unit prices from `operator_addons` on the server
async function resolveServerSideAddons(dbClient, operatorId, rawAddons, existingOrderId = null) {
  if (!Array.isArray(rawAddons) || rawAddons.length === 0) {
    return [];
  }

  let catalogRows = [];
  if (operatorId) {
    const catRes = await dbClient.query(
      `SELECT addon_key, label, price, category, active
       FROM operator_addons
       WHERE operator_id = $1;`,
      [Number(operatorId)]
    );
    catalogRows = catRes.rows || [];
  }

  let existingOrderAddons = [];
  if (existingOrderId && catalogRows.length > 0) {
    const prevRes = await dbClient.query(
      `SELECT addon_id, addon_name, category, unit_price
       FROM order_addons
       WHERE order_id = $1;`,
      [existingOrderId]
    );
    existingOrderAddons = prevRes.rows || [];
  }

  const resolved = [];
  for (let i = 0; i < rawAddons.length; i += 1) {
    const addon = rawAddons[i];
    if (!addon || (!addon.id && !addon.label)) continue;

    const qty = parseInt(addon.quantity !== undefined ? addon.quantity : 1, 10);
    if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
      const err = new Error('Add-on quantity must be between 1 and 50.');
      err.statusCode = 400;
      throw err;
    }

    const reqId = addon.id ? String(addon.id).trim() : '';
    const reqLabel = addon.label ? String(addon.label).trim() : '';

    if (catalogRows.length > 0) {
      let matched = null;
      if (reqId) {
        matched = catalogRows.find((row) => String(row.addon_key || '').trim() === reqId);
      }
      if (!matched && reqLabel) {
        matched = catalogRows.find(
          (row) => String(row.label || '').trim().toLowerCase() === reqLabel.toLowerCase()
        );
      }

      if (matched) {
        if (matched.active === false) {
          const err = new Error(`Selected add-on "${matched.label}" is currently disabled.`);
          err.statusCode = 400;
          throw err;
        }
        const unitPrice = Math.round(Number(matched.price) * 100) / 100;
        resolved.push({
          addonId: matched.addon_key ? String(matched.addon_key) : null,
          label: String(matched.label).slice(0, 120),
          category: matched.category ? String(matched.category).slice(0, 50) : null,
          unitPrice,
          quantity: qty,
          lineTotal: Math.round(unitPrice * qty * 100) / 100,
        });
        continue;
      }

      // Allow previously stored add-ons during intake updates if catalog item was renamed later
      const matchedExisting = existingOrderAddons.find(
        (row) =>
          (reqId && String(row.addon_id || '').trim() === reqId) ||
          (reqLabel && String(row.addon_name || '').trim().toLowerCase() === reqLabel.toLowerCase())
      );
      if (matchedExisting) {
        const unitPrice = Math.round(Math.max(0, Number(matchedExisting.unit_price) || 0) * 100) / 100;
        resolved.push({
          addonId: matchedExisting.addon_id ? String(matchedExisting.addon_id) : null,
          label: String(matchedExisting.addon_name || reqLabel).slice(0, 120),
          category: matchedExisting.category ? String(matchedExisting.category).slice(0, 50) : null,
          unitPrice,
          quantity: qty,
          lineTotal: Math.round(unitPrice * qty * 100) / 100,
        });
        continue;
      }

      const err = new Error(`Unknown or unconfigured add-on "${reqLabel || reqId}".`);
      err.statusCode = 400;
      throw err;
    }

    // Operator has no custom add-on catalog configured yet: validate non-negative price
    const rawPrice = addon.unitPrice !== undefined ? addon.unitPrice : addon.price;
    const numericPrice = Number(rawPrice);
    if (!Number.isFinite(numericPrice) || numericPrice < 0) {
      const err = new Error(`Invalid price for add-on "${reqLabel || reqId}".`);
      err.statusCode = 400;
      throw err;
    }
    const unitPrice = Math.round(numericPrice * 100) / 100;
    resolved.push({
      addonId: reqId || null,
      label: String(reqLabel || reqId).slice(0, 120),
      category: addon.category ? String(addon.category).slice(0, 50) : null,
      unitPrice,
      quantity: qty,
      lineTotal: Math.round(unitPrice * qty * 100) / 100,
    });
  }

  return resolved;
}

// Creates customer dropoff order and occupies compartment inside one PostgreSQL transaction
export async function createDropoffOrder(data) {
  const {
    customerName,
    contactNumber,
    stationId,
    serviceTier,
    serviceSize,
    temperature,
    specialInstructions,
  } = data;

  const normStationId = String(stationId || '').trim().toUpperCase();
  if (!normStationId || normStationId === 'SETUP REQUIRED') {
    const err = new Error('Station ID is required for drop-off.');
    err.statusCode = 400;
    throw err;
  }

  const customerEmail = String(data.customerEmail || data.email || '').trim();
  const cleanPhone = String(contactNumber || '').trim();
  const rawName = String(customerName || '').trim();
  const cleanName = rawName || (cleanPhone.length >= 4 ? `Customer •${cleanPhone.slice(-4)}` : 'Face Scan Customer');
  const faceEmbedding = Array.isArray(data.faceEmbedding) && data.faceEmbedding.length >= 32
    ? data.faceEmbedding
    : null;
  const cleanTemp = temperature || 'Cold';
  const cleanNotes = specialInstructions || 'Standard care';
  const rawAddons = Array.isArray(data.selectedAddons) ? data.selectedAddons : [];

  const orderId = generateOrderId();
  const trackingToken = crypto.randomBytes(16).toString('hex');

  // If no PostgreSQL database is connected, use in-memory store for local testing
  if (!ENV.databaseUrl) {
    console.log('[OrderService Dev] No DATABASE_URL set. Saving order to in-memory store.');
    const allocated = await allocateCompartment(normStationId, serviceSize);
    const assignedBox = allocated.box_number;
    const devOrder = {
      id: orderId,
      customer_name: cleanName,
      customer_phone: cleanPhone,
      customer_email: customerEmail,
      station_id: normStationId,
      compartment_number: assignedBox,
      dropoff_box_number: assignedBox,
      service_tier: serviceTier,
      service_size: serviceSize,
      temperature: cleanTemp,
      special_instructions: cleanNotes,
      selected_addons: rawAddons,
      status: 'dropped_off',
      claim_pin: '842019',
      tracking_token: trackingToken,
    };
    inMemoryOrders.push(devOrder);
    return devOrder;
  }

  await ensureOrderTimestampColumns();

  // Enforce owning operator active & non-expired check before accepting new drop-offs
  // (existing ready orders can still be claimed on the kiosk while suspended/expired)
  const stCheckRes = await query(
    `SELECT
       s.id,
       s.binding_status,
       s.operator_id,
       op.status AS operator_status,
       op.valid_until AS operator_valid_until
     FROM locker_stations s
     LEFT JOIN operators op ON op.id = s.operator_id
     WHERE UPPER(s.id) = UPPER($1)
     LIMIT 1;`,
    [normStationId]
  );

  let snapshotOperatorId = null;
  let canonicalStationId = normStationId;
  if (stCheckRes.rows && stCheckRes.rows.length > 0) {
    const stRow = stCheckRes.rows[0];
    canonicalStationId = stRow.id || normStationId;
    if (stRow.operator_id) {
      snapshotOperatorId = Number(stRow.operator_id);
      if (
        stRow.operator_status === 'active' &&
        stRow.operator_valid_until &&
        new Date(stRow.operator_valid_until).getTime() <= Date.now()
      ) {
        await syncExpiredOperators(snapshotOperatorId);
        const err = new Error('Operator subscription has expired. New laundry drop-offs are disabled.');
        err.statusCode = 403;
        throw err;
      }
      if (stRow.operator_status && stRow.operator_status !== 'active') {
        const err = new Error(`Locker operator account is ${stRow.operator_status}. New laundry drop-offs are disabled.`);
        err.statusCode = 403;
        throw err;
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Allocate compartment atomically inside the same transaction so concurrent drop-offs cannot collide
    const allocated = await allocateCompartment(canonicalStationId, serviceSize, client);
    const assignedBox = allocated.box_number;

    // 1. Find existing customer matching both phone AND name so a new name never overwrites past orders
    let customerId = null;
    const existingCustomerRes = await client.query(
      `SELECT id FROM customers WHERE phone = $1 AND LOWER(TRIM(name)) = LOWER($2) ORDER BY id DESC LIMIT 1;`,
      [cleanPhone, cleanName]
    );
    if (existingCustomerRes.rows.length > 0) {
      customerId = existingCustomerRes.rows[0].id;
      await client.query(
        `UPDATE customers SET email = COALESCE(NULLIF($1, ''), email), updated_at = CURRENT_TIMESTAMP WHERE id = $2;`,
        [customerEmail, customerId]
      );
    } else {
      const newCustomerRes = await client.query(
        `INSERT INTO customers (name, phone, email) VALUES ($1, $2, $3) RETURNING id;`,
        [cleanName, cleanPhone, customerEmail || null]
      );
      customerId = newCustomerRes.rows[0].id;
    }

    // 2. Insert normalized laundry preferences row
    const prefRes = await client.query(
      `INSERT INTO order_preferences (service_tier, service_size, temperature, special_instructions)
       VALUES ($1, $2, $3, $4)
       RETURNING id;`,
      [serviceTier, serviceSize, cleanTemp, cleanNotes]
    );
    const preferenceId = prefRes.rows[0].id;

    // 3. Insert order junction record (linking customer_id, preference_id, station_id, operator_id, tracking_token)
    const insertSql = `
      INSERT INTO orders (
        id,
        customer_id,
        preference_id,
        station_id,
        operator_id,
        compartment_number,
        dropoff_box_number,
        tracking_token,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'dropped_off')
      RETURNING *;
    `;

    const orderResult = await client.query(insertSql, [
      orderId,
      customerId,
      preferenceId,
      canonicalStationId,
      snapshotOperatorId,
      assignedBox,
      assignedBox,
      trackingToken,
    ]);

    // 4. Validate and insert selected add-ons using server-side catalog pricing
    const resolvedAddons = await resolveServerSideAddons(client, snapshotOperatorId, rawAddons);
    const savedAddons = [];
    for (let i = 0; i < resolvedAddons.length; i += 1) {
      const addon = resolvedAddons[i];
      const addonInsert = await client.query(
        `INSERT INTO order_addons (order_id, addon_id, addon_name, category, unit_price, quantity, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *;`,
        [
          orderId,
          addon.addonId,
          addon.label,
          addon.category,
          addon.unitPrice,
          addon.quantity,
          addon.lineTotal,
        ]
      );
      savedAddons.push(addonInsert.rows[0]);
    }

    // 5. Mark the allocated compartment occupied in the same transaction
    await markCompartmentOccupied(canonicalStationId, assignedBox, orderId, client);

    // 6. Save optional face scan embedding linked to order + customer
    if (faceEmbedding) {
      await client.query(
        `INSERT INTO order_face_scans (order_id, customer_id, face_embedding)
         VALUES ($1, $2, $3::jsonb);`,
        [orderId, customerId, JSON.stringify(faceEmbedding)]
      );
    }

    await client.query('COMMIT');

    const createdOrder = orderResult.rows[0];
    createdOrder.customer_name = cleanName;
    createdOrder.customer_phone = cleanPhone;
    createdOrder.customer_email = customerEmail || null;
    createdOrder.service_tier = serviceTier;
    createdOrder.service_size = serviceSize;
    createdOrder.temperature = cleanTemp;
    createdOrder.special_instructions = cleanNotes;
    createdOrder.selected_addons = savedAddons;
    return createdOrder;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Verifies a 6-digit Claim PIN for customer pickup scoped to the requesting locker station
export async function verifyClaimPin(pin, stationId) {
  const cleanPin = pin.trim();
  const normStationId = String(stationId || '').trim().toUpperCase();

  if (!normStationId || normStationId === 'SETUP REQUIRED') {
    const err = new Error('Station ID is required for PIN verification.');
    err.statusCode = 400;
    throw err;
  }

  // If no PostgreSQL database is connected, use in-memory store for local testing
  if (!ENV.databaseUrl) {
    console.log('[OrderService Dev] Verifying PIN via in-memory store:', cleanPin, 'station:', normStationId);
    const matched = inMemoryOrders.find(
      (o) =>
        o.claim_pin === cleanPin &&
        String(o.station_id || '').trim().toUpperCase() === normStationId &&
        o.status === 'ready_for_pickup'
    );
    return matched || null;
  }

  const sql = `
    SELECT
      o.*,
      s.name AS station_name,
      c.name AS customer_name,
      c.phone AS customer_phone,
      p.service_tier AS service_tier,
      p.service_size AS service_size
    FROM orders o
    LEFT JOIN locker_stations s ON s.id = o.station_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_preferences p ON p.id = o.preference_id
    WHERE o.claim_pin = $1
      AND UPPER(o.station_id) = $2
      AND o.status = 'ready_for_pickup'
    LIMIT 1;
  `;
  const result = await query(sql, [cleanPin, normStationId]);

  if (result.rows.length === 0) {
    return null;
  }

  const order = result.rows[0];
  // Do NOT mark order completed or release compartment on verify alone:
  // the kiosk completes the order only after LockerModule.openBox() confirms physical door unlock.
  return order;
}

// Confirms customer cashless payment (QRPH / GCash) and releases compartment
export async function confirmOrderPayment(orderId, paymentMethod = 'qrph', reference = null) {
  const orderResult = await query('SELECT * FROM orders WHERE id = $1', [orderId]);
  if (orderResult.rows.length === 0) {
    throw new Error('Order not found');
  }
  const order = orderResult.rows[0];

  const payRef = reference || `PAY-${Date.now().toString().slice(-6)}`;

  // Mark order paid and completed
  await ensureOrderTimestampColumns();
  const updatedOrder = await query(
    `UPDATE orders 
     SET is_paid = TRUE, 
         payment_reference = $1, 
         status = 'completed', 
         completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP 
     WHERE id = $2 
     RETURNING *`,
    [payRef, orderId]
  );

  // Release compartment for new customer drop-offs
  if (order.pickup_box_number) {
    await markCompartmentAvailable(order.station_id, order.pickup_box_number);
  }

  // Record permanent audit ledger in dedicated payments table (with operator_id snapshot)
  const payAmount = order.amount ? parseFloat(order.amount) : 180.00;
  let payOperatorId = order.operator_id ? Number(order.operator_id) : null;
  if (!payOperatorId && order.station_id) {
    try {
      const stOpRes = await query(
        'SELECT operator_id FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1;',
        [order.station_id]
      );
      if (stOpRes.rows && stOpRes.rows[0] && stOpRes.rows[0].operator_id) {
        payOperatorId = Number(stOpRes.rows[0].operator_id);
      }
    } catch (err) {
      // ignore
    }
  }
  let gwProvider = 'v5pay';
  let gwMode = 'sandbox';
  if (order.station_id) {
    try {
      const stationGwRes = await query(
        `SELECT opa.provider, opa.mode
         FROM locker_stations s
         LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
         WHERE UPPER(s.id) = UPPER($1)
         LIMIT 1;`,
        [order.station_id]
      );
      if (stationGwRes.rows && stationGwRes.rows[0] && stationGwRes.rows[0].provider) {
        gwProvider = stationGwRes.rows[0].provider;
        gwMode = stationGwRes.rows[0].mode || 'sandbox';
      } else {
        const legacyGwRes = await query(
          'SELECT provider, mode FROM station_payment_gateways WHERE UPPER(station_id) = UPPER($1) LIMIT 1',
          [order.station_id]
        );
        if (legacyGwRes.rows && legacyGwRes.rows.length > 0 && legacyGwRes.rows[0].provider) {
          gwProvider = legacyGwRes.rows[0].provider;
          gwMode = legacyGwRes.rows[0].mode || 'sandbox';
        }
      }
    } catch (gwLookupErr) {
      // ignore fallback to default v5pay
    }
  }

  try {
    await query(
      `INSERT INTO payments (order_id, station_id, operator_id, amount, payment_method, payment_provider, reference_number, status, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'paid', CURRENT_TIMESTAMP)`,
      [orderId, order.station_id || 'CMH-01', payOperatorId, payAmount, paymentMethod || 'qrph', gwProvider, payRef]
    );
  } catch (err) {
    console.warn('[OrderService] Warning inserting to payments table:', err.message);
  }

  // Non-blocking per-machine ePayment log entry
  if (order.station_id) {
    try {
      await recordStationPaymentLog({
        stationId: order.station_id,
        orderId: orderId,
        provider: gwProvider,
        mode: gwMode,
        eventType: 'confirm_payment',
        status: 'success',
        httpStatus: 200,
        referenceId: payRef,
        responseSummary: `Payment confirmed (${paymentMethod || 'qrph'}, PHP ${payAmount.toFixed(2)}).`,
      });
    } catch (logErr) {
      console.warn('[OrderService] Non-blocking station_payment_logs warning:', logErr.message);
    }
  }

  return updatedOrder.rows[0];
}

// Fetches financial analytics & KPIs for Operator Dashboard (paid transactions only)
export async function getPaymentAnalytics(stationId, operatorId = null) {
  const conditions = ["p.status = 'paid'"];
  const params = [];

  if (operatorId) {
    params.push(Number(operatorId));
    conditions.push(`COALESCE(p.operator_id, s.operator_id) = $${params.length}`);
  }
  if (stationId) {
    params.push(String(stationId).trim().toUpperCase());
    conditions.push(`UPPER(p.station_id) = $${params.length}`);
  }

  let whereClause = '';
  if (conditions.length > 0) {
    whereClause = `WHERE ${conditions.join(' AND ')}`;
  }

  // 1. Total revenue & transaction counts
  const summarySql = `
    SELECT 
      COALESCE(SUM(p.amount), 0) AS total_revenue,
      COUNT(*) AS total_transactions,
      COALESCE(ROUND(AVG(p.amount), 2), 0) AS average_order_value
    FROM payments p
    LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
    ${whereClause};
  `;
  const summaryRes = await query(summarySql, params);

  // 2. Breakdown by payment method (GCash vs Maya vs QRPH)
  const methodsSql = `
    SELECT 
      p.payment_method,
      COUNT(*) AS count,
      COALESCE(SUM(p.amount), 0) AS total
    FROM payments p
    LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
    ${whereClause}
    GROUP BY p.payment_method;
  `;
  const methodsRes = await query(methodsSql, params);

  // 3. Recent 10 confirmed payments
  const recentSql = `
    SELECT p.*, cust.name AS customer_name, pref.service_tier AS service_tier
    FROM payments p
    LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
    LEFT JOIN orders o ON p.order_id = o.id
    LEFT JOIN customers cust ON o.customer_id = cust.id
    LEFT JOIN order_preferences pref ON o.preference_id = pref.id
    ${whereClause}
    ORDER BY p.paid_at DESC
    LIMIT 10;
  `;
  const recentRes = await query(recentSql, params);

  return {
    summary: summaryRes.rows[0] || { total_revenue: 0, total_transactions: 0, average_order_value: 0 },
    byMethod: methodsRes.rows,
    recentPayments: recentRes.rows,
  };
}

/**
 * Returns real-time 3-tier Analytics Overview strictly scoped to the logged-in operator
 * (and optionally filtered to a single bound station owned by that operator).
 */
export async function getOperatorAnalyticsOverview(operatorId, options = {}) {
  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    const err = new Error('Valid operatorId is required.');
    err.statusCode = 400;
    throw err;
  }

  await ensureOrderTimestampColumns();
  await ensureAdminTables();
  await syncExpiredOperators(opId);
  await syncOfflineStations();

  const rawDays = Number(options.days);
  const days = rawDays === 30 ? 30 : 7;

  let requestedMonth = null;
  if (typeof options.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(options.month.trim())) {
    requestedMonth = options.month.trim();
  }

  const rawStation = String(options.stationId || '').trim().toUpperCase();
  let targetStationId = null;
  if (rawStation && rawStation !== 'ALL') {
    const ownerRes = await query(
      `SELECT id, operator_id
       FROM locker_stations
       WHERE UPPER(id) = UPPER($1)
       LIMIT 1;`,
      [rawStation]
    );
    if (ownerRes.rows.length === 0) {
      const err = new Error(`Station ${rawStation} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (Number(ownerRes.rows[0].operator_id) !== opId) {
      const err = new Error('Forbidden: You can only view analytics for your own locker stations.');
      err.statusCode = 403;
      throw err;
    }
    targetStationId = ownerRes.rows[0].id;
  }

  const stFilterParams = targetStationId ? [opId, targetStationId] : [opId];
  const stStationCond = targetStationId ? 'AND UPPER(id) = UPPER($2)' : '';
  const lcStationCond = targetStationId ? 'AND UPPER(s.id) = UPPER($2)' : '';
  const ordStationCond = targetStationId ? 'AND UPPER(o.station_id) = UPPER($2)' : '';
  const payStationCond = targetStationId ? 'AND UPPER(p.station_id) = UPPER($2)' : '';

  const monthOrderParams = targetStationId
    ? [opId, targetStationId, requestedMonth]
    : [opId, requestedMonth];
  const monthOrderStationCond = targetStationId ? 'AND UPPER(o.station_id) = UPPER($2)' : '';
  const monthOrderPlaceholder = targetStationId ? '$3' : '$2';

  const monthPayParams = targetStationId
    ? [opId, targetStationId, requestedMonth]
    : [opId, requestedMonth];
  const monthPayStationCond = targetStationId ? 'AND UPPER(p.station_id) = UPPER($2)' : '';
  const monthPayPlaceholder = targetStationId ? '$3' : '$2';

  const seriesParams = targetStationId ? [opId, targetStationId, days] : [opId, days];
  const seriesOrdStationCond = targetStationId ? 'AND UPPER(o.station_id) = UPPER($2)' : '';
  const seriesPayStationCond = targetStationId ? 'AND UPPER(p.station_id) = UPPER($2)' : '';
  const seriesDaysPlaceholder = targetStationId ? '$3' : '$2';

  const [
    stationRes,
    compRes,
    todayOrderRes,
    todayPayRes,
    monthOrderRes,
    monthPayRes,
    availableMonthsRes,
    dailySeriesRes,
  ] = await Promise.all([
    query(
      `SELECT
         COUNT(*)::INT AS total_stations,
         COUNT(*) FILTER (WHERE status = 'online')::INT AS online_stations,
         COUNT(*) FILTER (WHERE status = 'offline')::INT AS offline_stations,
         COUNT(*) FILTER (WHERE status = 'maintenance')::INT AS maintenance_stations,
         COUNT(*) FILTER (
           WHERE status = 'maintenance'
              OR EXISTS (
                SELECT 1 FROM locker_compartments lc
                WHERE UPPER(lc.station_id) = UPPER(locker_stations.id) AND lc.status = 'maintenance'
              )
         )::INT AS error_stations
       FROM locker_stations
       WHERE operator_id = $1
         AND binding_status = 'BOUND_ACTIVE'
         ${stStationCond};`,
      stFilterParams
    ),
    query(
      `SELECT
         COUNT(*)::INT AS total_compartments,
         COUNT(*) FILTER (WHERE lc.status = 'occupied')::INT AS occupied_compartments,
         COUNT(*) FILTER (WHERE lc.status = 'available')::INT AS available_compartments,
         COUNT(*) FILTER (WHERE lc.status = 'maintenance')::INT AS maintenance_compartments
       FROM locker_compartments lc
       INNER JOIN locker_stations s ON UPPER(s.id) = UPPER(lc.station_id)
       WHERE s.operator_id = $1
         AND s.binding_status = 'BOUND_ACTIVE'
         ${lcStationCond};`,
      stFilterParams
    ),
    query(
      `SELECT
         COUNT(*) FILTER (WHERE o.status != 'cancelled')::INT AS order_volume,
         COUNT(*) FILTER (WHERE o.status = 'completed')::INT AS completed_orders,
         COUNT(*) FILTER (WHERE o.status = 'cancelled')::INT AS cancelled_orders
       FROM orders o
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
       WHERE COALESCE(o.operator_id, s.operator_id) = $1
         ${ordStationCond}
         AND (o.created_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date;`,
      stFilterParams
    ),
    query(
      `SELECT
         COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'paid'), 0) AS income,
         COUNT(*) FILTER (WHERE p.status = 'paid')::INT AS paid_transactions,
         COUNT(*) FILTER (WHERE p.status = 'refunded')::INT AS refunded_orders
       FROM payments p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
       WHERE COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
         ${payStationCond}
         AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date;`,
      stFilterParams
    ),
    query(
      `SELECT
         COALESCE(${monthOrderPlaceholder}::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM')) AS selected_month,
         COUNT(*) FILTER (WHERE o.status != 'cancelled')::INT AS order_volume,
         COUNT(*) FILTER (WHERE o.status = 'completed')::INT AS completed_orders,
         COUNT(*) FILTER (WHERE o.status = 'cancelled')::INT AS cancelled_orders
       FROM orders o
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
       WHERE COALESCE(o.operator_id, s.operator_id) = $1
         ${monthOrderStationCond}
         AND to_char(o.created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') =
           COALESCE(${monthOrderPlaceholder}::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'));`,
      monthOrderParams
    ),
    query(
      `SELECT
         COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'paid'), 0) AS income,
         COUNT(*) FILTER (WHERE p.status = 'paid')::INT AS paid_transactions,
         COUNT(*) FILTER (WHERE p.status = 'refunded')::INT AS refunded_orders
       FROM payments p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
       WHERE COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
         ${monthPayStationCond}
         AND to_char(p.paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') =
           COALESCE(${monthPayPlaceholder}::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'));`,
      monthPayParams
    ),
    query(
      `SELECT DISTINCT month_key
       FROM (
         SELECT to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         UNION ALL
         SELECT to_char(o.created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         FROM orders o
         LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
         WHERE COALESCE(o.operator_id, s.operator_id) = $1
           ${ordStationCond}
         UNION ALL
         SELECT to_char(p.paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         FROM payments p
         LEFT JOIN orders o ON o.id = p.order_id
         LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
         WHERE COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
           ${payStationCond}
       ) m
       WHERE month_key IS NOT NULL
       ORDER BY month_key DESC;`,
      stFilterParams
    ),
    query(
      `WITH date_spine AS (
         SELECT generate_series(
           (NOW() AT TIME ZONE 'Asia/Manila')::date - (${seriesDaysPlaceholder}::int - 1),
           (NOW() AT TIME ZONE 'Asia/Manila')::date,
           INTERVAL '1 day'
         )::date AS day
       ),
       daily_payments AS (
         SELECT
           (p.paid_at AT TIME ZONE 'Asia/Manila')::date AS day,
           COALESCE(SUM(p.amount), 0) AS sales_amount,
           COUNT(*)::INT AS paid_transactions
         FROM payments p
         LEFT JOIN orders o ON o.id = p.order_id
         LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
         WHERE COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
           ${seriesPayStationCond}
           AND p.status = 'paid'
           AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - (${seriesDaysPlaceholder}::int - 1)
         GROUP BY 1
       ),
       daily_orders AS (
         SELECT
           (o.created_at AT TIME ZONE 'Asia/Manila')::date AS day,
           COUNT(*) FILTER (WHERE o.status != 'cancelled')::INT AS order_volume,
           COUNT(*) FILTER (WHERE o.status = 'completed')::INT AS completed_orders
         FROM orders o
         LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
         WHERE COALESCE(o.operator_id, s.operator_id) = $1
           ${seriesOrdStationCond}
           AND (o.created_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - (${seriesDaysPlaceholder}::int - 1)
         GROUP BY 1
       )
       SELECT
         to_char(ds.day, 'YYYY-MM-DD') AS date,
         COALESCE(dp.sales_amount, 0) AS sales_amount,
         COALESCE(dp.paid_transactions, 0)::INT AS paid_transactions,
         COALESCE(do_agg.order_volume, 0)::INT AS order_volume,
         COALESCE(do_agg.completed_orders, 0)::INT AS completed_orders
       FROM date_spine ds
       LEFT JOIN daily_payments dp ON dp.day = ds.day
       LEFT JOIN daily_orders do_agg ON do_agg.day = ds.day
       ORDER BY ds.day ASC;`,
      seriesParams
    ),
  ]);

  const stRow = stationRes.rows[0] || {};
  const compRow = compRes.rows[0] || {};
  const todayOrd = todayOrderRes.rows[0] || {};
  const todayPay = todayPayRes.rows[0] || {};
  const monthOrd = monthOrderRes.rows[0] || {};
  const monthPay = monthPayRes.rows[0] || {};

  const availableMonths = (availableMonthsRes.rows || []).map((r) => r.month_key);
  const dailyStats = (dailySeriesRes.rows || []).map((row) => ({
    date: row.date,
    salesAmount: parseFloat(row.sales_amount) || 0,
    paidTransactions: Number(row.paid_transactions) || 0,
    orderVolume: Number(row.order_volume) || 0,
    completedOrders: Number(row.completed_orders) || 0,
  }));

  return {
    stationId: targetStationId || 'ALL',
    totalStations: Number(stRow.total_stations) || 0,
    onlineStations: Number(stRow.online_stations) || 0,
    offlineStations: Number(stRow.offline_stations) || 0,
    maintenanceStations: Number(stRow.maintenance_stations) || 0,
    errorStations: Number(stRow.error_stations) || 0,
    totalCompartments: Number(compRow.total_compartments) || 0,
    occupiedCompartments: Number(compRow.occupied_compartments) || 0,
    availableCompartments: Number(compRow.available_compartments) || 0,
    maintenanceCompartments: Number(compRow.maintenance_compartments) || 0,
    days,
    selectedMonth: monthOrd.selected_month || requestedMonth,
    availableMonths,
    todaySummary: {
      income: parseFloat(todayPay.income) || 0,
      paidTransactions: Number(todayPay.paid_transactions) || 0,
      refundedOrders: Number(todayPay.refunded_orders) || 0,
      orderVolume: Number(todayOrd.order_volume) || 0,
      completedOrders: Number(todayOrd.completed_orders) || 0,
      cancelledOrders: Number(todayOrd.cancelled_orders) || 0,
    },
    monthSummary: {
      income: parseFloat(monthPay.income) || 0,
      paidTransactions: Number(monthPay.paid_transactions) || 0,
      refundedOrders: Number(monthPay.refunded_orders) || 0,
      orderVolume: Number(monthOrd.order_volume) || 0,
      completedOrders: Number(monthOrd.completed_orders) || 0,
      cancelledOrders: Number(monthOrd.cancelled_orders) || 0,
    },
    dailyStats,
  };
}

/**
 * Returns per-machine Locker Analytics (top-selling machines & revenue of every locker)
 * strictly scoped to the authenticated operator across Today, 7d, 30d, 90d, All Time, or Month.
 */
export async function getOperatorLockerAnalytics(operatorId, options = {}) {
  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    const err = new Error('Valid operatorId is required.');
    err.statusCode = 400;
    throw err;
  }

  await ensureOrderTimestampColumns();
  await ensureAdminTables();
  await syncExpiredOperators(opId);
  await syncOfflineStations();

  const rawRange = String(options.range || '30d').trim().toLowerCase();
  const allowedRanges = ['today', '7d', '30d', '90d', 'all', 'month'];
  let range = '30d';
  if (allowedRanges.includes(rawRange)) {
    range = rawRange;
  }

  let selectedMonth = null;
  if (typeof options.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(options.month.trim())) {
    selectedMonth = options.month.trim();
  }

  let payDateCond = '';
  let ordDateCond = '';
  const queryParams = [opId];

  if (range === 'today') {
    payDateCond =
      "AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date";
    ordDateCond =
      "AND (o.created_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date";
  } else if (range === '7d') {
    payDateCond =
      "AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 6";
    ordDateCond =
      "AND (o.created_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 6";
  } else if (range === '30d') {
    payDateCond =
      "AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 29";
    ordDateCond =
      "AND (o.created_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 29";
  } else if (range === '90d') {
    payDateCond =
      "AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 89";
    ordDateCond =
      "AND (o.created_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - 89";
  } else if (range === 'month') {
    queryParams.push(selectedMonth);
    payDateCond =
      "AND to_char(p.paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') = COALESCE($2::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'))";
    ordDateCond =
      "AND to_char(o.created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') = COALESCE($2::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'))";
  }

  const [lockersRes, monthsRes] = await Promise.all([
    query(
      `WITH operator_stations AS (
         SELECT
           s.id,
           s.name,
           s.address,
           s.status,
           s.operator_id,
           s.total_compartments
         FROM locker_stations s
         WHERE s.operator_id = $1
           AND s.binding_status = 'BOUND_ACTIVE'
       ),
       comp_stats AS (
         SELECT
           UPPER(lc.station_id) AS station_key,
           COUNT(*)::INT AS total_compartments,
           COUNT(*) FILTER (WHERE lc.status = 'occupied')::INT AS occupied_compartments,
           COUNT(*) FILTER (WHERE lc.status = 'available')::INT AS available_compartments,
           COUNT(*) FILTER (WHERE lc.status = 'maintenance')::INT AS maintenance_compartments
         FROM locker_compartments lc
         INNER JOIN operator_stations os ON UPPER(os.id) = UPPER(lc.station_id)
         GROUP BY UPPER(lc.station_id)
       ),
       period_payments AS (
         SELECT
           UPPER(p.station_id) AS station_key,
           COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'paid'), 0) AS revenue,
           COALESCE(
             SUM(p.amount) FILTER (
               WHERE p.status = 'paid' AND COALESCE(p.payment_provider, 'v5pay') <> 'manual_override'
             ),
             0
           ) AS v5pay_revenue,
           COALESCE(
             SUM(p.amount) FILTER (
               WHERE p.status = 'paid' AND p.payment_provider = 'manual_override'
             ),
             0
           ) AS manual_revenue,
           COUNT(*) FILTER (WHERE p.status = 'paid')::INT AS paid_transactions,
           MAX(p.paid_at) FILTER (WHERE p.status = 'paid') AS last_payment_at
         FROM payments p
         INNER JOIN operator_stations os ON UPPER(os.id) = UPPER(p.station_id)
         LEFT JOIN orders o ON o.id = p.order_id
         WHERE p.status = 'paid'
           AND COALESCE(p.operator_id, o.operator_id, os.operator_id) = $1
           ${payDateCond}
         GROUP BY UPPER(p.station_id)
       ),
       reference_payments AS (
         SELECT
           UPPER(p.station_id) AS station_key,
           COALESCE(
             SUM(p.amount) FILTER (
               WHERE p.status = 'paid'
                 AND (p.paid_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date
             ),
             0
           ) AS today_revenue,
           COALESCE(
             SUM(p.amount) FILTER (
               WHERE p.status = 'paid'
                 AND to_char(p.paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') = to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM')
             ),
             0
           ) AS month_revenue
         FROM payments p
         INNER JOIN operator_stations os ON UPPER(os.id) = UPPER(p.station_id)
         LEFT JOIN orders o ON o.id = p.order_id
         WHERE p.status = 'paid'
           AND COALESCE(p.operator_id, o.operator_id, os.operator_id) = $1
         GROUP BY UPPER(p.station_id)
       ),
       period_orders AS (
         SELECT
           UPPER(o.station_id) AS station_key,
           COUNT(*) FILTER (WHERE o.status != 'cancelled')::INT AS order_volume,
           COUNT(*) FILTER (WHERE o.status = 'completed')::INT AS completed_orders
         FROM orders o
         INNER JOIN operator_stations os ON UPPER(os.id) = UPPER(o.station_id)
         WHERE COALESCE(o.operator_id, os.operator_id) = $1
           ${ordDateCond}
         GROUP BY UPPER(o.station_id)
       )
       SELECT
         os.id AS station_id,
         os.name AS station_name,
         os.address,
         os.status,
         COALESCE(cs.total_compartments, os.total_compartments, 0)::INT AS total_compartments,
         COALESCE(cs.occupied_compartments, 0)::INT AS occupied_compartments,
         COALESCE(cs.available_compartments, 0)::INT AS available_compartments,
         COALESCE(cs.maintenance_compartments, 0)::INT AS maintenance_compartments,
         COALESCE(pp.revenue, 0) AS revenue,
         COALESCE(pp.v5pay_revenue, 0) AS v5pay_revenue,
         COALESCE(pp.manual_revenue, 0) AS manual_revenue,
         COALESCE(pp.paid_transactions, 0)::INT AS paid_transactions,
         pp.last_payment_at,
         COALESCE(rp.today_revenue, 0) AS today_revenue,
         COALESCE(rp.month_revenue, 0) AS month_revenue,
         COALESCE(po.order_volume, 0)::INT AS order_volume,
         COALESCE(po.completed_orders, 0)::INT AS completed_orders
       FROM operator_stations os
       LEFT JOIN comp_stats cs ON cs.station_key = UPPER(os.id)
       LEFT JOIN period_payments pp ON pp.station_key = UPPER(os.id)
       LEFT JOIN reference_payments rp ON rp.station_key = UPPER(os.id)
       LEFT JOIN period_orders po ON po.station_key = UPPER(os.id)
       ORDER BY COALESCE(pp.revenue, 0) DESC, COALESCE(pp.paid_transactions, 0) DESC, COALESCE(po.order_volume, 0) DESC, os.name ASC;`,
      queryParams
    ),
    query(
      `SELECT DISTINCT month_key
       FROM (
         SELECT to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         UNION ALL
         SELECT to_char(p.paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         FROM payments p
         LEFT JOIN orders o ON o.id = p.order_id
         INNER JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
         WHERE s.operator_id = $1
           AND s.binding_status = 'BOUND_ACTIVE'
           AND p.status = 'paid'
           AND COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
         UNION ALL
         SELECT to_char(o.created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
         FROM orders o
         INNER JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
         WHERE s.operator_id = $1
           AND s.binding_status = 'BOUND_ACTIVE'
           AND COALESCE(o.operator_id, s.operator_id) = $1
       ) m
       WHERE month_key IS NOT NULL
       ORDER BY month_key DESC;`,
      [opId]
    ),
  ]);

  const rawRows = lockersRes.rows || [];
  let totalRevenue = 0;
  let v5payRevenue = 0;
  let manualRevenue = 0;
  let totalPaidTransactions = 0;
  let totalOrders = 0;
  let completedOrders = 0;
  let activeLockersWithSales = 0;

  for (let i = 0; i < rawRows.length; i += 1) {
    const rev = parseFloat(rawRows[i].revenue) || 0;
    totalRevenue += rev;
    v5payRevenue += parseFloat(rawRows[i].v5pay_revenue) || 0;
    manualRevenue += parseFloat(rawRows[i].manual_revenue) || 0;
    totalPaidTransactions += Number(rawRows[i].paid_transactions) || 0;
    totalOrders += Number(rawRows[i].order_volume) || 0;
    completedOrders += Number(rawRows[i].completed_orders) || 0;
    if (rev > 0) {
      activeLockersWithSales += 1;
    }
  }

  const lockers = rawRows.map(function (row, idx) {
    const rev = parseFloat(row.revenue) || 0;
    const paidCount = Number(row.paid_transactions) || 0;
    let avgOrderValue = 0;
    if (paidCount > 0) {
      avgOrderValue = rev / paidCount;
    }
    let revenueSharePct = 0;
    if (totalRevenue > 0) {
      revenueSharePct = (rev / totalRevenue) * 100;
    }
    return {
      rank: idx + 1,
      stationId: row.station_id,
      stationName: row.station_name || row.station_id,
      address: row.address || '',
      status: row.status || 'offline',
      totalCompartments: Number(row.total_compartments) || 0,
      occupiedCompartments: Number(row.occupied_compartments) || 0,
      availableCompartments: Number(row.available_compartments) || 0,
      maintenanceCompartments: Number(row.maintenance_compartments) || 0,
      revenue: rev,
      v5payRevenue: parseFloat(row.v5pay_revenue) || 0,
      manualRevenue: parseFloat(row.manual_revenue) || 0,
      paidTransactions: paidCount,
      orderVolume: Number(row.order_volume) || 0,
      completedOrders: Number(row.completed_orders) || 0,
      avgOrderValue: Number(avgOrderValue.toFixed(2)),
      revenueSharePct: Number(revenueSharePct.toFixed(1)),
      todayRevenue: parseFloat(row.today_revenue) || 0,
      monthRevenue: parseFloat(row.month_revenue) || 0,
      lastPaymentAt: row.last_payment_at || null,
    };
  });

  const availableMonths = (monthsRes.rows || []).map(function (r) {
    return r.month_key;
  });

  let averageRevenuePerLocker = 0;
  if (lockers.length > 0) {
    averageRevenuePerLocker = totalRevenue / lockers.length;
  }

  let topLocker = null;
  if (lockers.length > 0) {
    topLocker = lockers[0];
  }

  const effectiveMonth = selectedMonth || (availableMonths.length > 0 ? availableMonths[0] : null);

  return {
    range,
    selectedMonth: effectiveMonth,
    availableMonths,
    summary: {
      totalRevenue: Number(totalRevenue.toFixed(2)),
      v5payRevenue: Number(v5payRevenue.toFixed(2)),
      manualRevenue: Number(manualRevenue.toFixed(2)),
      totalPaidTransactions,
      totalOrders,
      completedOrders,
      totalLockers: lockers.length,
      activeLockersWithSales,
      averageRevenuePerLocker: Number(averageRevenuePerLocker.toFixed(2)),
      topLocker,
    },
    lockers,
  };
}

// Ownership check: verifies that the given operator owns the station for this order
export async function assertOperatorOwnsOrder(orderId, operatorId) {
  let cleanOrderId = '';
  if (orderId) {
    cleanOrderId = String(orderId).trim();
  }
  const orderRes = await query(
    `SELECT o.id, o.station_id, COALESCE(o.operator_id, s.operator_id) AS operator_id
     FROM orders o
     LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
     WHERE o.id = $1
     LIMIT 1;`,
    [cleanOrderId]
  );
  if (!orderRes.rows || orderRes.rows.length === 0) {
    const err = new Error('Order not found.');
    err.statusCode = 404;
    throw err;
  }
  const row = orderRes.rows[0];
  if (!row.operator_id || Number(row.operator_id) !== Number(operatorId)) {
    const err = new Error('Forbidden: You do not have access to this order.');
    err.statusCode = 403;
    throw err;
  }
  return row;
}

// Ownership check: verifies that a bound kiosk station owns the target order
export async function assertStationOwnsOrder(orderId, stationId) {
  const res = await query(
    `SELECT id, station_id
     FROM orders
     WHERE id = $1
     LIMIT 1;`,
    [orderId]
  );
  if (!res.rows || res.rows.length === 0) {
    const err = new Error('Order not found.');
    err.statusCode = 404;
    throw err;
  }
  const row = res.rows[0];
  if (String(row.station_id || '').trim().toUpperCase() !== String(stationId || '').trim().toUpperCase()) {
    const err = new Error('Forbidden: This station does not own the requested order.');
    err.statusCode = 403;
    throw err;
  }
  return row;
}

// Fetches order by ID (joining normalized customers, order_preferences, and order_addons)
export async function getOrderById(orderId) {
  await ensureOrderTimestampColumns();
  const sql = `
    SELECT
      o.id,
      o.customer_id,
      o.preference_id,
      o.station_id,
      o.compartment_number,
      o.dropoff_box_number,
      o.pickup_box_number,
      o.status,
      o.claim_pin,
      o.tracking_token,
      o.weight_kg,
      o.amount,
      o.service_unit_price,
      o.service_max_kg,
      o.billable_loads,
      o.service_charge,
      o.is_paid,
      o.payment_reference,
      o.collected_at,
      o.in_wash_at,
      o.ready_for_delivery_at,
      o.delivered_at,
      o.completed_at,
      o.created_at,
      o.updated_at,
      EXISTS (SELECT 1 FROM order_face_scans ofs WHERE ofs.order_id = o.id) AS has_face_scan,
      s.name AS station_name,
      c.name AS customer_name,
      c.phone AS customer_phone,
      c.email AS customer_email,
      p.service_tier AS service_tier,
      p.service_size AS service_size,
      p.temperature AS temperature,
      p.special_instructions AS special_instructions
    FROM orders o
    LEFT JOIN locker_stations s ON s.id = o.station_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_preferences p ON p.id = o.preference_id
    WHERE o.id = $1
    LIMIT 1;
  `;
  const result = await query(sql, [orderId]);
  const order = result.rows[0] || null;
  if (!order) {
    return null;
  }

  const addonsRes = await query(
    `SELECT id, order_id, addon_id, addon_name, category, unit_price, quantity, line_total
     FROM order_addons
     WHERE order_id = $1
     ORDER BY id ASC;`,
    [order.id]
  );
  order.selected_addons = addonsRes.rows || [];
  return order;
}

// Lists orders with optional status and multi-tenant operator filter
export async function listOrders(statusFilter, operatorId, { includeClaimPin = false } = {}) {
  await ensureOrderTimestampColumns();
  const claimPinSelect = includeClaimPin
    ? "CASE WHEN o.status = 'ready_for_pickup' THEN o.claim_pin ELSE NULL END AS claim_pin,"
    : '';
  let sql = `
    SELECT
      o.id,
      o.customer_id,
      o.preference_id,
      o.station_id,
      o.compartment_number,
      o.dropoff_box_number,
      o.pickup_box_number,
      o.status,
      ${claimPinSelect}
      o.weight_kg,
      o.amount,
      o.service_unit_price,
      o.service_max_kg,
      o.billable_loads,
      o.service_charge,
      o.is_paid,
      o.payment_reference,
      o.collected_at,
      o.in_wash_at,
      o.ready_for_delivery_at,
      o.delivered_at,
      o.completed_at,
      o.created_at,
      o.updated_at,
      s.name AS station_name,
      c.name AS customer_name,
      c.phone AS customer_phone,
      c.email AS customer_email,
      p.service_tier AS service_tier,
      p.service_size AS service_size,
      p.temperature AS temperature,
      p.special_instructions AS special_instructions
    FROM orders o
    LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_preferences p ON p.id = o.preference_id
  `;
  const conditions = [];
  const params = [];

  if (operatorId) {
    params.push(Number(operatorId));
    conditions.push(`COALESCE(o.operator_id, s.operator_id) = $${params.length}`);
  }

  if (statusFilter) {
    params.push(statusFilter);
    conditions.push(`o.status = $${params.length}`);
  }

  if (conditions.length > 0) {
    sql += ' WHERE ' + conditions.join(' AND ');
  }

  sql += ' ORDER BY o.created_at DESC LIMIT 100;';
  const result = await query(sql, params);
  const rows = result.rows || [];

  if (rows.length > 0) {
    const orderIds = rows.map(function (r) { return r.id; });
    const addonsRes = await query(
      `SELECT id, order_id, addon_id, addon_name, category, unit_price, quantity, line_total
       FROM order_addons
       WHERE order_id = ANY($1)
       ORDER BY id ASC;`,
      [orderIds]
    );
    const addonsByOrder = {};
    for (let i = 0; i < addonsRes.rows.length; i += 1) {
      const a = addonsRes.rows[i];
      if (!addonsByOrder[a.order_id]) {
        addonsByOrder[a.order_id] = [];
      }
      addonsByOrder[a.order_id].push(a);
    }
    for (let j = 0; j < rows.length; j += 1) {
      rows[j].selected_addons = addonsByOrder[rows[j].id] || [];
    }
  }

  return rows;
}

// Driver collects dirty laundry from locker compartment (enforces valid status & transaction)
export async function collectOrderByDriver(orderId) {
  await ensureOrderTimestampColumns();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderResult = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE;', [orderId]);
    if (orderResult.rows.length === 0) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }
    const order = orderResult.rows[0];

    if (order.status !== 'dropped_off') {
      const err = new Error(`Order ${orderId} cannot be collected in status '${order.status}'. Expected 'dropped_off'.`);
      err.statusCode = 409;
      throw err;
    }

    // Update order status to in_transit
    const updatedOrder = await client.query(
      `UPDATE orders
       SET status = 'in_transit',
           collected_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [orderId]
    );

    // Free the dropoff compartment in locker atomically (only if this order still owns it)
    await markCompartmentAvailable(order.station_id, order.dropoff_box_number, client, order.id);

    await client.query('COMMIT');
    return updatedOrder.rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Facility updates laundry weight & price, marks in_wash, optionally updates order_addons and billableLoads
export async function updateOrderIntake(orderId, weightKg, amount, selectedAddons = null, billableLoadsInput = null) {
  await ensureOrderTimestampColumns();

  const numericWeight = Number(weightKg);
  if (!Number.isFinite(numericWeight) || numericWeight <= 0) {
    const err = new Error('Laundry weightKg must be greater than 0.');
    err.statusCode = 400;
    throw err;
  }

  let validatedManualLoads = null;
  if (billableLoadsInput !== null && billableLoadsInput !== undefined && billableLoadsInput !== '') {
    const parsedLoads = Number(billableLoadsInput);
    if (!Number.isInteger(parsedLoads) || parsedLoads < 1 || parsedLoads > 50) {
      const err = new Error('billableLoads must be a whole number between 1 and 50.');
      err.statusCode = 400;
      throw err;
    }
    validatedManualLoads = parsedLoads;
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    const err = new Error('Order billing amount must be greater than 0.');
    err.statusCode = 400;
    throw err;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE;', [orderId]);
    if (orderRes.rows.length === 0) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }
    const existingOrder = orderRes.rows[0];
    if (existingOrder.status !== 'in_transit') {
      const err = new Error(`Order ${orderId} cannot complete intake in status '${existingOrder.status}'. Expected 'in_transit'.`);
      err.statusCode = 409;
      throw err;
    }

    // Look up selected service label and operator's saved pricing for authoritative server-side billing
    let serviceTier = '';
    if (existingOrder.preference_id) {
      const prefRes = await client.query(
        'SELECT service_tier FROM order_preferences WHERE id = $1 LIMIT 1;',
        [existingOrder.preference_id]
      );
      if (prefRes.rows && prefRes.rows[0] && prefRes.rows[0].service_tier) {
        serviceTier = String(prefRes.rows[0].service_tier);
      }
    }

    let addonsTotal = 0;
    if (Array.isArray(selectedAddons)) {
      const resolvedAddons = await resolveServerSideAddons(
        client,
        existingOrder.operator_id,
        selectedAddons,
        orderId
      );
      await client.query('DELETE FROM order_addons WHERE order_id = $1;', [orderId]);
      for (let i = 0; i < resolvedAddons.length; i += 1) {
        const ad = resolvedAddons[i];
        addonsTotal += Number(ad.lineTotal || 0);
        await client.query(
          `INSERT INTO order_addons (order_id, addon_id, addon_name, category, unit_price, quantity, line_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7);`,
          [
            orderId,
            ad.addonId,
            ad.label,
            ad.category,
            ad.unitPrice,
            ad.quantity,
            ad.lineTotal,
          ]
        );
      }
    } else {
      const existingAddonsRes = await client.query(
        'SELECT id, order_id, addon_id, addon_name, category, unit_price, quantity, line_total FROM order_addons WHERE order_id = $1 ORDER BY id ASC;',
        [orderId]
      );
      const rows = existingAddonsRes.rows || [];
      for (let i = 0; i < rows.length; i += 1) {
        const lt = parseFloat(rows[i].line_total);
        if (!isNaN(lt)) {
          addonsTotal += lt;
        } else {
          addonsTotal += (Number(rows[i].unit_price) || 0) * (Number(rows[i].quantity) || 1);
        }
      }
    }

    let snapUnitPrice = null;
    let snapMaxKg = null;
    let snapBillableLoads = validatedManualLoads || 1;
    let finalServiceCharge = null;
    let finalAmount = Math.round(numericAmount * 100) / 100;

    if (existingOrder.operator_id) {
      const opPricing = await getOperatorPricing(existingOrder.operator_id);
      const matchedService = findMatchingService(serviceTier, opPricing.services);

      if (matchedService) {
        // Compute authoritative per-load charge server-side (never trusting client-submitted total)
        const loadCalc = calculateServiceLoadCharge(numericWeight, matchedService, validatedManualLoads);
        snapUnitPrice = loadCalc.unitPrice;
        snapMaxKg = loadCalc.maxKg;
        snapBillableLoads = loadCalc.billableLoads;
        finalServiceCharge = loadCalc.serviceCharge;
        finalAmount = Math.round((finalServiceCharge + addonsTotal) * 100) / 100;
      } else {
        finalServiceCharge = Math.round(Math.max(0, finalAmount - addonsTotal) * 100) / 100;
      }
    } else {
      finalServiceCharge = Math.round(Math.max(0, finalAmount - addonsTotal) * 100) / 100;
    }

    if (finalAmount <= 0) {
      const err = new Error('Order billing amount must be greater than 0. Please configure service pricing.');
      err.statusCode = 400;
      throw err;
    }

    const updated = await client.query(
      `UPDATE orders
       SET status = 'in_wash',
           weight_kg = $1,
           amount = $2,
           service_unit_price = $3,
           service_max_kg = $4,
           billable_loads = $5,
           service_charge = $6,
           in_wash_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $7
       RETURNING *`,
      [
        numericWeight,
        finalAmount,
        snapUnitPrice,
        snapMaxKg,
        snapBillableLoads,
        finalServiceCharge,
        orderId,
      ]
    );
    const order = updated.rows[0];

    // Note: We intentionally do NOT call markCompartmentAvailable() here during shop weigh-in.
    // The drop-off compartment was already released atomically in collectOrderByDriver() when
    // the rider picked up the bag from the locker; releasing it again here would risk wiping
    // a newer customer's order that has since been assigned to the same box number.

    await client.query('COMMIT');
    return order;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Facility marks washed laundry as ready for rider delivery (enforces prior status 'in_wash')
export async function markOrderReadyForDelivery(orderId) {
  await ensureOrderTimestampColumns();
  const existingRes = await query('SELECT id, status FROM orders WHERE id = $1 LIMIT 1;', [orderId]);
  if (existingRes.rows.length === 0) {
    const err = new Error('Order not found');
    err.statusCode = 404;
    throw err;
  }
  const existing = existingRes.rows[0];
  if (existing.status !== 'in_wash') {
    const err = new Error(`Order ${orderId} cannot be marked ready for delivery from status '${existing.status}'. Expected 'in_wash'.`);
    err.statusCode = 409;
    throw err;
  }

  const updated = await query(
    `UPDATE orders
     SET status = 'ready_for_delivery',
         ready_for_delivery_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'in_wash'
     RETURNING *`,
    [orderId]
  );
  if (updated.rows.length === 0) {
    const err = new Error('Order status changed concurrently; please refresh.');
    err.statusCode = 409;
    throw err;
  }
  return updated.rows[0];
}

// Driver delivers clean laundry back to an available locker compartment atomically
export async function deliverCleanOrder(orderId, stationId, boxNumber) {
  await ensureOrderTimestampColumns();

  const normStationId = String(stationId || '').trim().toUpperCase();
  const parsedBox = parseInt(boxNumber, 10);
  const normBox = String(boxNumber || '').trim().padStart(2, '0');
  if (!normStationId || !Number.isInteger(parsedBox) || parsedBox < 1) {
    const err = new Error('Valid stationId and boxNumber are required for delivery.');
    err.statusCode = 400;
    throw err;
  }

  // Generate 6-digit claim PIN using cryptographically strong CSPRNG
  const claimPin = String(crypto.randomInt(100000, 1000000));

  let committedOrder = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE;', [orderId]);
    if (orderRes.rows.length === 0) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }
    const existingOrder = orderRes.rows[0];

    if (existingOrder.status !== 'ready_for_delivery') {
      const err = new Error(`Order ${orderId} cannot be delivered in status '${existingOrder.status}'. Expected 'ready_for_delivery'.`);
      err.statusCode = 409;
      throw err;
    }

    if (String(existingOrder.station_id || '').trim().toUpperCase() !== normStationId) {
      const err = new Error(`Station mismatch: Order ${orderId} belongs to station ${existingOrder.station_id}.`);
      err.statusCode = 403;
      throw err;
    }

    // Lock target compartment and require it to be 'available' (never overwrite an occupied or maintenance box)
    const compRes = await client.query(
      `SELECT box_number, status, current_order_id
       FROM locker_compartments
       WHERE UPPER(station_id) = $1 AND box_number = $2
       FOR UPDATE;`,
      [normStationId, normBox]
    );
    if (!compRes.rows || compRes.rows.length === 0) {
      const err = new Error(`Compartment #${normBox} was not found at station ${normStationId}.`);
      err.statusCode = 404;
      throw err;
    }
    const comp = compRes.rows[0];
    if (comp.status !== 'available' || comp.current_order_id) {
      const err = new Error(`Compartment #${normBox} is not available for delivery (current status: ${comp.status}).`);
      err.statusCode = 409;
      throw err;
    }

    const updatedOrder = await client.query(
      `UPDATE orders 
       SET status = 'ready_for_pickup', 
           pickup_box_number = $1, 
           compartment_number = $1,
           claim_pin = $2, 
           delivered_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP 
       WHERE id = $3 
       RETURNING *`,
      [normBox, claimPin, orderId]
    );

    await markCompartmentOccupied(existingOrder.station_id, normBox, orderId, client);

    await client.query('COMMIT');
    committedOrder = updatedOrder.rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Optional SMS notification hook after commit (non-blocking: skips cleanly if SMS disabled or operator suspended)
  try {
    const infoRes = await query(
      `SELECT
         s.operator_id,
         s.name AS station_name,
         c.name AS customer_name,
         c.phone AS customer_phone
       FROM orders o
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
       LEFT JOIN customers c ON c.id = o.customer_id
       WHERE o.id = $1
       LIMIT 1;`,
      [orderId]
    );

    if (infoRes.rows && infoRes.rows.length > 0) {
      const info = infoRes.rows[0];
      if (info.operator_id && info.customer_phone) {
        let customerDisplayName = 'Customer';
        if (info.customer_name && String(info.customer_name).trim() !== '') {
          customerDisplayName = String(info.customer_name).trim();
        }
        let stationDisplayName = String(normStationId);
        if (info.station_name && String(info.station_name).trim() !== '') {
          stationDisplayName = String(info.station_name).trim();
        }
        const smsMessage =
          `Hi ${customerDisplayName}, your clean laundry (Order #${orderId}) is ready at ${stationDisplayName} Box #${normBox}. Pickup PIN: ${claimPin}.`;

        await sendSmsForOperator({
          operatorId: info.operator_id,
          orderId: orderId,
          recipientPhone: info.customer_phone,
          messageBody: smsMessage,
        });
      }
    }
  } catch (smsErr) {
    console.warn('[OrderService] Non-blocking SMS notification warning:', smsErr.message);
  }

  return committedOrder;
}

// Finalizes pickup ONLY after physical kiosk door unlock succeeded:
// marks order completed, releases compartment, and deletes ephemeral biometric scan inside one transaction.
export async function completePickupUnlocked(orderId, stationId = null) {
  await ensureOrderTimestampColumns();

  if (!ENV.databaseUrl) {
    const matched = inMemoryOrders.find((o) => o.id === orderId);
    if (!matched) {
      const err = new Error(`Order ${orderId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    matched.status = 'completed';
    return { alreadyCompleted: false, order: matched };
  }

  let completedOrder = null;
  let alreadyCompleted = false;
  let releasedBox = null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE;', [orderId]);
    if (orderRes.rows.length === 0) {
      const err = new Error(`Order ${orderId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    const order = orderRes.rows[0];

    if (stationId && String(order.station_id || '').trim().toUpperCase() !== String(stationId).trim().toUpperCase()) {
      const err = new Error(`Forbidden: Order ${orderId} does not belong to station ${stationId}.`);
      err.statusCode = 403;
      throw err;
    }

    if (!Boolean(order.is_paid)) {
      const err = new Error(`Order ${orderId} cannot complete pickup before payment settlement.`);
      err.statusCode = 409;
      throw err;
    }

    const boxToRelease = order.pickup_box_number || order.compartment_number || null;

    if (order.status === 'completed') {
      alreadyCompleted = true;
      await client.query('DELETE FROM order_face_scans WHERE order_id = $1;', [order.id]);
      if (boxToRelease) {
        await markCompartmentAvailable(order.station_id, boxToRelease, client, order.id);
      }
      await client.query('COMMIT');
      return { alreadyCompleted: true, order, boxNumber: boxToRelease };
    }

    if (order.status !== 'ready_for_pickup') {
      const err = new Error(`Order ${orderId} cannot finalize pickup in status '${order.status}'.`);
      err.statusCode = 409;
      throw err;
    }

    const updatedRes = await client.query(
      `UPDATE orders
       SET status = 'completed',
           completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *;`,
      [order.id]
    );
    completedOrder = updatedRes.rows[0];

    if (boxToRelease) {
      releasedBox = boxToRelease;
      await markCompartmentAvailable(order.station_id, boxToRelease, client, order.id);
    }

    await client.query('DELETE FROM order_face_scans WHERE order_id = $1;', [order.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (!alreadyCompleted && completedOrder) {
    await recordSystemLog({
      category: 'system',
      sourceId: completedOrder.station_id || completedOrder.id,
      tag: 'Pickup Completed',
      severity: 'info',
      message: `[${completedOrder.station_id || 'KIOSK'}] Order ${completedOrder.id} picked up cleanly; Box #${releasedBox || '??'} released.`,
      details: {
        orderId: completedOrder.id,
        stationId: completedOrder.station_id,
        boxNumber: releasedBox,
      },
    });
  }

  return { alreadyCompleted, order: completedOrder, boxNumber: releasedBox };
}

// Logs a stuck-door incident during paid pickup WITHOUT revoking payment or releasing the occupied box
export async function logPickupHardwareFailure(orderId, { stationId = null, boxNumber = null, reason = '' } = {}) {
  const orderRes = await query(
    `SELECT id, station_id, pickup_box_number, compartment_number, status, is_paid
     FROM orders
     WHERE id = $1
     LIMIT 1;`,
    [orderId]
  );

  if (!orderRes.rows || orderRes.rows.length === 0) {
    const err = new Error(`Order ${orderId} not found.`);
    err.statusCode = 404;
    throw err;
  }

  const order = orderRes.rows[0];
  if (stationId && String(order.station_id || '').trim().toUpperCase() !== String(stationId).trim().toUpperCase()) {
    const err = new Error(`Forbidden: Order ${orderId} does not belong to station ${stationId}.`);
    err.statusCode = 403;
    throw err;
  }

  const affectedBox = String(boxNumber || order.pickup_box_number || order.compartment_number || '').trim().padStart(2, '0');
  const cleanReason = String(reason || 'Locker door solenoid failed to unlock after payment.').slice(0, 300);

  await recordSystemLog({
    category: 'error',
    sourceId: order.station_id || order.id,
    tag: 'Pickup Door Fault',
    severity: 'error',
    message: `[${order.station_id || 'KIOSK'}] Paid pickup door unlock failed for Order ${order.id} (Box #${affectedBox || '??'}): ${cleanReason}`,
    details: {
      orderId: order.id,
      stationId: order.station_id,
      boxNumber: affectedBox || null,
      orderStatus: order.status,
      isPaid: Boolean(order.is_paid),
      reason: cleanReason,
    },
  });

  return {
    orderId: order.id,
    stationId: order.station_id,
    boxNumber: affectedBox || null,
    status: order.status,
    isPaid: Boolean(order.is_paid),
  };
}

// Deletes stored face scan vector(s) for an order once pickup unlock completes
export async function deleteOrderFaceScan(orderId) {
  if (!orderId || !ENV.databaseUrl) {
    return { deleted: 0 };
  }
  const res = await query(
    'DELETE FROM order_face_scans WHERE order_id = $1 RETURNING id;',
    [orderId]
  );
  return { deleted: res.rowCount || 0 };
}

const PICKUP_FACE_MATCH_THRESHOLD = 0.65;

// Matches a live pickup face embedding against ready_for_pickup orders at the given station
export async function verifyPickupFace(stationId, embedding, threshold = PICKUP_FACE_MATCH_THRESHOLD) {
  if (!Array.isArray(embedding) || embedding.length < 32) {
    const err = new Error('Valid face scan vector is required.');
    err.statusCode = 400;
    throw err;
  }

  const normStationId = String(stationId || '').trim().toUpperCase();
  if (!normStationId || normStationId === 'SETUP REQUIRED') {
    const err = new Error('Station ID is required for face recognition pickup.');
    err.statusCode = 400;
    throw err;
  }

  if (!ENV.databaseUrl) {
    return { matched: false, order: null, similarity: 0, totalCandidates: 0 };
  }

  const sql = `
    SELECT
      ofs.id AS face_scan_id,
      ofs.face_embedding,
      o.*,
      s.name AS station_name,
      c.name AS customer_name,
      c.phone AS customer_phone,
      p.service_tier AS service_tier,
      p.service_size AS service_size
    FROM order_face_scans ofs
    JOIN orders o ON o.id = ofs.order_id
    LEFT JOIN locker_stations s ON s.id = o.station_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_preferences p ON p.id = o.preference_id
    WHERE UPPER(o.station_id) = $1
      AND o.status = 'ready_for_pickup'
    ORDER BY ofs.id DESC;
  `;

  const result = await query(sql, [normStationId]);
  const rows = result.rows || [];

  let bestRow = null;
  let bestScore = -1;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const storedVec = typeof row.face_embedding === 'string'
      ? JSON.parse(row.face_embedding)
      : row.face_embedding;
    const score = cosineSimilarity(embedding, storedVec);
    if (score > bestScore) {
      bestScore = score;
      bestRow = row;
    }
  }

  const matched = Boolean(bestRow && bestScore >= threshold);
  if (!matched) {
    return {
      matched: false,
      order: null,
      similarity: bestScore > 0 ? Math.round(bestScore * 10000) / 10000 : 0,
      totalCandidates: rows.length,
    };
  }

  return {
    matched: true,
    order: bestRow,
    similarity: Math.round(bestScore * 10000) / 10000,
    totalCandidates: rows.length,
  };
}

// Rolls back an uncommitted drop-off order when the locker door physically fails to open,
// and optionally deactivates ('maintenance') the faulty compartment so future orders skip it.
// Uses a PostgreSQL transaction (BEGIN / COMMIT / ROLLBACK) with row locking (FOR UPDATE)
// so a concurrent rider action or later customer drop-off can never collide with this rollback.
export async function rollbackFailedDropoffOrder(orderId, deactivateDoor = true) {
  let order = null;
  let boxNum = '';
  let nextCompStatus = 'maintenance';
  if (deactivateDoor === false) {
    nextCompStatus = 'available';
  }

  // Acquire a dedicated DB connection from the pool so all three SQL statements
  // run atomically inside a single transaction (all succeed together, or all roll back).
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock the order row first so no other request can collect or modify it mid-rollback
    const orderRes = await client.query(
      `SELECT id, station_id, dropoff_box_number, compartment_number, status
       FROM orders
       WHERE id = $1
       FOR UPDATE;`,
      [orderId]
    );

    if (!orderRes.rows || orderRes.rows.length === 0) {
      const err = new Error('Order not found for rollback.');
      err.statusCode = 404;
      throw err;
    }

    order = orderRes.rows[0];
    if (order.status !== 'dropped_off') {
      const err = new Error(`Order ${orderId} cannot be rolled back in status '${order.status}'.`);
      err.statusCode = 409;
      throw err;
    }

    boxNum = String(order.dropoff_box_number || order.compartment_number || '').trim().padStart(2, '0');

    if (order.station_id && boxNum) {
      // Ownership check: only modify the compartment if it still belongs to this exact failed
      // order (or is already empty), preventing any accidental wipe of a box reassigned to another order.
      await client.query(
        `UPDATE locker_compartments
         SET status = $1,
             current_order_id = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE UPPER(station_id) = UPPER($2)
           AND box_number = $3
           AND (current_order_id = $4 OR current_order_id IS NULL);`,
        [nextCompStatus, order.station_id, boxNum, order.id]
      );
    }

    await client.query('DELETE FROM orders WHERE id = $1;', [orderId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await recordSystemLog({
    category: 'error',
    sourceId: order.station_id || order.id,
    tag: 'Door Fault',
    severity: 'error',
    message: `[${order.station_id || 'KIOSK'}] Box #${boxNum || '??'} failed to open during drop-off (${order.id}); compartment marked ${nextCompStatus}.`,
    details: {
      orderId: order.id,
      stationId: order.station_id,
      boxNumber: boxNum,
      compartmentStatus: nextCompStatus,
    },
  });

  return {
    orderId: order.id,
    stationId: order.station_id,
    boxNumber: boxNum,
    compartmentStatus: nextCompStatus,
  };
}

const ALLOWED_MANUAL_PAYMENT_METHODS = {
  gcash_manual: 'Direct GCash',
  maya_manual: 'Direct Maya',
  bank_manual: 'Bank Transfer',
  cash: 'Cash',
};

const ALLOWED_MANUAL_RELEASE_REASONS = {
  v5pay_down: 'V5Pay Gateway Down',
  v5pay_webhook_delay: 'V5Pay Webhook Delay',
  cash_payment: 'Cash Payment on Site',
  support_recovery: 'Support Recovery',
};

/**
 * Operator-only Manual Payment & Remote Release fallback (e.g., when V5Pay is down).
 * Strictly requires a real positive billed amount (> 0) and runs payment recording,
 * order completion, compartment release, and biometric cleanup inside one SQL transaction.
 */
export async function manualReleaseOrder(
  orderId,
  operatorId,
  { paymentMethod = '', referenceNumber = '', reason = 'v5pay_down', note = '', unlockDoor = true } = {}
) {
  await ensureOrderTimestampColumns();
  await ensureAdminTables();

  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId) {
    const err = new Error('Order ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const cleanOpId = Number(operatorId);
  if (!Number.isInteger(cleanOpId) || cleanOpId <= 0) {
    const err = new Error('Valid operator session is required.');
    err.statusCode = 403;
    throw err;
  }

  const cleanMethod = String(paymentMethod || '').trim().toLowerCase();
  if (!ALLOWED_MANUAL_PAYMENT_METHODS[cleanMethod]) {
    const err = new Error(
      'Invalid payment method. Choose Direct GCash, Direct Maya, Bank Transfer, or Cash.'
    );
    err.statusCode = 400;
    throw err;
  }

  const cleanReason = String(reason || '').trim().toLowerCase();
  if (!ALLOWED_MANUAL_RELEASE_REASONS[cleanReason]) {
    const err = new Error('Please select a valid manual release reason.');
    err.statusCode = 400;
    throw err;
  }

  let cleanRef = String(referenceNumber || '').trim().slice(0, 90);
  if (cleanMethod !== 'cash' && cleanRef.length < 3) {
    const err = new Error(
      'A payment Reference / Receipt Number (at least 3 characters) is required for GCash, Maya, or Bank Transfer.'
    );
    err.statusCode = 400;
    throw err;
  }
  if (!cleanRef) {
    cleanRef = 'CASH-' + Date.now();
  }

  const cleanNote = String(note || '').trim().slice(0, 240);
  const shouldUnlockDoor = unlockDoor !== false;

  const methodLabel = ALLOWED_MANUAL_PAYMENT_METHODS[cleanMethod];
  const reasonLabel = ALLOWED_MANUAL_RELEASE_REASONS[cleanReason];
  let summaryText = `${methodLabel} (${reasonLabel})`;
  if (cleanNote) {
    summaryText = `${summaryText} — ${cleanNote}`;
  }

  if (!ENV.databaseUrl) {
    const err = new Error('Database connection is required for manual payment release.');
    err.statusCode = 503;
    throw err;
  }

  let completedOrder = null;
  let paymentRow = null;
  let boxToRelease = null;
  let canonicalStationId = null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock the `orders` row FIRST (before touching `payment_attempts`) so this transaction
    // follows the exact same row-lock order as finalizeV5PayOrderPayment() and prevents
    // AB-BA PostgreSQL deadlocks (error 40P01) if V5Pay settles at the same instant.
    const orderRes = await client.query(
      `SELECT o.*, COALESCE(o.operator_id, s.operator_id) AS resolved_operator_id
       FROM orders o
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
       WHERE o.id = $1
       FOR UPDATE OF o;`,
      [cleanOrderId]
    );

    if (orderRes.rows.length === 0) {
      const err = new Error(`Order ${cleanOrderId} not found.`);
      err.statusCode = 404;
      throw err;
    }

    const order = orderRes.rows[0];
    if (!order.resolved_operator_id || Number(order.resolved_operator_id) !== cleanOpId) {
      const err = new Error('Forbidden: You do not have access to this order.');
      err.statusCode = 403;
      throw err;
    }

    if (Boolean(order.is_paid)) {
      const err = new Error(`Order ${order.id} is already marked paid.`);
      err.statusCode = 409;
      throw err;
    }

    if (order.status !== 'ready_for_pickup') {
      const err = new Error(
        `Manual Pay & Unlock is only allowed when an order is Ready to Claim (current status: '${order.status}').`
      );
      err.statusCode = 409;
      throw err;
    }

    const billedAmount = Number(order.amount);
    if (!Number.isFinite(billedAmount) || billedAmount <= 0) {
      const err = new Error(
        `Order ${order.id} does not have a valid billed amount greater than ₱0.00.`
      );
      err.statusCode = 409;
      throw err;
    }

    canonicalStationId = String(order.station_id || '').trim().toUpperCase();
    boxToRelease = order.pickup_box_number || order.compartment_number || null;

    // 1. Insert finalized payment ledger entry (kept distinct from V5Pay via payment_provider = 'manual_override')
    const payRes = await client.query(
      `INSERT INTO payments (
         order_id, station_id, operator_id, amount,
         payment_method, payment_provider, reference_number, status, paid_at
       )
       VALUES ($1, $2, $3, $4, $5, 'manual_override', $6, 'paid', CURRENT_TIMESTAMP)
       RETURNING *;`,
      [order.id, canonicalStationId, cleanOpId, billedAmount.toFixed(2), cleanMethod, cleanRef]
    );
    paymentRow = payRes.rows[0];

    // 2. Close any open V5Pay waiting/processing attempts so Pending KPIs stay accurate
    await client.query(
      `UPDATE payment_attempts
       SET status = 'expired',
           raw_response_summary = 'Superseded by operator manual payment release.',
           updated_at = CURRENT_TIMESTAMP
       WHERE order_id = $1 AND status IN ('waiting', 'processing');`,
      [order.id]
    );

    // 3. Mark order paid and completed
    const updRes = await client.query(
      `UPDATE orders
       SET is_paid = TRUE,
           payment_reference = $1,
           status = 'completed',
           completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $2
       RETURNING *;`,
      [cleanRef, order.id]
    );
    completedOrder = updRes.rows[0];

    // 4. Free the pickup locker compartment immediately for the next customer (only if still owned by this order)
    if (boxToRelease) {
      await markCompartmentAvailable(canonicalStationId, boxToRelease, client, order.id);
    }

    // 5. Remove temporary biometric face embedding upon release
    await client.query('DELETE FROM order_face_scans WHERE order_id = $1;', [order.id]);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // 6. Queue physical remote unlock on the kiosk tablet if requested (picked up within ~3 seconds)
  let remoteCommand = null;
  let remoteUnlockQueued = false;
  if (shouldUnlockDoor && canonicalStationId && boxToRelease) {
    try {
      remoteCommand = await enqueueRemoteOpenDoor(canonicalStationId, boxToRelease, completedOrder.id);
      remoteUnlockQueued = true;
    } catch (unlockErr) {
      console.error('[OrderService] Manual release succeeded, but remote unlock queue failed:', unlockErr.message);
    }
  }

  // 7. Write immutable audit trail to both Machine Payment Logs and System Logs
  await recordStationPaymentLog({
    stationId: canonicalStationId,
    orderId: completedOrder.id,
    provider: 'manual_override',
    mode: 'manual',
    eventType: 'manual_release',
    status: 'success',
    httpStatus: 200,
    referenceId: cleanRef,
    responseSummary: `Operator #${cleanOpId} settled ₱${Number(completedOrder.amount).toFixed(2)} via ${summaryText}${remoteUnlockQueued ? ` and queued Box #${boxToRelease} unlock` : ''}.`,
  });

  await recordSystemLog({
    category: 'system',
    sourceId: canonicalStationId || completedOrder.id,
    tag: 'Manual Pay & Release',
    severity: 'warn',
    message: `[${canonicalStationId}] Operator #${cleanOpId} manually settled Order ${completedOrder.id} (₱${Number(completedOrder.amount).toFixed(2)}, ${methodLabel}, Ref: ${cleanRef}, Reason: ${reasonLabel})${remoteUnlockQueued ? ` and unlocked Box #${boxToRelease}` : ''}.`,
    details: {
      operatorId: cleanOpId,
      orderId: completedOrder.id,
      stationId: canonicalStationId,
      boxNumber: boxToRelease,
      amount: Number(completedOrder.amount),
      paymentMethod: cleanMethod,
      referenceNumber: cleanRef,
      reason: cleanReason,
      note: cleanNote,
      unlockDoor: shouldUnlockDoor,
      remoteUnlockQueued,
      commandId: remoteCommand ? remoteCommand.id : null,
    },
  });

  return {
    order: completedOrder,
    payment: paymentRow,
    boxNumber: boxToRelease,
    remoteUnlockQueued,
    remoteCommand,
  };
}
