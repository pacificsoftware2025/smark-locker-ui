import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

let jwtSecret = process.env.JWT_SECRET || '';
let kioskApiKey = process.env.KIOSK_API_KEY || '';

if (!isProd) {
  if (!jwtSecret) {
    jwtSecret = 'sll-dev-jwt-secret-local-only';
  }
  if (!kioskApiKey) {
    kioskApiKey = 'ff81e865f7da27c4503f8d2fb31827f9';
  }
}

if (isProd && (!jwtSecret || !kioskApiKey)) {
  throw new Error('FATAL: JWT_SECRET and KIOSK_API_KEY must be set in production environment.');
}

export const ENV = {
  port: process.env.PORT || 5000,
  nodeEnv,
  databaseUrl: process.env.DATABASE_URL || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  jwtSecret,
  kioskApiKey,
  adminRegisterKey: process.env.ADMIN_REGISTER_KEY || '',
  publicApiBaseUrl: (process.env.PUBLIC_API_BASE_URL || '').replace(/\/+$/, ''),
};
