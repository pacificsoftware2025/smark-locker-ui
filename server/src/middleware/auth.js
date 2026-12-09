import crypto from 'crypto';
import { ENV } from '../config/env.js';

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
 * Middleware: Requires a valid Operator or Rider JWT.
 * Usage: requireAuth() or requireAuth('operator') or requireAuth('operator', 'rider')
 */
export function requireAuth(...allowedRoles) {
  return function (req, res, next) {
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

    req.user = payload;
    next();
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
 * Middleware: Accepts either a valid Operator/Rider JWT OR a valid Kiosk key.
 */
export function requireOperatorOrKiosk(req, res, next) {
  const providedKey = req.get('x-kiosk-key') || '';
  if (providedKey && safeEqual(providedKey, ENV.kioskApiKey)) {
    req.isKiosk = true;
    return next();
  }

  const token = extractBearerToken(req);
  const payload = verifyJwt(token);
  if (payload && payload.id && payload.role) {
    req.user = payload;
    return next();
  }

  return res.status(401).json({
    success: false,
    message: 'Unauthorized: Authentication required.',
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
 * Requires either `x-admin-register-key` (matching ADMIN_REGISTER_KEY) or an authenticated operator JWT.
 */
export function requireAdminRegisterAccess(req, res, next) {
  const regKey = req.get('x-admin-register-key') || '';
  if (ENV.adminRegisterKey && regKey && safeEqual(regKey, ENV.adminRegisterKey)) {
    return next();
  }

  const token = extractBearerToken(req);
  const payload = verifyJwt(token);
  if (payload && payload.role === 'operator') {
    req.user = payload;
    return next();
  }

  return res.status(403).json({
    success: false,
    message: 'Registration requires administrator authorization.',
  });
}
