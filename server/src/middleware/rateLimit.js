import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

function buildStationIpKey(req) {
  const clientIp = ipKeyGenerator(req.ip || '127.0.0.1');
  const rawStation =
    (req.body && req.body.stationId) ||
    (req.params && req.params.stationId) ||
    req.headers['x-station-id'] ||
    'unknown';
  const stationId = String(rawStation).trim().toUpperCase().slice(0, 64);
  return `${clientIp}:${stationId}`;
}

function buildOrderIpKey(req) {
  const clientIp = ipKeyGenerator(req.ip || '127.0.0.1');
  const orderId = String((req.params && req.params.id) || 'unknown')
    .trim()
    .toUpperCase()
    .slice(0, 64);
  return `${clientIp}:${orderId}`;
}

function createJsonRateLimiter({
  windowMs,
  limit,
  message,
  keyGenerator,
  skipSuccessfulRequests = false,
}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests,
    keyGenerator,
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        message,
      });
    },
  });
}

// Login brute-force protection (per IP; ignores successful logins so legitimate testers/operators aren't locked out)
export const loginRateLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Please wait 15 minutes and try again.',
});

// Admin registration brute-force protection (per IP)
export const adminRegisterRateLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: 'Too many admin registration attempts. Please try again later.',
});

// Kiosk claim PIN, face verification, and master technician PIN brute-force protection (per IP + station)
export const kioskVerifyRateLimiter = createJsonRateLimiter({
  windowMs: 60 * 1000,
  limit: 12,
  keyGenerator: buildStationIpKey,
  message: 'Too many verification attempts. Please wait 1 minute and try again.',
});

// Public tracker QR payment initialization limit (per IP + order)
export const publicPaymentInitRateLimiter = createJsonRateLimiter({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  keyGenerator: buildOrderIpKey,
  message: 'Too many payment initialization requests. Please wait a few minutes and retry.',
});

// Super Admin test SMS abuse/cost limit (per IP)
export const testSmsRateLimiter = createJsonRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: 'Too many test SMS requests. Please wait before sending more test messages.',
});
