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

export const ENV = {
  port: process.env.PORT || 5000,
  nodeEnv,
  databaseUrl: process.env.DATABASE_URL || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  jwtSecret,
  kioskApiKey,
  adminRegisterKey,
  superAdminBootstrapKey,
  credentialsEncryptionKey,
  publicApiBaseUrl: (process.env.PUBLIC_API_BASE_URL || '').replace(/\/+$/, ''),
};
