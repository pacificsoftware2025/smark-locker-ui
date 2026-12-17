import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

// Read security secrets strictly from environment variables (never hardcode fallback secrets in source code).
const jwtSecret = (process.env.JWT_SECRET || '').trim();
const kioskApiKey = (process.env.KIOSK_API_KEY || '').trim();
const adminRegisterKey = (process.env.ADMIN_REGISTER_KEY || '').trim();
const superAdminBootstrapKey = (process.env.SUPER_ADMIN_BOOTSTRAP_KEY || '').trim();
const credentialsEncryptionKey = (process.env.CREDENTIALS_ENCRYPTION_KEY || '').trim();

if (isProd && (!jwtSecret || !kioskApiKey || !credentialsEncryptionKey)) {
  throw new Error(
    'FATAL: JWT_SECRET, KIOSK_API_KEY, and CREDENTIALS_ENCRYPTION_KEY must be set in production environment.'
  );
}

if (!isProd && (!jwtSecret || !kioskApiKey)) {
  console.warn(
    '[ENV Warning] JWT_SECRET or KIOSK_API_KEY is not set. Protected routes will reject requests until configured in server/.env.'
  );
}

function parseOriginUrl(rawValue) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

function buildAllowedTrackerOrigins() {
  const configured = [
    process.env.TRACKER_ORIGIN,
    process.env.SMART_LOCKER_WEB_URL,
    ...(process.env.ALLOWED_TRACKER_ORIGINS || '').split(','),
  ];
  const defaults = ['https://smart-locker-test.netlify.app'];
  if (!isProd) {
    defaults.push(
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:3000',
      'http://localhost:5000',
      'http://127.0.0.1:5173'
    );
  }
  const uniqueOrigins = new Set();
  for (const candidate of [...configured, ...defaults]) {
    const parsed = parseOriginUrl(candidate);
    if (parsed) {
      uniqueOrigins.add(parsed);
    }
  }
  return Array.from(uniqueOrigins);
}

function buildAllowedCorsOrigins() {
  const rawCors = (process.env.CORS_ORIGIN || '').trim();
  const hasExplicitCors = rawCors !== '' && rawCors !== '*';

  if (!isProd && !hasExplicitCors) {
    return '*';
  }

  if (isProd && !hasExplicitCors) {
    console.warn(
      '[ENV Warning] CORS_ORIGIN must be explicitly set to allowed origins in production. Wildcard "*" is disabled.'
    );
  }

  const candidates = [];
  if (hasExplicitCors) {
    candidates.push(...rawCors.split(','));
  } else {
    candidates.push(
      process.env.TRACKER_ORIGIN,
      process.env.SMART_LOCKER_WEB_URL,
      process.env.ADMIN_ORIGIN,
      ...(process.env.ALLOWED_TRACKER_ORIGINS || '').split(','),
      'https://smart-locker-test.netlify.app'
    );
  }

  const uniqueOrigins = new Set();
  for (const candidate of candidates) {
    const parsed = parseOriginUrl(candidate);
    if (parsed) {
      uniqueOrigins.add(parsed);
    }
  }
  return Array.from(uniqueOrigins);
}

export const ENV = {
  port: process.env.PORT || 5000,
  nodeEnv,
  databaseUrl: process.env.DATABASE_URL || '',
  corsOrigin: buildAllowedCorsOrigins(),
  jwtSecret,
  kioskApiKey,
  adminRegisterKey,
  superAdminBootstrapKey,
  credentialsEncryptionKey,
  publicApiBaseUrl: (process.env.PUBLIC_API_BASE_URL || '').replace(/\/+$/, ''),
  allowedTrackerOrigins: buildAllowedTrackerOrigins(),
};
