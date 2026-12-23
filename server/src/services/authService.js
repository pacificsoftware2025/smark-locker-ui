import crypto from 'crypto';
import { query } from '../config/db.js';
import { signJwt } from '../middleware/auth.js';
import { safeEqual } from '../utils/safeEqual.js';
import { recordSystemLog } from './systemLogService.js';

export const PBKDF2_ITERATIONS = 210000;
const LEGACY_PBKDF2_ITERATIONS = 10000;
const PBKDF2_KEYLEN = 64;
const PBKDF2_DIGEST = 'sha512';

// ==============================================================================
// AUTHENTICATION & OPERATOR SERVICE: authService.js
// Handles all database transactions, password cryptography, and session tokens.
// ==============================================================================

/**
 * Hashes a plaintext password using PBKDF2-SHA512 at 210,000 iterations with a random salt.
 * Encodes the algorithm and iteration count so future upgrades remain backward-compatible.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST)
    .toString('hex');
  return `pbkdf2_sha512$${PBKDF2_ITERATIONS}$${salt}$${hash}`;
}

/**
 * Verifies a plaintext password against either:
 * - Current format: pbkdf2_sha512$<iterations>$<salt>$<hash>
 * - Legacy format: <salt>:<hash> (10,000 iterations)
 * Rejects unhashed strings and mismatched hex lengths before timingSafeEqual.
 */
export function verifyPassword(password, storedPasswordHash) {
  if (typeof password !== 'string' || !storedPasswordHash || typeof storedPasswordHash !== 'string') {
    return false;
  }

  let iterations = LEGACY_PBKDF2_ITERATIONS;
  let salt = '';
  let originalHash = '';

  if (storedPasswordHash.startsWith('pbkdf2_sha512$')) {
    const parts = storedPasswordHash.split('$');
    if (parts.length !== 4) {
      return false;
    }
    iterations = Number.parseInt(parts[1], 10);
    salt = parts[2];
    originalHash = parts[3];
    if (!Number.isInteger(iterations) || iterations < LEGACY_PBKDF2_ITERATIONS) {
      return false;
    }
  } else if (storedPasswordHash.includes(':')) {
    const parts = storedPasswordHash.split(':');
    if (parts.length !== 2) {
      return false;
    }
    salt = parts[0];
    originalHash = parts[1];
  } else {
    return false;
  }

  if (!salt || !originalHash || !/^[0-9a-f]+$/i.test(originalHash)) {
    return false;
  }

  const hashToVerify = crypto
    .pbkdf2Sync(password, salt, iterations, PBKDF2_KEYLEN, PBKDF2_DIGEST)
    .toString('hex');

  return safeEqual(originalHash.toLowerCase(), hashToVerify.toLowerCase(), 'hex');
}

/**
 * Generates a signed HS256 JWT session token for an Operator.
 */
export function generateSessionToken(operatorId, tokenVersion = 1) {
  return signJwt({
    id: Number(operatorId),
    role: 'operator',
    tokenVersion: Number(tokenVersion || 1),
  });
}

let operatorsSchemaCleaned = false;

/**
 * Drops the legacy redundant `locker_station_id` column on `operators` automatically once on startup/request.
 */
async function ensureOperatorsSchemaClean() {
  if (operatorsSchemaCleaned) return;
  try {
    await query('DROP INDEX IF EXISTS idx_operators_station;');
    await query('ALTER TABLE operators DROP COLUMN IF EXISTS locker_station_id;');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS valid_until TIMESTAMP WITH TIME ZONE;');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS username VARCHAR(50);');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS hotline_number VARCHAR(40);');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS support_hours VARCHAR(120);');
    await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS business_address TEXT;');
    await query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_operators_username_lower
       ON operators(LOWER(username))
       WHERE username IS NOT NULL;`
    );
    operatorsSchemaCleaned = true;
  } catch (err) {
    console.warn('[authService] ensureOperatorsSchemaClean skipped:', err.message);
  }
}

/**
 * Generates a unique operator login username prefixed with "ggb_" + 6 random digits (e.g. ggb_482910).
 */
export async function generateUniqueOperatorUsername(dbClient = null) {
  const execQuery = dbClient
    ? (sqlText, params) => dbClient.query(sqlText, params)
    : (sqlText, params) => query(sqlText, params);

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const digits = crypto.randomInt(100000, 1000000);
    const candidate = `ggb_${digits}`;
    const existing = await execQuery(
      'SELECT id FROM operators WHERE LOWER(username) = $1 LIMIT 1',
      [candidate]
    );
    if (existing.rows.length === 0) {
      return candidate;
    }
  }
  const fallbackError = new Error('Unable to generate a unique operator username. Please try again.');
  fallbackError.statusCode = 500;
  throw fallbackError;
}

/**
 * Automatically suspends any active operator whose valid_until timestamp has elapsed,
 * and logs an immutable audit entry when admin_audit_logs is available.
 */
export async function syncExpiredOperators(operatorId = null) {
  await ensureOperatorsSchemaClean();

  let expiredRes;
  if (operatorId !== null && operatorId !== undefined) {
    const numId = Number(operatorId);
    if (!Number.isInteger(numId) || numId <= 0) return [];
    expiredRes = await query(
      `UPDATE operators
       SET status = 'suspended', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND status = 'active'
         AND valid_until IS NOT NULL
         AND valid_until <= CURRENT_TIMESTAMP
       RETURNING id, name, username, email, valid_until`,
      [numId]
    );
  } else {
    expiredRes = await query(
      `UPDATE operators
       SET status = 'suspended', updated_at = CURRENT_TIMESTAMP
       WHERE status = 'active'
         AND valid_until IS NOT NULL
         AND valid_until <= CURRENT_TIMESTAMP
       RETURNING id, name, username, email, valid_until`
    );
  }

  const expiredRows = expiredRes.rows || [];
  for (let i = 0; i < expiredRows.length; i += 1) {
    const row = expiredRows[i];
    const identityLabel = row.username || row.email;

    // Auto-suspension is a system lifecycle event — log strictly to System Logs > System Message
    await recordSystemLog({
      category: 'system',
      sourceId: 'Op #' + row.id,
      tag: 'Subscription Expired',
      severity: 'warning',
      message: `Operator ${row.name || identityLabel} (${identityLabel}) was automatically suspended after subscription expiration.`,
      details: {
        operatorId: row.id,
        username: row.username || null,
        email: row.email,
        validUntil: row.valid_until,
      },
    });
  }

  return expiredRows;
}

/**
 * Registers a new operator account in the database.
 * Throws an Error with code 'CONFLICT' if email already exists.
 */
export async function registerOperator({ name, email, phone, password }) {
  await ensureOperatorsSchemaClean();
  const normalizedEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  const cleanPhone = phone ? phone.trim() : null;

  // 1. Check if email already exists
  const existingCheck = await query(
    'SELECT id FROM operators WHERE LOWER(email) = $1',
    [normalizedEmail]
  );
  if (existingCheck.rows.length > 0) {
    const error = new Error('An operator with this email address already exists');
    error.statusCode = 409;
    throw error;
  }

  // 2. Hash password securely and generate unique ggb_XXXXXX username
  const passwordHash = hashPassword(password);
  const generatedUsername = await generateUniqueOperatorUsername();

  // 3. Insert new operator (stations link to operators via locker_stations.operator_id)
  const insertResult = await query(
    `INSERT INTO operators (name, username, email, phone, password_hash, status)
     VALUES ($1, $2, $3, $4, $5, 'active')
     RETURNING id, name, username, email, phone, status, token_version, created_at, updated_at`,
    [cleanName, generatedUsername, normalizedEmail, cleanPhone, passwordHash]
  );

  const newOperator = insertResult.rows[0];
  const token = generateSessionToken(newOperator.id, newOperator.token_version);

  return {
    operator: {
      id: newOperator.id,
      name: newOperator.name,
      username: newOperator.username,
      email: newOperator.email,
      phone: newOperator.phone,
      status: newOperator.status,
      createdAt: newOperator.created_at,
    },
    token,
  };
}

/**
 * Authenticates an operator strictly by username and password.
 * Throws an Error with code 'UNAUTHORIZED' or 'FORBIDDEN' on failures.
 */
export async function authenticateOperator(username, password) {
  await ensureOperatorsSchemaClean();
  const normalizedUsername = String(username || '').trim().toLowerCase();

  // 1. Query operator by username
  const opResult = await query(
    `SELECT id, name, username, email, phone, hotline_number, support_hours, business_address, password_hash, status, token_version, valid_until, last_login_at
     FROM operators
     WHERE LOWER(username) = $1`,
    [normalizedUsername]
  );

  if (opResult.rows.length === 0) {
    const error = new Error('Invalid username or password');
    error.statusCode = 401;
    throw error;
  }

  const operator = opResult.rows[0];

  // 2. Enforce validity expiration before status check
  if (
    operator.status === 'active' &&
    operator.valid_until &&
    new Date(operator.valid_until).getTime() <= Date.now()
  ) {
    await syncExpiredOperators(operator.id);
    const error = new Error('Subscription has expired. Please contact system administrator.');
    error.statusCode = 403;
    throw error;
  }

  // 3. Check account status
  if (operator.status !== 'active') {
    const error = new Error(`Account is ${operator.status}. Please contact system administrator.`);
    error.statusCode = 403;
    throw error;
  }

  // 3. Verify password
  const isPasswordValid = verifyPassword(password, operator.password_hash);
  if (!isPasswordValid) {
    const error = new Error('Invalid username or password');
    error.statusCode = 401;
    throw error;
  }

  // 4. Update last_login_at
  const now = new Date();
  await query('UPDATE operators SET last_login_at = $1 WHERE id = $2', [now, operator.id]);

  const token = generateSessionToken(operator.id, operator.token_version);

  return {
    operator: {
      id: operator.id,
      name: operator.name,
      username: operator.username,
      email: operator.email,
      phone: operator.phone,
      hotlineNumber: operator.hotline_number || '',
      supportHours: operator.support_hours || '',
      businessAddress: operator.business_address || '',
      status: operator.status,
      validUntil: operator.valid_until || null,
      lastLoginAt: now,
    },
    token,
  };
}

/**
 * Retrieves a single operator by primary key ID.
 */
export async function getOperatorById(operatorId) {
  await ensureOperatorsSchemaClean();
  const opResult = await query(
    `SELECT id, name, username, email, phone, hotline_number, support_hours, business_address, status, valid_until, last_login_at, created_at
     FROM operators WHERE id = $1`,
    [operatorId]
  );

  if (opResult.rows.length === 0) {
    return null;
  }

  const op = opResult.rows[0];
  return {
    id: op.id,
    name: op.name,
    username: op.username || null,
    email: op.email,
    phone: op.phone || '',
    hotlineNumber: op.hotline_number || '',
    supportHours: op.support_hours || '',
    businessAddress: op.business_address || '',
    status: op.status,
    validUntil: op.valid_until || null,
    lastLoginAt: op.last_login_at,
    createdAt: op.created_at,
  };
}

/**
 * Updates editable Operator Settings (profile name, email, mobile phone, customer support hotline,
 * support hours, and business address) strictly for the logged-in operator.
 */
export async function updateOperatorProfile(
  operatorId,
  { name, email, phone, hotlineNumber, supportHours, businessAddress } = {}
) {
  await ensureOperatorsSchemaClean();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    const err = new Error('Valid operator session is required.');
    err.statusCode = 401;
    throw err;
  }

  const existing = await getOperatorById(opId);
  if (!existing) {
    const err = new Error('Operator account not found.');
    err.statusCode = 404;
    throw err;
  }

  let nextName = existing.name;
  if (name !== undefined) {
    const trimmedName = String(name || '').trim();
    if (!trimmedName || trimmedName.length < 2) {
      const err = new Error('Operator / Shop Name must be at least 2 characters.');
      err.statusCode = 400;
      throw err;
    }
    nextName = trimmedName.slice(0, 150);
  }

  let nextEmail = existing.email;
  if (email !== undefined) {
    const trimmedEmail = String(email || '').trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@') || !trimmedEmail.includes('.')) {
      const err = new Error('Please enter a valid email address.');
      err.statusCode = 400;
      throw err;
    }
    nextEmail = trimmedEmail.slice(0, 150);

    if (nextEmail !== String(existing.email || '').trim().toLowerCase()) {
      const dupCheck = await query(
        'SELECT id FROM operators WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1;',
        [nextEmail, opId]
      );
      if (dupCheck.rows.length > 0) {
        const err = new Error('That email address is already registered to another operator.');
        err.statusCode = 409;
        throw err;
      }
    }
  }

  let nextPhone = existing.phone || '';
  if (phone !== undefined) {
    nextPhone = String(phone || '').trim().slice(0, 20);
  }

  let nextHotline = existing.hotlineNumber || '';
  if (hotlineNumber !== undefined) {
    nextHotline = String(hotlineNumber || '').trim().slice(0, 40);
  }

  let nextSupportHours = existing.supportHours || '';
  if (supportHours !== undefined) {
    nextSupportHours = String(supportHours || '').trim().slice(0, 120);
  }

  let nextAddress = existing.businessAddress || '';
  if (businessAddress !== undefined) {
    nextAddress = String(businessAddress || '').trim().slice(0, 300);
  }

  const updateRes = await query(
    `UPDATE operators
     SET name = $1,
         email = $2,
         phone = $3,
         hotline_number = $4,
         support_hours = $5,
         business_address = $6,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $7
     RETURNING id, name, username, email, phone, hotline_number, support_hours, business_address, status, valid_until, last_login_at, created_at;`,
    [
      nextName,
      nextEmail,
      nextPhone || null,
      nextHotline || null,
      nextSupportHours || null,
      nextAddress || null,
      opId,
    ]
  );

  const op = updateRes.rows[0];
  await recordSystemLog({
    category: 'system',
    sourceId: `Op #${opId}`,
    tag: 'Operator Settings Updated',
    severity: 'info',
    message: `Operator #${opId} (${op.name}) updated profile and support hotline settings.`,
    details: {
      operatorId: opId,
      hasMobile: Boolean(op.phone),
      hasHotline: Boolean(op.hotline_number),
    },
  });

  return {
    id: op.id,
    name: op.name,
    username: op.username || null,
    email: op.email,
    phone: op.phone || '',
    hotlineNumber: op.hotline_number || '',
    supportHours: op.support_hours || '',
    businessAddress: op.business_address || '',
    status: op.status,
    validUntil: op.valid_until || null,
    lastLoginAt: op.last_login_at,
    createdAt: op.created_at,
  };
}

/**
 * Lists all operators for fleet directory.
 */
export async function getAllOperators() {
  await ensureOperatorsSchemaClean();
  const result = await query(
    `SELECT id, name, username, email, phone, status, last_login_at, created_at
     FROM operators
     ORDER BY id ASC`
  );

  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    username: row.username || null,
    email: row.email,
    phone: row.phone,
    status: row.status,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  }));
}

// ==============================================================================
// RIDER / DRIVER AUTHENTICATION & ACCOUNT SERVICE
// ==============================================================================

let ridersTableEnsured = false;

/**
 * Ensures the `riders` table exists in PostgreSQL automatically on first Rider auth request.
 */
export async function ensureRidersTable() {
  if (ridersTableEnsured) return;
  await query(`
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
      last_login_at TIMESTAMP WITH TIME ZONE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`ALTER TABLE riders ADD COLUMN IF NOT EXISTS operator_id INT REFERENCES operators(id) ON DELETE CASCADE;`);
  await query(`ALTER TABLE riders ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;`);
  try {
    await query(`ALTER TABLE riders ALTER COLUMN operator_id SET NOT NULL;`);
  } catch (err) {
    console.warn('[authService] Could not enforce NOT NULL on riders.operator_id (legacy null rows exist):', err.message);
  }
  await query(`CREATE INDEX IF NOT EXISTS idx_riders_email ON riders(email);`);
  await query(`CREATE INDEX IF NOT EXISTS idx_riders_operator ON riders(operator_id);`);
  ridersTableEnsured = true;
}

/**
 * Generates a signed HS256 JWT session token for a Rider.
 */
export function generateRiderSessionToken(riderId, tokenVersion = 1) {
  return signJwt({
    id: Number(riderId),
    role: 'rider',
    tokenVersion: Number(tokenVersion || 1),
  });
}

/**
 * Registers a new rider / delivery driver account in PostgreSQL.
 */
export async function registerRider({ name, email, phone, password, vehiclePlate, assignedRoute, operatorId = null }) {
  await ensureRidersTable();

  const normalizedEmail = email.trim().toLowerCase();
  const cleanName = name.trim();
  let cleanPhone = null;
  if (phone && phone.trim() !== '') {
    cleanPhone = phone.trim();
  }
  let cleanPlate = 'Assigned Fleet Van';
  if (vehiclePlate && vehiclePlate.trim() !== '') {
    cleanPlate = vehiclePlate.trim();
  }
  let cleanRoute = 'Metro Central Route';
  if (assignedRoute && assignedRoute.trim() !== '') {
    cleanRoute = assignedRoute.trim();
  }
  let validOperatorId = null;
  if (operatorId !== null && operatorId !== undefined && operatorId !== '') {
    const parsedOpId = Number(operatorId);
    if (Number.isInteger(parsedOpId) && parsedOpId > 0) {
      validOperatorId = parsedOpId;
    }
  }

  if (!validOperatorId) {
    const error = new Error('A valid operatorId is required to register a rider account.');
    error.statusCode = 400;
    throw error;
  }

  const operatorCheck = await query('SELECT id FROM operators WHERE id = $1 LIMIT 1', [validOperatorId]);
  if (!operatorCheck.rows || operatorCheck.rows.length === 0) {
    const error = new Error(`Assigned operator #${validOperatorId} was not found.`);
    error.statusCode = 404;
    throw error;
  }

  // 1. Check duplicate email
  const existingCheck = await query(
    'SELECT id FROM riders WHERE LOWER(email) = $1',
    [normalizedEmail]
  );
  if (existingCheck.rows.length > 0) {
    const error = new Error('A rider account with this email address already exists');
    error.statusCode = 409;
    throw error;
  }

  // 2. Hash password with PBKDF2 SHA-512
  const passwordHash = hashPassword(password);

  // 3. Insert new rider record
  const insertResult = await query(
    `INSERT INTO riders (name, email, phone, password_hash, vehicle_plate, assigned_route, operator_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
     RETURNING id, name, email, phone, vehicle_plate, assigned_route, operator_id, status, token_version, created_at, updated_at`,
    [cleanName, normalizedEmail, cleanPhone, passwordHash, cleanPlate, cleanRoute, validOperatorId]
  );

  const newRider = insertResult.rows[0];
  const token = generateRiderSessionToken(newRider.id, newRider.token_version);

  return {
    rider: {
      id: newRider.id,
      name: newRider.name,
      email: newRider.email,
      phone: newRider.phone,
      vehiclePlate: newRider.vehicle_plate,
      assignedRoute: newRider.assigned_route,
      operatorId: newRider.operator_id ? Number(newRider.operator_id) : null,
      status: newRider.status,
      createdAt: newRider.created_at,
    },
    token,
  };
}

/**
 * Authenticates a rider by email and password.
 */
export async function authenticateRider(email, password) {
  await ensureRidersTable();

  const normalizedEmail = email.trim().toLowerCase();

  // 1. Query rider by email
  const riderResult = await query(
    `SELECT id, name, email, phone, password_hash, vehicle_plate, assigned_route, operator_id, status, token_version, last_login_at
     FROM riders
     WHERE LOWER(email) = $1`,
    [normalizedEmail]
  );

  if (riderResult.rows.length === 0) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const rider = riderResult.rows[0];

  // 2. Check active account status
  if (rider.status !== 'active') {
    const error = new Error(`Rider account is ${rider.status}. Please contact system administrator.`);
    error.statusCode = 403;
    throw error;
  }

  // 2B. Fail closed if rider is unassigned, or if parent operator is suspended or expired
  if (!rider.operator_id) {
    const error = new Error('Rider account is not assigned to an operator. Access denied.');
    error.statusCode = 403;
    throw error;
  }

  await ensureOperatorsSchemaClean();
  const opCheck = await query(
    'SELECT id, status, valid_until FROM operators WHERE id = $1 LIMIT 1',
    [Number(rider.operator_id)]
  );
  if (opCheck.rows.length === 0) {
    const error = new Error('Assigned operator account was not found. Access denied.');
    error.statusCode = 403;
    throw error;
  }

  const parentOp = opCheck.rows[0];
  if (
    parentOp.status === 'active' &&
    parentOp.valid_until &&
    new Date(parentOp.valid_until).getTime() <= Date.now()
  ) {
    await syncExpiredOperators(parentOp.id);
    const error = new Error('Operator subscription has expired. Please contact system administrator.');
    error.statusCode = 403;
    throw error;
  }
  if (parentOp.status !== 'active') {
    const error = new Error(`Operator account is ${parentOp.status}. Please contact system administrator.`);
    error.statusCode = 403;
    throw error;
  }

  // 3. Verify password
  const isPasswordValid = verifyPassword(password, rider.password_hash);
  if (!isPasswordValid) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  // 4. Record login timestamp
  const now = new Date();
  await query('UPDATE riders SET last_login_at = $1, updated_at = $1 WHERE id = $2', [now, rider.id]);

  const token = generateRiderSessionToken(rider.id, rider.token_version);

  return {
    rider: {
      id: rider.id,
      name: rider.name,
      email: rider.email,
      phone: rider.phone,
      vehiclePlate: rider.vehicle_plate,
      assignedRoute: rider.assigned_route,
      operatorId: rider.operator_id ? Number(rider.operator_id) : null,
      status: rider.status,
      lastLoginAt: now,
    },
    token,
  };
}

/**
 * Retrieves a single rider profile by primary key ID.
 */
export async function getRiderById(riderId) {
  await ensureRidersTable();

  const result = await query(
    `SELECT id, name, email, phone, vehicle_plate, assigned_route, operator_id, status, last_login_at, created_at
     FROM riders WHERE id = $1`,
    [riderId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const r = result.rows[0];
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    phone: r.phone,
    vehiclePlate: r.vehicle_plate,
    assignedRoute: r.assigned_route,
    operatorId: r.operator_id ? Number(r.operator_id) : null,
    status: r.status,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
  };
}

/**
 * Lists registered riders, scoped to a specific operator when operatorId is provided.
 */
export async function getAllRiders(operatorId = null) {
  await ensureRidersTable();

  let result;
  if (operatorId !== null && operatorId !== undefined) {
    result = await query(
      `SELECT id, name, email, phone, vehicle_plate, assigned_route, operator_id, status, last_login_at, created_at
       FROM riders
       WHERE operator_id = $1
       ORDER BY id ASC`,
      [Number(operatorId)]
    );
  } else {
    result = await query(
      `SELECT id, name, email, phone, vehicle_plate, assigned_route, operator_id, status, last_login_at, created_at
       FROM riders
       ORDER BY id ASC`
    );
  }

  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    vehiclePlate: row.vehicle_plate,
    assignedRoute: row.assigned_route,
    operatorId: row.operator_id ? Number(row.operator_id) : null,
    status: row.status,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  }));
}

/**
 * Updates a rider's password, verifying the rider belongs to the requesting operator.
 */
export async function updateRiderPasswordByOperator(riderId, operatorId, newPassword) {
  await ensureRidersTable();

  const numRiderId = Number(riderId);
  const numOpId = Number(operatorId);
  if (!numRiderId || isNaN(numRiderId)) {
    const err = new Error('Invalid rider ID.');
    err.statusCode = 400;
    throw err;
  }

  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 10) {
    const err = new Error('New password must be at least 10 characters long.');
    err.statusCode = 400;
    throw err;
  }

  const existingRes = await query(
    'SELECT id, name, email, vehicle_plate, operator_id FROM riders WHERE id = $1 LIMIT 1',
    [numRiderId]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Rider account not found.');
    err.statusCode = 404;
    throw err;
  }

  const rider = existingRes.rows[0];
  if (Number(rider.operator_id) !== numOpId) {
    const err = new Error('Forbidden: You do not have access to this rider.');
    err.statusCode = 403;
    throw err;
  }

  const passwordHash = hashPassword(newPassword);
  await query(
    `UPDATE riders
     SET password_hash = $1,
         token_version = COALESCE(token_version, 1) + 1,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND operator_id = $3`,
    [passwordHash, numRiderId, numOpId]
  );

  await recordSystemLog({
    category: 'system',
    sourceId: `Op #${numOpId}`,
    tag: 'Rider Password Reset',
    severity: 'info',
    message: `Operator #${numOpId} reset password for rider ${rider.name} (${rider.email}) and revoked prior sessions.`,
    details: { operatorId: numOpId, riderId: numRiderId, email: rider.email },
  });

  return {
    id: rider.id,
    name: rider.name,
    email: rider.email,
    vehiclePlate: rider.vehicle_plate,
  };
}

/**
 * Deletes a rider account, verifying the rider belongs to the requesting operator.
 */
export async function deleteRiderByOperator(riderId, operatorId) {
  await ensureRidersTable();

  const numRiderId = Number(riderId);
  const numOpId = Number(operatorId);
  if (!numRiderId || isNaN(numRiderId)) {
    const err = new Error('Invalid rider ID.');
    err.statusCode = 400;
    throw err;
  }

  const existingRes = await query(
    'SELECT id, name, email, operator_id FROM riders WHERE id = $1 LIMIT 1',
    [numRiderId]
  );
  if (existingRes.rows.length === 0) {
    const err = new Error('Rider account not found.');
    err.statusCode = 404;
    throw err;
  }

  const rider = existingRes.rows[0];
  if (Number(rider.operator_id) !== numOpId) {
    const err = new Error('Forbidden: You do not have access to this rider.');
    err.statusCode = 403;
    throw err;
  }

  await query(
    'DELETE FROM riders WHERE id = $1 AND operator_id = $2',
    [numRiderId, numOpId]
  );

  await recordSystemLog({
    category: 'system',
    sourceId: `Op #${numOpId}`,
    tag: 'Rider Removed',
    severity: 'warning',
    message: `Operator #${numOpId} removed rider account ${rider.name} (${rider.email}).`,
    details: { operatorId: numOpId, riderId: numRiderId, email: rider.email },
  });

  return {
    id: rider.id,
    name: rider.name,
    email: rider.email,
  };
}

/**
 * Increments token_version for the given account so all previously issued JWTs are rejected immediately.
 */
export async function invalidateAccountSessionToken(role, userId) {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0) return false;

  if (role === 'operator') {
    await query(
      `UPDATE operators
       SET token_version = COALESCE(token_version, 1) + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [numId]
    );
    return true;
  }
  if (role === 'rider') {
    await query(
      `UPDATE riders
       SET token_version = COALESCE(token_version, 1) + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [numId]
    );
    return true;
  }
  if (role === 'super_admin') {
    await query(
      `UPDATE super_admins
       SET token_version = COALESCE(token_version, 1) + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [numId]
    );
    return true;
  }
  return false;
}
