import crypto from 'crypto';

// ==============================================================================
// V5PAY CRYPTOGRAPHIC SIGNING UTILITY: v5paySign.js
// Implements V5Pay ASCII-sorted parameter serialization, MD5 / HMAC-SHA256
// request signing, and constant-time signature verification.
// ==============================================================================

/**
 * Returns the V5Pay API base URL for the configured gateway mode.
 * Live -> https://api.v5pay.com ; Sandbox/UAT -> https://api-uat.v5pay.com
 */
export function getV5PayBaseUrl(mode) {
  const cleanMode = String(mode || '').trim().toLowerCase();
  if (cleanMode === 'live') {
    return 'https://api.v5pay.com';
  }
  return 'https://api-uat.v5pay.com';
}

/**
 * Builds the canonical V5Pay plainText string from payload parameters:
 * - Excludes 'sign' and any keys listed in excludeKeys
 * - Excludes keys with null, undefined, or empty string ('') values
 * - Sorts keys in strict ascending ASCII code order (no localeCompare)
 * - Joins key=value with '&' using exact values without URL-encoding
 */
export function buildV5PayPlainText(params, excludeKeys = []) {
  if (!params || typeof params !== 'object') {
    return '';
  }

  const excluded = new Set(['sign']);
  if (Array.isArray(excludeKeys)) {
    for (const key of excludeKeys) {
      if (key !== null && key !== undefined) {
        excluded.add(String(key));
      }
    }
  }

  const keys = Object.keys(params)
    .filter((key) => {
      if (excluded.has(key)) return false;
      const val = params[key];
      return val !== null && val !== undefined && val !== '';
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return keys.map((key) => `${key}=${params[key]}`).join('&');
}

/**
 * Computes the V5Pay signature over params using secretKey.
 * - MD5 (default): lowercase hex of MD5(plainText + secretKey)
 * - HMAC-SHA256: lowercase hex of HMAC_SHA256(key=secretKey, message=plainText)
 */
export function signV5PayParams(params, secretKey, signType = 'MD5', excludeKeys = []) {
  const secret = String(secretKey ?? '');
  if (!secret) {
    throw new Error('V5Pay secretKey is required for signing.');
  }

  const cleanType = String(signType || 'MD5').trim().toUpperCase();
  const plainText = buildV5PayPlainText(params, excludeKeys);

  if (cleanType === 'HMAC-SHA256') {
    return crypto
      .createHmac('sha256', secret)
      .update(plainText, 'utf8')
      .digest('hex')
      .toLowerCase();
  }

  if (cleanType === 'MD5') {
    return crypto
      .createHash('md5')
      .update(plainText + secret, 'utf8')
      .digest('hex')
      .toLowerCase();
  }

  throw new Error(`Unsupported V5Pay signType: ${cleanType}. Must be MD5 or HMAC-SHA256.`);
}

/**
 * Verifies an incoming V5Pay payload's `sign` field using constant-time comparison.
 * Returns false safely when `sign` is missing, malformed, or mismatches.
 */
export function verifyV5PaySignature(payload, secretKey, signType = 'MD5', excludeKeys = []) {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  if (!payload.sign || typeof payload.sign !== 'string') {
    return false;
  }

  const secret = String(secretKey ?? '');
  if (!secret) {
    return false;
  }

  const incomingHex = payload.sign.trim().toLowerCase();
  if (!incomingHex || !/^[0-9a-f]+$/.test(incomingHex)) {
    return false;
  }

  try {
    const expectedHex = signV5PayParams(payload, secret, signType, excludeKeys);
    const incomingBuf = Buffer.from(incomingHex, 'utf8');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');

    if (incomingBuf.length !== expectedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(incomingBuf, expectedBuf);
  } catch {
    return false;
  }
}
