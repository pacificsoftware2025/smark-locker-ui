-- ==============================================================================
-- POSTGRESQL DATABASE SCHEMA: Smart Locker Kiosk & Laundry System
-- Compatible with Render Managed PostgreSQL
-- ==============================================================================

-- 1. Operators Table (Central Office & Branch Staff)
CREATE TABLE IF NOT EXISTS operators (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  username VARCHAR(50) UNIQUE,
  email VARCHAR(150) UNIQUE NOT NULL,
  phone VARCHAR(20),
  password_hash VARCHAR(255) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  token_version INT NOT NULL DEFAULT 1,
  valid_until TIMESTAMP WITH TIME ZONE,
  last_login_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE operators ADD COLUMN IF NOT EXISTS valid_until TIMESTAMP WITH TIME ZONE;
ALTER TABLE operators ADD COLUMN IF NOT EXISTS username VARCHAR(50);
ALTER TABLE operators ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;
ALTER TABLE operators ADD COLUMN IF NOT EXISTS hotline_number VARCHAR(40);
ALTER TABLE operators ADD COLUMN IF NOT EXISTS support_hours VARCHAR(120);
ALTER TABLE operators ADD COLUMN IF NOT EXISTS business_address TEXT;
CREATE INDEX IF NOT EXISTS idx_operators_email ON operators(email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_operators_username_lower
  ON operators(LOWER(username))
  WHERE username IS NOT NULL;

-- Cleanup legacy circular foreign key column on operators if present
DROP INDEX IF EXISTS idx_operators_station;
ALTER TABLE operators DROP COLUMN IF EXISTS locker_station_id;

-- 1B. Operator Payment Accounts (Level 1 V5Pay Merchant Binding per Operator)
CREATE TABLE IF NOT EXISTS operator_payment_accounts (
  id SERIAL PRIMARY KEY,
  operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  provider VARCHAR(50) NOT NULL DEFAULT 'v5pay',
  mode VARCHAR(20) NOT NULL DEFAULT 'sandbox', -- 'sandbox' or 'live'
  merchant_name VARCHAR(150) NOT NULL,
  merchant_no VARCHAR(100) NOT NULL,
  app_key VARCHAR(255) NOT NULL,
  secret_key_encrypted TEXT NOT NULL,
  sign_type VARCHAR(20) NOT NULL DEFAULT 'HMAC-SHA256', -- 'HMAC-SHA256' (default) or 'MD5'
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_operator_payment_accounts_op ON operator_payment_accounts(operator_id);

-- 2. Locker Stations (Physical Hubs — 1 Operator : Many Locker Stations)
CREATE TABLE IF NOT EXISTS locker_stations (
  id VARCHAR(50) PRIMARY KEY,                    -- e.g. 'CMH-01' or 'SLL-12901'
  name VARCHAR(150) NOT NULL,                    -- 'Central Mall Hub'
  address TEXT,
  total_compartments INT DEFAULT 16,
  status VARCHAR(20) DEFAULT 'online',           -- 'online', 'offline', 'maintenance'
  binding_status VARCHAR(30) DEFAULT 'UNBOUND', -- 'UNBOUND', 'PENDING_CONFIRMATION', 'BOUND_ACTIVE', 'UNREGISTERED'
  pairing_code VARCHAR(10),                      -- 6-digit verification key
  pairing_requested_at TIMESTAMP WITH TIME ZONE,
  device_token_hash VARCHAR(64),                 -- SHA-256 hash of per-station device token issued on pair-confirm
  operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
  payment_account_id INT REFERENCES operator_payment_accounts(id) ON DELETE SET NULL,
  epayment_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Migration helpers for locker_stations
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS binding_status VARCHAR(30) DEFAULT 'UNBOUND';
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS pairing_code VARCHAR(10);
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS pairing_requested_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS device_token_hash VARCHAR(64);
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE SET NULL;
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS payment_account_id INT REFERENCES operator_payment_accounts(id) ON DELETE SET NULL;
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS epayment_enabled BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_locker_stations_operator ON locker_stations(operator_id);
CREATE INDEX IF NOT EXISTS idx_locker_stations_payment_account ON locker_stations(payment_account_id);
CREATE INDEX IF NOT EXISTS idx_locker_stations_device_token ON locker_stations(device_token_hash);

-- 3. Locker Compartments (Physical Solenoid Door Slots)
CREATE TABLE IF NOT EXISTS locker_compartments (
  id SERIAL PRIMARY KEY,
  station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id) ON DELETE CASCADE,
  box_number VARCHAR(10) NOT NULL,               -- '01', '02', ..., '16'
  size VARCHAR(20) NOT NULL DEFAULT 'medium',     -- 'small', 'medium', 'large'
  status VARCHAR(20) NOT NULL DEFAULT 'available',-- 'available', 'occupied', 'maintenance'
  current_order_id VARCHAR(50),
  is_door_open BOOLEAN NOT NULL DEFAULT FALSE,
  door_sensor_updated_at TIMESTAMP WITH TIME ZONE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT unique_station_box UNIQUE (station_id, box_number)
);
ALTER TABLE locker_compartments ADD COLUMN IF NOT EXISTS is_door_open BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE locker_compartments ADD COLUMN IF NOT EXISTS door_sensor_updated_at TIMESTAMP WITH TIME ZONE;

-- 2B. Customers (Normalized Customer Directory)
CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(150),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2C. Order Preferences (Normalized Laundry Preferences per Order)
CREATE TABLE IF NOT EXISTS order_preferences (
  id SERIAL PRIMARY KEY,
  service_tier VARCHAR(100) NOT NULL,
  service_size VARCHAR(50) NOT NULL,
  temperature VARCHAR(20) DEFAULT 'Cold',
  special_instructions TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Laundry Orders (Central Junction & Fulfillment State)
CREATE TABLE IF NOT EXISTS orders (
  id VARCHAR(50) PRIMARY KEY,                    -- e.g. 'ORD-1001'
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  preference_id INTEGER REFERENCES order_preferences(id) ON DELETE SET NULL,
  station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id),
  operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
  compartment_number VARCHAR(10) NOT NULL,      -- e.g. '03'
  dropoff_box_number VARCHAR(10) NOT NULL,
  pickup_box_number VARCHAR(10),
  status VARCHAR(30) DEFAULT 'dropped_off',     -- 'dropped_off', 'in_transit', 'in_wash', 'ready_for_delivery', 'ready_for_pickup', 'completed', 'cancelled'
  claim_pin VARCHAR(10),                        -- 6-digit PIN generated when placed in pickup locker
  tracking_token VARCHAR(64),                   -- Secret per-order token embedded in QR link (?track=ORD&t=...)
  weight_kg NUMERIC(5,2),                       -- Measured weight at laundry facility
  amount NUMERIC(10,2),                         -- Billed price in PHP
  collected_at TIMESTAMP WITH TIME ZONE,        -- Rider collected from dropoff locker
  in_wash_at TIMESTAMP WITH TIME ZONE,          -- Operator weighed & started wash
  ready_for_delivery_at TIMESTAMP WITH TIME ZONE, -- Operator marked wash done / for delivery
  delivered_at TIMESTAMP WITH TIME ZONE,        -- Rider placed in pickup locker
  completed_at TIMESTAMP WITH TIME ZONE,        -- Customer paid & claimed from locker
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Migration helpers for existing tables
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS preference_id INTEGER REFERENCES order_preferences(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(5,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS amount NUMERIC(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_paid BOOLEAN DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS collected_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS in_wash_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ready_for_delivery_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_token VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_orders_operator_id ON orders(operator_id);
ALTER TABLE orders DROP COLUMN IF EXISTS fabric_softener;
ALTER TABLE orders DROP COLUMN IF EXISTS customer_name;
ALTER TABLE orders DROP COLUMN IF EXISTS customer_phone;
ALTER TABLE orders DROP COLUMN IF EXISTS service_tier;
ALTER TABLE orders DROP COLUMN IF EXISTS service_size;
ALTER TABLE orders DROP COLUMN IF EXISTS temperature;
ALTER TABLE orders DROP COLUMN IF EXISTS special_instructions;

-- 3B. Order Add-ons (1-to-Many Selected Add-ons & Quantities per Order)
CREATE TABLE IF NOT EXISTS order_addons (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(50) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  addon_id VARCHAR(80),
  addon_name VARCHAR(120) NOT NULL,
  category VARCHAR(50),
  unit_price NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  quantity INTEGER NOT NULL DEFAULT 1,
  line_total NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_order_addons_order_id ON order_addons(order_id);

-- 4. Dedicated Payments & Financial Audit Ledger (For Operator Analytics & KPIs)
CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(50) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id),
  operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
  amount NUMERIC(10,2) NOT NULL,               -- e.g. 210.00 PHP
  payment_method VARCHAR(50) DEFAULT 'gcash',  -- 'gcash', 'maya', 'qrph', 'cash'
  payment_provider VARCHAR(50) DEFAULT 'v5pay',
  reference_number VARCHAR(100) NOT NULL,       -- Transaction / OR number
  status VARCHAR(20) DEFAULT 'paid',            -- 'paid', 'refunded', 'failed'
  paid_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for lightning-fast queries
CREATE INDEX IF NOT EXISTS idx_compartments_station_status ON locker_compartments(station_id, status);
DROP INDEX IF EXISTS idx_orders_phone;
CREATE INDEX IF NOT EXISTS idx_orders_claim_pin ON orders(claim_pin);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_payments_station_id ON payments(station_id);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_payments_operator_id ON payments(operator_id);
CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments(paid_at);
ALTER TABLE payments ALTER COLUMN payment_provider SET DEFAULT 'v5pay';
CREATE INDEX IF NOT EXISTS idx_payments_method ON payments(payment_method);

-- 6. Riders Table (Delivery Van Drivers & Field Operations Staff)
CREATE TABLE IF NOT EXISTS riders (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  phone VARCHAR(20),
  password_hash VARCHAR(255) NOT NULL,
  vehicle_plate VARCHAR(100) DEFAULT 'Assigned Fleet Van',
  assigned_route VARCHAR(150) DEFAULT 'Metro Central Route',
  operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  token_version INT NOT NULL DEFAULT 1,
  last_login_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE riders ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE CASCADE;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM riders WHERE operator_id IS NULL) THEN
    ALTER TABLE riders ALTER COLUMN operator_id SET NOT NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_riders_email ON riders(email);
CREATE INDEX IF NOT EXISTS idx_riders_operator ON riders(operator_id);

-- 7. Operator Service & Pricing Tables (Normalized per-operator services and add-ons)
CREATE TABLE IF NOT EXISTS operator_services (
  id SERIAL PRIMARY KEY,
  operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  service_key VARCHAR(100) NOT NULL,
  label VARCHAR(150) NOT NULL,
  description TEXT DEFAULT '',
  rate_per_kg NUMERIC(10,2) NOT NULL DEFAULT 0,
  max_kg NUMERIC(10,2) NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  recommended BOOLEAN NOT NULL DEFAULT FALSE,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT unique_operator_service_key UNIQUE (operator_id, service_key)
);

CREATE TABLE IF NOT EXISTS operator_addons (
  id SERIAL PRIMARY KEY,
  operator_id INT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  addon_key VARCHAR(100) NOT NULL,
  label VARCHAR(150) NOT NULL,
  description TEXT DEFAULT '',
  price NUMERIC(10,2) NOT NULL DEFAULT 0,
  category VARCHAR(30) NOT NULL DEFAULT 'surcharge',
  auto_apply BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT unique_operator_addon_key UNIQUE (operator_id, addon_key)
);

CREATE INDEX IF NOT EXISTS idx_operator_services_op ON operator_services(operator_id);
CREATE INDEX IF NOT EXISTS idx_operator_addons_op ON operator_addons(operator_id);

-- Per-service maximum weight per load (0 = flat per-item/service price)
ALTER TABLE operator_services ADD COLUMN IF NOT EXISTS max_kg NUMERIC(10,2) NOT NULL DEFAULT 0;

-- Order billing breakdown snapshots (recorded at shop weigh-in so future rate changes do not alter old receipts)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_unit_price NUMERIC(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_max_kg NUMERIC(10,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS billable_loads INT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_charge NUMERIC(10,2);

-- Legacy JSONB table retained only for backward-compatible migration if already created
CREATE TABLE IF NOT EXISTS operator_pricing_settings (
  operator_id INT PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
  services_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  weight_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  addons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 10. Order Face Scans (Stores optional face embedding per drop-off order)
CREATE TABLE IF NOT EXISTS order_face_scans (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(50) REFERENCES orders(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  face_embedding JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_order_face_scans_order ON order_face_scans(order_id);

-- 11. Temporary Facial Recognition Testing Table (Isolated from production orders/customers)
CREATE TABLE IF NOT EXISTS face_scan_testing (
  id SERIAL PRIMARY KEY,
  person_name VARCHAR(120) NOT NULL,
  door_number INTEGER,
  camera_source VARCHAR(30),
  embedding JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- ==============================================================================
-- 12. SUPER ADMIN & PLATFORM GOVERNANCE TABLES (Normalized 3NF)
-- ==============================================================================

-- 12A. Super Admins (Platform Administrators)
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

ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_super_admins_email ON super_admins(email);

-- 12B. Operator Feature Settings (1:1 with operators — feature gates managed by Super Admin)
CREATE TABLE IF NOT EXISTS operator_feature_settings (
  operator_id INT PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
  sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  epayment_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 12C. Station Payment Gateways (1:1 per locker station — ePayment credentials & status)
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

CREATE INDEX IF NOT EXISTS idx_station_payment_gateways_station ON station_payment_gateways(station_id);

-- 12D. Operator SMS Gateways (1:1 per operator — SMS provider credentials & status)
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

CREATE INDEX IF NOT EXISTS idx_operator_sms_gateways_op ON operator_sms_gateways(operator_id);

-- 12E. SMS Delivery Audit Logs (1:Many from operators and orders)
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

CREATE INDEX IF NOT EXISTS idx_sms_logs_op_sent ON sms_logs(operator_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_logs_order ON sms_logs(order_id);

-- 12F. Super Admin Audit Logs (Immutable trail of platform admin actions)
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

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin ON admin_audit_logs(super_admin_id);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON admin_audit_logs(created_at DESC);

-- 12G. Platform Settings (Key-Value system settings such as hashed Kiosk Master PIN)
CREATE TABLE IF NOT EXISTS platform_settings (
  key VARCHAR(80) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by_admin_id INT REFERENCES super_admins(id) ON DELETE SET NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 12H. Per-Machine ePayment Gateway Logs (Strictly scoped per locker station)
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

CREATE INDEX IF NOT EXISTS idx_station_payment_logs_station_created
  ON station_payment_logs(station_id, created_at DESC);

-- 12I. Locker Heartbeat & Unified System / Error Logs
ALTER TABLE locker_stations ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMP WITH TIME ZONE;

CREATE TABLE IF NOT EXISTS system_logs (
  id SERIAL PRIMARY KEY,
  category VARCHAR(20) NOT NULL DEFAULT 'system',
  source_id VARCHAR(100) NOT NULL DEFAULT 'SYSTEM',
  tag VARCHAR(60) NOT NULL DEFAULT 'Info',
  severity VARCHAR(20) NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_system_logs_cat_created
  ON system_logs(category, created_at DESC);

-- 12J. ePayment Attempts (Dynamic V5Pay QR attempts & webhook/query state prior to finalized payments ledger)
CREATE TABLE IF NOT EXISTS payment_attempts (
  id SERIAL PRIMARY KEY,
  order_id VARCHAR(50) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  station_id VARCHAR(50) NOT NULL REFERENCES locker_stations(id) ON DELETE CASCADE,
  operator_id INT REFERENCES operators(id) ON DELETE SET NULL,
  payment_account_id INT REFERENCES operator_payment_accounts(id) ON DELETE SET NULL,
  provider VARCHAR(50) NOT NULL DEFAULT 'v5pay',
  mode VARCHAR(20) NOT NULL DEFAULT 'sandbox',
  product_type VARCHAR(50) NOT NULL DEFAULT 'QRPH_GCASH',
  channel VARCHAR(20) NOT NULL DEFAULT 'kiosk', -- 'kiosk' or 'online_tracker'
  merchant_order_no VARCHAR(45) UNIQUE NOT NULL,
  provider_trans_id VARCHAR(120),
  amount NUMERIC(10,2) NOT NULL,
  currency VARCHAR(10) NOT NULL DEFAULT 'PHP',
  status VARCHAR(20) NOT NULL DEFAULT 'waiting', -- 'waiting', 'processing', 'paid', 'failed', 'expired'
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

CREATE INDEX IF NOT EXISTS idx_payment_attempts_order
  ON payment_attempts(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_merchant_order
  ON payment_attempts(merchant_order_no);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS channel VARCHAR(20) NOT NULL DEFAULT 'kiosk';
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_link TEXT;

-- 13. Station Idle Media & Advertisements (Stores metadata + local file path; binary stays on disk)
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

CREATE INDEX IF NOT EXISTS idx_station_media_ads_op
  ON station_media_ads(operator_id, sort_order ASC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_station_media_ads_station
  ON station_media_ads(station_id, is_active);
