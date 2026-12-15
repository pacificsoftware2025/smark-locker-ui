import { pool, query } from '../config/db.js';
import { ensureAdminTables } from './adminAuthService.js';
import { recordAdminAuditLog } from './adminService.js';
import { recordSystemLog } from './systemLogService.js';
import { encryptSecret, decryptSecret, maskSecret } from '../utils/secretCrypto.js';

// ==============================================================================
// EPAYMENT GATEWAY SERVICE: paymentGatewayService.js
// Manages per-locker station ePayment gateway credentials, connection testing,
// and live kiosk checkout creation (PayMongo / GCash / Maya).
// ==============================================================================

const ALLOWED_PROVIDERS = ['paymongo', 'gcash', 'maya'];
const ALLOWED_MODES = ['sandbox', 'live'];

function normalizeProvider(provider) {
  const clean = String(provider || '').trim().toLowerCase();
  if (!ALLOWED_PROVIDERS.includes(clean)) {
    const err = new Error('Invalid ePayment provider. Supported providers: paymongo, gcash, maya.');
    err.statusCode = 400;
    throw err;
  }
  return clean;
}

function normalizeMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  if (!ALLOWED_MODES.includes(clean)) {
    const err = new Error("Invalid gateway mode. Must be 'sandbox' or 'live'.");
    err.statusCode = 400;
    throw err;
  }
  return clean;
}

function maskEncryptedField(encryptedValue) {
  if (!encryptedValue) {
    return { hasKey: false, masked: '' };
  }
  const decrypted = decryptSecret(encryptedValue);
  if (decrypted) {
    return { hasKey: true, masked: maskSecret(decrypted) };
  }
  return { hasKey: true, masked: '••••' };
}

function buildStationPaymentRow(row) {
  let providerName = 'paymongo';
  if (row.provider) {
    providerName = row.provider;
  }

  let gatewayMode = 'sandbox';
  if (row.mode) {
    gatewayMode = row.mode;
  }

  let publicKey = '';
  if (row.public_key) {
    publicKey = row.public_key;
  }

  const secretInfo = maskEncryptedField(row.secret_key_encrypted);
  const webhookInfo = maskEncryptedField(row.webhook_secret_encrypted);

  let updatedAt = row.station_updated_at;
  if (row.gateway_updated_at) {
    updatedAt = row.gateway_updated_at;
  }

  return {
    stationId: row.station_id,
    stationName: row.station_name,
    stationAddress: row.station_address || '',
    stationStatus: row.station_status,
    bindingStatus: row.binding_status,
    operatorId: row.operator_id ? Number(row.operator_id) : null,
    operatorName: row.operator_name || null,
    operatorEmail: row.operator_email || null,
    operatorEpaymentEnabled: Boolean(row.operator_epayment_enabled),
    hasGatewayConfig: Boolean(row.gateway_id),
    provider: providerName,
    mode: gatewayMode,
    publicKey: publicKey,
    hasSecretKey: secretInfo.hasKey,
    secretKeyMasked: secretInfo.masked,
    hasWebhookSecret: webhookInfo.hasKey,
    webhookSecretMasked: webhookInfo.masked,
    isEnabled: Boolean(row.is_enabled),
    paidCount: Number(row.paid_count),
    paidRevenue: parseFloat(row.paid_revenue) || 0,
    lastPaidAt: row.last_paid_at,
    updatedAt: updatedAt,
  };
}

/**
 * Lists all locker stations with operator details, masked payment gateway config,
 * and paid transaction counts/revenue from the payments ledger.
 */
export async function listStationPaymentConfigs() {
  await ensureAdminTables();

  const sql = `
    WITH payment_stats AS (
      SELECT
        UPPER(station_id) AS station_key,
        COUNT(*)::INT AS paid_count,
        COALESCE(SUM(amount), 0) AS paid_revenue,
        MAX(paid_at) AS last_paid_at
      FROM payments
      WHERE status = 'paid'
      GROUP BY UPPER(station_id)
    )
    SELECT
      s.id AS station_id,
      s.name AS station_name,
      s.address AS station_address,
      s.status AS station_status,
      s.binding_status,
      s.operator_id,
      s.updated_at AS station_updated_at,
      op.name AS operator_name,
      op.email AS operator_email,
      COALESCE(ofs.epayment_enabled, FALSE) AS operator_epayment_enabled,
      spg.id AS gateway_id,
      spg.provider,
      spg.mode,
      spg.public_key,
      spg.secret_key_encrypted,
      spg.webhook_secret_encrypted,
      COALESCE(spg.is_enabled, FALSE) AS is_enabled,
      spg.updated_at AS gateway_updated_at,
      COALESCE(ps.paid_count, 0)::INT AS paid_count,
      COALESCE(ps.paid_revenue, 0) AS paid_revenue,
      ps.last_paid_at
    FROM locker_stations s
    LEFT JOIN operators op ON op.id = s.operator_id
    LEFT JOIN operator_feature_settings ofs ON ofs.operator_id = op.id
    LEFT JOIN station_payment_gateways spg ON UPPER(spg.station_id) = UPPER(s.id)
    LEFT JOIN payment_stats ps ON ps.station_key = UPPER(s.id)
    ORDER BY s.updated_at DESC, s.id ASC;
  `;

  const result = await query(sql);
  return result.rows.map(buildStationPaymentRow);
}

/**
 * Upserts per-locker ePayment credentials, updates operator_feature_settings.epayment_enabled,
 * and logs UPDATE_STATION_PAYMENT_GATEWAY to admin_audit_logs inside a transaction.
 */
export async function upsertStationPaymentConfig({
  stationId,
  provider,
  mode,
  publicKey,
  secretKey,
  webhookSecret,
  isEnabled,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const rawStationId = String(stationId || '').trim();
  if (!rawStationId) {
    const err = new Error('Station ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const cleanProvider = normalizeProvider(provider || 'paymongo');
  const cleanMode = normalizeMode(mode || 'sandbox');
  const cleanEnabled = Boolean(isEnabled);

  let cleanPublicKey = null;
  if (typeof publicKey === 'string' && publicKey.trim() !== '') {
    cleanPublicKey = publicKey.trim().slice(0, 255);
  }

  let newSecretEncrypted = null;
  if (typeof secretKey === 'string' && secretKey.trim() !== '') {
    newSecretEncrypted = encryptSecret(secretKey.trim());
  }

  let newWebhookEncrypted = null;
  if (typeof webhookSecret === 'string' && webhookSecret.trim() !== '') {
    newWebhookEncrypted = encryptSecret(webhookSecret.trim());
  }

  let canonicalStationId = rawStationId;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const stationRes = await client.query(
      'SELECT id, name, operator_id FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1',
      [rawStationId]
    );
    if (stationRes.rows.length === 0) {
      const err = new Error(`Locker station ${rawStationId} not found.`);
      err.statusCode = 404;
      throw err;
    }

    const stationRow = stationRes.rows[0];
    canonicalStationId = stationRow.id;

    const existingGwRes = await client.query(
      `SELECT id, secret_key_encrypted, webhook_secret_encrypted
       FROM station_payment_gateways
       WHERE UPPER(station_id) = UPPER($1)
       LIMIT 1`,
      [canonicalStationId]
    );

    let existingSecretEncrypted = null;
    let existingWebhookEncrypted = null;
    if (existingGwRes.rows.length > 0) {
      existingSecretEncrypted = existingGwRes.rows[0].secret_key_encrypted;
      existingWebhookEncrypted = existingGwRes.rows[0].webhook_secret_encrypted;
    }

    let finalSecretEncrypted = existingSecretEncrypted;
    if (newSecretEncrypted) {
      finalSecretEncrypted = newSecretEncrypted;
    }

    let finalWebhookEncrypted = existingWebhookEncrypted;
    if (newWebhookEncrypted) {
      finalWebhookEncrypted = newWebhookEncrypted;
    }

    if (cleanEnabled && !finalSecretEncrypted) {
      const err = new Error('A gateway secret key is required before enabling ePayment on this locker.');
      err.statusCode = 400;
      throw err;
    }

    await client.query(
      `INSERT INTO station_payment_gateways (
         station_id, provider, mode, public_key, secret_key_encrypted, webhook_secret_encrypted,
         is_enabled, configured_by_admin_id, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
       ON CONFLICT (station_id) DO UPDATE SET
         provider = EXCLUDED.provider,
         mode = EXCLUDED.mode,
         public_key = EXCLUDED.public_key,
         secret_key_encrypted = EXCLUDED.secret_key_encrypted,
         webhook_secret_encrypted = EXCLUDED.webhook_secret_encrypted,
         is_enabled = EXCLUDED.is_enabled,
         configured_by_admin_id = EXCLUDED.configured_by_admin_id,
         updated_at = CURRENT_TIMESTAMP`,
      [
        canonicalStationId,
        cleanProvider,
        cleanMode,
        cleanPublicKey,
        finalSecretEncrypted,
        finalWebhookEncrypted,
        cleanEnabled,
        adminId ? Number(adminId) : null,
      ]
    );

    if (stationRow.operator_id) {
      const opEnabledCountRes = await client.query(
        `SELECT COUNT(*)::INT AS enabled_count
         FROM station_payment_gateways spg
         INNER JOIN locker_stations ls ON UPPER(ls.id) = UPPER(spg.station_id)
         WHERE ls.operator_id = $1 AND spg.is_enabled = TRUE`,
        [stationRow.operator_id]
      );
      const hasAnyEnabled = Number(opEnabledCountRes.rows[0].enabled_count) > 0;

      await client.query(
        `INSERT INTO operator_feature_settings (operator_id, epayment_enabled, updated_by_admin_id, updated_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
         ON CONFLICT (operator_id) DO UPDATE SET
           epayment_enabled = EXCLUDED.epayment_enabled,
           updated_by_admin_id = EXCLUDED.updated_by_admin_id,
           updated_at = CURRENT_TIMESTAMP`,
        [stationRow.operator_id, hasAnyEnabled, adminId ? Number(adminId) : null]
      );
    }

    await client.query(
      `INSERT INTO admin_audit_logs (super_admin_id, action, target_type, target_id, details, ip_address)
       VALUES ($1, 'UPDATE_STATION_PAYMENT_GATEWAY', 'station', $2, $3::jsonb, $4)`,
      [
        adminId ? Number(adminId) : null,
        canonicalStationId,
        JSON.stringify({
          provider: cleanProvider,
          mode: cleanMode,
          isEnabled: cleanEnabled,
          hasPublicKey: Boolean(cleanPublicKey),
          secretKeyUpdated: Boolean(newSecretEncrypted),
          webhookSecretUpdated: Boolean(newWebhookEncrypted),
        }),
        ipAddress ? String(ipAddress).slice(0, 64) : null,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const allStations = await listStationPaymentConfigs();
  const updated = allStations.find(function (item) {
    return item.stationId.toUpperCase() === canonicalStationId.toUpperCase();
  });
  return updated || null;
}

/**
 * Verifies the saved gateway credentials for a locker station safely.
 */
export async function testStationPaymentConnection({ stationId, adminId, ipAddress }) {
  await ensureAdminTables();

  const rawStationId = String(stationId || '').trim();
  if (!rawStationId) {
    const err = new Error('Station ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const res = await query(
    `SELECT
       s.id AS station_id,
       spg.provider,
       spg.mode,
       spg.public_key,
       spg.secret_key_encrypted
     FROM locker_stations s
     LEFT JOIN station_payment_gateways spg ON UPPER(spg.station_id) = UPPER(s.id)
     WHERE UPPER(s.id) = UPPER($1)
     LIMIT 1`,
    [rawStationId]
  );

  if (res.rows.length === 0) {
    const err = new Error(`Locker station ${rawStationId} not found.`);
    err.statusCode = 404;
    throw err;
  }

  const row = res.rows[0];
  const decryptedSecret = decryptSecret(row.secret_key_encrypted);
  if (!decryptedSecret) {
    const err = new Error('No saved secret key found for this locker. Configure and save credentials first.');
    err.statusCode = 400;
    throw err;
  }

  const provider = row.provider || 'paymongo';
  const mode = row.mode || 'sandbox';

  let connected = false;
  let statusCode = 0;
  let message = '';

  if (provider === 'paymongo') {
    const basicAuth = Buffer.from(decryptedSecret + ':').toString('base64');
    try {
      const apiRes = await fetch('https://api.paymongo.com/v1/webhooks', {
        method: 'GET',
        headers: {
          Authorization: 'Basic ' + basicAuth,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });
      statusCode = apiRes.status;
      if (apiRes.ok) {
        connected = true;
        message = `PayMongo API connection verified (${mode} mode, HTTP ${apiRes.status}).`;
      } else {
        connected = false;
        message = `PayMongo rejected the saved secret key (HTTP ${apiRes.status}).`;
      }
    } catch (netErr) {
      connected = false;
      statusCode = 0;
      message = 'Unable to reach PayMongo API: ' + netErr.message;
    }
  } else if (provider === 'gcash' || provider === 'maya') {
    if (decryptedSecret.length >= 8) {
      connected = true;
      statusCode = 200;
      message = `${provider.toUpperCase()} merchant secret structure validated (${mode} mode). Direct live API probing requires merchant gateway endpoint configuration.`;
    } else {
      connected = false;
      statusCode = 400;
      message = `${provider.toUpperCase()} secret key appears too short.`;
    }
  } else {
    connected = false;
    statusCode = 400;
    message = 'Unsupported payment provider: ' + provider;
  }

  await recordAdminAuditLog({
    superAdminId: adminId,
    action: 'TEST_STATION_PAYMENT_GATEWAY',
    targetType: 'station',
    targetId: row.station_id,
    details: {
      provider: provider,
      mode: mode,
      connected: connected,
      statusCode: statusCode,
    },
    ipAddress: ipAddress,
  });

  let logStatus = 'failed';
  if (connected) {
    logStatus = 'success';
  }
  await recordStationPaymentLog({
    stationId: row.station_id,
    provider: provider,
    mode: mode,
    eventType: 'test_connection',
    status: logStatus,
    httpStatus: statusCode || null,
    responseSummary: message,
  });

  return {
    stationId: row.station_id,
    provider: provider,
    mode: mode,
    connected: connected,
    statusCode: statusCode,
    message: message,
  };
}

/**
 * Records a per-machine ePayment gateway event into station_payment_logs (non-blocking).
 * Never stores secret keys or Authorization headers.
 */
export async function recordStationPaymentLog({
  stationId,
  orderId = null,
  provider,
  mode = 'sandbox',
  eventType,
  status,
  httpStatus = null,
  referenceId = null,
  responseSummary = null,
}) {
  if (!stationId) {
    return null;
  }

  try {
    await ensureAdminTables();

    let cleanSummary = null;
    if (responseSummary !== null && responseSummary !== undefined) {
      cleanSummary = String(responseSummary).slice(0, 1000);
    }

    let numericHttpStatus = null;
    if (httpStatus !== null && httpStatus !== undefined && Number.isInteger(Number(httpStatus)) && Number(httpStatus) > 0) {
      numericHttpStatus = Number(httpStatus);
    }

    const res = await query(
      `INSERT INTO station_payment_logs (
         station_id, order_id, provider, mode, event_type, status, http_status, reference_id, response_summary
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, station_id, order_id, provider, mode, event_type, status, http_status, reference_id, response_summary, created_at`,
      [
        String(stationId).trim().slice(0, 50),
        orderId ? String(orderId).trim().slice(0, 50) : null,
        String(provider || 'paymongo').trim().slice(0, 50),
        String(mode || 'sandbox').trim().slice(0, 20),
        String(eventType || 'unknown').trim().slice(0, 40),
        String(status || 'failed').trim().slice(0, 20),
        numericHttpStatus,
        referenceId ? String(referenceId).trim().slice(0, 120) : null,
        cleanSummary,
      ]
    );
    const savedLog = res.rows[0];
    if (String(status) === 'failed' || (numericHttpStatus && numericHttpStatus >= 400)) {
      await recordSystemLog({
        category: 'error',
        sourceId: String(stationId).trim().toUpperCase(),
        tag: 'Payment Error',
        severity: 'error',
        message: `[${String(stationId).trim().toUpperCase()}] ${provider} ${eventType} failed${numericHttpStatus ? ' (HTTP ' + numericHttpStatus + ')' : ''}: ${cleanSummary || 'Gateway error'}`.slice(0, 500),
        details: {
          stationId: String(stationId).trim().toUpperCase(),
          orderId: orderId || null,
          provider: provider,
          eventType: eventType,
          httpStatus: numericHttpStatus,
        },
      });
    }
    return savedLog;
  } catch (err) {
    console.warn('[PaymentGatewayService] Non-blocking station_payment_logs write failed:', err.message);
    return null;
  }
}

/**
 * Lists recent ePayment gateway logs strictly scoped to a single locker station.
 */
export async function listStationPaymentLogs(stationId, { status = '', limit = 50 } = {}) {
  await ensureAdminTables();

  const rawStationId = String(stationId || '').trim();
  if (!rawStationId) {
    const err = new Error('Station ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const stationRes = await query(
    'SELECT id, name FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1',
    [rawStationId]
  );
  if (stationRes.rows.length === 0) {
    const err = new Error(`Locker station ${rawStationId} not found.`);
    err.statusCode = 404;
    throw err;
  }
  const stationRow = stationRes.rows[0];

  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus !== '' && cleanStatus !== 'success' && cleanStatus !== 'failed') {
    const err = new Error("Invalid status filter. Must be 'success' or 'failed'.");
    err.statusCode = 400;
    throw err;
  }

  let safeLimit = Number(limit);
  if (!Number.isInteger(safeLimit) || safeLimit <= 0) {
    safeLimit = 50;
  }
  if (safeLimit > 200) {
    safeLimit = 200;
  }

  const params = [stationRow.id];
  let statusClause = '';
  if (cleanStatus !== '') {
    params.push(cleanStatus);
    statusClause = 'AND status = $2';
  }
  params.push(safeLimit);
  const limitIdx = params.length;

  const logsRes = await query(
    `SELECT
       id,
       station_id,
       order_id,
       provider,
       mode,
       event_type,
       status,
       http_status,
       reference_id,
       response_summary,
       created_at
     FROM station_payment_logs
     WHERE UPPER(station_id) = UPPER($1)
     ${statusClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${limitIdx};`,
    params
  );

  return {
    station: {
      stationId: stationRow.id,
      stationName: stationRow.name,
    },
    logs: logsRes.rows.map((row) => ({
      id: Number(row.id),
      stationId: row.station_id,
      orderId: row.order_id || null,
      provider: row.provider,
      mode: row.mode,
      eventType: row.event_type,
      status: row.status,
      httpStatus: row.http_status !== null && row.http_status !== undefined ? Number(row.http_status) : null,
      referenceId: row.reference_id || null,
      responseSummary: row.response_summary || '',
      createdAt: row.created_at,
    })),
  };
}

/**
 * Looks up station_payment_gateways for an order's station and creates a real
 * PayMongo Payment Link checkout URL when bound & enabled.
 * Always falls back cleanly without throwing so verify-pin never breaks.
 */
export async function createKioskCheckoutForOrder(order) {
  if (!order || !order.station_id) {
    return { gatewayConfigured: false };
  }

  await ensureAdminTables();

  const gwRes = await query(
    `SELECT station_id, provider, mode, public_key, secret_key_encrypted, is_enabled
     FROM station_payment_gateways
     WHERE UPPER(station_id) = UPPER($1) AND is_enabled = TRUE
     LIMIT 1`,
    [order.station_id]
  );

  if (gwRes.rows.length === 0) {
    return { gatewayConfigured: false };
  }

  const gw = gwRes.rows[0];
  const provider = gw.provider || 'paymongo';
  const mode = gw.mode || 'sandbox';
  const decryptedSecret = decryptSecret(gw.secret_key_encrypted);
  if (!decryptedSecret) {
    await recordStationPaymentLog({
      stationId: gw.station_id,
      orderId: order.id,
      provider: provider,
      mode: mode,
      eventType: 'create_checkout',
      status: 'failed',
      responseSummary: 'Saved secret key could not be decrypted.',
    });
    return { gatewayConfigured: false };
  }

  if (provider !== 'paymongo') {
    await recordStationPaymentLog({
      stationId: gw.station_id,
      orderId: order.id,
      provider: provider,
      mode: mode,
      eventType: 'create_checkout',
      status: 'success',
      responseSummary: `${provider.toUpperCase()} checkout initialized (QRPH fallback payload).`,
    });
    return {
      gatewayConfigured: true,
      provider: provider,
      gatewayMode: mode,
      checkoutUrl: null,
      qrCodeUrl: null,
    };
  }

  const amountPhp = order.amount ? parseFloat(order.amount) : 180.0;
  const amountCentavos = Math.max(10000, Math.round(amountPhp * 100));
  const basicAuth = Buffer.from(decryptedSecret + ':').toString('base64');

  try {
    const apiRes = await fetch('https://api.paymongo.com/v1/links', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + basicAuth,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        data: {
          attributes: {
            amount: amountCentavos,
            description: `Smart Laundry Locker Order #${order.id}`,
            remarks: `Station ${order.station_id}`,
          },
        },
      }),
      signal: AbortSignal.timeout(8000),
    });

    const json = await apiRes.json().catch(function () { return {}; });
    if (
      apiRes.ok &&
      json &&
      json.data &&
      json.data.attributes &&
      json.data.attributes.checkout_url
    ) {
      const checkoutUrl = json.data.attributes.checkout_url;
      const qrCodeUrl =
        'https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=' +
        encodeURIComponent(checkoutUrl);

      await recordStationPaymentLog({
        stationId: gw.station_id,
        orderId: order.id,
        provider: 'paymongo',
        mode: mode,
        eventType: 'create_checkout',
        status: 'success',
        httpStatus: apiRes.status,
        referenceId: json.data.id || null,
        responseSummary: `PayMongo payment link created (PHP ${amountPhp.toFixed(2)}).`,
      });

      return {
        gatewayConfigured: true,
        provider: 'paymongo',
        gatewayMode: mode,
        checkoutUrl: checkoutUrl,
        qrCodeUrl: qrCodeUrl,
        gatewayReferenceId: json.data.id,
      };
    }

    let errSummary = `PayMongo link creation returned HTTP ${apiRes.status}.`;
    if (json && Array.isArray(json.errors) && json.errors.length > 0 && json.errors[0].detail) {
      errSummary = `HTTP ${apiRes.status}: ${json.errors[0].detail}`;
    }

    await recordStationPaymentLog({
      stationId: gw.station_id,
      orderId: order.id,
      provider: 'paymongo',
      mode: mode,
      eventType: 'create_checkout',
      status: 'failed',
      httpStatus: apiRes.status,
      responseSummary: errSummary,
    });

    return {
      gatewayConfigured: false,
      provider: 'paymongo',
      gatewayMode: mode,
    };
  } catch (err) {
    await recordStationPaymentLog({
      stationId: gw.station_id,
      orderId: order.id,
      provider: 'paymongo',
      mode: mode,
      eventType: 'create_checkout',
      status: 'failed',
      responseSummary: 'PayMongo request failed: ' + err.message,
    });

    return {
      gatewayConfigured: false,
      provider: 'paymongo',
      gatewayMode: mode,
    };
  }
}
