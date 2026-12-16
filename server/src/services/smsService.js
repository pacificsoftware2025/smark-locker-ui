import { pool, query } from '../config/db.js';
import { ensureAdminTables } from './adminAuthService.js';
import { recordAdminAuditLog } from './adminService.js';
import { recordSystemLog } from './systemLogService.js';
import { encryptSecret, decryptSecret, maskSecret } from '../utils/secretCrypto.js';
import { syncExpiredOperators } from './authService.js';

// ==============================================================================
// SMS GATEWAY SERVICE: smsService.js
// Manages optional per-operator SMS gateway binding, test SMS, and delivery logs.
// ==============================================================================

const ALLOWED_PROVIDERS = ['semaphore', 'twilio', 'custom_webhook'];

function isValidRecipientPhone(rawPhone) {
  const normalized = String(rawPhone || '').replace(/[\s\-().]/g, '');
  if (!normalized) return false;
  // Accepts PH local (09XXXXXXXXX), PH country code (639XXXXXXXXX), or E.164 (+<country><number>)
  return /^(?:09\d{9}|639\d{9}|\+[1-9]\d{7,14})$/.test(normalized);
}

function normalizeProvider(provider) {
  const clean = String(provider || '').trim().toLowerCase();
  if (!ALLOWED_PROVIDERS.includes(clean)) {
    const err = new Error('Invalid SMS provider. Supported providers: semaphore, twilio, custom_webhook.');
    err.statusCode = 400;
    throw err;
  }
  return clean;
}

function buildMaskedConfigRow(row) {
  let providerName = 'semaphore';
  if (row.provider) {
    providerName = row.provider;
  }

  let senderName = '';
  if (row.sender_name) {
    senderName = row.sender_name;
  }

  let hasApiKey = false;
  let apiKeyMasked = '';
  if (row.api_key_encrypted) {
    hasApiKey = true;
    const decrypted = decryptSecret(row.api_key_encrypted);
    if (decrypted) {
      apiKeyMasked = maskSecret(decrypted);
    } else {
      apiKeyMasked = '••••';
    }
  }

  let updatedAt = null;
  if (row.gateway_updated_at) {
    updatedAt = row.gateway_updated_at;
  } else if (row.feature_updated_at) {
    updatedAt = row.feature_updated_at;
  }

  return {
    operatorId: Number(row.operator_id),
    operatorName: row.operator_name,
    operatorEmail: row.operator_email,
    operatorStatus: row.operator_status,
    smsEnabled: Boolean(row.sms_enabled),
    provider: providerName,
    senderName: senderName,
    gatewayEnabled: Boolean(row.gateway_enabled),
    hasApiKey: hasApiKey,
    apiKeyMasked: apiKeyMasked,
    sentCount: Number(row.sent_count),
    failedCount: Number(row.failed_count),
    lastSentAt: row.last_sent_at,
    updatedAt: updatedAt,
  };
}

/**
 * Lists all operators with their sms_enabled flag, masked SMS gateway config,
 * and sent/failed counts aggregated from sms_logs.
 */
export async function listOperatorSmsConfigs() {
  await ensureAdminTables();

  const sql = `
    WITH sms_stats AS (
      SELECT
        operator_id,
        COUNT(*) FILTER (WHERE status = 'sent')::INT AS sent_count,
        COUNT(*) FILTER (WHERE status = 'failed')::INT AS failed_count,
        MAX(sent_at) AS last_sent_at
      FROM sms_logs
      WHERE operator_id IS NOT NULL
      GROUP BY operator_id
    )
    SELECT
      op.id AS operator_id,
      op.name AS operator_name,
      op.email AS operator_email,
      op.status AS operator_status,
      COALESCE(ofs.sms_enabled, FALSE) AS sms_enabled,
      ofs.updated_at AS feature_updated_at,
      gw.provider,
      gw.sender_name,
      gw.api_key_encrypted,
      COALESCE(gw.is_enabled, FALSE) AS gateway_enabled,
      gw.updated_at AS gateway_updated_at,
      COALESCE(ss.sent_count, 0)::INT AS sent_count,
      COALESCE(ss.failed_count, 0)::INT AS failed_count,
      ss.last_sent_at
    FROM operators op
    LEFT JOIN operator_feature_settings ofs ON ofs.operator_id = op.id
    LEFT JOIN operator_sms_gateways gw ON gw.operator_id = op.id
    LEFT JOIN sms_stats ss ON ss.operator_id = op.id
    ORDER BY op.id ASC;
  `;

  const result = await query(sql);
  return result.rows.map(buildMaskedConfigRow);
}

/**
 * Updates operator_feature_settings.sms_enabled and upserts operator_sms_gateways.
 * Preserves existing api_key_encrypted when apiKey is omitted or blank.
 */
export async function upsertOperatorSmsConfig({
  operatorId,
  smsEnabled,
  provider,
  senderName,
  apiKey,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const numericOpId = Number(operatorId);
  if (!Number.isInteger(numericOpId) || numericOpId <= 0) {
    const err = new Error('Valid numeric operator ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const cleanProvider = normalizeProvider(provider || 'semaphore');
  const cleanEnabled = Boolean(smsEnabled);
  let cleanSender = null;
  if (typeof senderName === 'string' && senderName.trim() !== '') {
    cleanSender = senderName.trim().slice(0, 50);
  }

  let newEncryptedKey = null;
  if (typeof apiKey === 'string' && apiKey.trim() !== '') {
    newEncryptedKey = encryptSecret(apiKey.trim());
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const opRes = await client.query(
      'SELECT id, name, email FROM operators WHERE id = $1 LIMIT 1',
      [numericOpId]
    );
    if (opRes.rows.length === 0) {
      const err = new Error(`Operator #${numericOpId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    const operatorRow = opRes.rows[0];

    const existingGwRes = await client.query(
      'SELECT id, api_key_encrypted FROM operator_sms_gateways WHERE operator_id = $1 LIMIT 1',
      [numericOpId]
    );
    let existingEncryptedKey = null;
    if (existingGwRes.rows.length > 0) {
      existingEncryptedKey = existingGwRes.rows[0].api_key_encrypted;
    }

    let finalEncryptedKey = existingEncryptedKey;
    if (newEncryptedKey) {
      finalEncryptedKey = newEncryptedKey;
    }

    if (cleanEnabled && !finalEncryptedKey) {
      const err = new Error('An SMS API key is required before enabling SMS for this operator.');
      err.statusCode = 400;
      throw err;
    }

    await client.query(
      `INSERT INTO operator_feature_settings (operator_id, sms_enabled, updated_by_admin_id, updated_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
       ON CONFLICT (operator_id) DO UPDATE SET
         sms_enabled = EXCLUDED.sms_enabled,
         updated_by_admin_id = EXCLUDED.updated_by_admin_id,
         updated_at = CURRENT_TIMESTAMP`,
      [numericOpId, cleanEnabled, adminId ? Number(adminId) : null]
    );

    await client.query(
      `INSERT INTO operator_sms_gateways (
         operator_id, provider, sender_name, api_key_encrypted, is_enabled, configured_by_admin_id, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
       ON CONFLICT (operator_id) DO UPDATE SET
         provider = EXCLUDED.provider,
         sender_name = EXCLUDED.sender_name,
         api_key_encrypted = EXCLUDED.api_key_encrypted,
         is_enabled = EXCLUDED.is_enabled,
         configured_by_admin_id = EXCLUDED.configured_by_admin_id,
         updated_at = CURRENT_TIMESTAMP`,
      [
        numericOpId,
        cleanProvider,
        cleanSender,
        finalEncryptedKey,
        cleanEnabled,
        adminId ? Number(adminId) : null,
      ]
    );

    await client.query(
      `INSERT INTO admin_audit_logs (super_admin_id, action, target_type, target_id, details, ip_address)
       VALUES ($1, 'UPDATE_OPERATOR_SMS', 'operator', $2, $3::jsonb, $4)`,
      [
        adminId ? Number(adminId) : null,
        String(numericOpId),
        JSON.stringify({
          operatorEmail: operatorRow.email,
          smsEnabled: cleanEnabled,
          provider: cleanProvider,
          senderName: cleanSender,
          apiKeyUpdated: Boolean(newEncryptedKey),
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

  const allConfigs = await listOperatorSmsConfigs();
  const updatedConfig = allConfigs.find(function (item) {
    return item.operatorId === numericOpId;
  });
  return updatedConfig || null;
}

/**
 * Dispatches an SMS message via the configured provider REST API.
 */
async function dispatchProviderSms({
  provider,
  apiKey,
  senderName,
  recipientPhone,
  messageBody,
}) {
  const cleanPhone = String(recipientPhone || '').trim();
  const cleanMessage = String(messageBody || '').trim();

  if (provider === 'semaphore') {
    const formParams = new URLSearchParams();
    formParams.append('apikey', apiKey);
    formParams.append('number', cleanPhone);
    formParams.append('message', cleanMessage);
    if (senderName && senderName.trim() !== '') {
      formParams.append('sendername', senderName.trim());
    }

    const res = await fetch('https://api.semaphore.co/api/v4/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formParams.toString(),
      signal: AbortSignal.timeout(10000),
    });

    const responseText = await res.text();
    return {
      ok: res.ok,
      statusCode: res.status,
      responseText: responseText.slice(0, 1000),
    };
  }

  if (provider === 'twilio') {
    const colonIdx = apiKey.indexOf(':');
    if (colonIdx <= 0 || colonIdx === apiKey.length - 1) {
      return {
        ok: false,
        statusCode: 400,
        responseText: 'Twilio API key must be formatted as AccountSID:AuthToken.',
      };
    }

    const accountSid = apiKey.slice(0, colonIdx).trim();
    const authToken = apiKey.slice(colonIdx + 1).trim();
    const basicAuth = Buffer.from(accountSid + ':' + authToken).toString('base64');

    const formParams = new URLSearchParams();
    formParams.append('To', cleanPhone);
    formParams.append('From', senderName ? senderName.trim() : '');
    formParams.append('Body', cleanMessage);

    const res = await fetch(
      'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(accountSid) + '/Messages.json',
      {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + basicAuth,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formParams.toString(),
        signal: AbortSignal.timeout(10000),
      }
    );

    const responseText = await res.text();
    return {
      ok: res.ok,
      statusCode: res.status,
      responseText: responseText.slice(0, 1000),
    };
  }

  if (provider === 'custom_webhook') {
    const webhookUrl = process.env.CUSTOM_SMS_WEBHOOK_URL || '';
    if (!webhookUrl.trim()) {
      return {
        ok: false,
        statusCode: 400,
        responseText: 'CUSTOM_SMS_WEBHOOK_URL is not configured on the server.',
      };
    }

    const res = await fetch(webhookUrl.trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify({
        to: cleanPhone,
        sender: senderName || null,
        message: cleanMessage,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const responseText = await res.text();
    return {
      ok: res.ok,
      statusCode: res.status,
      responseText: responseText.slice(0, 1000),
    };
  }

  return {
    ok: false,
    statusCode: 400,
    responseText: 'Unsupported SMS provider: ' + provider,
  };
}

function redactPickupPins(text) {
  return String(text || '').replace(/(Pickup PIN:\s*)\d{4,8}/gi, '$1••••••');
}

async function insertSmsLog({
  operatorId,
  orderId,
  recipientPhone,
  provider,
  senderName,
  messageBody,
  status,
  providerResponse,
}) {
  const safeMessageBody = redactPickupPins(messageBody);
  const res = await query(
    `INSERT INTO sms_logs (
       operator_id, order_id, recipient_phone, provider, sender_name, message_body, status, provider_response
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, operator_id, order_id, recipient_phone, provider, sender_name, message_body, status, provider_response, sent_at`,
    [
      operatorId ? Number(operatorId) : null,
      orderId ? String(orderId) : null,
      String(recipientPhone).slice(0, 30),
      String(provider).slice(0, 50),
      senderName ? String(senderName).slice(0, 50) : null,
      safeMessageBody,
      String(status),
      providerResponse ? String(providerResponse).slice(0, 1000) : null,
    ]
  );
  if (String(status) === 'failed') {
    const rawPhone = String(recipientPhone || '').trim();
    let maskedPhone = rawPhone;
    if (rawPhone.length > 7) {
      maskedPhone = rawPhone.slice(0, rawPhone.length - 7) + '***' + rawPhone.slice(-4);
    }
    await recordSystemLog({
      category: 'error',
      sourceId: orderId ? String(orderId) : 'Op #' + (operatorId || 'N/A'),
      tag: 'SMS Failed',
      severity: 'error',
      message: `SMS dispatch via ${provider} to ${maskedPhone} failed: ${providerResponse || 'Unknown gateway error'}`.slice(0, 500),
      details: {
        operatorId: operatorId ? Number(operatorId) : null,
        orderId: orderId || null,
        provider: provider,
      },
    });
  }
  return res.rows[0];
}

/**
 * Returns true strictly when BOTH operator_feature_settings.sms_enabled AND
 * operator_sms_gateways.is_enabled are TRUE for the given operator.
 */
export async function isOperatorSmsGatewayActive(operatorId) {
  await ensureAdminTables();

  const numericOpId = Number(operatorId);
  if (!Number.isInteger(numericOpId) || numericOpId <= 0) {
    return false;
  }

  const res = await query(
    `SELECT
       COALESCE(ofs.sms_enabled, FALSE) AS sms_enabled,
       COALESCE(gw.is_enabled, FALSE) AS gateway_enabled
     FROM operator_feature_settings ofs
     LEFT JOIN operator_sms_gateways gw ON gw.operator_id = ofs.operator_id
     WHERE ofs.operator_id = $1
     LIMIT 1;`,
    [numericOpId]
  );

  if (!res.rows || res.rows.length === 0) {
    return false;
  }
  const row = res.rows[0];
  return Boolean(row.sms_enabled && row.gateway_enabled);
}

/**
 * Sends an SMS notification for an operator if SMS is enabled in both
 * operator_feature_settings and operator_sms_gateways.
 * Silently skips if SMS is disabled.
 */
export async function sendSmsForOperator({
  operatorId,
  orderId = null,
  recipientPhone,
  messageBody,
}) {
  await ensureAdminTables();

  const numericOpId = Number(operatorId);
  const cleanPhone = String(recipientPhone || '').trim();
  if (!Number.isInteger(numericOpId) || numericOpId <= 0 || cleanPhone === '') {
    return { skipped: true, reason: 'Missing operatorId or recipientPhone' };
  }

  const configRes = await query(
    `SELECT
       op.status AS operator_status,
       op.valid_until AS operator_valid_until,
       COALESCE(ofs.sms_enabled, FALSE) AS sms_enabled,
       gw.provider,
       gw.sender_name,
       gw.api_key_encrypted,
       COALESCE(gw.is_enabled, FALSE) AS gateway_enabled
     FROM operators op
     LEFT JOIN operator_feature_settings ofs ON ofs.operator_id = op.id
     LEFT JOIN operator_sms_gateways gw ON gw.operator_id = op.id
     WHERE op.id = $1
     LIMIT 1`,
    [numericOpId]
  );

  if (configRes.rows.length === 0) {
    return { skipped: true, reason: 'Operator not found' };
  }

  const cfg = configRes.rows[0];
  if (
    cfg.operator_status === 'active' &&
    cfg.operator_valid_until &&
    new Date(cfg.operator_valid_until).getTime() <= Date.now()
  ) {
    await syncExpiredOperators(numericOpId);
    return { skipped: true, reason: 'Operator subscription expired' };
  }
  if (cfg.operator_status !== 'active') {
    return { skipped: true, reason: `Operator account is ${cfg.operator_status}` };
  }
  if (!cfg.sms_enabled || !cfg.gateway_enabled) {
    return { skipped: true, reason: 'SMS disabled for operator' };
  }

  const provider = cfg.provider || 'semaphore';
  const decryptedKey = decryptSecret(cfg.api_key_encrypted);

  if (!decryptedKey) {
    const failedLog = await insertSmsLog({
      operatorId: numericOpId,
      orderId: orderId,
      recipientPhone: cleanPhone,
      provider: provider,
      senderName: cfg.sender_name,
      messageBody: messageBody,
      status: 'failed',
      providerResponse: 'SMS API key is missing or failed to decrypt.',
    });
    return {
      sent: false,
      status: 'failed',
      providerResponse: failedLog.provider_response,
      log: failedLog,
    };
  }

  let dispatchResult;
  try {
    dispatchResult = await dispatchProviderSms({
      provider: provider,
      apiKey: decryptedKey,
      senderName: cfg.sender_name,
      recipientPhone: cleanPhone,
      messageBody: messageBody,
    });
  } catch (networkErr) {
    dispatchResult = {
      ok: false,
      statusCode: 0,
      responseText: 'SMS transport error: ' + networkErr.message,
    };
  }

  let logStatus = 'failed';
  if (dispatchResult.ok) {
    logStatus = 'sent';
  }

  const savedLog = await insertSmsLog({
    operatorId: numericOpId,
    orderId: orderId,
    recipientPhone: cleanPhone,
    provider: provider,
    senderName: cfg.sender_name,
    messageBody: messageBody,
    status: logStatus,
    providerResponse: dispatchResult.responseText,
  });

  return {
    sent: logStatus === 'sent',
    status: logStatus,
    provider: provider,
    recipientPhone: cleanPhone,
    providerResponse: dispatchResult.responseText,
    log: savedLog,
  };
}

/**
 * Sends a test SMS using the operator's saved SMS gateway credentials,
 * records the delivery in sms_logs, and writes SEND_TEST_SMS to admin_audit_logs.
 */
export async function sendTestSms({
  operatorId,
  recipientPhone,
  adminId,
  ipAddress,
}) {
  await ensureAdminTables();

  const numericOpId = Number(operatorId);
  if (!Number.isInteger(numericOpId) || numericOpId <= 0) {
    const err = new Error('Valid numeric operator ID is required.');
    err.statusCode = 400;
    throw err;
  }

  const cleanPhone = String(recipientPhone || '').trim();
  if (!isValidRecipientPhone(cleanPhone)) {
    const err = new Error('Please enter a valid PH or E.164 recipient mobile number (e.g. 09171234567 or +639171234567).');
    err.statusCode = 400;
    throw err;
  }

  const opGwRes = await query(
    `SELECT
       op.id,
       op.name AS operator_name,
       op.status AS operator_status,
       op.valid_until AS operator_valid_until,
       gw.provider,
       gw.sender_name,
       gw.api_key_encrypted
     FROM operators op
     LEFT JOIN operator_sms_gateways gw ON gw.operator_id = op.id
     WHERE op.id = $1
     LIMIT 1`,
    [numericOpId]
  );

  if (opGwRes.rows.length === 0) {
    const err = new Error(`Operator #${numericOpId} not found.`);
    err.statusCode = 404;
    throw err;
  }

  const row = opGwRes.rows[0];
  if (
    row.operator_status === 'active' &&
    row.operator_valid_until &&
    new Date(row.operator_valid_until).getTime() <= Date.now()
  ) {
    await syncExpiredOperators(numericOpId);
    const err = new Error('Operator subscription has expired. Billable SMS dispatch is blocked.');
    err.statusCode = 403;
    throw err;
  }
  if (row.operator_status !== 'active') {
    const err = new Error(`Operator account is ${row.operator_status}. Billable SMS dispatch is blocked.`);
    err.statusCode = 403;
    throw err;
  }
  const decryptedKey = decryptSecret(row.api_key_encrypted);
  if (!decryptedKey) {
    const err = new Error('No saved SMS API key found for this operator. Configure and save the gateway first.');
    err.statusCode = 400;
    throw err;
  }

  const provider = row.provider || 'semaphore';
  const testMessage =
    `Test SMS from Grab 'n Go Smart Laundry Locker (Operator: ${row.operator_name}). Your SMS gateway is configured.`;

  let dispatchResult;
  try {
    dispatchResult = await dispatchProviderSms({
      provider: provider,
      apiKey: decryptedKey,
      senderName: row.sender_name,
      recipientPhone: cleanPhone,
      messageBody: testMessage,
    });
  } catch (networkErr) {
    dispatchResult = {
      ok: false,
      statusCode: 0,
      responseText: 'SMS transport error: ' + networkErr.message,
    };
  }

  let logStatus = 'failed';
  if (dispatchResult.ok) {
    logStatus = 'sent';
  }

  const savedLog = await insertSmsLog({
    operatorId: numericOpId,
    orderId: null,
    recipientPhone: cleanPhone,
    provider: provider,
    senderName: row.sender_name,
    messageBody: testMessage,
    status: logStatus,
    providerResponse: dispatchResult.responseText,
  });

  await recordAdminAuditLog({
    superAdminId: adminId,
    action: 'SEND_TEST_SMS',
    targetType: 'operator',
    targetId: String(numericOpId),
    details: {
      recipientPhone: cleanPhone,
      provider: provider,
      status: logStatus,
    },
    ipAddress: ipAddress,
  });

  return {
    sent: logStatus === 'sent',
    status: logStatus,
    provider: provider,
    recipientPhone: cleanPhone,
    providerResponse: dispatchResult.responseText,
    log: {
      id: Number(savedLog.id),
      operatorId: Number(savedLog.operator_id),
      orderId: savedLog.order_id,
      recipientPhone: savedLog.recipient_phone,
      provider: savedLog.provider,
      senderName: savedLog.sender_name,
      messageBody: savedLog.message_body,
      status: savedLog.status,
      providerResponse: savedLog.provider_response,
      sentAt: savedLog.sent_at,
    },
  };
}

/**
 * Lists recent SMS delivery logs joined with operator names.
 */
export async function listSmsLogs({ operatorId = null, limit = 50 } = {}) {
  await ensureAdminTables();

  let safeLimit = Number(limit);
  if (!Number.isInteger(safeLimit) || safeLimit <= 0) {
    safeLimit = 50;
  }
  if (safeLimit > 200) {
    safeLimit = 200;
  }

  const params = [];
  let whereClause = '';

  if (operatorId !== null && operatorId !== undefined && String(operatorId).trim() !== '') {
    const numericOpId = Number(operatorId);
    if (!Number.isInteger(numericOpId) || numericOpId <= 0) {
      const err = new Error('Invalid operatorId filter.');
      err.statusCode = 400;
      throw err;
    }
    params.push(numericOpId);
    whereClause = 'WHERE sl.operator_id = $1';
  }

  params.push(safeLimit);
  const limitParamIdx = params.length;

  const sql = `
    SELECT
      sl.id,
      sl.operator_id,
      op.name AS operator_name,
      op.email AS operator_email,
      sl.order_id,
      sl.recipient_phone,
      sl.provider,
      sl.sender_name,
      sl.message_body,
      sl.status,
      sl.provider_response,
      sl.sent_at
    FROM sms_logs sl
    LEFT JOIN operators op ON op.id = sl.operator_id
    ${whereClause}
    ORDER BY sl.sent_at DESC, sl.id DESC
    LIMIT $${limitParamIdx};
  `;

  const res = await query(sql, params);
  return res.rows.map((row) => ({
    id: Number(row.id),
    operatorId: row.operator_id ? Number(row.operator_id) : null,
    operatorName: row.operator_name || null,
    operatorEmail: row.operator_email || null,
    orderId: row.order_id || null,
    recipientPhone: row.recipient_phone,
    provider: row.provider,
    senderName: row.sender_name || '',
    messageBody: row.message_body,
    status: row.status,
    providerResponse: row.provider_response || '',
    sentAt: row.sent_at,
  }));
}
