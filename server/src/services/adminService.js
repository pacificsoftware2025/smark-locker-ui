import { pool, query } from '../config/db.js';
import {
  hashPassword,
  verifyPassword,
  syncExpiredOperators,
  generateUniqueOperatorUsername,
} from './authService.js';
import { ensureAdminTables } from './adminAuthService.js';
import { syncOfflineStations } from './systemLogService.js';

function parseValidUntilInput(validUntil) {
  if (validUntil === undefined || validUntil === null || String(validUntil).trim() === '') {
    return null;
  }
  const parsed = new Date(validUntil);
  if (Number.isNaN(parsed.getTime())) {
    const err = new Error('Invalid validity date format.');
    err.statusCode = 400;
    throw err;
  }
  return parsed.toISOString();
}

// ==============================================================================
// SUPER ADMIN PLATFORM SERVICE: adminService.js
// Handles platform analytics, operator management, fleet views, and audit logs.
// ==============================================================================

/**
 * Writes an immutable audit log entry for Super Admin actions.
 */
export async function recordAdminAuditLog({
  superAdminId,
  action,
  targetType = null,
  targetId = null,
  details = {},
  ipAddress = null,
}) {
  await ensureAdminTables();

  await query(
    `INSERT INTO admin_audit_logs (super_admin_id, action, target_type, target_id, details, ip_address)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [
      superAdminId ? Number(superAdminId) : null,
      String(action),
      targetType ? String(targetType) : null,
      targetId !== null && targetId !== undefined ? String(targetId) : null,
      JSON.stringify(details || {}),
      ipAddress ? String(ipAddress).slice(0, 64) : null,
    ]
  );
}

/**
 * Returns platform-wide KPIs and time-series metrics for the Super Admin Analytics Overview.
 */
export async function getPlatformAnalytics(options = {}) {
  await ensureAdminTables();
  await syncExpiredOperators();
  await syncOfflineStations();

  const rawDays = Number(options.days);
  const days = rawDays === 30 ? 30 : 7;

  let requestedMonth = null;
  if (typeof options.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(options.month.trim())) {
    requestedMonth = options.month.trim();
  }

  const [
    operatorRes,
    stationRes,
    compRes,
    orderRes,
    paymentRes,
    todayOrderRes,
    todayPayRes,
    monthOrderRes,
    monthPayRes,
    availableMonthsRes,
    dailySeriesRes,
  ] = await Promise.all([
    query(`
      SELECT
        COUNT(*)::INT AS total_operators,
        COUNT(*) FILTER (WHERE status = 'active')::INT AS active_operators,
        COUNT(*) FILTER (WHERE status != 'active')::INT AS suspended_operators
      FROM operators;
    `),
    query(`
      SELECT
        COUNT(*)::INT AS total_stations,
        COUNT(*) FILTER (WHERE binding_status = 'BOUND_ACTIVE')::INT AS bound_stations,
        COUNT(*) FILTER (WHERE status = 'online')::INT AS online_stations,
        COUNT(*) FILTER (WHERE status = 'offline')::INT AS offline_stations,
        COUNT(*) FILTER (WHERE status = 'maintenance')::INT AS maintenance_stations,
        COUNT(*) FILTER (WHERE binding_status = 'PENDING_CONFIRMATION')::INT AS pending_stations,
        COUNT(*) FILTER (
          WHERE status = 'maintenance'
             OR EXISTS (
               SELECT 1 FROM locker_compartments lc
               WHERE lc.station_id = locker_stations.id AND lc.status = 'maintenance'
             )
        )::INT AS error_stations
      FROM locker_stations;
    `),
    query(`
      SELECT
        COUNT(*)::INT AS total_compartments,
        COUNT(*) FILTER (WHERE status = 'occupied')::INT AS occupied_compartments,
        COUNT(*) FILTER (WHERE status = 'available')::INT AS available_compartments,
        COUNT(*) FILTER (WHERE status = 'maintenance')::INT AS maintenance_compartments
      FROM locker_compartments;
    `),
    query(`
      SELECT
        COUNT(*)::INT AS total_orders,
        COUNT(*) FILTER (WHERE status NOT IN ('completed', 'cancelled'))::INT AS active_orders,
        COUNT(*) FILTER (WHERE status = 'completed')::INT AS completed_orders
      FROM orders;
    `),
    query(`
      SELECT
        COALESCE(SUM(amount), 0) AS platform_revenue,
        COUNT(*)::INT AS total_transactions
      FROM payments
      WHERE status = 'paid';
    `),
    query(`
      SELECT
        COUNT(*) FILTER (WHERE status != 'cancelled')::INT AS order_volume,
        COUNT(*) FILTER (WHERE status = 'completed')::INT AS completed_orders,
        COUNT(*) FILTER (WHERE status = 'cancelled')::INT AS cancelled_orders
      FROM orders
      WHERE (created_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date;
    `),
    query(`
      SELECT
        COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS income,
        COUNT(*) FILTER (WHERE status = 'paid')::INT AS paid_transactions,
        COUNT(*) FILTER (WHERE status = 'refunded')::INT AS refunded_orders
      FROM payments
      WHERE (paid_at AT TIME ZONE 'Asia/Manila')::date = (NOW() AT TIME ZONE 'Asia/Manila')::date;
    `),
    query(
      `
        SELECT
          COALESCE($1::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM')) AS selected_month,
          COUNT(*) FILTER (WHERE status != 'cancelled')::INT AS order_volume,
          COUNT(*) FILTER (WHERE status = 'completed')::INT AS completed_orders,
          COUNT(*) FILTER (WHERE status = 'cancelled')::INT AS cancelled_orders
        FROM orders
        WHERE to_char(created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') =
          COALESCE($1::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'));
      `,
      [requestedMonth]
    ),
    query(
      `
        SELECT
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS income,
          COUNT(*) FILTER (WHERE status = 'paid')::INT AS paid_transactions,
          COUNT(*) FILTER (WHERE status = 'refunded')::INT AS refunded_orders
        FROM payments
        WHERE to_char(paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') =
          COALESCE($1::text, to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM'));
      `,
      [requestedMonth]
    ),
    query(`
      SELECT DISTINCT month_key
      FROM (
        SELECT to_char(NOW() AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key
        UNION ALL
        SELECT to_char(created_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key FROM orders
        UNION ALL
        SELECT to_char(paid_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM') AS month_key FROM payments
      ) m
      WHERE month_key IS NOT NULL
      ORDER BY month_key DESC;
    `),
    query(
      `
        WITH date_spine AS (
          SELECT generate_series(
            (NOW() AT TIME ZONE 'Asia/Manila')::date - ($1::int - 1),
            (NOW() AT TIME ZONE 'Asia/Manila')::date,
            INTERVAL '1 day'
          )::date AS day
        ),
        daily_payments AS (
          SELECT
            (paid_at AT TIME ZONE 'Asia/Manila')::date AS day,
            COALESCE(SUM(amount), 0) AS sales_amount,
            COUNT(*)::INT AS paid_transactions
          FROM payments
          WHERE status = 'paid'
            AND (paid_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - ($1::int - 1)
          GROUP BY 1
        ),
        daily_orders AS (
          SELECT
            (created_at AT TIME ZONE 'Asia/Manila')::date AS day,
            COUNT(*) FILTER (WHERE status != 'cancelled')::INT AS order_volume,
            COUNT(*) FILTER (WHERE status = 'completed')::INT AS completed_orders
          FROM orders
          WHERE (created_at AT TIME ZONE 'Asia/Manila')::date >= (NOW() AT TIME ZONE 'Asia/Manila')::date - ($1::int - 1)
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
        ORDER BY ds.day ASC;
      `,
      [days]
    ),
  ]);

  const opRow = operatorRes.rows[0];
  const stRow = stationRes.rows[0];
  const compRow = compRes.rows[0];
  const ordRow = orderRes.rows[0];
  const payRow = paymentRes.rows[0];
  const todayOrd = todayOrderRes.rows[0] || {};
  const todayPay = todayPayRes.rows[0] || {};
  const monthOrd = monthOrderRes.rows[0] || {};
  const monthPay = monthPayRes.rows[0] || {};

  const availableMonths = (availableMonthsRes.rows || []).map(function (r) {
    return r.month_key;
  });

  const dailyStats = (dailySeriesRes.rows || []).map(function (row) {
    return {
      date: row.date,
      salesAmount: parseFloat(row.sales_amount) || 0,
      paidTransactions: Number(row.paid_transactions) || 0,
      orderVolume: Number(row.order_volume) || 0,
      completedOrders: Number(row.completed_orders) || 0,
    };
  });

  return {
    totalOperators: Number(opRow.total_operators),
    activeOperators: Number(opRow.active_operators),
    suspendedOperators: Number(opRow.suspended_operators),
    totalStations: Number(stRow.total_stations),
    boundStations: Number(stRow.bound_stations),
    onlineStations: Number(stRow.online_stations),
    offlineStations: Number(stRow.offline_stations) || 0,
    maintenanceStations: Number(stRow.maintenance_stations) || 0,
    errorStations: Number(stRow.error_stations) || 0,
    pendingStations: Number(stRow.pending_stations),
    totalCompartments: Number(compRow.total_compartments),
    occupiedCompartments: Number(compRow.occupied_compartments),
    availableCompartments: Number(compRow.available_compartments),
    maintenanceCompartments: Number(compRow.maintenance_compartments),
    totalOrders: Number(ordRow.total_orders),
    activeOrders: Number(ordRow.active_orders),
    completedOrders: Number(ordRow.completed_orders),
    platformRevenue: parseFloat(payRow.platform_revenue) || 0,
    totalTransactions: Number(payRow.total_transactions),
    days: days,
    selectedMonth: monthOrd.selected_month || requestedMonth,
    availableMonths: availableMonths,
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
    dailyStats: dailyStats,
  };
}

/**
 * Lists all operators along with their locker counts, order counts, revenue, and feature settings.
 * Uses pre-aggregated CTEs to avoid join multiplication between orders and payments.
 */
export async function listOperatorsWithMetrics() {
  await ensureAdminTables();
  await syncExpiredOperators();

  const sql = `
    WITH station_counts AS (
      SELECT
        s.operator_id,
        COUNT(*) FILTER (WHERE s.binding_status = 'BOUND_ACTIVE')::INT AS bound_locker_count,
        COUNT(*)::INT AS total_station_count,
        COUNT(*) FILTER (
          WHERE s.binding_status = 'BOUND_ACTIVE'
            AND s.epayment_enabled = TRUE
            AND opa.is_enabled = TRUE
        )::INT AS epay_station_count
      FROM locker_stations s
      LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
      WHERE s.operator_id IS NOT NULL
      GROUP BY s.operator_id
    ),
    epay_counts AS (
      SELECT
        operator_id,
        COUNT(*)::INT AS merchant_count,
        COUNT(*) FILTER (WHERE is_enabled = TRUE)::INT AS active_merchant_count
      FROM operator_payment_accounts
      GROUP BY operator_id
    ),
    order_counts AS (
      SELECT
        COALESCE(o.operator_id, s.operator_id) AS operator_id,
        COUNT(o.id)::INT AS order_count
      FROM orders o
      LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
      WHERE COALESCE(o.operator_id, s.operator_id) IS NOT NULL
      GROUP BY COALESCE(o.operator_id, s.operator_id)
    ),
    payment_totals AS (
      SELECT
        COALESCE(p.operator_id, s.operator_id) AS operator_id,
        COALESCE(SUM(p.amount), 0) AS total_revenue
      FROM payments p
      LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
      WHERE COALESCE(p.operator_id, s.operator_id) IS NOT NULL AND p.status = 'paid'
      GROUP BY COALESCE(p.operator_id, s.operator_id)
    )
    SELECT
      op.id,
      op.name,
      op.username,
      op.email,
      op.phone,
      op.status,
      op.valid_until,
      op.last_login_at,
      op.created_at,
      op.updated_at,
      COALESCE(sc.bound_locker_count, 0)::INT AS locker_count,
      COALESCE(sc.total_station_count, 0)::INT AS total_station_count,
      COALESCE(sc.epay_station_count, 0)::INT AS epay_station_count,
      COALESCE(ec.merchant_count, 0)::INT AS epay_merchant_count,
      COALESCE(oc.order_count, 0)::INT AS order_count,
      COALESCE(pt.total_revenue, 0) AS revenue,
      COALESCE(ofs.sms_enabled, FALSE) AS sms_enabled,
      (COALESCE(sc.epay_station_count, 0) > 0) AS epayment_enabled
    FROM operators op
    LEFT JOIN station_counts sc ON sc.operator_id = op.id
    LEFT JOIN epay_counts ec ON ec.operator_id = op.id
    LEFT JOIN order_counts oc ON oc.operator_id = op.id
    LEFT JOIN payment_totals pt ON pt.operator_id = op.id
    LEFT JOIN operator_feature_settings ofs ON ofs.operator_id = op.id
    ORDER BY op.id ASC;
  `;

  const result = await query(sql);

  return result.rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    username: row.username || null,
    email: row.email,
    phone: row.phone,
    status: row.status,
    validUntil: row.valid_until || null,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lockerCount: Number(row.locker_count),
    totalStationCount: Number(row.total_station_count),
    orderCount: Number(row.order_count),
    revenue: parseFloat(row.revenue) || 0,
    featureSettings: {
      smsEnabled: Boolean(row.sms_enabled),
      epaymentEnabled: Boolean(row.epayment_enabled),
      epayMerchantCount: Number(row.epay_merchant_count || 0),
      epayStationCount: Number(row.epay_station_count || 0),
    },
  }));
}

/**
 * Creates a new operator account, initializes default feature settings, and writes an audit log.
 */
export async function createOperatorAccount({
  name,
  email,
  phone,
  password,
  validUntil = null,
  durationSeconds = null,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const normalizedEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  const cleanPhone = phone && phone.trim() !== '' ? phone.trim() : null;
  const parsedDurationSec = Number(durationSeconds);
  const useDbDuration = Number.isFinite(parsedDurationSec) && parsedDurationSec > 0;
  const parsedValidUntil = useDbDuration ? null : parseValidUntilInput(validUntil);
  const passwordHash = hashPassword(password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingCheck = await client.query(
      'SELECT id FROM operators WHERE LOWER(email) = $1 LIMIT 1',
      [normalizedEmail]
    );
    if (existingCheck.rows.length > 0) {
      const error = new Error('An operator with this email address already exists');
      error.statusCode = 409;
      throw error;
    }

    const generatedUsername = await generateUniqueOperatorUsername(client);

    const opInsert = useDbDuration
      ? await client.query(
          `INSERT INTO operators (name, username, email, phone, password_hash, status, valid_until)
           VALUES ($1, $2, $3, $4, $5, 'active', CURRENT_TIMESTAMP + ($6 * INTERVAL '1 second'))
           RETURNING id, name, username, email, phone, status, valid_until, last_login_at, created_at, updated_at`,
          [cleanName, generatedUsername, normalizedEmail, cleanPhone, passwordHash, Math.round(parsedDurationSec)]
        )
      : await client.query(
          `INSERT INTO operators (name, username, email, phone, password_hash, status, valid_until)
           VALUES ($1, $2, $3, $4, $5, 'active', $6)
           RETURNING id, name, username, email, phone, status, valid_until, last_login_at, created_at, updated_at`,
          [cleanName, generatedUsername, normalizedEmail, cleanPhone, passwordHash, parsedValidUntil]
        );
    const createdOp = opInsert.rows[0];

    await client.query(
      `INSERT INTO operator_feature_settings (operator_id, sms_enabled, epayment_enabled, updated_by_admin_id)
       VALUES ($1, FALSE, FALSE, $2)
       ON CONFLICT (operator_id) DO NOTHING`,
      [createdOp.id, adminId ? Number(adminId) : null]
    );

    await client.query(
      `INSERT INTO admin_audit_logs (super_admin_id, action, target_type, target_id, details, ip_address)
       VALUES ($1, 'CREATE_OPERATOR', 'operator', $2, $3::jsonb, $4)`,
      [
        adminId ? Number(adminId) : null,
        String(createdOp.id),
        JSON.stringify({
          name: createdOp.name,
          username: createdOp.username,
          email: createdOp.email,
          phone: createdOp.phone,
          validUntil: createdOp.valid_until || null,
        }),
        ipAddress ? String(ipAddress).slice(0, 64) : null,
      ]
    );

    await client.query('COMMIT');

    return {
      id: Number(createdOp.id),
      name: createdOp.name,
      username: createdOp.username,
      email: createdOp.email,
      phone: createdOp.phone,
      status: createdOp.status,
      validUntil: createdOp.valid_until || null,
      lastLoginAt: createdOp.last_login_at,
      createdAt: createdOp.created_at,
      updatedAt: createdOp.updated_at,
      lockerCount: 0,
      totalStationCount: 0,
      orderCount: 0,
      revenue: 0,
      featureSettings: {
        smsEnabled: false,
        epaymentEnabled: false,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Updates an operator's status ('active' or 'suspended') and records an audit log.
 */
export async function updateOperatorStatus({
  operatorId,
  status,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus !== 'active' && cleanStatus !== 'suspended') {
    const error = new Error("Invalid status. Must be 'active' or 'suspended'.");
    error.statusCode = 400;
    throw error;
  }

  const numericId = Number(operatorId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    const error = new Error('Valid numeric operator ID is required.');
    error.statusCode = 400;
    throw error;
  }

  const existingRes = await query(
    'SELECT id, name, email, status, valid_until FROM operators WHERE id = $1 LIMIT 1',
    [numericId]
  );
  if (existingRes.rows.length === 0) {
    const error = new Error(`Operator #${numericId} not found.`);
    error.statusCode = 404;
    throw error;
  }

  const previous = existingRes.rows[0];
  if (
    cleanStatus === 'active' &&
    previous.valid_until &&
    new Date(previous.valid_until).getTime() <= Date.now()
  ) {
    const error = new Error(
      'Operator subscription has expired. Extend or set a new subscription date before reactivating.'
    );
    error.statusCode = 400;
    throw error;
  }

  const updateRes = await query(
    `UPDATE operators
     SET status = $1, updated_at = CURRENT_TIMESTAMP
     WHERE id = $2
     RETURNING id, name, email, phone, status, valid_until, last_login_at, created_at, updated_at`,
    [cleanStatus, numericId]
  );
  const updated = updateRes.rows[0];

  await recordAdminAuditLog({
    superAdminId: adminId,
    action: 'UPDATE_OPERATOR_STATUS',
    targetType: 'operator',
    targetId: String(numericId),
    details: {
      operatorEmail: previous.email,
      previousStatus: previous.status,
      newStatus: cleanStatus,
    },
    ipAddress,
  });

  return {
    id: Number(updated.id),
    name: updated.name,
    email: updated.email,
    phone: updated.phone,
    status: updated.status,
    validUntil: updated.valid_until || null,
    lastLoginAt: updated.last_login_at,
    createdAt: updated.created_at,
    updatedAt: updated.updated_at,
  };
}

/**
 * Updates an operator's validity expiration (`valid_until`) and optionally reactivates them.
 */
export async function updateOperatorValidity({
  operatorId,
  validUntil,
  durationSeconds = null,
  activateIfSuspended = false,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const numericId = Number(operatorId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    const error = new Error('Valid numeric operator ID is required.');
    error.statusCode = 400;
    throw error;
  }

  const parsedDurationSec = Number(durationSeconds);
  const useDbDuration = Number.isFinite(parsedDurationSec) && parsedDurationSec > 0;
  const parsedValidUntil = useDbDuration ? null : parseValidUntilInput(validUntil);
  if (!useDbDuration && parsedValidUntil && new Date(parsedValidUntil).getTime() <= Date.now()) {
    const error = new Error('Subscription date must be in the future (or choose No Expiration).');
    error.statusCode = 400;
    throw error;
  }

  const existingRes = await query(
    'SELECT id, name, email, status, valid_until FROM operators WHERE id = $1 LIMIT 1',
    [numericId]
  );
  if (existingRes.rows.length === 0) {
    const error = new Error(`Operator #${numericId} not found.`);
    error.statusCode = 404;
    throw error;
  }

  const previous = existingRes.rows[0];
  let nextStatus = previous.status;
  if (activateIfSuspended && previous.status !== 'active') {
    nextStatus = 'active';
  }

  const updateRes = useDbDuration
    ? await query(
        `UPDATE operators
         SET valid_until = CURRENT_TIMESTAMP + ($1 * INTERVAL '1 second'),
             status = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING id, name, email, phone, status, valid_until, last_login_at, created_at, updated_at`,
        [Math.round(parsedDurationSec), nextStatus, numericId]
      )
    : await query(
        `UPDATE operators
         SET valid_until = $1,
             status = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING id, name, email, phone, status, valid_until, last_login_at, created_at, updated_at`,
        [parsedValidUntil, nextStatus, numericId]
      );
  const updated = updateRes.rows[0];

  await recordAdminAuditLog({
    superAdminId: adminId,
    action: 'UPDATE_OPERATOR_VALIDITY',
    targetType: 'operator',
    targetId: String(numericId),
    details: {
      operatorEmail: previous.email,
      previousValidUntil: previous.valid_until || null,
      newValidUntil: updated.valid_until || null,
      reactivated: previous.status !== nextStatus,
    },
    ipAddress,
  });

  return {
    id: Number(updated.id),
    name: updated.name,
    email: updated.email,
    phone: updated.phone,
    status: updated.status,
    validUntil: updated.valid_until || null,
    lastLoginAt: updated.last_login_at,
    createdAt: updated.created_at,
    updatedAt: updated.updated_at,
  };
}

/**
 * Returns a specific operator's profile and all locker stations assigned to them.
 */
export async function getOperatorLockers(operatorId) {
  await ensureAdminTables();

  const numericId = Number(operatorId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    const error = new Error('Valid numeric operator ID is required.');
    error.statusCode = 400;
    throw error;
  }

  const opRes = await query(
    `SELECT id, name, email, phone, status, last_login_at, created_at
     FROM operators
     WHERE id = $1
     LIMIT 1`,
    [numericId]
  );

  if (opRes.rows.length === 0) {
    const error = new Error(`Operator #${numericId} not found.`);
    error.statusCode = 404;
    throw error;
  }

  const op = opRes.rows[0];

  const stationsSql = `
    WITH comp_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COUNT(*)::INT AS compartment_rows,
        COUNT(*) FILTER (WHERE status = 'occupied')::INT AS occupied_count,
        COUNT(*) FILTER (WHERE status = 'available')::INT AS available_count,
        COUNT(*) FILTER (WHERE status = 'maintenance')::INT AS maintenance_count
      FROM locker_compartments
      GROUP BY UPPER(station_id)
    ),
    order_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COUNT(*)::INT AS order_count
      FROM orders
      GROUP BY UPPER(station_id)
    ),
    payment_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COALESCE(SUM(amount), 0) AS revenue
      FROM payments
      WHERE status = 'paid'
      GROUP BY UPPER(station_id)
    )
    SELECT
      s.id,
      s.name,
      s.address,
      s.total_compartments,
      s.status,
      s.binding_status,
      s.operator_id,
      s.created_at,
      s.updated_at,
      COALESCE(cs.occupied_count, 0)::INT AS occupied_count,
      COALESCE(cs.available_count, 0)::INT AS available_count,
      COALESCE(cs.maintenance_count, 0)::INT AS maintenance_count,
      COALESCE(os.order_count, 0)::INT AS order_count,
      COALESCE(ps.revenue, 0) AS revenue
    FROM locker_stations s
    LEFT JOIN comp_stats cs ON cs.station_key = UPPER(s.id)
    LEFT JOIN order_stats os ON os.station_key = UPPER(s.id)
    LEFT JOIN payment_stats ps ON ps.station_key = UPPER(s.id)
    WHERE s.operator_id = $1
    ORDER BY s.updated_at DESC;
  `;

  const stationsRes = await query(stationsSql, [numericId]);

  return {
    operator: {
      id: Number(op.id),
      name: op.name,
      email: op.email,
      phone: op.phone,
      status: op.status,
      lastLoginAt: op.last_login_at,
      createdAt: op.created_at,
    },
    lockers: stationsRes.rows.map((st) => ({
      id: st.id,
      name: st.name,
      address: st.address,
      totalCompartments: Number(st.total_compartments) || 0,
      status: st.status,
      bindingStatus: st.binding_status,
      operatorId: st.operator_id ? Number(st.operator_id) : null,
      occupiedCount: Number(st.occupied_count),
      availableCount: Number(st.available_count),
      maintenanceCount: Number(st.maintenance_count),
      orderCount: Number(st.order_count),
      revenue: parseFloat(st.revenue) || 0,
      createdAt: st.created_at,
      updatedAt: st.updated_at,
    })),
  };
}

/**
 * Returns the full fleet of all locker stations across all operators (bound & unbound).
 */
export async function listAllStationsFleet() {
  await ensureAdminTables();
  await syncOfflineStations();

  const sql = `
    WITH comp_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COUNT(*) FILTER (WHERE status = 'occupied')::INT AS occupied_count,
        COUNT(*) FILTER (WHERE status = 'available')::INT AS available_count,
        COUNT(*) FILTER (WHERE status = 'maintenance')::INT AS maintenance_count
      FROM locker_compartments
      GROUP BY UPPER(station_id)
    ),
    order_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COUNT(*)::INT AS order_count
      FROM orders
      GROUP BY UPPER(station_id)
    ),
    payment_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COALESCE(SUM(amount), 0) AS revenue
      FROM payments
      WHERE status = 'paid'
      GROUP BY UPPER(station_id)
    )
    SELECT
      s.id,
      s.name,
      s.address,
      s.total_compartments,
      s.status,
      s.binding_status,
      s.operator_id,
      o.name AS operator_name,
      o.email AS operator_email,
      o.status AS operator_status,
      s.created_at,
      s.updated_at,
      COALESCE(cs.occupied_count, 0)::INT AS occupied_count,
      COALESCE(cs.available_count, 0)::INT AS available_count,
      COALESCE(cs.maintenance_count, 0)::INT AS maintenance_count,
      COALESCE(os.order_count, 0)::INT AS order_count,
      COALESCE(ps.revenue, 0) AS revenue
    FROM locker_stations s
    LEFT JOIN operators o ON o.id = s.operator_id
    LEFT JOIN comp_stats cs ON cs.station_key = UPPER(s.id)
    LEFT JOIN order_stats os ON os.station_key = UPPER(s.id)
    LEFT JOIN payment_stats ps ON ps.station_key = UPPER(s.id)
    ORDER BY s.updated_at DESC, s.id ASC;
  `;

  const result = await query(sql);

  return result.rows.map((st) => ({
    id: st.id,
    name: st.name,
    address: st.address,
    totalCompartments: Number(st.total_compartments) || 0,
    status: st.status,
    bindingStatus: st.binding_status,
    operatorId: st.operator_id ? Number(st.operator_id) : null,
    operatorName: st.operator_name || null,
    operatorEmail: st.operator_email || null,
    operatorStatus: st.operator_status || null,
    occupiedCount: Number(st.occupied_count),
    availableCount: Number(st.available_count),
    maintenanceCount: Number(st.maintenance_count),
    orderCount: Number(st.order_count),
    revenue: parseFloat(st.revenue) || 0,
    createdAt: st.created_at,
    updatedAt: st.updated_at,
  }));
}

/**
 * Lists paginated Super Admin audit logs joined with super_admins name and email.
 */
export async function listAdminAuditLogs({ action = '', page = 1, limit = 25 } = {}) {
  await ensureAdminTables();

  let safePage = Number(page);
  if (!Number.isInteger(safePage) || safePage < 1) {
    safePage = 1;
  }

  let safeLimit = Number(limit);
  if (!Number.isInteger(safeLimit) || safeLimit <= 0) {
    safeLimit = 25;
  }
  if (safeLimit > 200) {
    safeLimit = 200;
  }
  const offset = (safePage - 1) * safeLimit;

  const params = [];
  const conditions = ["al.action <> 'AUTO_SUSPEND_EXPIRED_OPERATOR'"];
  const cleanAction = String(action || '').trim().toUpperCase();
  if (cleanAction !== '') {
    params.push(cleanAction);
    conditions.push(`al.action = $${params.length}`);
  }
  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const countRes = await query(
    `SELECT COUNT(*) AS total
     FROM admin_audit_logs al
     ${whereClause};`,
    params
  );
  const total = Number(countRes.rows[0]?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));

  params.push(safeLimit);
  const limitIdx = params.length;
  params.push(offset);
  const offsetIdx = params.length;

  const sql = `
    SELECT
      al.id,
      al.super_admin_id,
      sa.name AS admin_name,
      sa.email AS admin_email,
      al.action,
      al.target_type,
      al.target_id,
      al.details,
      al.ip_address,
      al.created_at
    FROM admin_audit_logs al
    LEFT JOIN super_admins sa ON sa.id = al.super_admin_id
    ${whereClause}
    ORDER BY al.created_at DESC, al.id DESC
    LIMIT $${limitIdx}
    OFFSET $${offsetIdx};
  `;

  const result = await query(sql, params);
  const logs = result.rows.map((row) => ({
    id: Number(row.id),
    superAdminId: row.super_admin_id ? Number(row.super_admin_id) : null,
    adminName: row.admin_name || null,
    adminEmail: row.admin_email || null,
    action: row.action,
    targetType: row.target_type || null,
    targetId: row.target_id || null,
    details: row.details || {},
    ipAddress: row.ip_address || null,
    createdAt: row.created_at,
  }));

  return {
    logs,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
    },
  };
}

const MASTER_PIN_SETTING_KEY = 'kiosk_master_pin';
const WEAK_MASTER_PINS = new Set([
  '000000',
  '111111',
  '222222',
  '333333',
  '444444',
  '555555',
  '666666',
  '777777',
  '888888',
  '999999',
  '123456',
  '654321',
]);

/**
 * Returns whether a custom Kiosk Master Setup PIN is set in platform_settings
 * along with its last update metadata (never returns the PIN or hash).
 */
export async function getKioskMasterPinStatus() {
  await ensureAdminTables();

  const res = await query(
    `SELECT
       ps.key,
       ps.updated_at,
       sa.name AS updated_by_name,
       sa.email AS updated_by_email
     FROM platform_settings ps
     LEFT JOIN super_admins sa ON sa.id = ps.updated_by_admin_id
     WHERE ps.key = $1
     LIMIT 1`,
    [MASTER_PIN_SETTING_KEY]
  );

  if (res.rows.length === 0) {
    return {
      isCustomPinSet: false,
      updatedAt: null,
      updatedByName: null,
      updatedByEmail: null,
    };
  }

  const row = res.rows[0];
  return {
    isCustomPinSet: true,
    updatedAt: row.updated_at,
    updatedByName: row.updated_by_name || null,
    updatedByEmail: row.updated_by_email || null,
  };
}

/**
 * Validates current Super Admin password + non-trivial 6-digit PIN, then updates
 * the hashed Kiosk Master Setup PIN in platform_settings.
 */
export async function updateKioskMasterPin({ pin, currentPassword, adminId, ipAddress }) {
  await ensureAdminTables();

  const cleanPin = String(pin || '').trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    const err = new Error('Kiosk Master Setup PIN must be exactly 6 numeric digits.');
    err.statusCode = 400;
    throw err;
  }

  if (WEAK_MASTER_PINS.has(cleanPin)) {
    const err = new Error(
      'This PIN is too easy to guess (e.g., 000000, 123456, 999999). Please choose a stronger 6-digit PIN.'
    );
    err.statusCode = 400;
    throw err;
  }

  if (!currentPassword || typeof currentPassword !== 'string') {
    const err = new Error('Current Super Admin password is required to update the Kiosk Master Setup PIN.');
    err.statusCode = 400;
    throw err;
  }

  const numAdminId = Number(adminId);
  if (!Number.isInteger(numAdminId) || numAdminId <= 0) {
    const err = new Error('Authenticated Super Admin identity is required.');
    err.statusCode = 401;
    throw err;
  }

  const adminRes = await query(
    'SELECT id, password_hash FROM super_admins WHERE id = $1 LIMIT 1',
    [numAdminId]
  );
  if (!adminRes.rows || adminRes.rows.length === 0 || !verifyPassword(currentPassword, adminRes.rows[0].password_hash)) {
    const err = new Error('Invalid current Super Admin password.');
    err.statusCode = 403;
    throw err;
  }

  const hashedPin = hashPassword(cleanPin);

  await query(
    `INSERT INTO platform_settings (key, value, updated_by_admin_id, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_by_admin_id = EXCLUDED.updated_by_admin_id,
       updated_at = CURRENT_TIMESTAMP`,
    [MASTER_PIN_SETTING_KEY, hashedPin, adminId ? Number(adminId) : null]
  );

  await recordAdminAuditLog({
    superAdminId: adminId,
    action: 'UPDATE_MASTER_PIN',
    targetType: 'platform_setting',
    targetId: MASTER_PIN_SETTING_KEY,
    details: { updated: true },
    ipAddress: ipAddress,
  });

  return getKioskMasterPinStatus();
}

/**
 * Verifies a 6-digit Kiosk Master Setup PIN against platform_settings (hashed).
 * Rejects verification clearly if no Master PIN has been configured in platform_settings yet.
 */
export async function verifyKioskMasterPin(pin) {
  await ensureAdminTables();

  const cleanPin = String(pin || '').trim();
  if (!cleanPin) {
    return false;
  }

  const res = await query(
    'SELECT value FROM platform_settings WHERE key = $1 LIMIT 1',
    [MASTER_PIN_SETTING_KEY]
  );

  if (res.rows.length === 0 || !res.rows[0].value) {
    const err = new Error(
      'Kiosk Master Setup PIN is not configured. A Super Admin must set it in Audit & Settings before use.'
    );
    err.statusCode = 403;
    throw err;
  }

  return verifyPassword(cleanPin, res.rows[0].value);
}
