import crypto from 'crypto';
import { ENV } from '../config/env.js';
import { query } from '../config/db.js';
import { syncExpiredOperators } from '../services/authService.js';

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  let str = String(input).replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64').toString('utf8');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs an HS256 JWT token using Node's built-in crypto module.
 */
export function signJwt(payload, expiresInSeconds = 7 * 24 * 60 * 60) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      ...payload,
      iat: now,
      exp: now + expiresInSeconds,
    })
  );
  const signature = crypto
    .createHmac('sha256', ENV.jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${header}.${body}.${signature}`;
}

/**
 * Verifies an HS256 JWT token and returns the decoded payload, or null if invalid/expired.
 */
export function verifyJwt(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [header, body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', ENV.jwtSecret)
      .update(`${header}.${body}`)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    if (!safeEqual(sig, expectedSig)) return null;

    const parsedHeader = JSON.parse(base64UrlDecode(header));
    if (!parsedHeader || parsedHeader.alg !== 'HS256') return null;

    const payload = JSON.parse(base64UrlDecode(body));
    const now = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp < now) return null;

    return payload;
  } catch (err) {
    return null;
  }
}

export function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

/**
 * Verifies in PostgreSQL that the authenticated JWT account still exists and is 'active'.
 */
async function verifyActiveAccountStatus(payload) {
  let tableSql = '';
  if (payload.role === 'operator') {
    tableSql = 'SELECT status, valid_until FROM operators WHERE id = $1 LIMIT 1';
  } else if (payload.role === 'super_admin') {
    tableSql = 'SELECT status FROM super_admins WHERE id = $1 LIMIT 1';
  } else if (payload.role === 'rider') {
    tableSql = 'SELECT status, operator_id FROM riders WHERE id = $1 LIMIT 1';
  } else {
    return {
      ok: false,
      statusCode: 403,
      message: 'Forbidden: Insufficient permissions for this action.',
    };
  }

  const userId = Number(payload.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return {
      ok: false,
      statusCode: 401,
      message: 'Unauthorized: Valid authentication token is required.',
    };
  }

  const result = await query(tableSql, [userId]);
  if (!result.rows || result.rows.length === 0) {
    return {
      ok: false,
      statusCode: 401,
      message: 'Unauthorized: Account not found.',
    };
  }

  const row = result.rows[0];
  if (
    payload.role === 'operator' &&
    row.status === 'active' &&
    row.valid_until &&
    new Date(row.valid_until).getTime() <= Date.now()
  ) {
    await syncExpiredOperators(userId);
    return {
      ok: false,
      statusCode: 403,
      message: 'Subscription has expired. Access denied.',
    };
  }

  const accountStatus = row.status;
  if (accountStatus !== 'active') {
    return {
      ok: false,
      statusCode: 403,
      message: `Account is ${accountStatus}. Access denied.`,
    };
  }

  let operatorId = null;
  if (payload.role === 'rider' && row.operator_id !== null && row.operator_id !== undefined) {
    operatorId = Number(row.operator_id);
    const parentOpRes = await query(
      'SELECT status, valid_until FROM operators WHERE id = $1 LIMIT 1',
      [operatorId]
    );
    if (parentOpRes.rows.length > 0) {
      const parentOp = parentOpRes.rows[0];
      if (
        parentOp.status === 'active' &&
        parentOp.valid_until &&
        new Date(parentOp.valid_until).getTime() <= Date.now()
      ) {
        await syncExpiredOperators(operatorId);
        return {
          ok: false,
          statusCode: 403,
          message: 'Operator subscription has expired. Access denied.',
        };
      }
      if (parentOp.status !== 'active') {
        return {
          ok: false,
          statusCode: 403,
          message: `Operator account is ${parentOp.status}. Access denied.`,
        };
      }
    }
  }

  return { ok: true, operatorId: operatorId };
}

/**
 * Middleware: Requires a valid, active Operator, Rider, or Super Admin JWT.
 * Usage: requireAuth() or requireAuth('operator') or requireAuth('operator', 'rider')
 */
export function requireAuth(...allowedRoles) {
  return async function (req, res, next) {
    const token = extractBearerToken(req);
    const payload = verifyJwt(token);

    if (!payload || !payload.id || !payload.role) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized: Valid authentication token is required.',
      });
    }

    if (allowedRoles.length > 0 && !allowedRoles.includes(payload.role)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Insufficient permissions for this action.',
      });
    }

    try {
      const statusCheck = await verifyActiveAccountStatus(payload);
      if (!statusCheck.ok) {
        return res.status(statusCheck.statusCode).json({
          success: false,
          message: statusCheck.message,
        });
      }

      req.user = {
        ...payload,
        operatorId: statusCheck.operatorId,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Middleware: Requires valid physical Kiosk device key (`x-kiosk-key`).
 */
export function requireKioskAuth(req, res, next) {
  const providedKey = req.get('x-kiosk-key') || '';
  if (!providedKey || !safeEqual(providedKey, ENV.kioskApiKey)) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized kiosk device request.',
    });
  }
  req.isKiosk = true;
  next();
}

/**
 * Middleware: Accepts either a valid active Operator/Rider JWT OR a valid Kiosk key.
 */
export async function requireOperatorOrKiosk(req, res, next) {
  const providedKey = req.get('x-kiosk-key') || '';
  if (providedKey && safeEqual(providedKey, ENV.kioskApiKey)) {
    req.isKiosk = true;
    return next();
  }

  const token = extractBearerToken(req);
  const payload = verifyJwt(token);
  if (!payload || !payload.id || !payload.role) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Authentication required.',
    });
  }

  try {
    const statusCheck = await verifyActiveAccountStatus(payload);
    if (!statusCheck.ok) {
      return res.status(statusCheck.statusCode).json({
        success: false,
        message: statusCheck.message,
      });
    }

    req.user = {
      ...payload,
      operatorId: statusCheck.operatorId,
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Middleware: Protects operator account registration strictly behind `x-admin-register-key`.
 */
export function requireOperatorRegisterKey(req, res, next) {
  const regKey = req.get('x-admin-register-key') || '';
  if (ENV.adminRegisterKey && regKey && safeEqual(regKey, ENV.adminRegisterKey)) {
    return next();
  }

  return res.status(403).json({
    success: false,
    message: 'Operator registration requires a valid administrator registration key.',
  });
}

/**
 * Middleware: Protects rider registration endpoints from open public self-registration.
 * Requires either `x-admin-register-key` (matching ADMIN_REGISTER_KEY) or an authenticated active operator JWT.
 */
export async function requireAdminRegisterAccess(req, res, next) {
  const regKey = req.get('x-admin-register-key') || '';
  if (ENV.adminRegisterKey && regKey && safeEqual(regKey, ENV.adminRegisterKey)) {
    return next();
  }

  const token = extractBearerToken(req);
  const payload = verifyJwt(token);
  if (payload && payload.role === 'operator') {
    try {
      const statusCheck = await verifyActiveAccountStatus(payload);
      if (!statusCheck.ok) {
        return res.status(statusCheck.statusCode).json({
          success: false,
          message: statusCheck.message,
        });
      }

      req.user = {
        ...payload,
        operatorId: statusCheck.operatorId,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  }

  return res.status(403).json({
    success: false,
    message: 'Registration requires administrator authorization.',
  });
}
