import { query } from '../config/db.js';
import { signJwt } from '../middleware/auth.js';
import { hashPassword, verifyPassword } from './authService.js';

// ==============================================================================
// SUPER ADMIN AUTHENTICATION SERVICE: adminAuthService.js
// Handles Super Admin table bootstrap, registration, login, and JWT issuance.
// ==============================================================================

let adminTablesPromise = null;

/**
 * Runs the idempotent Super Admin & governance DDL statements once.
 */
async function createAdminTablesInternal() {

  await query(`
    ALTER TABLE operators ADD COLUMN IF NOT EXISTS valid_until TIMESTAMP WITH TIME ZONE;
  `);
  await query(`
    ALTER TABLE operators ADD COLUMN IF NOT EXISTS username VARCHAR(50);
  `);
  await query(`
    ALTER TABLE operators ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;
  `);
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_operators_username_lower
      ON operators(LOWER(username))
      WHERE username IS NOT NULL;
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS super_admins (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      token_version INT NOT NULL DEFAULT 1,
      last_login_at TIMESTAMP WITH TIME ZONE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;`);
  await query(`CREATE INDEX IF NOT EXISTS idx_super_admins_email ON super_admins(email);`);

  await query(`
    CREATE TABLE IF NOT EXISTS operator_feature_settings (
      operator_id INT PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
      sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      epayment_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      updated_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS station_payment_gateways (
      id SERIAL PRIMARY KEY,
      station_id VARCHAR(50) UNIQUE NOT NULL REFERENCES locker_stations(id) ON DELETE CASCADE,
      provider VARCHAR(50) NOT NULL DEFAULT 'paymongo',
      mode VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      public_key VARCHAR(255),
      secret_key_encrypted TEXT,
      webhook_secret_encrypted TEXT,
      is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      configured_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_station_payment_gateways_station ON station_payment_gateways(station_id);`);

  await query(`
    CREATE TABLE IF NOT EXISTS operator_sms_gateways (
      id SERIAL PRIMARY KEY,
      operator_id INT UNIQUE NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
      provider VARCHAR(50) NOT NULL DEFAULT 'semaphore',
      sender_name VARCHAR(50),
      api_key_encrypted TEXT,
      is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      configured_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_operator_sms_gateways_op ON operator_sms_gateways(operator_id);`);

  await query(`
    CREATE TABLE IF NOT EXISTS sms_logs (
      id SERIAL PRIMARY KEY,
      operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
      order_id VARCHAR(50) REFERENCES orders(id) ON DELETE SET NULL,
      recipient_phone VARCHAR(30) NOT NULL,
      provider VARCHAR(50) NOT NULL,
      sender_name VARCHAR(50),
      message_body TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'queued',
      provider_response TEXT,
      sent_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_logs_op_sent ON sms_logs(operator_id, sent_at DESC);`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_logs_order ON sms_logs(order_id);`);

  await query(`
    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id SERIAL PRIMARY KEY,
      super_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
      action VARCHAR(100) NOT NULL,
      target_type VARCHAR(50),
      target_id VARCHAR(100),
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      ip_address VARCHAR(64),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin ON admin_audit_logs(super_admin_id);`);
  await query(`CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON admin_audit_logs(created_at DESC);`);

  await query(`
    CREATE TABLE IF NOT EXISTS platform_settings (
      key VARCHAR(80) PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS station_payment_logs (
      id SERIAL PRIMARY KEY,
      station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id) ON DELETE CASCADE,
      order_id VARCHAR(50) REFERENCES orders(id) ON DELETE SET NULL,
      provider VARCHAR(50) NOT NULL,
      mode VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      event_type VARCHAR(40) NOT NULL,
      status VARCHAR(20) NOT NULL,
      http_status INT,
      reference_id VARCHAR(120),
      response_summary TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_station_payment_logs_station_created
     ON station_payment_logs(station_id, created_at DESC);`
  );

  // Level 1 Operator V5Pay Merchant Accounts & Level 2 Station ePayment Links
  await query(`
    CREATE TABLE IF NOT EXISTS operator_payment_accounts (
      id SERIAL PRIMARY KEY,
      operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
      provider VARCHAR(50) NOT NULL DEFAULT 'v5pay',
      mode VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      merchant_name VARCHAR(150) NOT NULL,
      merchant_no VARCHAR(100) NOT NULL,
      app_key VARCHAR(255) NOT NULL,
      secret_key_encrypted TEXT NOT NULL,
      sign_type VARCHAR(20) NOT NULL DEFAULT 'HMAC-SHA256',
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_operator_payment_accounts_op
     ON operator_payment_accounts(operator_id);`
  );

  await query(`
    ALTER TABLE locker_stations
      ADD COLUMN IF NOT EXISTS payment_account_id INT REFERENCES operator_payment_accounts(id) ON DELETE SET NULL;
  `);
  await query(`
    ALTER TABLE locker_stations
      ADD COLUMN IF NOT EXISTS epayment_enabled BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  await query(`
    ALTER TABLE locker_stations
      ADD COLUMN IF NOT EXISTS device_token_hash VARCHAR(64);
  `);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_locker_stations_payment_account
     ON locker_stations(payment_account_id);`
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_locker_stations_device_token
     ON locker_stations(device_token_hash);`
  );

  await query(`
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_token VARCHAR(64);
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS payment_attempts (
      id SERIAL PRIMARY KEY,
      order_id VARCHAR(50) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id) ON DELETE CASCADE,
      operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
      payment_account_id INT REFERENCES operator_payment_accounts(id) ON DELETE SET NULL,
      provider VARCHAR(50) NOT NULL DEFAULT 'v5pay',
      mode VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      product_type VARCHAR(50) NOT NULL DEFAULT 'QRPH_GCASH',
      channel VARCHAR(20) NOT NULL DEFAULT 'kiosk',
      merchant_order_no VARCHAR(45) UNIQUE NOT NULL,
      provider_trans_id VARCHAR(120),
      amount NUMERIC(10,2) NOT NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'PHP',
      status VARCHAR(20) NOT NULL DEFAULT 'waiting',
      qr_code TEXT,
      qr_code_url TEXT,
      deep_link TEXT,
      payment_link TEXT,
      expires_at TIMESTAMP WITH TIME ZONE,
      paid_at TIMESTAMP WITH TIME ZONE,
      raw_response_summary TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_payment_attempts_order
     ON payment_attempts(order_id, created_at DESC);`
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_payment_attempts_merchant_order
     ON payment_attempts(merchant_order_no);`
  );
  await query(`
    ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS channel VARCHAR(20) NOT NULL DEFAULT 'kiosk';
  `);
  await query(`
    ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_link TEXT;
  `);

  await query(`
    ALTER TABLE payments ALTER COLUMN payment_provider SET DEFAULT 'v5pay';
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS station_media_ads (
      id SERIAL PRIMARY KEY,
      operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
      station_id VARCHAR(50) REFERENCES locker_stations(id) ON DELETE CASCADE,
      title VARCHAR(150) NOT NULL,
      media_type VARCHAR(10) NOT NULL,
      media_url TEXT NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      file_size_bytes BIGINT NOT NULL DEFAULT 0,
      display_duration_sec INT NOT NULL DEFAULT 8,
      sort_order INT NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_station_media_ads_op
     ON station_media_ads(operator_id, sort_order ASC, created_at DESC);`
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_station_media_ads_station
     ON station_media_ads(station_id, is_active);`
  );
}

/**
 * Ensures all Super Admin & governance tables exist in PostgreSQL idempotently.
 * Uses a shared module-level promise so concurrent cold-start requests wait
 * on a single DDL initialization rather than racing CREATE TABLE statements.
 */
export async function ensureAdminTables() {
  if (!adminTablesPromise) {
    adminTablesPromise = createAdminTablesInternal().catch((err) => {
      adminTablesPromise = null;
      throw err;
    });
  }
  return adminTablesPromise;
}

const SUPER_ADMIN_JWT_TTL_SECONDS = 6 * 60 * 60; // 6 hours for privileged Super Admin sessions

/**
 * Generates a signed HS256 JWT session token for a Super Admin.
 */
export function generateAdminSessionToken(adminId, tokenVersion = 1) {
  return signJwt(
    {
      id: Number(adminId),
      role: 'super_admin',
      tokenVersion: Number(tokenVersion || 1),
    },
    SUPER_ADMIN_JWT_TTL_SECONDS
  );
}

/**
 * Registers the initial Super Admin account (protected by SUPER_ADMIN_BOOTSTRAP_KEY).
 * Permanently locks itself with 403 Forbidden once at least one Super Admin exists.
 */
export async function registerSuperAdmin({ name, email, password }) {
  await ensureAdminTables();

  const countRes = await query('SELECT COUNT(*) FROM super_admins');
  const existingCount = Number((countRes.rows && countRes.rows[0] && countRes.rows[0].count) || 0);
  if (existingCount > 0) {
    const error = new Error('Forbidden: Super Admin registration is locked once an administrator exists.');
    error.statusCode = 403;
    throw error;
  }

  const normalizedEmail = email.trim().toLowerCase();
  const cleanName = name.trim();

  const existingCheck = await query(
    'SELECT id FROM super_admins WHERE LOWER(email) = $1 LIMIT 1',
    [normalizedEmail]
  );
  if (existingCheck.rows.length > 0) {
    const error = new Error('A super admin account with this email already exists');
    error.statusCode = 409;
    throw error;
  }

  const passwordHash = hashPassword(password);

  const insertResult = await query(
    `INSERT INTO super_admins (name, email, password_hash, status)
     VALUES ($1, $2, $3, 'active')
     RETURNING id, name, email, status, token_version, created_at, updated_at`,
    [cleanName, normalizedEmail, passwordHash]
  );

  const newAdmin = insertResult.rows[0];
  const token = generateAdminSessionToken(newAdmin.id, newAdmin.token_version);

  return {
    admin: {
      id: newAdmin.id,
      name: newAdmin.name,
      email: newAdmin.email,
      status: newAdmin.status,
      role: 'super_admin',
      createdAt: newAdmin.created_at,
    },
    token,
  };
}

/**
 * Authenticates a Super Admin by email and password.
 */
export async function authenticateSuperAdmin(email, password) {
  await ensureAdminTables();

  const normalizedEmail = email.trim().toLowerCase();

  const adminResult = await query(
    `SELECT id, name, email, password_hash, status, token_version, last_login_at
     FROM super_admins
     WHERE LOWER(email) = $1
     LIMIT 1`,
    [normalizedEmail]
  );

  if (adminResult.rows.length === 0) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const admin = adminResult.rows[0];

  if (admin.status !== 'active') {
    const error = new Error(`Super admin account is ${admin.status}. Access denied.`);
    error.statusCode = 403;
    throw error;
  }

  const isPasswordValid = verifyPassword(password, admin.password_hash);
  if (!isPasswordValid) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const now = new Date();
  await query(
    'UPDATE super_admins SET last_login_at = $1, updated_at = $1 WHERE id = $2',
    [now, admin.id]
  );

  const token = generateAdminSessionToken(admin.id, admin.token_version);

  return {
    admin: {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      status: admin.status,
      role: 'super_admin',
      lastLoginAt: now,
    },
    token,
  };
}

/**
 * Retrieves a Super Admin profile by primary key ID.
 */
export async function getSuperAdminById(adminId) {
  await ensureAdminTables();

  const result = await query(
    `SELECT id, name, email, status, last_login_at, created_at
     FROM super_admins
     WHERE id = $1
     LIMIT 1`,
    [adminId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const row = result.rows[0];
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    status: row.status,
    role: 'super_admin',
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}
