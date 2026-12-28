import crypto from 'crypto';
import { query } from '../config/db.js';
import { recordSystemLog, touchStationHeartbeat } from './systemLogService.js';
import { ensureAdminTables } from './adminAuthService.js';

// ==============================================================================
// SERVICE: Locker Compartment Operations
// ==============================================================================

let doorSensorColsEnsured = false;

// Auto-migrates live hardware door sensor columns once per server boot so existing
// databases receive is_door_open + door_sensor_updated_at without manual SQL steps.
async function ensureDoorSensorColumns() {
  if (doorSensorColsEnsured) {
    return;
  }
  await query(`
    ALTER TABLE locker_compartments ADD COLUMN IF NOT EXISTS is_door_open BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE locker_compartments ADD COLUMN IF NOT EXISTS door_sensor_updated_at TIMESTAMP WITH TIME ZONE;
  `);
  doorSensorColsEnsured = true;
}

// Maps customer load size selection to locker compartment sizes
function mapSizeCategory(loadSize) {
  const normalized = (loadSize || '').toLowerCase();
  if (normalized.includes('large') || normalized.includes('9kg')) return 'large';
  if (normalized.includes('small') || normalized.includes('5kg')) return 'small';
  return 'medium'; // default to medium (7kg)
}

// Fetches live box availability counts for a station
export async function getStationAvailability(stationId) {
  const sql = `
    SELECT 
      size,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status = 'available') AS available
    FROM locker_compartments
    WHERE station_id = $1
    GROUP BY size;
  `;
  const result = await query(sql, [stationId]);
  return result.rows;
}

// Finds and reserves the first available compartment matching the exact requested size.
// Accepts optional dbClient so drop-off allocation runs inside the same transaction as order insert.
export async function allocateCompartment(stationId, loadSize, dbClient = null) {
  const execQuery = dbClient
    ? (text, params) => dbClient.query(text, params)
    : query;
  const targetSize = mapSizeCategory(loadSize);

  // Find an available box of the exact requested size
  const sql = `
    SELECT box_number, size 
    FROM locker_compartments
    WHERE station_id = $1 AND size = $2 AND status = 'available'
    ORDER BY box_number ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;
  `;
  const result = await execQuery(sql, [stationId, targetSize]);

  if (result.rows.length === 0) {
    const err = new Error(`No available ${targetSize} locker compartments at this station.`);
    err.statusCode = 409;
    throw err;
  }

  return result.rows[0];
}

export const findNextAvailableCompartment = allocateCompartment;

// Marks a compartment occupied by an order (participates in caller transaction when dbClient is supplied)
export async function markCompartmentOccupied(stationId, boxNumber, orderId, dbClient = null) {
  const execQuery = dbClient
    ? (text, params) => dbClient.query(text, params)
    : query;
  const sql = `
    UPDATE locker_compartments
    SET status = 'occupied', current_order_id = $1, updated_at = CURRENT_TIMESTAMP
    WHERE station_id = $2 AND box_number = $3
    RETURNING *;
  `;
  const result = await execQuery(sql, [orderId, stationId, boxNumber]);
  return result.rows[0];
}

// Marks a compartment available when an order leaves that box (participates in caller transaction when dbClient is supplied).
// When expectedOrderId is passed, only clears the compartment if it still belongs to that exact order,
// preventing a delayed weigh-in/intake on Order A from wiping a box now occupied by Order B.
export async function markCompartmentAvailable(stationId, boxNumber, dbClient = null, expectedOrderId = null) {
  const execQuery = dbClient
    ? (text, params) => dbClient.query(text, params)
    : query;

  if (expectedOrderId) {
    const guardedSql = `
      UPDATE locker_compartments
      SET status = 'available', current_order_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(station_id) = UPPER($1)
        AND box_number = $2
        AND current_order_id = $3
      RETURNING *;
    `;
    const guardedResult = await execQuery(guardedSql, [stationId, boxNumber, expectedOrderId]);
    return guardedResult.rows[0] || null;
  }

  const sql = `
    UPDATE locker_compartments
    SET status = 'available', current_order_id = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE station_id = $1 AND box_number = $2
    RETURNING *;
  `;
  const result = await execQuery(sql, [stationId, boxNumber]);
  return result.rows[0];
}

// Activates ('available') or deactivates ('maintenance') a compartment door from Operator Monitoring
export async function setCompartmentActiveStatus(stationId, boxNumber, isActive) {
  const normStationId = String(stationId || '').trim().toUpperCase();
  const normBox = String(boxNumber || '').trim().padStart(2, '0');

  const existingRes = await query(
    `SELECT * FROM locker_compartments WHERE station_id = $1 AND box_number = $2 LIMIT 1;`,
    [normStationId, normBox]
  );

  if (!existingRes.rows || existingRes.rows.length === 0) {
    const err = new Error(`Compartment #${normBox} not found at station ${normStationId}.`);
    err.statusCode = 404;
    throw err;
  }

  const existing = existingRes.rows[0];

  if (!isActive && (existing.status === 'occupied' || existing.current_order_id)) {
    const err = new Error(
      `Cannot deactivate Box #${normBox} while it is occupied by an active order (${existing.current_order_id || 'in progress'}).`
    );
    err.statusCode = 409;
    throw err;
  }

  if (isActive && existing.status === 'occupied') {
    return existing;
  }

  const nextStatus = isActive ? 'available' : 'maintenance';
  const updateRes = await query(
    `UPDATE locker_compartments
     SET status = $1, updated_at = CURRENT_TIMESTAMP
     WHERE station_id = $2 AND box_number = $3
     RETURNING *;`,
    [nextStatus, normStationId, normBox]
  );

  await recordSystemLog({
    category: 'system',
    sourceId: normStationId,
    tag: isActive ? 'Door Restored' : 'Door Maintenance',
    severity: 'info',
    message: `[${normStationId}] Box #${normBox} was ${isActive ? 'reactivated (available)' : 'deactivated (maintenance)'}.`,
    details: { stationId: normStationId, boxNumber: normBox, status: nextStatus },
  });

  return updateRes.rows[0];
}

// Fetches live full compartment status and active order details for Operator telemetry
export async function getStationCompartments(stationId) {
  await ensureDoorSensorColumns();
  const normStationId = String(stationId).trim().toUpperCase();
  const sql = `
    SELECT 
      c.box_number,
      c.size,
      c.status,
      c.current_order_id,
      COALESCE(c.is_door_open, FALSE) AS is_door_open,
      c.door_sensor_updated_at,
      o.status AS order_status,
      o.is_paid AS order_is_paid,
      o.amount AS order_amount,
      cust.name AS customer_name,
      cust.phone AS customer_phone,
      pref.service_tier AS service_tier,
      pref.service_size AS service_size,
      o.created_at AS dropped_time
    FROM locker_compartments c
    LEFT JOIN orders o ON c.current_order_id = o.id
    LEFT JOIN customers cust ON o.customer_id = cust.id
    LEFT JOIN order_preferences pref ON o.preference_id = pref.id
    WHERE c.station_id = $1
    ORDER BY c.box_number ASC;
  `;
  let result = await query(sql, [normStationId]);

  // Check if station has total_compartments defined in locker_stations
  try {
    const stationQuery = await query('SELECT total_compartments FROM locker_stations WHERE id = $1', [normStationId]);
    if (stationQuery.rows && stationQuery.rows[0]) {
      const configuredDoors = Number(stationQuery.rows[0].total_compartments) || 16;

      // If no compartment rows exist yet, populate configuredDoors compartments
      if (!result.rows || result.rows.length === 0) {
        for (let i = 1; i <= configuredDoors; i++) {
          const boxNum = i < 10 ? `0${i}` : `${i}`;
          let size = 'medium';
          if (i <= 4) size = 'small';
          else if (i > 12) size = 'large';
          await query(
            `INSERT INTO locker_compartments (station_id, box_number, size, status, updated_at)
             VALUES ($1, $2, $3, 'available', CURRENT_TIMESTAMP)
             ON CONFLICT (station_id, box_number) DO NOTHING;`,
            [normStationId, boxNum, size]
          );
        }
        result = await query(sql, [normStationId]);
      } else if (result.rows.length > configuredDoors) {
        // If extra empty compartments exist beyond configured capacity, remove them
        await query(
          `DELETE FROM locker_compartments WHERE station_id = $1 AND CAST(box_number AS INT) > $2 AND current_order_id IS NULL`,
          [normStationId, configuredDoors]
        );
        result = await query(sql, [normStationId]);
      }
    }
  } catch (err) {
    console.warn('[LockerService] getStationCompartments sync warning:', err.message);
  }

  return result.rows;
}

// Upserts station profile and synchronizes physical compartment door sizes in PostgreSQL database
export async function syncStationSettings({ stationId, stationName, locationTag, totalDoors, doorSizes }) {
  const normStationId = String(stationId).trim().toUpperCase();
  const normName = String(stationName || 'Smart Laundry Locker').trim();
  const normAddress = String(locationTag || 'Main Entrance').trim();
  const normDoors = Number(totalDoors) || 16;

  // 1. Upsert locker_stations table (new stations start as UNBOUND until paired by Operator)
  const stationSql = `
    INSERT INTO locker_stations (id, name, address, total_compartments, status, binding_status, updated_at)
    VALUES ($1, $2, $3, $4, 'online', 'UNBOUND', CURRENT_TIMESTAMP)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      address = EXCLUDED.address,
      total_compartments = EXCLUDED.total_compartments,
      status = 'online',
      binding_status = CASE
        WHEN locker_stations.binding_status = 'UNREGISTERED' THEN 'UNBOUND'
        ELSE COALESCE(locker_stations.binding_status, 'UNBOUND')
      END,
      updated_at = CURRENT_TIMESTAMP
    RETURNING *;
  `;
  const stationRes = await query(stationSql, [normStationId, normName, normAddress, normDoors]);

  // 2. Upsert locker_compartments for each door (from 1 to totalDoors)
  const compartments = [];
  for (let i = 1; i <= normDoors; i++) {
    const boxNum = i < 10 ? `0${i}` : `${i}`;
    let size = (doorSizes && doorSizes[i]) ? String(doorSizes[i]).toLowerCase() : 'medium';
    if (!['small', 'medium', 'large'].includes(size)) {
      size = 'medium';
    }

    const compSql = `
      INSERT INTO locker_compartments (station_id, box_number, size, status, updated_at)
      VALUES ($1, $2, $3, 'available', CURRENT_TIMESTAMP)
      ON CONFLICT (station_id, box_number) DO UPDATE SET
        size = EXCLUDED.size,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *;
    `;
    const compRes = await query(compSql, [normStationId, boxNum, size]);
    compartments.push(compRes.rows[0]);
  }

  return {
    station: stationRes.rows[0],
    compartments: compartments,
  };
}

// ==============================================================================
// LAUNDRY LOCKER BINDING & PAIRING HANDSHAKE METHODS
// ==============================================================================

// 1. Operator requests remote pairing from web dashboard to physical kiosk
export async function requestStationPairing({ stationId, stationName, address, branchTag, totalDoors, operatorId, operatorName }) {
  if (!stationId) {
    const err = new Error('Machine stationId is required for binding request.');
    err.statusCode = 400;
    throw err;
  }

  const normStationId = String(stationId).trim().toUpperCase();
  if (normStationId.includes('@') || normStationId.includes(' ') || normStationId.includes('.')) {
    const err = new Error('Invalid stationId format. Must be an alphanumeric hardware code (e.g. SLL-12901 or CMH-01).');
    err.statusCode = 400;
    throw err;
  }

  const displayName = String(stationName || `Station ${normStationId}`).trim();
  const displayAddress = String(address || branchTag || 'Provisioned Branch Location').trim();

  // Validate target operator exists and is active
  const validOperatorId = operatorId ? Number(operatorId) : null;
  if (!validOperatorId || !Number.isInteger(validOperatorId) || validOperatorId <= 0) {
    const err = new Error('Target operatorId is required to bind a locker station.');
    err.statusCode = 400;
    throw err;
  }

  const operatorRes = await query(
    'SELECT id, name, status FROM operators WHERE id = $1 LIMIT 1;',
    [validOperatorId]
  );
  if (!operatorRes.rows || operatorRes.rows.length === 0) {
    const err = new Error(`Target operator #${validOperatorId} was not found.`);
    err.statusCode = 404;
    throw err;
  }
  if (operatorRes.rows[0].status !== 'active') {
    const err = new Error(`Operator "${operatorRes.rows[0].name}" is ${operatorRes.rows[0].status}. Activate the operator before binding a locker.`);
    err.statusCode = 400;
    throw err;
  }

  // Validation: Ensure kiosk terminal is registered/online (not missing or detached UNREGISTERED)
  // and block pairing requests if station is already bound and active
  const existingCheck = await query(
    'SELECT id, binding_status, operator_id FROM locker_stations WHERE id = $1',
    [normStationId]
  );
  if (!existingCheck.rows || existingCheck.rows.length === 0) {
    const err = new Error(
      `Station ${normStationId} was not found. Power on the physical kiosk, generate this Locker ID, and tap Save Settings first.`
    );
    err.statusCode = 404;
    throw err;
  }

  const existing = existingCheck.rows[0];
  if (existing.binding_status === 'UNREGISTERED') {
    const err = new Error(
      `Station ${normStationId} was previously unbound and detached. Generate and save a Locker ID on the physical kiosk before pairing.`
    );
    err.statusCode = 409;
    throw err;
  }

  if (existing.binding_status === 'BOUND_ACTIVE') {
    const err = new Error(
      `Station ${normStationId} is already bound and active. Unbind it first before sending a new pairing request.`
    );
    err.statusCode = 409;
    throw err;
  }

  // Detect real capacity if kiosk already created compartments or station exists
  let initialDoors = Number(totalDoors) || 4;
  try {
    const compCountRes = await query(
      'SELECT COUNT(*) FROM locker_compartments WHERE station_id = $1',
      [normStationId]
    );
    if (compCountRes.rows && Number(compCountRes.rows[0].count) > 0) {
      initialDoors = Number(compCountRes.rows[0].count);
    }
  } catch (err) {
    // fallback
  }

  // Generate 6-digit pairing verification code using cryptographically strong CSPRNG
  const pairingCode = String(crypto.randomInt(100000, 1000000));

  const sql = `
    INSERT INTO locker_stations (
      id, name, address, total_compartments, status, binding_status, pairing_code, operator_id, pairing_requested_at, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, 'online', 'PENDING_CONFIRMATION', $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      address = EXCLUDED.address,
      total_compartments = CASE 
        WHEN EXCLUDED.total_compartments IS NOT NULL THEN EXCLUDED.total_compartments
        WHEN locker_stations.total_compartments IS NOT NULL THEN locker_stations.total_compartments
        ELSE 4
      END,
      binding_status = 'PENDING_CONFIRMATION',
      pairing_code = EXCLUDED.pairing_code,
      operator_id = COALESCE(EXCLUDED.operator_id, locker_stations.operator_id),
      pairing_requested_at = CURRENT_TIMESTAMP,
      updated_at = CURRENT_TIMESTAMP
    RETURNING *;
  `;

  try {
    const res = await query(sql, [normStationId, displayName, displayAddress, initialDoors, pairingCode, validOperatorId]);
    if (res.rows && res.rows[0]) {
      await recordSystemLog({
        category: 'system',
        sourceId: normStationId,
        tag: 'Pairing Requested',
        severity: 'info',
        message: `[${normStationId}] Pairing request sent to locker terminal for Operator #${validOperatorId}.`,
        details: { stationId: normStationId, operatorId: res.rows[0].operator_id || null },
      });
      return res.rows[0];
    }
  } catch (err) {
    console.warn('[LockerService] requestStationPairing DB error:', err.message);
    throw err;
  }

  return {
    id: normStationId,
    name: displayName,
    address: displayAddress,
    binding_status: 'PENDING_CONFIRMATION',
    pairing_code: pairingCode,
    pairing_requested_at: new Date().toISOString(),
  };
}

let operatorSupportColsEnsured = false;

// 2. Kiosk checks pairing status (polled by kiosk in SETUP REQUIRED state)
export async function getStationPairingStatus(stationId) {
  if (!stationId) {
    throw new Error('Station ID is required to query pairing status.');
  }
  const normStationId = String(stationId).trim().toUpperCase();

  try {
    // Ensure newer operator support columns exist once per server process (avoids repeating DDL per poll)
    if (!operatorSupportColsEnsured) {
      await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS hotline_number VARCHAR(40);').catch(() => {});
      await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS support_hours VARCHAR(120);').catch(() => {});
      await query('ALTER TABLE operators ADD COLUMN IF NOT EXISTS business_address TEXT;').catch(() => {});
      operatorSupportColsEnsured = true;
    }

    const sql = `
      SELECT s.id, s.name, s.address, s.total_compartments, s.status, s.binding_status, s.operator_id, s.pairing_code, s.pairing_requested_at, s.updated_at,
             COALESCE(o.name, 'Operator') AS operator_name,
             o.email AS operator_email,
             o.phone AS operator_phone,
             o.hotline_number AS operator_hotline,
             o.support_hours AS operator_support_hours,
             o.business_address AS operator_business_address
      FROM locker_stations s
      LEFT JOIN operators o ON o.id = s.operator_id
      WHERE s.id = $1;
    `;
    const res = await query(sql, [normStationId]);
    if (res.rows && res.rows.length > 0) {
      const row = res.rows[0];
      if (row.binding_status === 'PENDING_CONFIRMATION' && row.pairing_requested_at) {
        const elapsedMs = Date.now() - new Date(row.pairing_requested_at).getTime();
        if (elapsedMs >= 60000) {
          await query(
            `UPDATE locker_stations
             SET binding_status = 'EXPIRED', pairing_code = NULL, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND binding_status = 'PENDING_CONFIRMATION';`,
            [normStationId]
          );
          return {
            ...row,
            binding_status: 'EXPIRED',
            pairing_code: null,
            exists: true,
          };
        }
      }
      return {
        ...row,
        exists: true,
      };
    }
  } catch (err) {
    console.warn('[LockerService] getStationPairingStatus DB error:', err.message);
  }

  return {
    id: normStationId,
    exists: false,
    binding_status: 'UNREGISTERED',
    pairing_code: null,
    pairing_requested_at: null,
  };
}

// 3. Kiosk technician approves pairing on touchscreen
export async function confirmStationPairing(stationId, pairingCode) {
  if (!stationId) {
    const err = new Error('Station ID is required to confirm pairing.');
    err.statusCode = 400;
    throw err;
  }
  const cleanPairingCode = String(pairingCode || '').trim();
  if (!cleanPairingCode) {
    const err = new Error('Pairing confirmation code is required.');
    err.statusCode = 400;
    throw err;
  }

  await ensureAdminTables();
  const normStationId = String(stationId).trim().toUpperCase();

  // Generate a random 32-byte per-station device token; store only its SHA-256 hash in PostgreSQL.
  // The raw deviceToken is returned once in the pairing confirmation response (like an API key).
  const rawDeviceToken = crypto.randomBytes(32).toString('hex');
  const deviceTokenHash = crypto.createHash('sha256').update(rawDeviceToken).digest('hex');

  const sql = `
    UPDATE locker_stations
    SET
      binding_status = 'BOUND_ACTIVE',
      pairing_code = NULL,
      device_token_hash = $3,
      status = 'online',
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $1
      AND binding_status = 'PENDING_CONFIRMATION'
      AND pairing_code = $2
      AND pairing_requested_at >= NOW() - INTERVAL '60 seconds'
    RETURNING id, name, address, total_compartments, status, binding_status, operator_id, payment_account_id, epayment_enabled, created_at, updated_at;
  `;
  const res = await query(sql, [normStationId, cleanPairingCode, deviceTokenHash]);

  if (!res.rows || res.rows.length === 0) {
    const existingRes = await query(
      'SELECT id, binding_status, pairing_requested_at FROM locker_stations WHERE id = $1 LIMIT 1;',
      [normStationId]
    );
    if (!existingRes.rows || existingRes.rows.length === 0) {
      const err = new Error(`Station ${normStationId} was not found for pairing confirmation.`);
      err.statusCode = 409;
      throw err;
    }
    const existing = existingRes.rows[0];
    if (existing.binding_status !== 'PENDING_CONFIRMATION') {
      const err = new Error('Station is not awaiting pairing confirmation.');
      err.statusCode = 409;
      throw err;
    }
    const requestedAtMs = existing.pairing_requested_at
      ? new Date(existing.pairing_requested_at).getTime()
      : 0;
    if (!requestedAtMs || Date.now() - requestedAtMs > 60000) {
      const err = new Error('Pairing request has expired. Please initiate a new pairing request.');
      err.statusCode = 409;
      throw err;
    }
    const err = new Error('Invalid pairing confirmation code.');
    err.statusCode = 400;
    throw err;
  }

  const boundStation = res.rows[0];

  // Ensure compartments exist for the newly bound station according to its configured capacity
  const totalComps = boundStation.total_compartments
    ? Number(boundStation.total_compartments)
    : 16;

  for (let i = 1; i <= totalComps; i++) {
    const boxNum = i < 10 ? `0${i}` : `${i}`;
    let size = 'medium';
    if (i <= 4) size = 'small';
    else if (i > 12) size = 'large';

    const compSql = `
      INSERT INTO locker_compartments (station_id, box_number, size, status, updated_at)
      VALUES ($1, $2, $3, 'available', CURRENT_TIMESTAMP)
      ON CONFLICT (station_id, box_number) DO NOTHING;
    `;
    await query(compSql, [normStationId, boxNum, size]);
  }

  await recordSystemLog({
    category: 'system',
    sourceId: normStationId,
    tag: 'Machine Bound',
    severity: 'info',
    message: `[${normStationId}] Locker station pairing confirmed and activated online.`,
    details: { stationId: normStationId, operatorId: boundStation.operator_id || null },
  });

  return {
    ...boundStation,
    deviceToken: rawDeviceToken,
  };
}

// 3A. Kiosk technician declines pairing on touchscreen
export async function declineStationPairing(stationId) {
  if (!stationId) {
    throw new Error('Station ID is required to decline pairing.');
  }
  const normStationId = String(stationId).trim().toUpperCase();

  const sql = `
    UPDATE locker_stations
    SET
      binding_status = 'DECLINED',
      pairing_code = NULL,
      updated_at = CURRENT_TIMESTAMP
    WHERE UPPER(id) = $1
      AND binding_status = 'PENDING_CONFIRMATION'
    RETURNING id, binding_status;
  `;
  const res = await query(sql, [normStationId]);

  await recordSystemLog({
    category: 'system',
    sourceId: normStationId,
    tag: 'Pairing Declined',
    severity: 'warning',
    message: `[${normStationId}] Locker station pairing request was declined at terminal.`,
    details: { stationId: normStationId },
  });

  if (res.rows && res.rows[0]) {
    return res.rows[0];
  }

  return {
    id: normStationId,
    binding_status: 'DECLINED',
  };
}

// 3B. Operator/Super Admin unbinds a locker station, detaching it and resetting kiosk to UNBOUND
export async function unbindLockerStation(stationId, operatorId, { force = false } = {}) {
  if (!stationId) {
    const err = new Error('Station ID is required to unbind.');
    err.statusCode = 400;
    throw err;
  }

  const normStationId = String(stationId).trim().toUpperCase();

  // Verify station exists and check operator ownership if operatorId is provided
  const existingRes = await query(
    'SELECT id, name, binding_status, operator_id FROM locker_stations WHERE id = $1',
    [normStationId]
  );

  if (!existingRes.rows || existingRes.rows.length === 0) {
    const err = new Error(`Station ${normStationId} not found.`);
    err.statusCode = 404;
    throw err;
  }

  const existing = existingRes.rows[0];
  if (
    operatorId &&
    existing.operator_id &&
    Number(existing.operator_id) !== Number(operatorId)
  ) {
    const err = new Error(`You are not authorized to unbind station ${normStationId}.`);
    err.statusCode = 403;
    throw err;
  }

  const occupiedRes = await query(
    `SELECT COUNT(*) AS occupied_count
     FROM locker_compartments
     WHERE station_id = $1 AND status = 'occupied'`,
    [normStationId]
  );
  const occupiedCount = Number(occupiedRes.rows && occupiedRes.rows[0] ? occupiedRes.rows[0].occupied_count : 0);
  if (occupiedCount > 0 && !force) {
    const err = new Error(
      `Cannot unbind station ${normStationId}: ${occupiedCount} compartment(s) are still occupied. Confirm force unbind to override.`
    );
    err.statusCode = 409;
    err.code = 'OCCUPIED_COMPARTMENTS';
    err.occupiedCount = occupiedCount;
    throw err;
  }

  await ensureAdminTables();

  // Mark station as UNBOUND, revoke its per-station device token, and detach operator_id & payment link
  // while preserving permanent Locker ID & online status so it can be reassigned cleanly.
  const updateRes = await query(
    `UPDATE locker_stations
     SET
       binding_status = 'UNBOUND',
       operator_id = NULL,
       payment_account_id = NULL,
       epayment_enabled = FALSE,
       pairing_code = NULL,
       pairing_requested_at = NULL,
       device_token_hash = NULL,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING id, name, address, total_compartments, status, binding_status, operator_id, payment_account_id, epayment_enabled, created_at, updated_at;`,
    [normStationId]
  );

  await recordSystemLog({
    category: 'system',
    sourceId: normStationId,
    tag: 'Machine Unbound',
    severity: force && occupiedCount > 0 ? 'warn' : 'info',
    message: `[${normStationId}] Locker station (${existing.name || normStationId}) was unbound from operator${force && occupiedCount > 0 ? ` (forced with ${occupiedCount} occupied box(es))` : ''}.`,
    details: {
      stationId: normStationId,
      previousOperatorId: existing.operator_id || null,
      forced: Boolean(force),
      occupiedCount,
    },
  });

  return updateRes.rows[0];
}

// 4. Returns all registered fleet locker stations for Operator views
// Multi-tenant: Only returns BOUND ACTIVE stations; if operatorId is provided, filters strictly to that operator.
export async function getAllLockerStations(operatorId) {
  try {
    await ensureAdminTables();
    let sql;
    let params;

    if (operatorId) {
      sql = `
        SELECT s.id, s.name, s.address, s.total_compartments, s.status, s.binding_status, s.operator_id,
               COALESCE(o.name, 'Operator') AS operator_name,
               s.epayment_enabled, s.payment_account_id,
               opa.merchant_name AS payment_merchant_name,
               opa.merchant_no AS payment_merchant_no,
               opa.provider AS payment_provider,
               opa.mode AS payment_mode,
               opa.is_enabled AS payment_account_enabled,
               s.pairing_code, s.pairing_requested_at, s.created_at, s.updated_at
        FROM locker_stations s
        LEFT JOIN operators o ON o.id = s.operator_id
        LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
        WHERE s.binding_status = 'BOUND_ACTIVE' AND s.operator_id = $1
        ORDER BY s.updated_at DESC;
      `;
      params = [Number(operatorId)];
    } else {
      sql = `
        SELECT s.id, s.name, s.address, s.total_compartments, s.status, s.binding_status, s.operator_id,
               COALESCE(o.name, 'Operator') AS operator_name,
               s.epayment_enabled, s.payment_account_id,
               opa.merchant_name AS payment_merchant_name,
               opa.merchant_no AS payment_merchant_no,
               opa.provider AS payment_provider,
               opa.mode AS payment_mode,
               opa.is_enabled AS payment_account_enabled,
               s.pairing_code, s.pairing_requested_at, s.created_at, s.updated_at
        FROM locker_stations s
        LEFT JOIN operators o ON o.id = s.operator_id
        LEFT JOIN operator_payment_accounts opa ON opa.id = s.payment_account_id
        WHERE s.binding_status = 'BOUND_ACTIVE'
        ORDER BY s.updated_at DESC;
      `;
      params = [];
    }

    const res = await query(sql, params);
    if (res.rows) {
      return res.rows;
    }
  } catch (err) {
    console.warn('[LockerService] getAllLockerStations DB error:', err.message);
  }
  return [];
}

let remoteCmdTableEnsured = false;

async function ensureRemoteCommandsTable() {
  if (remoteCmdTableEnsured) return;
  await query(`
    CREATE TABLE IF NOT EXISTS locker_remote_commands (
      id SERIAL PRIMARY KEY,
      station_id VARCHAR(50) NOT NULL,
      box_number VARCHAR(10) NOT NULL,
      order_id VARCHAR(50),
      status VARCHAR(20) DEFAULT 'PENDING',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  remoteCmdTableEnsured = true;
}

// Ownership check: verifies that the given operator owns the target station
export async function assertOperatorOwnsStation(stationId, operatorId) {
  const normStationId = String(stationId || '').trim().toUpperCase();
  const res = await query(
    'SELECT id, operator_id FROM locker_stations WHERE UPPER(id) = $1 LIMIT 1;',
    [normStationId]
  );
  if (!res.rows || res.rows.length === 0) {
    const err = new Error(`Locker ${normStationId} was not found.`);
    err.statusCode = 404;
    throw err;
  }
  const station = res.rows[0];
  if (!station.operator_id || Number(station.operator_id) !== Number(operatorId)) {
    const err = new Error('Forbidden: You do not own this locker station.');
    err.statusCode = 403;
    throw err;
  }
  return station;
}

/**
 * Updates Level 2 Machine Payment Configuration for an operator's locker station:
 * toggles ePayment ON/OFF and links/unlinks an operator_payment_accounts record.
 */
export async function updateStationPaymentConfig({
  stationId,
  operatorId,
  epaymentEnabled,
  paymentAccountId,
}) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    const err = new Error('Operator authorization is required.');
    err.statusCode = 403;
    throw err;
  }

  await assertOperatorOwnsStation(stationId, opId);

  const normStationId = String(stationId || '').trim().toUpperCase();
  const currentRes = await query(
    `SELECT id, name, operator_id, epayment_enabled, payment_account_id
     FROM locker_stations
     WHERE UPPER(id) = $1
     LIMIT 1;`,
    [normStationId]
  );
  const currentStation = currentRes.rows[0];

  const enableFlag =
    epaymentEnabled !== undefined
      ? Boolean(epaymentEnabled)
      : Boolean(currentStation.epayment_enabled);

  let cleanAccountId = currentStation.payment_account_id
    ? Number(currentStation.payment_account_id)
    : null;
  if (paymentAccountId !== undefined) {
    if (paymentAccountId === null || String(paymentAccountId).trim() === '') {
      cleanAccountId = null;
    } else {
      const parsedId = Number(paymentAccountId);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        const err = new Error('Invalid paymentAccountId.');
        err.statusCode = 400;
        throw err;
      }
      cleanAccountId = parsedId;
    }
  }

  if (enableFlag && !cleanAccountId) {
    const err = new Error('A bound V5Pay merchant account is required before enabling ePayment on a locker.');
    err.statusCode = 400;
    throw err;
  }

  let accountSummary = null;
  if (cleanAccountId !== null) {
    const accRes = await query(
      `SELECT id, merchant_name, merchant_no, provider, mode, is_enabled
       FROM operator_payment_accounts
       WHERE id = $1 AND operator_id = $2
       LIMIT 1;`,
      [cleanAccountId, opId]
    );
    if (!accRes.rows || accRes.rows.length === 0) {
      const err = new Error('Selected V5Pay merchant account was not found for this operator.');
      err.statusCode = 400;
      throw err;
    }
    accountSummary = accRes.rows[0];
  }

  const updateRes = await query(
    `UPDATE locker_stations
     SET
       epayment_enabled = $1,
       payment_account_id = $2,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $3
     RETURNING id, name, operator_id, epayment_enabled, payment_account_id, updated_at;`,
    [enableFlag, cleanAccountId, currentStation.id]
  );

  const updated = updateRes.rows[0];

  await recordSystemLog({
    category: 'system',
    sourceId: updated.id,
    tag: 'Station ePayment Updated',
    severity: 'info',
    message: `[${updated.id}] Operator #${opId} set ePayment=${Boolean(updated.epayment_enabled)} (accountId=${updated.payment_account_id || 'none'}).`,
    details: {
      stationId: updated.id,
      operatorId: opId,
      epaymentEnabled: Boolean(updated.epayment_enabled),
      paymentAccountId: updated.payment_account_id ? Number(updated.payment_account_id) : null,
      merchantNo: accountSummary ? accountSummary.merchant_no : null,
    },
  });

  return {
    stationId: updated.id,
    stationName: updated.name,
    operatorId: updated.operator_id ? Number(updated.operator_id) : null,
    epaymentEnabled: Boolean(updated.epayment_enabled),
    paymentAccountId: updated.payment_account_id ? Number(updated.payment_account_id) : null,
    paymentMerchantName: accountSummary ? accountSummary.merchant_name : null,
    paymentMerchantNo: accountSummary ? accountSummary.merchant_no : null,
    paymentProvider: accountSummary ? accountSummary.provider : null,
    paymentMode: accountSummary ? accountSummary.mode : null,
    paymentAccountEnabled: accountSummary ? Boolean(accountSummary.is_enabled) : null,
    updatedAt: updated.updated_at,
  };
}

// Rider authorization check: verifies the rider is opening a door for a valid active order
export async function assertRiderCanOpenDoor(stationId, boxNumber, orderId) {
  const normStationId = String(stationId || '').trim().toUpperCase();
  const normBox = String(boxNumber || '').trim().padStart(2, '0');
  if (!orderId) {
    const err = new Error('Forbidden: Riders must specify an active orderId to open a compartment.');
    err.statusCode = 403;
    throw err;
  }

  const orderRes = await query(
    `SELECT id, station_id, compartment_number, dropoff_box_number, status
     FROM orders WHERE id = $1 LIMIT 1;`,
    [orderId]
  );
  if (!orderRes.rows || orderRes.rows.length === 0) {
    const err = new Error(`Order ${orderId} was not found.`);
    err.statusCode = 404;
    throw err;
  }

  const order = orderRes.rows[0];
  if (order.status === 'dropped_off' || order.status === 'pending_pickup') {
    const orderBox = String(order.dropoff_box_number || order.compartment_number || '').trim().padStart(2, '0');
    if (String(order.station_id || '').trim().toUpperCase() !== normStationId || orderBox !== normBox) {
      const err = new Error('Forbidden: Box does not match the drop-off compartment for this order.');
      err.statusCode = 403;
      throw err;
    }
    return order;
  }

  if (order.status === 'ready_for_delivery') {
    if (String(order.station_id || '').trim().toUpperCase() !== normStationId) {
      const err = new Error('Forbidden: Station does not match the assigned locker station for this order.');
      err.statusCode = 403;
      throw err;
    }
    const compRes = await query(
      `SELECT status FROM locker_compartments WHERE UPPER(station_id) = $1 AND box_number = $2 LIMIT 1;`,
      [normStationId, normBox]
    );
    if (!compRes.rows || compRes.rows.length === 0 || compRes.rows[0].status !== 'available') {
      const err = new Error('Forbidden: Selected compartment is not available for delivery.');
      err.statusCode = 403;
      throw err;
    }
    return order;
  }

  const err = new Error(`Forbidden: Order ${orderId} is not in a rider-accessible state (${order.status}).`);
  err.statusCode = 403;
  throw err;
}

// Queues a remote door-open command for the physical kiosk terminal to execute via LockerModule.openBox
export async function enqueueRemoteOpenDoor(stationId, boxNumber, orderId) {
  const normStationId = String(stationId || '').trim().toUpperCase();
  const parsedBoxNum = parseInt(boxNumber, 10);
  const normBox = String(boxNumber || '').trim().padStart(2, '0');
  if (!normStationId || !normBox || Number.isNaN(parsedBoxNum) || parsedBoxNum < 1) {
    const err = new Error('stationId and a valid boxNumber are required.');
    err.statusCode = 400;
    throw err;
  }

  // Validate dynamically against the doors that actually exist on this locker
  const stationRes = await query(
    'SELECT id, total_compartments FROM locker_stations WHERE UPPER(id) = $1',
    [normStationId]
  );
  if (!stationRes.rows || stationRes.rows.length === 0) {
    const err = new Error(`Locker ${normStationId} was not found.`);
    err.statusCode = 404;
    throw err;
  }

  const compsRes = await query(
    'SELECT box_number FROM locker_compartments WHERE UPPER(station_id) = $1',
    [normStationId]
  );

  if (compsRes.rows && compsRes.rows.length > 0) {
    const hasDoor = compsRes.rows.some(
      (c) => String(c.box_number).padStart(2, '0') === normBox || Number(c.box_number) === parsedBoxNum
    );
    if (!hasDoor) {
      const err = new Error(
        `Door #${normBox} does not exist on locker ${normStationId} (${compsRes.rows.length} doors).`
      );
      err.statusCode = 400;
      throw err;
    }
  } else {
    const maxDoors = Number(stationRes.rows[0].total_compartments) || 0;
    if (maxDoors > 0 && parsedBoxNum > maxDoors) {
      const err = new Error(
        `Door #${normBox} exceeds locker ${normStationId} capacity (${maxDoors} doors).`
      );
      err.statusCode = 400;
      throw err;
    }
  }

  await ensureRemoteCommandsTable();
  const res = await query(
    `INSERT INTO locker_remote_commands (station_id, box_number, order_id, status)
     VALUES ($1, $2, $3, 'PENDING')
     RETURNING id, station_id, box_number, order_id, status, created_at;`,
    [normStationId, normBox, orderId || null]
  );
  return res.rows[0];
}

// Atomically fetches and marks pending remote open commands as DISPATCHED for a kiosk station
export async function consumePendingOpenDoors(stationId) {
  const normStationId = String(stationId || '').trim().toUpperCase();
  if (!normStationId) return [];

  await touchStationHeartbeat(normStationId);
  await ensureRemoteCommandsTable();
  const res = await query(
    `UPDATE locker_remote_commands
     SET status = 'DISPATCHED'
     WHERE id IN (
       SELECT id FROM locker_remote_commands
       WHERE UPPER(station_id) = $1
         AND status = 'PENDING'
         AND created_at >= NOW() - INTERVAL '5 minutes'
       ORDER BY id ASC
     )
     RETURNING id, station_id, box_number, order_id, created_at;`,
    [normStationId]
  );
  return res.rows || [];
}

// Updates live physical door latch sensor readings (OPEN vs CLOSED) reported by the kiosk tablet.
// Uses one batch UNNEST update so syncing all 10-50 doors only takes a single PostgreSQL round-trip.
export async function updateStationDoorSensors(stationId, doorsMap) {
  await ensureDoorSensorColumns();
  const normStationId = String(stationId || '').trim().toUpperCase();
  if (!normStationId) {
    const err = new Error('stationId is required.');
    err.statusCode = 400;
    throw err;
  }

  if (!doorsMap || typeof doorsMap !== 'object' || Array.isArray(doorsMap)) {
    const err = new Error('doors object mapping boxNumber -> boolean is required.');
    err.statusCode = 400;
    throw err;
  }

  const keys = Object.keys(doorsMap);
  // Protect the server from oversized payloads (a physical locker cabinet has at most 50 doors).
  if (keys.length > 100) {
    const err = new Error('Too many door sensor entries provided (maximum 100 keys).');
    err.statusCode = 400;
    throw err;
  }

  // Deduplicate normalized box numbers using a Map (e.g., "1" and "01" both normalize to "01")
  // so PostgreSQL's batch UNNEST update never receives duplicate rows for the same compartment.
  const dedupedDoors = new Map();
  for (let i = 0; i < keys.length; i += 1) {
    const rawKey = keys[i];
    const parsedNum = parseInt(String(rawKey).trim(), 10);
    if (Number.isNaN(parsedNum) || parsedNum < 1 || parsedNum > 50) {
      continue;
    }
    const normBox = String(parsedNum).padStart(2, '0');
    const isOpen = Boolean(doorsMap[rawKey]);
    dedupedDoors.set(normBox, isOpen);
  }

  if (dedupedDoors.size === 0) {
    const err = new Error('No valid door sensor entries were provided.');
    err.statusCode = 400;
    throw err;
  }

  const boxNumbers = [];
  const openFlags = [];
  for (const [boxNumber, isOpen] of dedupedDoors.entries()) {
    boxNumbers.push(boxNumber);
    openFlags.push(isOpen);
  }

  await touchStationHeartbeat(normStationId);

  const sql = `
    UPDATE locker_compartments AS c
    SET is_door_open = v.is_door_open,
        door_sensor_updated_at = CURRENT_TIMESTAMP
    FROM UNNEST($2::text[], $3::boolean[]) AS v(box_number, is_door_open)
    WHERE UPPER(c.station_id) = $1
      AND c.box_number = v.box_number
    RETURNING c.box_number, c.is_door_open, c.door_sensor_updated_at;
  `;
  const res = await query(sql, [normStationId, boxNumbers, openFlags]);
  return res.rows || [];
}
