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
  if (!ENV.jwtSecret) {
    throw new Error('JWT_SECRET is not configured. Cannot sign session token.');
  }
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
    if (!ENV.jwtSecret || !token || typeof token !== 'string') return null;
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
 * Exported so route handlers with optional JWT auth (like GET /api/orders/:id) can enforce live status checks.
 */
export async function verifyActiveAccountStatus(payload) {
  let tableSql = '';
  if (payload.role === 'operator') {
    tableSql = 'SELECT status, token_version, valid_until FROM operators WHERE id = $1 LIMIT 1';
  } else if (payload.role === 'super_admin') {
    tableSql = 'SELECT status, token_version FROM super_admins WHERE id = $1 LIMIT 1';
  } else if (payload.role === 'rider') {
    tableSql = 'SELECT status, token_version, operator_id FROM riders WHERE id = $1 LIMIT 1';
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
  const dbTokenVersion = Number(row.token_version || 1);
  const jwtTokenVersion =
    payload.tokenVersion === undefined || payload.tokenVersion === null
      ? 1
      : Number(payload.tokenVersion);

  if (!Number.isFinite(jwtTokenVersion) || jwtTokenVersion !== dbTokenVersion) {
    return {
      ok: false,
      statusCode: 401,
      code: 'SESSION_REVOKED',
      message: 'Session has been revoked or password was reset. Please log in again.',
    };
  }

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
      code: 'ACCOUNT_DISABLED',
      message: 'Subscription has expired. Access denied.',
    };
  }

  const accountStatus = row.status;
  if (accountStatus !== 'active') {
    return {
      ok: false,
      statusCode: 403,
      code: 'ACCOUNT_DISABLED',
      message: `Account is ${accountStatus}. Access denied.`,
    };
  }

  let operatorId = null;
  if (payload.role === 'rider') {
    // Fail closed: every rider must belong to an active operator account.
    if (row.operator_id === null || row.operator_id === undefined) {
      return {
        ok: false,
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'Forbidden: Rider account is not assigned to an operator.',
      };
    }

    operatorId = Number(row.operator_id);
    if (!Number.isInteger(operatorId) || operatorId <= 0) {
      return {
        ok: false,
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'Forbidden: Rider account has an invalid operator assignment.',
      };
    }

    const parentOpRes = await query(
      'SELECT status, valid_until FROM operators WHERE id = $1 LIMIT 1',
      [operatorId]
    );
    if (!parentOpRes.rows || parentOpRes.rows.length === 0) {
      return {
        ok: false,
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'Forbidden: Assigned operator account not found.',
      };
    }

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
        code: 'ACCOUNT_DISABLED',
        message: 'Operator subscription has expired. Access denied.',
      };
    }
    if (parentOp.status !== 'active') {
      return {
        ok: false,
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: `Operator account is ${parentOp.status}. Access denied.`,
      };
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
          code: statusCheck.code || undefined,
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

let stationDeviceTokenColumnPromise = null;

async function ensureStationDeviceTokenColumn() {
  if (!stationDeviceTokenColumnPromise) {
    stationDeviceTokenColumnPromise = query(
      'ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS device_token_hash VARCHAR(64);'
    ).catch((err) => {
      stationDeviceTokenColumnPromise = null;
      throw err;
    });
  }
  return stationDeviceTokenColumnPromise;
}

function extractTargetStationId(req, includeIdParam) {
  if (req.params && req.params.stationId) {
    return String(req.params.stationId).trim().toUpperCase();
  }
  if (includeIdParam && req.params && req.params.id) {
    return String(req.params.id).trim().toUpperCase();
  }
  if (req.body && req.body.stationId) {
    return String(req.body.stationId).trim().toUpperCase();
  }
  return null;
}

/**
 * Authenticates a bound kiosk station via its per-station `x-station-token` header.
 * Works like Express session lookup: hashes the incoming secret with SHA-256,
 * finds the matching BOUND_ACTIVE station row, and blocks cross-station requests (403).
 */
async function authenticateStationToken(req, { includeIdParam = false } = {}) {
  const stationToken = (req.get('x-station-token') || '').trim();
  if (!stationToken) {
    return null;
  }

  await ensureStationDeviceTokenColumn();

  const tokenHash = crypto.createHash('sha256').update(stationToken).digest('hex');
  const result = await query(
    `SELECT id, name, operator_id, binding_status, status
     FROM locker_stations
     WHERE device_token_hash = $1
       AND binding_status = 'BOUND_ACTIVE'
     LIMIT 1;`,
    [tokenHash]
  );

  if (!result.rows || result.rows.length === 0) {
    return {
      ok: false,
      statusCode: 401,
      message: 'Unauthorized: Invalid or revoked station device token.',
    };
  }

  const station = result.rows[0];
  const requestedStationId = extractTargetStationId(req, includeIdParam);
  if (
    requestedStationId &&
    requestedStationId !== String(station.id || '').trim().toUpperCase()
  ) {
    return {
      ok: false,
      statusCode: 403,
      message: 'Forbidden: Station token is not authorized for the target stationId.',
    };
  }

  return { ok: true, station };
}

async function isStationAlreadyBound(stationId) {
  if (!stationId) {
    return false;
  }
  await ensureStationDeviceTokenColumn();
  const res = await query(
    `SELECT binding_status
     FROM locker_stations
     WHERE UPPER(id) = UPPER($1)
     LIMIT 1;`,
    [String(stationId).trim().toUpperCase()]
  );
  if (!res.rows || res.rows.length === 0) {
    return false;
  }
  return res.rows[0].binding_status === 'BOUND_ACTIVE';
}

function hasValidStaticKioskKey(req) {
  const providedKey = (req.get('x-kiosk-key') || '').trim();
  return Boolean(ENV.kioskApiKey && providedKey && safeEqual(providedKey, ENV.kioskApiKey));
}

/**
 * Middleware: Requires a bound station's per-station `x-station-token`.
 * Rejects static `x-kiosk-key` on operational kiosk routes.
 */
export async function requireKioskAuth(req, res, next) {
  try {
    const stationAuth = await authenticateStationToken(req, { includeIdParam: false });
    if (!stationAuth) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized kiosk device request. Station device token is required.',
      });
    }
    if (!stationAuth.ok) {
      return res.status(stationAuth.statusCode).json({
        success: false,
        message: stationAuth.message,
      });
    }

    req.station = stationAuth.station;
    req.isKiosk = true;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Middleware: Allows `x-station-token` for bound kiosks, or static `x-kiosk-key`
 * strictly for initial unbound registration/pairing (sync, pair-confirm, pair-decline, setup PIN).
 */
export async function requireKioskPairingAuth(req, res, next) {
  try {
    const stationAuth = await authenticateStationToken(req, { includeIdParam: false });
    if (stationAuth) {
      if (!stationAuth.ok) {
        return res.status(stationAuth.statusCode).json({
          success: false,
          message: stationAuth.message,
        });
      }
      req.station = stationAuth.station;
      req.isKiosk = true;
      return next();
    }

    if (!hasValidStaticKioskKey(req)) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized kiosk device request.',
      });
    }

    const targetStationId = extractTargetStationId(req, false);
    if (targetStationId && (await isStationAlreadyBound(targetStationId))) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized: Bound stations must authenticate with x-station-token.',
      });
    }

    req.isKiosk = true;
    return next();
  } catch (err) {
    return next(err);
  }
}

function createOperatorOrKioskMiddleware({ allowUnboundPairingKey = false } = {}) {
  return async function (req, res, next) {
    try {
      const stationAuth = await authenticateStationToken(req, { includeIdParam: true });
      if (stationAuth) {
        if (!stationAuth.ok) {
          return res.status(stationAuth.statusCode).json({
            success: false,
            message: stationAuth.message,
          });
        }
        req.station = stationAuth.station;
        req.isKiosk = true;
        return next();
      }

      if (allowUnboundPairingKey && hasValidStaticKioskKey(req)) {
        const targetStationId = extractTargetStationId(req, true);
        if (targetStationId && (await isStationAlreadyBound(targetStationId))) {
          return res.status(401).json({
            success: false,
            message: 'Unauthorized: Bound stations must authenticate with x-station-token.',
          });
        }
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

      const statusCheck = await verifyActiveAccountStatus(payload);
      if (!statusCheck.ok) {
        return res.status(statusCheck.statusCode).json({
          success: false,
          code: statusCheck.code || undefined,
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
 * Middleware: Accepts either a valid active Operator/Rider/Admin JWT OR a bound station `x-station-token`.
 */
export const requireOperatorOrKiosk = createOperatorOrKioskMiddleware({
  allowUnboundPairingKey: false,
});

/**
 * Middleware: Accepts active JWT, bound `x-station-token`, or `x-kiosk-key` while unbound during pairing.
 */
export const requireOperatorOrKioskPairing = createOperatorOrKioskMiddleware({
  allowUnboundPairingKey: true,
});

/**
 * Middleware: Protects initial Super Admin bootstrap behind a dedicated `SUPER_ADMIN_BOOTSTRAP_KEY`.
 * Never shares the operator/rider `ADMIN_REGISTER_KEY`.
 */
export function requireSuperAdminBootstrapKey(req, res, next) {
  const providedKey =
    req.get('x-super-admin-bootstrap-key') ||
    req.get('x-admin-register-key') ||
    '';

  if (
    ENV.superAdminBootstrapKey &&
    providedKey &&
    safeEqual(providedKey, ENV.superAdminBootstrapKey)
  ) {
    return next();
  }

  return res.status(403).json({
    success: false,
    message: 'Super Admin registration requires a valid bootstrap key.',
  });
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
          code: statusCheck.code || undefined,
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
