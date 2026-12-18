import { pool, query } from '../config/db.js';
import { ENV } from '../config/env.js';

// ==============================================================================
// SERVICE: Operator Laundry Services, Soap & Surcharge Pricing
// Multi-tenant per operator across 2 normalized PostgreSQL tables:
//   1. operator_services (services + price per load + optional max_kg per load)
//   2. operator_addons   (soaps, softener & surcharge prices)
// ==============================================================================

export const DEFAULT_PRICING_CONFIG = {
  services: [],
  addons: [],
};

/**
 * Calculates the service charge using per-load rounding UP.
 * Example: price = 195, maxKg = 8 -> 1..8 kg = 1 load (₱195), 8.1..16 kg = 2 loads (₱390).
 * When maxKg is 0 (flat per-item service like Fold), autoLoads defaults to 1.
 * Staff may also supply manualLoads (whole number 1..50) to override (e.g. separating whites/coloreds).
 */
export function calculateServiceLoadCharge(weightKg, service, manualLoads = null) {
  const wt = Number(weightKg) || 0;
  let rawPrice = 0;
  let rawMaxKg = 0;

  if (service && typeof service === 'object') {
    if (service.price !== undefined) {
      rawPrice = Number(service.price) || 0;
    } else {
      rawPrice = Number(service.ratePerKg) || 0;
    }
    if (service.maxKg !== undefined) {
      rawMaxKg = Number(service.maxKg) || 0;
    } else {
      rawMaxKg = Number(service.max_kg) || 0;
    }
  }

  const unitPrice = Math.round(Math.max(0, rawPrice) * 100) / 100;
  const maxKg = Math.round(Math.max(0, rawMaxKg) * 100) / 100;

  let autoLoads = 1;
  if (maxKg > 0 && wt > 0) {
    // Round ratio slightly so exact multiples (e.g. 1.5 / 0.5 or 24 / 8) never round up due to IEEE-754 noise.
    const ratio = Math.round((wt / maxKg) * 1e9) / 1e9;
    autoLoads = Math.max(1, Math.ceil(ratio));
  }

  let billableLoads = autoLoads;
  if (manualLoads !== null && manualLoads !== undefined && manualLoads !== '') {
    const parsedManual = Number(manualLoads);
    if (Number.isInteger(parsedManual) && parsedManual >= 1) {
      billableLoads = Math.min(50, parsedManual);
    }
  }

  const serviceCharge = Math.round(billableLoads * unitPrice * 100) / 100;
  return {
    unitPrice: unitPrice,
    maxKg: maxKg,
    autoLoads: autoLoads,
    billableLoads: billableLoads,
    serviceCharge: serviceCharge,
  };
}

/**
 * Finds the matching service entry for an order's selected serviceTier label or key.
 */
export function findMatchingService(serviceTier, services) {
  if (!serviceTier || !Array.isArray(services) || services.length === 0) {
    return null;
  }
  const target = String(serviceTier).trim().toLowerCase();
  if (!target) {
    return null;
  }
  for (let i = 0; i < services.length; i += 1) {
    const svc = services[i];
    if (!svc) continue;
    const svcLabel = String(svc.label || '').trim().toLowerCase();
    const svcId = String(svc.id || '').trim().toLowerCase();
    if (svcLabel === target || svcId === target) {
      return svc;
    }
  }
  return null;
}

// In-memory fallback for local development without DATABASE_URL
const inMemoryPricingByOperator = new Map();

let pricingTablesEnsured = false;

/**
 * Ensures `operator_services` and `operator_addons` exist in PostgreSQL.
 */
export async function ensurePricingTables() {
  if (pricingTablesEnsured || !ENV.databaseUrl) {
    return;
  }
  await query(`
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
  `);
  await query(`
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
  `);
  await query(`ALTER TABLE operator_services ADD COLUMN IF NOT EXISTS max_kg NUMERIC(10,2) NOT NULL DEFAULT 0;`);
  await query(`CREATE INDEX IF NOT EXISTS idx_operator_services_op ON operator_services(operator_id);`);
  await query(`CREATE INDEX IF NOT EXISTS idx_operator_addons_op ON operator_addons(operator_id);`);
  pricingTablesEnsured = true;
}

function cloneDefaultPricing() {
  return JSON.parse(JSON.stringify(DEFAULT_PRICING_CONFIG));
}

function sanitizePricingPayload(raw) {
  const defaults = cloneDefaultPricing();

  let services = defaults.services;
  if (raw && Array.isArray(raw.services) && raw.services.length > 0) {
    services = raw.services.map(function (svc, idx) {
      const rawPrice = svc.price !== undefined ? svc.price : svc.ratePerKg;
      let cleanPrice = parseFloat(rawPrice);
      if (isNaN(cleanPrice) || cleanPrice < 0) {
        cleanPrice = 0;
      }
      const rawMaxKg = svc.maxKg !== undefined ? svc.maxKg : svc.max_kg;
      let cleanMaxKg = parseFloat(rawMaxKg);
      if (isNaN(cleanMaxKg) || cleanMaxKg < 0) {
        cleanMaxKg = 0;
      }
      const roundedPrice = Math.round(cleanPrice * 100) / 100;
      const roundedMaxKg = Math.round(cleanMaxKg * 100) / 100;
      return {
        id: String(svc.id || 'service_' + (idx + 1)).trim(),
        label: String(svc.label || 'Laundry Service').trim(),
        price: roundedPrice,
        ratePerKg: roundedPrice,
        maxKg: roundedMaxKg,
        description: String(svc.description || '').trim(),
        active: svc.active !== false,
        recommended: Boolean(svc.recommended),
        isCustom: Boolean(svc.isCustom),
      };
    });
  }

  // Guarantee at least one active service tier so kiosk & billing always have a selectable service
  const hasActiveService = services.some(function (s) {
    return s.active;
  });
  if (!hasActiveService && services.length > 0) {
    services[0].active = true;
  }

  let addons = defaults.addons;
  if (raw && Array.isArray(raw.addons)) {
    addons = raw.addons.map(function (item, idx) {
      let cleanPrice = parseFloat(item.price);
      if (isNaN(cleanPrice) || cleanPrice < 0) {
        cleanPrice = 0;
      }
      const rawCategory = String(item.category || '').trim();
      let cleanCategory = 'General';
      if (rawCategory) {
        cleanCategory = rawCategory.slice(0, 30);
      }
      return {
        id: String(item.id || 'addon_' + (idx + 1)).trim(),
        label: String(item.label || 'Add-on Item').trim(),
        description: String(item.description || '').trim(),
        price: Math.round(cleanPrice * 100) / 100,
        category: cleanCategory,
        autoApply: Boolean(item.autoApply),
        active: item.active !== false,
        isCustom: Boolean(item.isCustom),
      };
    });
  }

  return {
    services: services,
    addons: addons,
  };
}

async function saveNormalizedPricingInDb(numOpId, sanitized) {
  const client = await pool.connect();
  let latestUpdatedAt = new Date();

  try {
    await client.query('BEGIN');

    // 1. Sync operator_services
    const serviceKeys = sanitized.services.map(function (s) {
      return s.id;
    });
    if (serviceKeys.length > 0) {
      await client.query(
        `DELETE FROM operator_services
         WHERE operator_id = $1 AND NOT (service_key = ANY($2::varchar[]));`,
        [numOpId, serviceKeys]
      );
    } else {
      await client.query(`DELETE FROM operator_services WHERE operator_id = $1;`, [numOpId]);
    }

    for (let i = 0; i < sanitized.services.length; i++) {
      const svc = sanitized.services[i];
      const svcRes = await client.query(
        `INSERT INTO operator_services (
           operator_id, service_key, label, description, rate_per_kg, max_kg, active, recommended, is_custom, sort_order, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)
         ON CONFLICT (operator_id, service_key) DO UPDATE SET
           label = EXCLUDED.label,
           description = EXCLUDED.description,
           rate_per_kg = EXCLUDED.rate_per_kg,
           max_kg = EXCLUDED.max_kg,
           active = EXCLUDED.active,
           recommended = EXCLUDED.recommended,
           is_custom = EXCLUDED.is_custom,
           sort_order = EXCLUDED.sort_order,
           updated_at = CURRENT_TIMESTAMP
         RETURNING updated_at;`,
        [
          numOpId,
          svc.id,
          svc.label,
          svc.description,
          svc.ratePerKg,
          svc.maxKg,
          svc.active,
          svc.recommended,
          svc.isCustom,
          i,
        ]
      );
      if (svcRes.rows[0] && svcRes.rows[0].updated_at) {
        latestUpdatedAt = svcRes.rows[0].updated_at;
      }
    }

    // 2. Sync operator_addons
    const addonKeys = sanitized.addons.map(function (a) {
      return a.id;
    });
    if (addonKeys.length > 0) {
      await client.query(
        `DELETE FROM operator_addons
         WHERE operator_id = $1 AND NOT (addon_key = ANY($2::varchar[]));`,
        [numOpId, addonKeys]
      );
    } else {
      await client.query(`DELETE FROM operator_addons WHERE operator_id = $1;`, [numOpId]);
    }

    for (let j = 0; j < sanitized.addons.length; j++) {
      const ad = sanitized.addons[j];
      const adRes = await client.query(
        `INSERT INTO operator_addons (
           operator_id, addon_key, label, description, price, category, auto_apply, active, is_custom, sort_order, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)
         ON CONFLICT (operator_id, addon_key) DO UPDATE SET
           label = EXCLUDED.label,
           description = EXCLUDED.description,
           price = EXCLUDED.price,
           category = EXCLUDED.category,
           auto_apply = EXCLUDED.auto_apply,
           active = EXCLUDED.active,
           is_custom = EXCLUDED.is_custom,
           sort_order = EXCLUDED.sort_order,
           updated_at = CURRENT_TIMESTAMP
         RETURNING updated_at;`,
        [
          numOpId,
          ad.id,
          ad.label,
          ad.description,
          ad.price,
          ad.category,
          ad.autoApply,
          ad.active,
          ad.isCustom,
          j,
        ]
      );
      if (adRes.rows[0] && adRes.rows[0].updated_at) {
        latestUpdatedAt = adRes.rows[0].updated_at;
      }
    }

    await client.query('COMMIT');
    return {
      ...sanitized,
      updatedAt: latestUpdatedAt,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Retrieves saved pricing configuration for a specific operator (or default pricing if none saved yet).
 */
export async function getOperatorPricing(operatorId) {
  const numOpId = Number(operatorId);
  if (!numOpId || isNaN(numOpId)) {
    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  if (!ENV.databaseUrl) {
    const cached = inMemoryPricingByOperator.get(numOpId);
    if (cached) {
      return cached;
    }
    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  await ensurePricingTables();

  const [svcRes, adRes] = await Promise.all([
    query(
      `SELECT service_key, label, description, rate_per_kg, max_kg, active, recommended, is_custom, updated_at
       FROM operator_services
       WHERE operator_id = $1
       ORDER BY sort_order ASC, id ASC;`,
      [numOpId]
    ),
    query(
      `SELECT addon_key, label, description, price, category, auto_apply, active, is_custom, updated_at
       FROM operator_addons
       WHERE operator_id = $1
       ORDER BY sort_order ASC, id ASC;`,
      [numOpId]
    ),
  ]);

  const hasNormalizedRows =
    (svcRes.rows && svcRes.rows.length > 0) ||
    (adRes.rows && adRes.rows.length > 0);

  // Auto-migrate legacy JSONB row into the normalized tables if present
  if (!hasNormalizedRows) {
    try {
      const legacyRes = await query(
        `SELECT services_json, addons_json, updated_at
         FROM operator_pricing_settings
         WHERE operator_id = $1
         LIMIT 1;`,
        [numOpId]
      );
      if (legacyRes.rows && legacyRes.rows.length > 0) {
        const legacy = legacyRes.rows[0];
        const migrated = sanitizePricingPayload({
          services: legacy.services_json,
          addons: legacy.addons_json,
        });
        return await saveNormalizedPricingInDb(numOpId, migrated);
      }
    } catch (legacyErr) {
      // Legacy table may not exist in fresh DBs; ignore safely
    }

    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  const defaults = cloneDefaultPricing();

  let services = defaults.services;
  if (svcRes.rows && svcRes.rows.length > 0) {
    services = svcRes.rows.map(function (row) {
      const svcPrice = parseFloat(row.rate_per_kg) || 0;
      const svcMaxKg = parseFloat(row.max_kg) || 0;
      return {
        id: row.service_key,
        label: row.label,
        description: row.description || '',
        price: svcPrice,
        ratePerKg: svcPrice,
        maxKg: svcMaxKg,
        active: row.active !== false,
        recommended: Boolean(row.recommended),
        isCustom: Boolean(row.is_custom),
      };
    });
  }

  let addons = defaults.addons;
  if (adRes.rows && adRes.rows.length > 0) {
    addons = adRes.rows.map(function (row) {
      return {
        id: row.addon_key,
        label: row.label,
        description: row.description || '',
        price: parseFloat(row.price) || 0,
        category: String(row.category || 'General').trim(),
        autoApply: Boolean(row.auto_apply),
        active: row.active !== false,
        isCustom: Boolean(row.is_custom),
      };
    });
  }

  const latestUpdatedAt =
    (svcRes.rows && svcRes.rows[0] && svcRes.rows[0].updated_at) ||
    (adRes.rows && adRes.rows[0] && adRes.rows[0].updated_at) ||
    null;

  return {
    services: services,
    addons: addons,
    updatedAt: latestUpdatedAt,
  };
}

/**
 * Upserts operator service & pricing configuration across the 2 normalized PostgreSQL tables.
 */
export async function saveOperatorPricing(operatorId, payload) {
  const numOpId = Number(operatorId);
  if (!numOpId || isNaN(numOpId)) {
    const err = new Error('Valid operatorId is required to save pricing settings.');
    err.statusCode = 400;
    throw err;
  }

  const sanitized = sanitizePricingPayload(payload);

  if (!ENV.databaseUrl) {
    const record = {
      ...sanitized,
      updatedAt: new Date().toISOString(),
    };
    inMemoryPricingByOperator.set(numOpId, record);
    return record;
  }

  await ensurePricingTables();
  return await saveNormalizedPricingInDb(numOpId, sanitized);
}

/**
 * Resolves live pricing for a physical kiosk station by finding the station's bound `operator_id`.
 */
export async function getStationPricing(stationId) {
  if (!stationId || !ENV.databaseUrl) {
    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  const normStationId = String(stationId).trim().toUpperCase();
  const stationRes = await query(
    `SELECT operator_id, binding_status
     FROM locker_stations
     WHERE id = $1
     LIMIT 1`,
    [normStationId]
  );

  if (
    !stationRes.rows ||
    stationRes.rows.length === 0 ||
    stationRes.rows[0].binding_status !== 'BOUND_ACTIVE' ||
    !stationRes.rows[0].operator_id
  ) {
    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  return await getOperatorPricing(stationRes.rows[0].operator_id);
}
