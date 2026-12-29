import crypto from 'crypto';
import { pool, query } from '../config/db.js';
import { ENV } from '../config/env.js';
import { ensureAdminTables } from './adminAuthService.js';
import { markCompartmentAvailable } from './lockerService.js';
import { recordSystemLog } from './systemLogService.js';
import { encryptSecret, decryptSecret, maskSecret } from '../utils/secretCrypto.js';
import {
  getV5PayBaseUrl,
  signV5PayParams,
  verifyV5PaySignature,
} from '../utils/v5paySign.js';

// ==============================================================================
// EPAYMENT GATEWAY SERVICE: paymentGatewayService.js
// Manages Operator-Level V5Pay merchant accounts (Level 1), live Direct QRPH
// payment initiation, webhook verification, status querying, and settlement.
// ==============================================================================

const ALLOWED_PROVIDERS = ['v5pay'];
const ALLOWED_MODES = ['sandbox', 'live'];
const ALLOWED_SIGN_TYPES = ['MD5', 'HMAC-SHA256'];
const PAYIN_QUERY_THROTTLE_MS = 12000;
const PAYIN_QUERY_CACHE_TTL_MS = 60 * 60 * 1000;
const PAYIN_QUERY_MAX_CACHE_SIZE = 1000;

// In-memory throttle map preventing 3s kiosk polling from spamming V5Pay query API
const lastPayinQueryByOrderNo = new Map();

function pruneLastPayinQueryCache(nowMs) {
  if (lastPayinQueryByOrderNo.size <= PAYIN_QUERY_MAX_CACHE_SIZE) {
    return;
  }
  for (const [key, timestampMs] of lastPayinQueryByOrderNo.entries()) {
    if (nowMs - timestampMs > PAYIN_QUERY_CACHE_TTL_MS) {
      lastPayinQueryByOrderNo.delete(key);
    }
  }
}

function makeHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizeProvider(provider = 'v5pay') {
  const clean = String(provider || '').trim().toLowerCase();
  if (!ALLOWED_PROVIDERS.includes(clean)) {
    throw makeHttpError("Invalid ePayment provider. Supported provider: 'v5pay'.", 400);
  }
  return clean;
}

function normalizeMode(mode = 'sandbox') {
  const clean = String(mode || '').trim().toLowerCase();
  if (!ALLOWED_MODES.includes(clean)) {
    throw makeHttpError("Invalid gateway mode. Must be 'sandbox' or 'live'.", 400);
  }
  return clean;
}

function normalizeSignType(signType = 'HMAC-SHA256') {
  const clean = String(signType || '').trim().toUpperCase();
  if (!ALLOWED_SIGN_TYPES.includes(clean)) {
    throw makeHttpError("Invalid signType. Must be 'MD5' or 'HMAC-SHA256'.", 400);
  }
  return clean;
}

function computeExpiresInSeconds(expiresAtValue) {
  if (!expiresAtValue) {
    return null;
  }
  const expiresMs = new Date(expiresAtValue).getTime();
  if (Number.isNaN(expiresMs)) {
    return null;
  }
  const diffSeconds = Math.floor((expiresMs - Date.now()) / 1000);
  if (diffSeconds < 0) {
    return 0;
  }
  return diffSeconds;
}

function requireTrimmedField(value, fieldLabel) {
  const clean = typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
  if (!clean) {
    throw makeHttpError(`${fieldLabel} is required.`, 400);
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

function formatOperatorPaymentAccount(row) {
  const secretInfo = maskEncryptedField(row.secret_key_encrypted);
  return {
    id: Number(row.id),
    operatorId: Number(row.operator_id),
    provider: row.provider || 'v5pay',
    mode: row.mode || 'sandbox',
    merchantName: row.merchant_name,
    merchantNo: row.merchant_no,
    appKey: row.app_key,
    signType: row.sign_type || 'HMAC-SHA256',
    isEnabled: Boolean(row.is_enabled),
    hasSecretKey: secretInfo.hasKey,
    secretKeyMasked: secretInfo.masked,
    linkedStationCount: Number(row.linked_station_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatV5PayErrorMessage(code, httpStatus, rawMsg) {
  const cleanCode = code !== null && code !== undefined ? String(code).trim() : '';
  const detail = rawMsg ? ` (${rawMsg})` : '';

  if (cleanCode === '1008') {
    return `V5Pay signature verification failed (code 1008): verify Secret Key and Sign Type match your V5Pay merchant portal${detail}.`;
  }
  if (cleanCode === '1010') {
    return `Server IP is not whitelisted in V5Pay merchant portal (code 1010): add your backend outbound IP in V5Pay settings${detail}.`;
  }
  if (cleanCode === '1011' || cleanCode === '1013') {
    return `Invalid Merchant No or App Key in V5Pay (code ${cleanCode})${detail}.`;
  }
  if (cleanCode === '1012' || cleanCode === '1014') {
    return `Payment product is not activated for this V5Pay merchant account (code ${cleanCode})${detail}.`;
  }
  if (cleanCode === '1038') {
    return `Direct API routing is not enabled on V5Pay for QRPH_GCASH (code 1038). Contact your V5Pay business manager${detail}.`;
  }
  if (cleanCode) {
    return `V5Pay returned error code ${cleanCode}${detail}.`;
  }
  if (httpStatus) {
    return `V5Pay request failed with HTTP ${httpStatus}${detail}.`;
  }
  return rawMsg || 'V5Pay request failed.';
}

// ==============================================================================
// LEVEL 1: OPERATOR V5PAY MERCHANT MANAGEMENT
// ==============================================================================

/**
 * Lists all V5Pay merchant accounts belonging to the authenticated operator,
 * including how many of the operator's locker stations are currently linked to each.
 */
export async function listOperatorPaymentAccounts(operatorId) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw makeHttpError('Valid operatorId is required.', 400);
  }

  const sql = `
    SELECT
      opa.*,
      COALESCE(ls_counts.linked_station_count, 0)::INT AS linked_station_count
    FROM operator_payment_accounts opa
    LEFT JOIN (
      SELECT
        payment_account_id,
        COUNT(*)::INT AS linked_station_count
      FROM locker_stations
      WHERE operator_id = $1 AND payment_account_id IS NOT NULL
      GROUP BY payment_account_id
    ) ls_counts ON ls_counts.payment_account_id = opa.id
    WHERE opa.operator_id = $1
    ORDER BY opa.created_at DESC, opa.id DESC;
  `;

  const result = await query(sql, [opId]);
  return result.rows.map(formatOperatorPaymentAccount);
}

/**
 * Creates and stores a new encrypted V5Pay merchant account for an operator.
 */
export async function createOperatorPaymentAccount({
  operatorId,
  provider = 'v5pay',
  mode = 'sandbox',
  merchantName,
  merchantNo,
  appKey,
  secretKey,
  signType = 'HMAC-SHA256',
  isEnabled = true,
}) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw makeHttpError('Valid operatorId is required.', 400);
  }

  const cleanProvider = normalizeProvider(provider);
  const cleanMode = normalizeMode(mode);
  const cleanSignType = normalizeSignType(signType);
  const cleanMerchantName = requireTrimmedField(merchantName, 'Merchant Name').slice(0, 150);
  const cleanMerchantNo = requireTrimmedField(merchantNo, 'Merchant No').slice(0, 100);
  const cleanAppKey = requireTrimmedField(appKey, 'App Key').slice(0, 255);
  const cleanSecretKey = requireTrimmedField(secretKey, 'Secret Key');
  const cleanEnabled = Boolean(isEnabled);

  const encryptedSecret = encryptSecret(cleanSecretKey);
  if (!encryptedSecret) {
    throw makeHttpError('Secret Key could not be encrypted.', 400);
  }

  const insertRes = await query(
    `INSERT INTO operator_payment_accounts (
       operator_id, provider, mode, merchant_name, merchant_no, app_key,
       secret_key_encrypted, sign_type, is_enabled
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *, 0::INT AS linked_station_count;`,
    [
      opId,
      cleanProvider,
      cleanMode,
      cleanMerchantName,
      cleanMerchantNo,
      cleanAppKey,
      encryptedSecret,
      cleanSignType,
      cleanEnabled,
    ]
  );

  const created = formatOperatorPaymentAccount(insertRes.rows[0]);
  await recordSystemLog({
    category: 'system',
    sourceId: `Op #${opId}`,
    tag: 'Merchant Account Created',
    severity: 'info',
    message: `Operator #${opId} created ${created.provider} merchant account "${created.merchantName}" (${created.mode}).`,
    details: { operatorId: opId, accountId: created.id, merchantNo: created.merchantNo, mode: created.mode },
  });
  return created;
}

/**
 * Updates an operator's V5Pay merchant account (supports partial updates).
 * Omitting or sending an empty secretKey preserves the existing encrypted key.
 */
export async function updateOperatorPaymentAccount({
  accountId,
  operatorId,
  mode,
  merchantName,
  merchantNo,
  appKey,
  secretKey,
  signType,
  isEnabled,
}) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  const accId = Number(accountId);
  if (!Number.isInteger(opId) || opId <= 0 || !Number.isInteger(accId) || accId <= 0) {
    throw makeHttpError('Valid merchant account ID is required.', 400);
  }

  const existingRes = await query(
    'SELECT * FROM operator_payment_accounts WHERE id = $1 AND operator_id = $2 LIMIT 1;',
    [accId, opId]
  );
  if (existingRes.rows.length === 0) {
    throw makeHttpError('V5Pay merchant account not found.', 404);
  }
  const existing = existingRes.rows[0];

  const nextMode = mode !== undefined ? normalizeMode(mode) : existing.mode;
  const nextSignType = signType !== undefined ? normalizeSignType(signType) : existing.sign_type;
  const nextMerchantName =
    merchantName !== undefined
      ? requireTrimmedField(merchantName, 'Merchant Name').slice(0, 150)
      : existing.merchant_name;
  const nextMerchantNo =
    merchantNo !== undefined
      ? requireTrimmedField(merchantNo, 'Merchant No').slice(0, 100)
      : existing.merchant_no;
  const nextAppKey =
    appKey !== undefined
      ? requireTrimmedField(appKey, 'App Key').slice(0, 255)
      : existing.app_key;
  const nextEnabled = isEnabled !== undefined ? Boolean(isEnabled) : Boolean(existing.is_enabled);

  let nextSecretEncrypted = existing.secret_key_encrypted;
  if (secretKey !== undefined && secretKey !== null && String(secretKey).trim() !== '') {
    nextSecretEncrypted = encryptSecret(String(secretKey).trim());
  }

  const updateRes = await query(
    `UPDATE operator_payment_accounts
     SET
       mode = $1,
       merchant_name = $2,
       merchant_no = $3,
       app_key = $4,
       secret_key_encrypted = $5,
       sign_type = $6,
       is_enabled = $7,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $8 AND operator_id = $9
     RETURNING *,
       (SELECT COUNT(*)::INT
        FROM locker_stations ls
        WHERE ls.operator_id = $9 AND ls.payment_account_id = $8) AS linked_station_count;`,
    [
      nextMode,
      nextMerchantName,
      nextMerchantNo,
      nextAppKey,
      nextSecretEncrypted,
      nextSignType,
      nextEnabled,
      accId,
      opId,
    ]
  );

  const updated = formatOperatorPaymentAccount(updateRes.rows[0]);
  await recordSystemLog({
    category: 'system',
    sourceId: `Op #${opId}`,
    tag: 'Merchant Account Updated',
    severity: 'info',
    message: `Operator #${opId} updated ${updated.provider} merchant account #${updated.id} (${updated.mode}, enabled=${updated.isEnabled}).`,
    details: { operatorId: opId, accountId: updated.id, merchantNo: updated.merchantNo, isEnabled: updated.isEnabled },
  });
  return updated;
}

/**
 * Deletes an operator's V5Pay merchant account inside a transaction after
 * detaching and disabling any linked locker stations owned by that operator.
 */
export async function deleteOperatorPaymentAccount({ accountId, operatorId }) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  const accId = Number(accountId);
  if (!Number.isInteger(opId) || opId <= 0 || !Number.isInteger(accId) || accId <= 0) {
    throw makeHttpError('Valid merchant account ID is required.', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT id FROM operator_payment_accounts WHERE id = $1 AND operator_id = $2 LIMIT 1;',
      [accId, opId]
    );
    if (existingRes.rows.length === 0) {
      throw makeHttpError('V5Pay merchant account not found.', 404);
    }

    const detachRes = await client.query(
      `UPDATE locker_stations
       SET payment_account_id = NULL,
           epayment_enabled = FALSE,
           updated_at = CURRENT_TIMESTAMP
       WHERE payment_account_id = $1 AND operator_id = $2;`,
      [accId, opId]
    );

    await client.query(
      'DELETE FROM operator_payment_accounts WHERE id = $1 AND operator_id = $2;',
      [accId, opId]
    );

    await client.query('COMMIT');

    await recordSystemLog({
      category: 'system',
      sourceId: `Op #${opId}`,
      tag: 'Merchant Account Deleted',
      severity: 'warning',
      message: `Operator #${opId} deleted V5Pay merchant account #${accId} (detached ${Number(detachRes.rowCount || 0)} stations).`,
      details: { operatorId: opId, accountId: accId, detachedStations: Number(detachRes.rowCount || 0) },
    });

    return {
      deleted: true,
      id: accId,
      detachedStations: Number(detachRes.rowCount || 0),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Live-tests a bound V5Pay merchant account against V5Pay's productTypes endpoint.
 * Never logs or returns secretKey or the generated signature.
 */
export async function testOperatorPaymentAccountConnection({ accountId, operatorId }) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  const accId = Number(accountId);
  if (!Number.isInteger(opId) || opId <= 0 || !Number.isInteger(accId) || accId <= 0) {
    throw makeHttpError('Valid merchant account ID is required.', 400);
  }

  const res = await query(
    'SELECT * FROM operator_payment_accounts WHERE id = $1 AND operator_id = $2 LIMIT 1;',
    [accId, opId]
  );
  if (res.rows.length === 0) {
    throw makeHttpError('V5Pay merchant account not found.', 404);
  }

  const account = res.rows[0];
  const secretKey = decryptSecret(account.secret_key_encrypted);
  if (!secretKey) {
    throw makeHttpError('No saved secret key found for this merchant account.', 400);
  }

  const mode = account.mode || 'sandbox';
  const signType = account.sign_type || 'HMAC-SHA256';
  const nonce = String(Date.now());
  const params = {
    merchantNo: String(account.merchant_no).trim(),
    appKey: String(account.app_key).trim(),
    sysCountryCode: 'PH',
    currency: 'PHP',
    nonce,
  };

  const sign = signV5PayParams(params, secretKey, signType);
  const queryParams = new URLSearchParams({ ...params, sign });
  const endpointUrl = `${getV5PayBaseUrl(mode)}/cgi/payment/v1/productTypes?${queryParams.toString()}`;

  try {
    const apiRes = await fetch(endpointUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });

    const json = await apiRes.json().catch(() => ({}));
    const respCode = json && json.code !== undefined && json.code !== null ? String(json.code) : null;

    if (apiRes.ok && respCode === '1000') {
      const sigValid = verifyV5PaySignature(json, secretKey, signType, ['payinList', 'payoutList']);
      if (!sigValid) {
        return {
          connected: false,
          code: '1000',
          httpStatus: apiRes.status,
          message: 'V5Pay response signature verification failed. Please verify your Secret Key and Sign Type.',
        };
      }

      const payinProducts = Array.isArray(json.payinList) ? json.payinList : [];
      const hasQrphGcash = payinProducts.some((item) => {
        if (typeof item === 'string') {
          return item.trim().toUpperCase() === 'QRPH_GCASH';
        }
        if (item && typeof item === 'object') {
          const codeOrType = item.productType || item.code || item.payProduct || '';
          return String(codeOrType).trim().toUpperCase() === 'QRPH_GCASH';
        }
        return false;
      });

      return {
        connected: true,
        code: '1000',
        message: json.msg || `V5Pay connection verified (${mode} mode).`,
        payinProducts,
        hasQrphGcash,
      };
    }

    return {
      connected: false,
      code: respCode,
      httpStatus: apiRes.status,
      message: formatV5PayErrorMessage(respCode, apiRes.status, json && (json.msg || json.message)),
    };
  } catch (netErr) {
    return {
      connected: false,
      code: null,
      httpStatus: 0,
      message: `Unable to reach V5Pay API: ${netErr.message}`,
    };
  }
}

// ==============================================================================
// V5PAY DIRECT QRPH ENGINE, WEBHOOKS & STATUS QUERY (PHASE 3)
// ==============================================================================

/**
 * Normalizes a Philippine mobile number into V5Pay's 11-digit 09XXXXXXXXX format.
 * Returns null if the number is missing or invalid.
 */
export function normalizePhMobileForV5Pay(rawPhone) {
  if (rawPhone === null || rawPhone === undefined) {
    return null;
  }

  let cleaned = String(rawPhone).trim().replace(/[\s\-()]/g, '');
  if (!cleaned) {
    return null;
  }

  if (cleaned.startsWith('+63')) {
    cleaned = '0' + cleaned.slice(3);
  } else if (cleaned.startsWith('63') && cleaned.length === 12) {
    cleaned = '0' + cleaned.slice(2);
  } else if (cleaned.length === 10 && cleaned.startsWith('9')) {
    cleaned = '0' + cleaned;
  }

  if (/^09\d{9}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Generates a unique alphanumeric merchant orderNo (1-45 chars) for V5Pay.
 */
export function generateV5PayOrderNo() {
  return `PAY${Date.now()}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

/**
 * Looks up a locker station's ePayment configuration and its active bound
 * operator V5Pay merchant account. Returns null account when missing or disabled.
 */
export async function getActiveStationV5PayAccount(stationId) {
  await ensureAdminTables();

  const rawStationId = String(stationId || '').trim();
  if (!rawStationId) {
    return { stationId: '', epaymentEnabled: false, account: null };
  }

  const res = await query(
    `SELECT
       s.id AS station_id,
       s.operator_id AS station_operator_id,
       s.epayment_enabled,
       opa.id AS account_id,
       opa.operator_id AS account_operator_id,
       opa.provider,
       opa.mode,
       opa.merchant_name,
       opa.merchant_no,
       opa.app_key,
       opa.secret_key_encrypted,
       opa.sign_type,
       opa.is_enabled AS account_enabled
     FROM locker_stations s
     LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
     WHERE UPPER(s.id) = UPPER($1)
     LIMIT 1;`,
    [rawStationId]
  );

  if (res.rows.length === 0) {
    return { stationId: rawStationId.toUpperCase(), epaymentEnabled: false, account: null };
  }

  const row = res.rows[0];
  const epaymentEnabled = Boolean(row.epayment_enabled);
  const ownsAccount =
    row.station_operator_id !== null &&
    row.account_operator_id !== null &&
    Number(row.station_operator_id) === Number(row.account_operator_id);

  const account =
    row.account_id && row.account_enabled === true && ownsAccount
      ? {
          id: Number(row.account_id),
          operatorId: Number(row.account_operator_id),
          provider: row.provider || 'v5pay',
          mode: row.mode || 'sandbox',
          merchantName: row.merchant_name,
          merchantNo: row.merchant_no,
          appKey: row.app_key,
          secretKeyEncrypted: row.secret_key_encrypted,
          signType: row.sign_type || 'HMAC-SHA256',
        }
      : null;

  return {
    stationId: row.station_id,
    epaymentEnabled,
    account,
  };
}

function parseV5PayExpiresAt(rawExpiresAt) {
  if (rawExpiresAt === null || rawExpiresAt === undefined || rawExpiresAt === '') {
    return null;
  }
  const num = Number(rawExpiresAt);
  if (Number.isFinite(num) && num > 0) {
    const ms = num < 1e12 ? num * 1000 : num;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d;
    }
  }
  const parsed = Date.parse(String(rawExpiresAt));
  if (!Number.isNaN(parsed)) {
    return new Date(parsed);
  }
  return null;
}

function parseReferenceInfo(rawReferenceInfo) {
  if (!rawReferenceInfo) {
    return {};
  }
  if (typeof rawReferenceInfo === 'object') {
    return rawReferenceInfo;
  }
  if (typeof rawReferenceInfo === 'string') {
    try {
      const parsed = JSON.parse(rawReferenceInfo);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Fast non-blocking checkout preview used right after Face Scan or Claim PIN verification.
 * Reads ONLY from PostgreSQL (never blocks verification waiting for V5Pay's external HTTP API):
 * - If an unexpired QRPH code already exists in `payment_attempts`, returns it immediately.
 * - Otherwise returns `epaymentEnabled: true, qrCode: null` so the Kiosk Payment Modal opens
 *   immediately with the customer's Name, Box #, and Total Price while loading the QR inside.
 */
export async function getPickupPaymentPreviewForOrder(order) {
  await ensureAdminTables();

  if (!order || !order.id) {
    return {
      epaymentEnabled: false,
      isPaid: false,
      qrCode: null,
      qrCodeUrl: null,
    };
  }

  if (Boolean(order.is_paid)) {
    return {
      alreadyPaid: true,
      isPaid: true,
      epaymentEnabled: true,
    };
  }

  const parsedAmount = Number(order.amount);
  const amountStr = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount.toFixed(2) : null;

  const [stationGateway, existingAttemptRes] = await Promise.all([
    getActiveStationV5PayAccount(order.station_id),
    amountStr
      ? query(
          `SELECT *
           FROM payment_attempts
           WHERE order_id = $1
             AND COALESCE(channel, 'kiosk') = 'kiosk'
             AND product_type = 'QRPH_GCASH'
             AND status IN ('waiting', 'processing')
             AND amount = $2
             AND (expires_at IS NULL OR expires_at > NOW() + INTERVAL '30 seconds')
           ORDER BY created_at DESC, id DESC
           LIMIT 1;`,
          [order.id, amountStr]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  if (!stationGateway.epaymentEnabled) {
    return {
      epaymentEnabled: false,
      isPaid: false,
      qrCode: null,
      qrCodeUrl: null,
    };
  }

  const existing = existingAttemptRes.rows && existingAttemptRes.rows[0] ? existingAttemptRes.rows[0] : null;
  if (existing && (existing.qr_code || existing.qr_code_url)) {
    return {
      epaymentEnabled: true,
      isPaid: false,
      paymentProvider: existing.provider || 'v5pay',
      gatewayMode: existing.mode || (stationGateway.account ? stationGateway.account.mode : null),
      productType: existing.product_type || 'QRPH_GCASH',
      merchantOrderNo: existing.merchant_order_no,
      transId: existing.provider_trans_id || null,
      amount: Number(existing.amount),
      qrCode: existing.qr_code || null,
      qrCodeUrl: existing.qr_code_url || null,
      deepLink: existing.deep_link || null,
      paymentLink: existing.payment_link || null,
      expiresAt: existing.expires_at ? new Date(existing.expires_at).toISOString() : null,
      expiresInSeconds: computeExpiresInSeconds(existing.expires_at),
    };
  }

  return {
    epaymentEnabled: true,
    isPaid: false,
    paymentProvider: 'v5pay',
    gatewayMode: stationGateway.account ? stationGateway.account.mode : null,
    merchantOrderNo: null,
    qrCode: null,
    qrCodeUrl: null,
    deepLink: null,
    expiresAt: null,
    expiresInSeconds: null,
    error: null,
  };
}

/**
 * Initiates or reuses a live V5Pay Direct QRPH payment code for a customer's pickup or online prepay order.
 */
export async function initV5PayDirectQrForOrder(
  orderId,
  {
    forceRefresh = false,
    channel = 'kiosk',
    productType = 'QRPH_GCASH',
    redirectUrl = '',
  } = {}
) {
  await ensureAdminTables();

  const cleanChannel = channel === 'online_tracker' ? 'online_tracker' : 'kiosk';
  const requestedProductType = String(productType || '').trim().toUpperCase();
  let cleanProductType = 'QRPH_GCASH';
  if (cleanChannel === 'online_tracker' && requestedProductType === 'GCASH_ONLINE') {
    cleanProductType = 'GCASH_ONLINE';
  }

  let cleanRedirectUrl = '';
  if (cleanProductType === 'GCASH_ONLINE') {
    const rawRedirect = String(redirectUrl || '').trim();
    if (rawRedirect) {
      if (rawRedirect.length > 1000) {
        throw makeHttpError('redirectUrl exceeds maximum length.', 400);
      }
      let parsedUrl = null;
      try {
        parsedUrl = new URL(rawRedirect);
      } catch {
        throw makeHttpError('Invalid redirectUrl format.', 400);
      }
      const isHttpProtocol = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
      if (!isHttpProtocol || !ENV.allowedTrackerOrigins.includes(parsedUrl.origin)) {
        throw makeHttpError('Forbidden redirectUrl origin. Only trusted tracker origins are allowed.', 400);
      }
      cleanRedirectUrl = parsedUrl.toString();
    }
  }
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId) {
    throw makeHttpError('Order ID is required.', 400);
  }

  const orderRes = await query(
    `SELECT
       o.id,
       o.station_id,
       o.operator_id,
       o.amount,
       o.is_paid,
       o.status,
       o.pickup_box_number,
       o.compartment_number,
       c.phone AS customer_phone,
       s.operator_id AS station_operator_id
     FROM orders o
     LEFT JOIN customers c ON c.id = o.customer_id
     LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(o.station_id)
     WHERE o.id = $1
     LIMIT 1;`,
    [cleanOrderId]
  );

  if (orderRes.rows.length === 0) {
    throw makeHttpError(`Order ${cleanOrderId} not found.`, 404);
  }

  const order = orderRes.rows[0];
  // Check terminal order statuses BEFORE checking is_paid so an already-completed order
  // (e.g., settled and released by the operator) never returns isPaid: true and triggers
  // a duplicate physical locker unlock on a stale kiosk screen.
  const orderStatus = String(order.status || '').toLowerCase();
  if (orderStatus === 'completed') {
    const completedErr = makeHttpError(
      'This order was already paid and released by the operator. Please check your locker compartment.',
      409
    );
    completedErr.alreadyCompleted = true;
    throw completedErr;
  }
  if (orderStatus === 'cancelled') {
    throw makeHttpError(`Cannot initiate payment for order in status '${order.status}'.`, 409);
  }

  if (Boolean(order.is_paid)) {
    return {
      alreadyPaid: true,
      isPaid: true,
      epaymentEnabled: true,
    };
  }

  if (cleanChannel === 'online_tracker') {
    const allowedOnlineStatuses = ['in_wash', 'ready_for_delivery', 'ready_for_pickup'];
    if (!allowedOnlineStatuses.includes(orderStatus)) {
      return {
        epaymentEnabled: true,
        isPaid: false,
        error: 'Online payment is available once your laundry has been weighed and billed.',
      };
    }
  } else if (orderStatus !== 'ready_for_pickup') {
    throw makeHttpError(`Kiosk payment is only allowed when order is ready for pickup (current: '${order.status}').`, 409);
  }

  const { stationId: canonicalStationId, epaymentEnabled, account } =
    await getActiveStationV5PayAccount(order.station_id);

  if (!epaymentEnabled) {
    return {
      epaymentEnabled: false,
      isPaid: false,
      qrCode: null,
      qrCodeUrl: null,
    };
  }

  if (!account) {
    const errMsg = 'Locker ePayment is enabled, but its V5Pay merchant account is disabled or missing.';
    await recordStationPaymentLog({
      stationId: canonicalStationId || order.station_id,
      orderId: order.id,
      provider: 'v5pay',
      mode: 'sandbox',
      eventType: 'create_qr',
      status: 'failed',
      responseSummary: errMsg,
    });
    return {
      epaymentEnabled: true,
      isPaid: false,
      error: errMsg,
    };
  }

  const parsedAmount = Number(order.amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    const errMsg = 'Order amount is missing or invalid for ePayment.';
    await recordStationPaymentLog({
      stationId: canonicalStationId,
      orderId: order.id,
      provider: 'v5pay',
      mode: account.mode,
      eventType: 'create_qr',
      status: 'failed',
      responseSummary: errMsg,
    });
    return {
      epaymentEnabled: true,
      isPaid: false,
      error: errMsg,
    };
  }
  const amountStr = parsedAmount.toFixed(2);

  if (!forceRefresh) {
    // Reuse an existing waiting/processing attempt ONLY while it is still fresh:
    // - If V5Pay provided expires_at (or we stored a default TTL), require > 30s left.
    // - If an older GCASH_ONLINE row in PostgreSQL has expires_at = NULL, never reuse it
    //   after 10 minutes so an expired upstream acCodeValue link is never handed to GCash.
    const existingAttemptRes = await query(
      `SELECT *
       FROM payment_attempts
       WHERE order_id = $1
         AND COALESCE(channel, 'kiosk') = $3
         AND product_type = $4
         AND status IN ('waiting', 'processing')
         AND amount = $2
         AND (
           (expires_at IS NOT NULL AND expires_at > NOW() + INTERVAL '30 seconds')
           OR (expires_at IS NULL AND created_at > NOW() - INTERVAL '10 minutes')
         )
       ORDER BY created_at DESC, id DESC
       LIMIT 1;`,
      [order.id, amountStr, cleanChannel, cleanProductType]
    );

    if (existingAttemptRes.rows.length > 0) {
      const existing = existingAttemptRes.rows[0];
      let hasReusableCredentials = false;
      if (cleanProductType === 'GCASH_ONLINE') {
        hasReusableCredentials = Boolean(existing.payment_link);
      } else {
        hasReusableCredentials = Boolean(existing.qr_code || existing.qr_code_url);
      }

      if (hasReusableCredentials) {
        return {
          epaymentEnabled: true,
          isPaid: false,
          paymentProvider: existing.provider || 'v5pay',
          gatewayMode: existing.mode || account.mode,
          productType: existing.product_type || cleanProductType,
          merchantOrderNo: existing.merchant_order_no,
          transId: existing.provider_trans_id || null,
          amount: Number(existing.amount),
          qrCode: existing.qr_code || null,
          qrCodeUrl: existing.qr_code_url || null,
          deepLink: existing.deep_link || null,
          paymentLink: existing.payment_link || null,
          expiresAt: existing.expires_at ? new Date(existing.expires_at).toISOString() : null,
          expiresInSeconds: computeExpiresInSeconds(existing.expires_at),
        };
      }
    }
  }

  const normalizedMobile = normalizePhMobileForV5Pay(order.customer_phone);
  if (cleanProductType === 'QRPH_GCASH' && !normalizedMobile) {
    const errMsg = 'Valid 11-digit Philippine mobile number (09XXXXXXXXX) is required on the customer record for QRPH payment.';
    await recordStationPaymentLog({
      stationId: canonicalStationId,
      orderId: order.id,
      provider: 'v5pay',
      mode: account.mode,
      eventType: 'create_qr',
      status: 'failed',
      responseSummary: errMsg,
    });
    return {
      epaymentEnabled: true,
      isPaid: false,
      error: errMsg,
    };
  }

  const secretKey = decryptSecret(account.secretKeyEncrypted);
  if (!secretKey) {
    const errMsg = 'Saved V5Pay secret key could not be decrypted.';
    await recordStationPaymentLog({
      stationId: canonicalStationId,
      orderId: order.id,
      provider: 'v5pay',
      mode: account.mode,
      eventType: 'create_qr',
      status: 'failed',
      responseSummary: errMsg,
    });
    return {
      epaymentEnabled: true,
      isPaid: false,
      error: errMsg,
    };
  }

  const merchantOrderNo = generateV5PayOrderNo();
  const payload = {
    merchantNo: String(account.merchantNo).trim(),
    appKey: String(account.appKey).trim(),
    sysCountryCode: 'PH',
    currency: 'PHP',
    orderNo: merchantOrderNo,
    amount: amountStr,
    productType: cleanProductType,
    tradeSummary: `Smart Locker Order ${order.id}`.slice(0, 100),
    merchantParam: String(order.id),
  };

  if (normalizedMobile) {
    payload.mobile = normalizedMobile;
  }

  if (cleanProductType === 'GCASH_ONLINE' && cleanRedirectUrl) {
    payload.redirectUrl = cleanRedirectUrl;
  }

  if (ENV.publicApiBaseUrl) {
    payload.callbackUrl = `${ENV.publicApiBaseUrl}/api/webhooks/v5pay`;
  }

  const sign = signV5PayParams(payload, secretKey, account.signType);
  const requestBody = { ...payload, sign };
  const endpointUrl = `${getV5PayBaseUrl(account.mode)}/cgi/payment/v2/payin/direct`;
  const effectiveOperatorId = order.operator_id || order.station_operator_id || account.operatorId || null;

  try {
    const apiRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(15000),
    });

    const json = await apiRes.json().catch(() => ({}));
    const respCode = json && json.code !== undefined && json.code !== null ? String(json.code) : null;

    if (apiRes.ok && respCode === '1000') {
      if (json.sign && !verifyV5PaySignature(json, secretKey, account.signType)) {
        const errMsg = 'V5Pay Direct Payin response signature verification failed.';
        await recordStationPaymentLog({
          stationId: canonicalStationId,
          orderId: order.id,
          provider: 'v5pay',
          mode: account.mode,
          eventType: 'create_qr',
          status: 'failed',
          httpStatus: apiRes.status,
          referenceId: merchantOrderNo,
          responseSummary: errMsg,
        });
        return {
          epaymentEnabled: true,
          isPaid: false,
          error: errMsg,
        };
      }

      const rawCredentialField = json.referenceInfo || json.gcashQrInfo || json.gcashOnlineInfo || null;
      const refInfo = parseReferenceInfo(rawCredentialField);
      const rawQrCode =
        refInfo.qrCode ||
        refInfo.qr_code ||
        refInfo.qrContent ||
        refInfo.codeUrl ||
        json.qrCode ||
        null;
      const rawQrCodeUrl =
        refInfo.qrCodeUrl ||
        refInfo.qr_code_url ||
        refInfo.qrUrl ||
        json.qrCodeUrl ||
        null;
      const rawDeepLink =
        refInfo.deepLink ||
        refInfo.deep_link ||
        refInfo.gcashDeepLink ||
        json.deepLink ||
        null;
      const rawPaymentLink =
        refInfo.paymentLink ||
        refInfo.payment_link ||
        refInfo.redirectUrl ||
        refInfo.payUrl ||
        json.paymentLink ||
        json.checkoutUrl ||
        null;

      const qrCode = rawQrCode ? String(rawQrCode) : null;
      const qrCodeUrl = rawQrCodeUrl ? String(rawQrCodeUrl) : null;
      const deepLink = rawDeepLink ? String(rawDeepLink) : null;
      const paymentLink = rawPaymentLink ? String(rawPaymentLink) : null;
      let expiresAtDate = parseV5PayExpiresAt(
        refInfo.expiresAt || refInfo.expireAt || refInfo.expiredAt || null
      );
      // Per V5Pay Direct Payin docs, GCASH_ONLINE does not return expiresAt.
      // Store a safe 10-minute default TTL so stale GCash checkout links are never reused forever.
      if (!expiresAtDate && cleanProductType === 'GCASH_ONLINE') {
        expiresAtDate = new Date(Date.now() + 10 * 60 * 1000);
      }
      const transId = json.transId ? String(json.transId) : null;

      const missingGcashOnlineLink = cleanProductType === 'GCASH_ONLINE' && !paymentLink;
      const missingQrphCreds = cleanProductType === 'QRPH_GCASH' && !qrCode && !qrCodeUrl;

      if (missingGcashOnlineLink || missingQrphCreds) {
        const responseKeys = Object.keys(json).filter((k) => k !== 'sign');
        let rawRefText = '';
        if (typeof rawCredentialField === 'string') {
          rawRefText = rawCredentialField;
        } else if (rawCredentialField !== undefined && rawCredentialField !== null) {
          rawRefText = JSON.stringify(rawCredentialField);
        }
        const refSnippet = String(rawRefText).slice(0, 300);
        const linkPart = paymentLink ? ` paymentLink=${paymentLink}` : '';
        const diagSummary = `code=1000 keys=[${responseKeys.join(',')}] info=${refSnippet}${linkPart}`.slice(
          0,
          500
        );

        await query(
          `INSERT INTO payment_attempts (
             order_id, station_id, operator_id, payment_account_id, provider, mode,
             product_type, channel, merchant_order_no, provider_trans_id, amount, currency,
             status, qr_code, qr_code_url, deep_link, payment_link, expires_at, raw_response_summary
           )
           VALUES ($1, $2, $3, $4, 'v5pay', $5, $6, $7, $8, $9, $10, 'PHP', 'failed', NULL, NULL, $11, $12, $13, $14);`,
          [
            order.id,
            canonicalStationId,
            effectiveOperatorId,
            account.id,
            account.mode,
            cleanProductType,
            cleanChannel,
            merchantOrderNo,
            transId,
            amountStr,
            deepLink,
            paymentLink,
            expiresAtDate,
            diagSummary,
          ]
        );

        await recordStationPaymentLog({
          stationId: canonicalStationId,
          orderId: order.id,
          provider: 'v5pay',
          mode: account.mode,
          eventType: 'create_qr',
          status: 'failed',
          httpStatus: apiRes.status,
          referenceId: transId || merchantOrderNo,
          responseSummary: diagSummary,
        });

        let missingErrorMsg =
          'V5Pay returned code 1000 without qrCode/qrCodeUrl. Check Recent Payment Logs for raw referenceInfo.';
        if (cleanProductType === 'GCASH_ONLINE') {
          missingErrorMsg =
            'V5Pay returned code 1000 without paymentLink. Check Recent Payment Logs for details.';
        }

        return {
          epaymentEnabled: true,
          isPaid: false,
          paymentProvider: 'v5pay',
          gatewayMode: account.mode,
          productType: cleanProductType,
          merchantOrderNo,
          transId,
          amount: Number(amountStr),
          qrCode: null,
          qrCodeUrl: null,
          deepLink,
          paymentLink,
          expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
          expiresInSeconds: computeExpiresInSeconds(expiresAtDate),
          error: missingErrorMsg,
        };
      }

      await query(
        `INSERT INTO payment_attempts (
           order_id, station_id, operator_id, payment_account_id, provider, mode,
           product_type, channel, merchant_order_no, provider_trans_id, amount, currency,
           status, qr_code, qr_code_url, deep_link, payment_link, expires_at, raw_response_summary
         )
         VALUES ($1, $2, $3, $4, 'v5pay', $5, $6, $7, $8, $9, $10, 'PHP', 'waiting', $11, $12, $13, $14, $15, $16);`,
        [
          order.id,
          canonicalStationId,
          effectiveOperatorId,
          account.id,
          account.mode,
          cleanProductType,
          cleanChannel,
          merchantOrderNo,
          transId,
          amountStr,
          qrCode,
          qrCodeUrl,
          deepLink,
          paymentLink,
          expiresAtDate,
          `code=1000 msg=${json.msg || 'success'}`.slice(0, 500),
        ]
      );

      await recordStationPaymentLog({
        stationId: canonicalStationId,
        orderId: order.id,
        provider: 'v5pay',
        mode: account.mode,
        eventType: 'create_qr',
        status: 'success',
        httpStatus: apiRes.status,
        referenceId: transId || merchantOrderNo,
        responseSummary: `V5Pay ${cleanProductType} created (PHP ${amountStr}, orderNo ${merchantOrderNo}).`,
      });

      return {
        epaymentEnabled: true,
        isPaid: false,
        paymentProvider: 'v5pay',
        gatewayMode: account.mode,
        productType: cleanProductType,
        merchantOrderNo,
        transId,
        amount: Number(amountStr),
        qrCode,
        qrCodeUrl,
        deepLink,
        paymentLink,
        expiresAt: expiresAtDate ? expiresAtDate.toISOString() : null,
        expiresInSeconds: computeExpiresInSeconds(expiresAtDate),
      };
    }

    if (respCode === '9999') {
      const pendingSummary = formatV5PayErrorMessage(respCode, apiRes.status, json && (json.msg || json.message));
      await query(
        `INSERT INTO payment_attempts (
           order_id, station_id, operator_id, payment_account_id, provider, mode,
           product_type, channel, merchant_order_no, amount, currency, status, raw_response_summary
         )
         VALUES ($1, $2, $3, $4, 'v5pay', $5, $6, $7, $8, $9, 'PHP', 'processing', $10);`,
        [
          order.id,
          canonicalStationId,
          effectiveOperatorId,
          account.id,
          account.mode,
          cleanProductType,
          cleanChannel,
          merchantOrderNo,
          amountStr,
          pendingSummary.slice(0, 500),
        ]
      );
      await recordStationPaymentLog({
        stationId: canonicalStationId,
        orderId: order.id,
        provider: 'v5pay',
        mode: account.mode,
        eventType: 'create_qr',
        status: 'failed',
        httpStatus: apiRes.status,
        referenceId: merchantOrderNo,
        responseSummary: pendingSummary,
      });
      return {
        epaymentEnabled: true,
        isPaid: false,
        merchantOrderNo,
        processing: true,
        error: pendingSummary,
      };
    }

    const errSummary = formatV5PayErrorMessage(respCode, apiRes.status, json && (json.msg || json.message));
    await recordStationPaymentLog({
      stationId: canonicalStationId,
      orderId: order.id,
      provider: 'v5pay',
      mode: account.mode,
      eventType: 'create_qr',
      status: 'failed',
      httpStatus: apiRes.status,
      referenceId: merchantOrderNo,
      responseSummary: errSummary,
    });
    return {
      epaymentEnabled: true,
      isPaid: false,
      error: errSummary,
    };
  } catch (netErr) {
    const timeoutSummary = `V5Pay Direct Payin request interrupted (${netErr.message}); marked processing pending query check.`;
    await query(
      `INSERT INTO payment_attempts (
         order_id, station_id, operator_id, payment_account_id, provider, mode,
         product_type, channel, merchant_order_no, amount, currency, status, raw_response_summary
       )
       VALUES ($1, $2, $3, $4, 'v5pay', $5, $6, $7, $8, $9, 'PHP', 'processing', $10);`,
      [
        order.id,
        canonicalStationId,
        effectiveOperatorId,
        account.id,
        account.mode,
        cleanProductType,
        cleanChannel,
        merchantOrderNo,
        amountStr,
        timeoutSummary.slice(0, 500),
      ]
    ).catch((dbErr) => {
      console.warn('[PaymentGatewayService] Failed recording processing attempt on network timeout:', dbErr.message);
    });

    await recordStationPaymentLog({
      stationId: canonicalStationId,
      orderId: order.id,
      provider: 'v5pay',
      mode: account.mode,
      eventType: 'create_qr',
      status: 'failed',
      referenceId: merchantOrderNo,
      responseSummary: timeoutSummary,
    });

    return {
      epaymentEnabled: true,
      isPaid: false,
      merchantOrderNo,
      processing: true,
      error: `Unable to confirm V5Pay QR creation immediately: ${netErr.message}`,
    };
  }
}

/**
 * Idempotently settles a verified paid V5Pay order inside a PostgreSQL transaction:
 * updates payment_attempts, orders, inserts a finalized payments ledger row,
 * and releases the pickup locker compartment after commit.
 */
export async function finalizeV5PayOrderPayment({
  merchantOrderNo,
  providerTransId = null,
  paidAmount,
  currency = 'PHP',
  rawSummary = '',
}) {
  await ensureAdminTables();

  const cleanOrderNo = String(merchantOrderNo || '').trim();
  if (!cleanOrderNo) {
    throw makeHttpError('merchantOrderNo is required to finalize payment.', 400);
  }

  const cleanCurrency = String(currency || 'PHP').trim().toUpperCase();
  const cleanTransId = providerTransId ? String(providerTransId).trim() : null;
  const cleanSummary = rawSummary ? String(rawSummary).slice(0, 500) : null;

  let stationIdForLog = null;
  let orderIdForLog = null;
  let orderStatusForReturn = null;
  let modeForLog = 'sandbox';
  let finalPayRef = cleanTransId || cleanOrderNo;
  let settledAmount = 0;
  let attemptChannelForLog = 'kiosk';
  let wasAlreadyPaid = false;
  let duplicatePaymentDetected = false;
  let priorProviderForDup = 'unknown';
  let priorReferenceForDup = null;

  // Step 1: Look up order_id WITHOUT acquiring a row lock on payment_attempts first.
  // Both finalizeV5PayOrderPayment() and manualReleaseOrder() MUST lock `orders` BEFORE
  // locking/updating `payment_attempts` so PostgreSQL can never hit an AB-BA deadlock (40P01).
  const attemptLookupRes = await query(
    'SELECT order_id FROM payment_attempts WHERE merchant_order_no = $1 LIMIT 1;',
    [cleanOrderNo]
  );
  if (attemptLookupRes.rows.length === 0) {
    throw makeHttpError(`Payment attempt ${cleanOrderNo} not found.`, 404);
  }
  const targetOrderId = attemptLookupRes.rows[0].order_id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Step 2: Lock `orders` FIRST (matches manualReleaseOrder's lock order)
    const orderRes = await client.query(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE;',
      [targetOrderId]
    );
    if (orderRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw makeHttpError(`Order ${targetOrderId} not found.`, 404);
    }
    const order = orderRes.rows[0];
    const orderStatus = String(order.status || '').toLowerCase();
    orderStatusForReturn = order.status || null;
    const allowedSettleStatuses = ['in_wash', 'ready_for_delivery', 'ready_for_pickup'];

    // Step 3: Lock `payment_attempts` SECOND (now safely serialized under the `orders` lock)
    const attemptRes = await client.query(
      'SELECT * FROM payment_attempts WHERE merchant_order_no = $1 FOR UPDATE;',
      [cleanOrderNo]
    );
    if (attemptRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw makeHttpError(`Payment attempt ${cleanOrderNo} not found.`, 404);
    }
    const attempt = attemptRes.rows[0];
    const attemptChannel = attempt.channel || 'kiosk';
    stationIdForLog = attempt.station_id;
    orderIdForLog = attempt.order_id;
    modeForLog = attempt.mode || 'sandbox';
    settledAmount = Number(attempt.amount);
    attemptChannelForLog = attemptChannel;

    const numericPaid = Number(paidAmount);
    if (
      cleanCurrency !== 'PHP' ||
      !Number.isFinite(numericPaid) ||
      Math.abs(numericPaid - Number(attempt.amount)) >= 0.01
    ) {
      await client.query('ROLLBACK');
      await recordStationPaymentLog({
        stationId: attempt.station_id,
        orderId: attempt.order_id,
        provider: 'v5pay',
        mode: modeForLog,
        eventType: 'payment_confirmed',
        status: 'failed',
        referenceId: cleanOrderNo,
        responseSummary: `Amount/currency mismatch (received ${cleanCurrency} ${paidAmount}, expected PHP ${attempt.amount}).`,
      });
      throw makeHttpError('V5Pay payment amount or currency mismatch.', 400);
    }

    if (Boolean(order.is_paid)) {
      wasAlreadyPaid = true;
      finalPayRef = cleanTransId || attempt.provider_trans_id || cleanOrderNo;

      // Detect if a DIFFERENT settlement already paid this order (e.g. operator Manual Pay & Unlock
      // won the race right before V5Pay confirmed the customer's QR payment).
      if (attempt.status !== 'paid') {
        const priorPayRes = await client.query(
          `SELECT id, payment_provider, payment_method, reference_number, amount, paid_at
           FROM payments
           WHERE order_id = $1 AND status = 'paid'
           ORDER BY paid_at DESC, id DESC
           LIMIT 1;`,
          [order.id]
        );
        const priorPay = priorPayRes.rows[0] || null;
        if (priorPay) {
          priorProviderForDup = priorPay.payment_provider || 'unknown';
          if (priorPay.reference_number) {
            priorReferenceForDup = priorPay.reference_number;
          }
        }
        if (!priorReferenceForDup && order.payment_reference) {
          priorReferenceForDup = order.payment_reference;
        }

        const matchesCleanTrans = Boolean(
          cleanTransId && priorReferenceForDup && priorReferenceForDup === cleanTransId
        );
        const matchesOrderNo = Boolean(
          priorReferenceForDup && priorReferenceForDup === cleanOrderNo
        );
        const settledBySameV5PayAttempt =
          priorProviderForDup === 'v5pay' && (matchesCleanTrans || matchesOrderNo);

        if (!settledBySameV5PayAttempt) {
          duplicatePaymentDetected = true;
        }
      }

      let summaryToSave = cleanSummary;
      if (duplicatePaymentDetected) {
        const alertPrefix = `DUPLICATE PAYMENT ALERT: Order already paid via ${priorProviderForDup} (Ref: ${priorReferenceForDup || 'N/A'}). Refund review required.`;
        if (cleanSummary) {
          summaryToSave = `${alertPrefix} ${cleanSummary}`.slice(0, 500);
        } else {
          summaryToSave = alertPrefix.slice(0, 500);
        }
      }

      // Still record payment_attempts.status = 'paid' so confirmed V5Pay money is never lost
      // from payment records even when the order was already settled manually.
      await client.query(
        `UPDATE payment_attempts
         SET status = 'paid',
             provider_trans_id = COALESCE($1, provider_trans_id),
             paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
             raw_response_summary = COALESCE($2, raw_response_summary),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3;`,
        [cleanTransId, summaryToSave, attempt.id]
      );
      await client.query('COMMIT');
    } else {
      if (!allowedSettleStatuses.includes(orderStatus)) {
        await client.query('ROLLBACK');
        await recordStationPaymentLog({
          stationId: attempt.station_id,
          orderId: attempt.order_id,
          provider: 'v5pay',
          mode: modeForLog,
          eventType: 'payment_confirmed',
          status: 'failed',
          referenceId: cleanOrderNo,
          responseSummary: `Blocked settlement for order in invalid status '${order.status}'.`,
        });
        throw makeHttpError(`Cannot settle payment for order in status '${order.status}'.`, 409);
      }

      finalPayRef = cleanTransId || attempt.provider_trans_id || cleanOrderNo;

      await client.query(
        `UPDATE payment_attempts
         SET status = 'paid',
             provider_trans_id = COALESCE($1, provider_trans_id),
             paid_at = CURRENT_TIMESTAMP,
             raw_response_summary = COALESCE($2, raw_response_summary),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3;`,
        [cleanTransId, cleanSummary, attempt.id]
      );

      // Settle payment ONLY (is_paid = TRUE, payment_reference) while leaving status='ready_for_pickup'
      // and compartment 'occupied' until the kiosk confirms physical door unlock via POST /api/orders/:id/pickup-unlocked.
      await client.query(
        `UPDATE orders
         SET is_paid = TRUE,
             payment_reference = $1,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2;`,
        [finalPayRef, order.id]
      );

      const ledgerMethod = attempt.product_type === 'GCASH_ONLINE' ? 'gcash' : 'qrph';
      await client.query(
        `INSERT INTO payments (
           order_id, station_id, operator_id, amount, payment_method, payment_provider,
           reference_number, status, paid_at
         )
         VALUES ($1, $2, $3, $4, $5, 'v5pay', $6, 'paid', CURRENT_TIMESTAMP);`,
        [
          order.id,
          order.station_id,
          order.operator_id || attempt.operator_id || null,
          attempt.amount,
          ledgerMethod,
          finalPayRef,
        ]
      );

      await client.query('COMMIT');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (wasAlreadyPaid) {
    if (duplicatePaymentDetected) {
      await recordStationPaymentLog({
        stationId: stationIdForLog,
        orderId: orderIdForLog,
        provider: 'v5pay',
        mode: modeForLog,
        eventType: 'duplicate_payment_alert',
        status: 'warning',
        httpStatus: 200,
        referenceId: finalPayRef,
        responseSummary: `DUPLICATE PAYMENT ALERT: V5Pay confirmed PHP ${settledAmount.toFixed(2)} (orderNo ${cleanOrderNo}, transId ${cleanTransId || 'N/A'}), but Order ${orderIdForLog} was already paid via ${priorProviderForDup} (Ref: ${priorReferenceForDup || 'N/A'}). Refund review required.`,
      });

      await recordSystemLog({
        category: 'error',
        sourceId: stationIdForLog || orderIdForLog,
        tag: 'Duplicate Payment',
        severity: 'warning',
        message: `[${stationIdForLog || 'KIOSK'}] Duplicate payment detected for Order ${orderIdForLog}: V5Pay settled PHP ${settledAmount.toFixed(2)} (Ref: ${finalPayRef}), but order was already settled via ${priorProviderForDup} (Ref: ${priorReferenceForDup || 'N/A'}). Operator refund required.`,
        details: {
          orderId: orderIdForLog,
          stationId: stationIdForLog,
          amount: settledAmount,
          merchantOrderNo: cleanOrderNo,
          providerTransId: cleanTransId,
          priorProvider: priorProviderForDup,
          priorReference: priorReferenceForDup,
          orderStatus: orderStatusForReturn,
        },
      });
    }

    return {
      alreadyPaid: true,
      duplicatePaymentDetected,
      orderId: orderIdForLog,
      orderStatus: orderStatusForReturn,
      merchantOrderNo: cleanOrderNo,
    };
  }

  await recordStationPaymentLog({
    stationId: stationIdForLog,
    orderId: orderIdForLog,
    provider: 'v5pay',
    mode: modeForLog,
    eventType: 'payment_confirmed',
    status: 'success',
    httpStatus: 200,
    referenceId: finalPayRef,
    responseSummary: `V5Pay QRPH settled (${attemptChannelForLog}, PHP ${settledAmount.toFixed(2)}, orderNo ${cleanOrderNo}).`,
  });

  return {
    alreadyPaid: false,
    duplicatePaymentDetected: false,
    orderId: orderIdForLog,
    orderStatus: orderStatusForReturn,
    merchantOrderNo: cleanOrderNo,
    referenceNumber: finalPayRef,
    amount: settledAmount,
  };
}

/**
 * Verifies and processes an async V5Pay payment webhook notification.
 */
export async function handleV5PayWebhookNotification(payload) {
  if (!payload || typeof payload !== 'object' || !payload.orderNo || !payload.sign) {
    throw makeHttpError('Invalid V5Pay webhook payload: orderNo and sign are required.', 400);
  }

  await ensureAdminTables();

  const merchantOrderNo = String(payload.orderNo).trim();
  const attemptRes = await query(
    `SELECT
       pa.id,
       pa.order_id,
       pa.station_id,
       pa.mode,
       pa.amount,
       pa.status,
       opa.secret_key_encrypted,
       opa.sign_type
     FROM payment_attempts pa
     LEFT JOIN operator_payment_accounts opa ON opa.id = pa.payment_account_id
     WHERE pa.merchant_order_no = $1
     LIMIT 1;`,
    [merchantOrderNo]
  );

  if (attemptRes.rows.length === 0) {
    throw makeHttpError(`Unknown V5Pay orderNo: ${merchantOrderNo}.`, 404);
  }

  const attempt = attemptRes.rows[0];
  const secretKey = decryptSecret(attempt.secret_key_encrypted);
  if (!secretKey) {
    throw makeHttpError('Merchant secret key unavailable for V5Pay webhook verification.', 500);
  }

  const signType = attempt.sign_type || 'HMAC-SHA256';
  const sigValid = verifyV5PaySignature(payload, secretKey, signType);
  if (!sigValid) {
    await recordStationPaymentLog({
      stationId: attempt.station_id,
      orderId: attempt.order_id,
      provider: 'v5pay',
      mode: attempt.mode || 'sandbox',
      eventType: 'webhook',
      status: 'failed',
      httpStatus: 400,
      referenceId: merchantOrderNo,
      responseSummary: 'Rejected V5Pay webhook due to invalid signature.',
    });
    throw makeHttpError('Invalid V5Pay webhook signature.', 400);
  }

  const v5Status = String(payload.status ?? '').trim();
  const providerTransId = payload.transId || payload.transactionId || null;

  if (v5Status === '2') {
    await finalizeV5PayOrderPayment({
      merchantOrderNo,
      providerTransId,
      paidAmount: payload.amount,
      currency: payload.currency || 'PHP',
      rawSummary: `Webhook status=2${payload.message ? ' ' + payload.message : ''}`,
    });
  } else if (v5Status === '3') {
    const failSummary = `Webhook status=3 (Failed)${payload.message ? ': ' + payload.message : ''}`;
    await query(
      `UPDATE payment_attempts
       SET status = 'failed',
           provider_trans_id = COALESCE($1, provider_trans_id),
           raw_response_summary = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE merchant_order_no = $3 AND status <> 'paid';`,
      [providerTransId ? String(providerTransId).trim() : null, failSummary.slice(0, 500), merchantOrderNo]
    );
    await recordStationPaymentLog({
      stationId: attempt.station_id,
      orderId: attempt.order_id,
      provider: 'v5pay',
      mode: attempt.mode || 'sandbox',
      eventType: 'webhook',
      status: 'failed',
      httpStatus: 200,
      referenceId: merchantOrderNo,
      responseSummary: failSummary,
    });
  } else if (v5Status === '0' || v5Status === '1') {
    await query(
      `UPDATE payment_attempts
       SET status = 'processing',
           provider_trans_id = COALESCE($1, provider_trans_id),
           updated_at = CURRENT_TIMESTAMP
       WHERE merchant_order_no = $2 AND status = 'waiting';`,
      [providerTransId ? String(providerTransId).trim() : null, merchantOrderNo]
    );
  }

  return {
    accepted: true,
    orderId: attempt.order_id,
    status: v5Status,
  };
}

/**
 * Checks an order's payment state, actively querying V5Pay Payin Query (throttled
 * to once every 12s per merchantOrderNo) if an attempt is still waiting/processing.
 */
export async function getOrderPaymentStatus(orderId) {
  await ensureAdminTables();

  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId) {
    throw makeHttpError('Order ID is required.', 400);
  }

  const orderRes = await query(
    'SELECT id, station_id, is_paid, status FROM orders WHERE id = $1 LIMIT 1;',
    [cleanOrderId]
  );
  if (orderRes.rows.length === 0) {
    throw makeHttpError(`Order ${cleanOrderId} not found.`, 404);
  }
  const order = orderRes.rows[0];

  if (Boolean(order.is_paid)) {
    return {
      orderId: order.id,
      isPaid: true,
      status: 'paid',
      orderStatus: order.status || null,
    };
  }

  const attemptRes = await query(
    `SELECT
       pa.*,
       opa.merchant_no,
       opa.app_key,
       opa.secret_key_encrypted,
       opa.sign_type,
       opa.mode AS account_mode
     FROM payment_attempts pa
     LEFT JOIN operator_payment_accounts opa ON opa.id = pa.payment_account_id
     WHERE pa.order_id = $1
     ORDER BY pa.created_at DESC, pa.id DESC
     LIMIT 1;`,
    [order.id]
  );

  if (attemptRes.rows.length === 0) {
    const { epaymentEnabled } = await getActiveStationV5PayAccount(order.station_id);
    return {
      orderId: order.id,
      isPaid: false,
      epaymentEnabled,
      status: 'uninitialized',
    };
  }

  const attempt = attemptRes.rows[0];
  let currentStatus = attempt.status || 'waiting';

  if (currentStatus === 'waiting' || currentStatus === 'processing') {
    const nowMs = Date.now();
    const lastQueriedMs = lastPayinQueryByOrderNo.get(attempt.merchant_order_no) || 0;

    if (nowMs - lastQueriedMs >= PAYIN_QUERY_THROTTLE_MS && attempt.merchant_no && attempt.app_key && attempt.secret_key_encrypted) {
      const secretKey = decryptSecret(attempt.secret_key_encrypted);
      if (secretKey) {
        pruneLastPayinQueryCache(nowMs);
        lastPayinQueryByOrderNo.set(attempt.merchant_order_no, nowMs);
        const mode = attempt.account_mode || attempt.mode || 'sandbox';
        const signType = attempt.sign_type || 'HMAC-SHA256';

        const queryPayload = {
          merchantNo: String(attempt.merchant_no).trim(),
          appKey: String(attempt.app_key).trim(),
          sysCountryCode: 'PH',
          currency: 'PHP',
          orderNo: attempt.merchant_order_no,
        };
        const sign = signV5PayParams(queryPayload, secretKey, signType);
        const queryUrl = `${getV5PayBaseUrl(mode)}/cgi/payment/v1/payin/query`;

        try {
          const apiRes = await fetch(queryUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ ...queryPayload, sign }),
            signal: AbortSignal.timeout(10000),
          });

          const json = await apiRes.json().catch(() => ({}));
          const respCode = json && json.code !== undefined && json.code !== null ? String(json.code) : null;

          if (apiRes.ok && respCode === '1000' && verifyV5PaySignature(json, secretKey, signType)) {
            const qStatus = Number(json.status);
            if (qStatus === 2) {
              const finalizeResult = await finalizeV5PayOrderPayment({
                merchantOrderNo: attempt.merchant_order_no,
                providerTransId: json.transId || json.transactionId || null,
                paidAmount: json.amount,
                currency: json.currency || 'PHP',
                rawSummary: `Query status=2${json.message ? ' ' + json.message : ''}`,
              });

              // Always return the live orderStatus after finalizeV5PayOrderPayment finishes so
              // handleGetOrderPaymentStatus still blocks a duplicate physical door unlock if an
              // operator ran Manual Pay & Unlock while the V5Pay HTTP query was in flight.
              let liveOrderStatus = null;
              if (finalizeResult && finalizeResult.orderStatus) {
                liveOrderStatus = finalizeResult.orderStatus;
              } else {
                const latestOrderRes = await query(
                  'SELECT status FROM orders WHERE id = $1 LIMIT 1;',
                  [order.id]
                );
                if (latestOrderRes.rows[0] && latestOrderRes.rows[0].status) {
                  liveOrderStatus = latestOrderRes.rows[0].status;
                }
              }

              return {
                orderId: order.id,
                isPaid: true,
                status: 'paid',
                orderStatus: liveOrderStatus,
                merchantOrderNo: attempt.merchant_order_no,
              };
            }
            if (qStatus === 3) {
              const failMsg = json.message || 'Payment failed.';
              await query(
                `UPDATE payment_attempts
                 SET status = 'failed',
                     raw_response_summary = $1,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND status <> 'paid';`,
                [`Query status=3: ${failMsg}`.slice(0, 500), attempt.id]
              );
              await recordStationPaymentLog({
                stationId: attempt.station_id,
                orderId: attempt.order_id,
                provider: 'v5pay',
                mode,
                eventType: 'query_status',
                status: 'failed',
                httpStatus: apiRes.status,
                referenceId: attempt.merchant_order_no,
                responseSummary: `Query status=3: ${failMsg}`,
              });
              return {
                orderId: order.id,
                isPaid: false,
                status: 'failed',
                merchantOrderNo: attempt.merchant_order_no,
                message: failMsg,
              };
            }
          } else if (respCode === '1006' && currentStatus === 'processing') {
            const missingMsg = json.message || json.msg || 'Order does not exist on V5Pay (code 1006).';
            await query(
              `UPDATE payment_attempts
               SET status = 'failed',
                   raw_response_summary = $1,
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = $2 AND status <> 'paid';`,
              [missingMsg.slice(0, 500), attempt.id]
            );
            return {
              orderId: order.id,
              isPaid: false,
              status: 'failed',
              merchantOrderNo: attempt.merchant_order_no,
              message: missingMsg,
            };
          }
        } catch (queryErr) {
          console.warn('[PaymentGatewayService] V5Pay payin query poll warning:', queryErr.message);
        }
      }
    }

    if (
      attempt.expires_at &&
      new Date(attempt.expires_at).getTime() <= Date.now() &&
      currentStatus === 'waiting'
    ) {
      await query(
        `UPDATE payment_attempts
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'waiting';`,
        [attempt.id]
      );
      return {
        orderId: order.id,
        isPaid: false,
        status: 'expired',
        merchantOrderNo: attempt.merchant_order_no,
        expiresAt: attempt.expires_at,
        expiresInSeconds: 0,
      };
    }
  }

  return {
    orderId: order.id,
    isPaid: false,
    status: currentStatus,
    merchantOrderNo: attempt.merchant_order_no,
    expiresAt: attempt.expires_at,
    expiresInSeconds: computeExpiresInSeconds(attempt.expires_at),
  };
}

// ==============================================================================
// PER-STATION EPAYMENT AUDIT LOGS
// ==============================================================================

/**
 * Records a per-machine ePayment gateway event into station_payment_logs (non-blocking).
 * Never stores secret keys or Authorization headers.
 */
export async function recordStationPaymentLog({
  stationId,
  orderId = null,
  provider = 'v5pay',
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
        String(provider || 'v5pay').trim().slice(0, 50),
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
          provider,
          eventType,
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
 * When operatorId is supplied, verifies that the station belongs to that operator.
 */
export async function listStationPaymentLogs(stationId, { status = '', limit = 50, operatorId = null } = {}) {
  await ensureAdminTables();

  const rawStationId = String(stationId || '').trim();
  if (!rawStationId) {
    throw makeHttpError('Station ID is required.', 400);
  }

  const stationRes = await query(
    'SELECT id, name, operator_id FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1',
    [rawStationId]
  );
  if (stationRes.rows.length === 0) {
    throw makeHttpError(`Locker station ${rawStationId} not found.`, 404);
  }
  const stationRow = stationRes.rows[0];

  if (operatorId !== null && operatorId !== undefined && Number(stationRow.operator_id) !== Number(operatorId)) {
    throw makeHttpError('Forbidden: You do not own this locker station.', 403);
  }

  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus !== '' && cleanStatus !== 'success' && cleanStatus !== 'failed') {
    throw makeHttpError("Invalid status filter. Must be 'success' or 'failed'.", 400);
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

const ALLOWED_RECORD_STATUSES = ['paid', 'waiting', 'processing', 'failed', 'expired'];

function validateIsoDateParam(rawVal, fieldName) {
  const clean = String(rawVal || '').trim();
  if (!clean) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw makeHttpError(`Invalid ${fieldName} format. Expected YYYY-MM-DD.`, 400);
  }
  return clean;
}

/**
 * Lists operator-scoped ePayment records (combined V5Pay attempts & finalized payments ledger)
 * with strictly finalized paid KPI totals, search, station/status/date filters, and pagination.
 */
export async function listOperatorPaymentRecords(
  operatorId,
  {
    stationId = '',
    status = '',
    search = '',
    startDate = '',
    endDate = '',
    page = 1,
    limit = 25,
  } = {}
) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw makeHttpError('Valid operatorId is required.', 400);
  }

  const cleanStationId = String(stationId || '').trim().toUpperCase();
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus && !ALLOWED_RECORD_STATUSES.includes(cleanStatus)) {
    throw makeHttpError(
      'Invalid status filter. Must be one of: paid, waiting, processing, failed, expired.',
      400
    );
  }

  const cleanSearch = String(search || '').trim();
  const cleanStartDate = validateIsoDateParam(startDate, 'startDate');
  const cleanEndDate = validateIsoDateParam(endDate, 'endDate');

  let safePage = Number(page);
  if (!Number.isInteger(safePage) || safePage <= 0) {
    safePage = 1;
  }

  let safeLimit = Number(limit);
  if (!Number.isInteger(safeLimit) || safeLimit <= 0) {
    safeLimit = 25;
  }
  if (safeLimit > 100) {
    safeLimit = 100;
  }
  const offset = (safePage - 1) * safeLimit;

  // 1. Summary KPIs (respecting operatorId, stationId & date filters; revenue counts ONLY paid rows)
  const paidSummaryParams = [opId];
  const paidSummaryConds = ["COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1", "p.status = 'paid'"];
  if (cleanStationId) {
    paidSummaryParams.push(cleanStationId);
    paidSummaryConds.push(`UPPER(p.station_id) = $${paidSummaryParams.length}`);
  }
  if (cleanStartDate) {
    paidSummaryParams.push(cleanStartDate);
    paidSummaryConds.push(
      `DATE(COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Asia/Manila') >= $${paidSummaryParams.length}::date`
    );
  }
  if (cleanEndDate) {
    paidSummaryParams.push(cleanEndDate);
    paidSummaryConds.push(
      `DATE(COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Asia/Manila') <= $${paidSummaryParams.length}::date`
    );
  }

  const attemptSummaryParams = [opId];
  const attemptSummaryConds = ['COALESCE(pa.operator_id, o.operator_id, s.operator_id) = $1'];
  if (cleanStationId) {
    attemptSummaryParams.push(cleanStationId);
    attemptSummaryConds.push(`UPPER(pa.station_id) = $${attemptSummaryParams.length}`);
  }
  if (cleanStartDate) {
    attemptSummaryParams.push(cleanStartDate);
    attemptSummaryConds.push(
      `DATE(COALESCE(pa.paid_at, pa.created_at) AT TIME ZONE 'Asia/Manila') >= $${attemptSummaryParams.length}::date`
    );
  }
  if (cleanEndDate) {
    attemptSummaryParams.push(cleanEndDate);
    attemptSummaryConds.push(
      `DATE(COALESCE(pa.paid_at, pa.created_at) AT TIME ZONE 'Asia/Manila') <= $${attemptSummaryParams.length}::date`
    );
  }

  const [paidKpiRes, attemptKpiRes] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(p.amount), 0) AS total_collected,
         COUNT(*)::INT AS paid_count
       FROM payments p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
       WHERE ${paidSummaryConds.join(' AND ')};`,
      paidSummaryParams
    ),
    query(
      `SELECT
         COUNT(*) FILTER (WHERE pa.status IN ('waiting', 'processing'))::INT AS pending_count,
         COUNT(*) FILTER (WHERE pa.status IN ('failed', 'expired'))::INT AS failed_or_expired_count
       FROM payment_attempts pa
       LEFT JOIN orders o ON o.id = pa.order_id
       LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(pa.station_id)
       WHERE ${attemptSummaryConds.join(' AND ')};`,
      attemptSummaryParams
    ),
  ]);

  const paidKpi = paidKpiRes.rows[0] || {};
  const attemptKpi = attemptKpiRes.rows[0] || {};

  // 2. Unified operator-scoped records CTE + filters
  const baseCteSql = `
    WITH combined_records AS (
      SELECT
        'att-' || pa.id AS record_id,
        'v5pay_attempt' AS source,
        pa.order_id,
        pa.station_id,
        COALESCE(s.name, pa.station_id) AS station_name,
        COALESCE(c.name, 'Customer') AS customer_name,
        c.phone AS customer_phone,
        opa.merchant_name AS merchant_name,
        pa.provider,
        pa.mode,
        COALESCE(p_match.payment_method, 'qrph') AS payment_method,
        pa.merchant_order_no,
        pa.provider_trans_id,
        COALESCE(p_match.reference_number, pa.provider_trans_id, pa.merchant_order_no) AS reference_number,
        pa.amount,
        pa.currency,
        pa.status,
        pa.raw_response_summary AS summary,
        COALESCE(pa.paid_at, p_match.paid_at) AS paid_at,
        pa.expires_at,
        pa.created_at
      FROM payment_attempts pa
      LEFT JOIN orders o ON o.id = pa.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(pa.station_id)
      LEFT JOIN operator_payment_accounts opa ON opa.id = pa.payment_account_id
      LEFT JOIN LATERAL (
        SELECT payment_method, reference_number, paid_at
        FROM payments
        WHERE order_id = pa.order_id
          AND status = 'paid'
          AND pa.status = 'paid'
          AND COALESCE(payment_provider, 'v5pay') <> 'manual_override'
        ORDER BY paid_at DESC, id DESC
        LIMIT 1
      ) p_match ON TRUE
      WHERE COALESCE(pa.operator_id, o.operator_id, s.operator_id) = $1

      UNION ALL

      SELECT
        'pay-' || p.id AS record_id,
        'payment_ledger' AS source,
        p.order_id,
        p.station_id,
        COALESCE(s.name, p.station_id) AS station_name,
        COALESCE(c.name, 'Customer') AS customer_name,
        c.phone AS customer_phone,
        CASE
          WHEN p.payment_provider = 'manual_override' THEN 'Manual Payment'
          ELSE opa.merchant_name
        END AS merchant_name,
        COALESCE(p.payment_provider, 'v5pay') AS provider,
        CASE
          WHEN p.payment_provider = 'manual_override' THEN 'manual'
          ELSE COALESCE(opa.mode, 'sandbox')
        END AS mode,
        COALESCE(p.payment_method, 'qrph') AS payment_method,
        NULL::VARCHAR AS merchant_order_no,
        NULL::VARCHAR AS provider_trans_id,
        p.reference_number,
        p.amount,
        'PHP' AS currency,
        p.status,
        CASE
          WHEN p.payment_provider = 'manual_override' THEN COALESCE(
            (
              SELECT spl.response_summary
              FROM station_payment_logs spl
              WHERE spl.order_id = p.order_id AND spl.event_type = 'manual_release'
              ORDER BY spl.created_at DESC, spl.id DESC
              LIMIT 1
            ),
            'Operator manual payment release'
          )
          ELSE NULL::TEXT
        END AS summary,
        p.paid_at,
        NULL::TIMESTAMP WITH TIME ZONE AS expires_at,
        COALESCE(p.created_at, p.paid_at) AS created_at
      FROM payments p
      LEFT JOIN orders o ON o.id = p.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(p.station_id)
      LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
      WHERE COALESCE(p.operator_id, o.operator_id, s.operator_id) = $1
        AND p.status = 'paid'
        AND (
          p.payment_provider = 'manual_override'
          OR NOT EXISTS (
            SELECT 1 FROM payment_attempts pa2
            WHERE pa2.order_id = p.order_id AND pa2.status = 'paid'
          )
        )
    )
  `;

  const filterParams = [opId];
  const filterConds = [];

  if (cleanStationId) {
    filterParams.push(cleanStationId);
    filterConds.push(`UPPER(station_id) = $${filterParams.length}`);
  }
  if (cleanStatus) {
    filterParams.push(cleanStatus);
    filterConds.push(`LOWER(status) = $${filterParams.length}`);
  }
  if (cleanStartDate) {
    filterParams.push(cleanStartDate);
    filterConds.push(
      `DATE(COALESCE(paid_at, created_at) AT TIME ZONE 'Asia/Manila') >= $${filterParams.length}::date`
    );
  }
  if (cleanEndDate) {
    filterParams.push(cleanEndDate);
    filterConds.push(
      `DATE(COALESCE(paid_at, created_at) AT TIME ZONE 'Asia/Manila') <= $${filterParams.length}::date`
    );
  }
  if (cleanSearch) {
    filterParams.push(`%${cleanSearch}%`);
    const pIdx = `$${filterParams.length}`;
    filterConds.push(
      `(order_id ILIKE ${pIdx}
        OR COALESCE(merchant_order_no, '') ILIKE ${pIdx}
        OR COALESCE(provider_trans_id, '') ILIKE ${pIdx}
        OR COALESCE(reference_number, '') ILIKE ${pIdx}
        OR COALESCE(customer_name, '') ILIKE ${pIdx}
        OR COALESCE(station_name, '') ILIKE ${pIdx})`
    );
  }

  const whereClause = filterConds.length > 0 ? `WHERE ${filterConds.join(' AND ')}` : '';

  const countRes = await query(
    `${baseCteSql}
     SELECT COUNT(*)::INT AS total_count
     FROM combined_records
     ${whereClause};`,
    filterParams
  );
  const total = Number((countRes.rows[0] && countRes.rows[0].total_count) || 0);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));

  const listParams = [...filterParams, safeLimit, offset];
  const limitIdx = filterParams.length + 1;
  const offsetIdx = filterParams.length + 2;

  const listRes = await query(
    `${baseCteSql}
     SELECT *
     FROM combined_records
     ${whereClause}
     ORDER BY COALESCE(paid_at, created_at) DESC, created_at DESC, record_id DESC
     LIMIT $${limitIdx} OFFSET $${offsetIdx};`,
    listParams
  );

  return {
    summary: {
      totalCollected: Number(paidKpi.total_collected || 0),
      paidCount: Number(paidKpi.paid_count || 0),
      pendingCount: Number(attemptKpi.pending_count || 0),
      failedOrExpiredCount: Number(attemptKpi.failed_or_expired_count || 0),
    },
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
    },
    records: listRes.rows.map((row) => ({
      recordId: row.record_id,
      source: row.source,
      orderId: row.order_id,
      stationId: row.station_id,
      stationName: row.station_name || row.station_id,
      customerName: row.customer_name || 'Customer',
      customerPhone: row.customer_phone || null,
      merchantName: row.merchant_name || null,
      provider: row.provider || 'v5pay',
      mode: row.mode || 'sandbox',
      paymentMethod: row.payment_method || 'qrph',
      merchantOrderNo: row.merchant_order_no || null,
      providerTransId: row.provider_trans_id || null,
      referenceNumber: row.reference_number || null,
      amount: Number(row.amount || 0),
      currency: row.currency || 'PHP',
      status: row.status,
      summary: row.summary || '',
      paidAt: row.paid_at || null,
      expiresAt: row.expires_at || null,
      createdAt: row.created_at,
    })),
  };
}
