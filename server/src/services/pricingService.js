import { pool, query } from '../config/db.js';
import { ENV } from '../config/env.js';

// ==============================================================================
// SERVICE: Operator Laundry Services, Weight Rules, Soap & Surcharge Pricing
// Multi-tenant per operator across 3 normalized PostgreSQL tables:
//   1. operator_services      (services + rate_per_kg)
//   2. operator_weight_rules  (min_billable_kg, default_scale_kg, compartment max kg)
//   3. operator_addons        (soaps, softener & surcharge prices)
// ==============================================================================

export const DEFAULT_PRICING_CONFIG = {
  services: [],
  weightRules: {
    minBillableKg: 0,
    defaultScaleKg: 0,
    smallMaxKg: 0,
    mediumMaxKg: 0,
    largeMaxKg: 0,
  },
  addons: [],
};

// In-memory fallback for local development without DATABASE_URL
const inMemoryPricingByOperator = new Map();

let pricingTablesEnsured = false;

/**
 * Ensures `operator_services`, `operator_weight_rules`, and `operator_addons` exist in PostgreSQL.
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
      active BOOLEAN NOT NULL DEFAULT TRUE,
      recommended BOOLEAN NOT NULL DEFAULT FALSE,
      is_custom BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_operator_service_key UNIQUE (operator_id, service_key)
    );
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS operator_weight_rules (
      operator_id INT PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
      min_billable_kg NUMERIC(6,2) NOT NULL DEFAULT 0,
      default_scale_kg NUMERIC(6,2) NOT NULL DEFAULT 0,
      small_max_kg NUMERIC(6,2) NOT NULL DEFAULT 0,
      medium_max_kg NUMERIC(6,2) NOT NULL DEFAULT 0,
      large_max_kg NUMERIC(6,2) NOT NULL DEFAULT 0,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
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
      const roundedPrice = Math.round(cleanPrice * 100) / 100;
      return {
        id: String(svc.id || 'service_' + (idx + 1)).trim(),
        label: String(svc.label || 'Laundry Service').trim(),
        price: roundedPrice,
        ratePerKg: roundedPrice,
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

  const rawWeight = (raw && raw.weightRules) || {};
  function cleanNonNegativeNumber(val) {
    const num = parseFloat(val);
    if (isNaN(num) || num < 0) {
      return 0;
    }
    return Math.round(num * 10) / 10;
  }

  const weightRules = {
    minBillableKg: cleanNonNegativeNumber(rawWeight.minBillableKg),
    defaultScaleKg: cleanNonNegativeNumber(rawWeight.defaultScaleKg),
    smallMaxKg: cleanNonNegativeNumber(rawWeight.smallMaxKg),
    mediumMaxKg: cleanNonNegativeNumber(rawWeight.mediumMaxKg),
    largeMaxKg: cleanNonNegativeNumber(rawWeight.largeMaxKg),
  };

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
    weightRules: weightRules,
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
           operator_id, service_key, label, description, rate_per_kg, active, recommended, is_custom, sort_order, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
         ON CONFLICT (operator_id, service_key) DO UPDATE SET
           label = EXCLUDED.label,
           description = EXCLUDED.description,
           rate_per_kg = EXCLUDED.rate_per_kg,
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

    // 2. Sync operator_weight_rules
    const wr = sanitized.weightRules;
    const wrRes = await client.query(
      `INSERT INTO operator_weight_rules (
         operator_id, min_billable_kg, default_scale_kg, small_max_kg, medium_max_kg, large_max_kg, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
       ON CONFLICT (operator_id) DO UPDATE SET
         min_billable_kg = EXCLUDED.min_billable_kg,
         default_scale_kg = EXCLUDED.default_scale_kg,
         small_max_kg = EXCLUDED.small_max_kg,
         medium_max_kg = EXCLUDED.medium_max_kg,
         large_max_kg = EXCLUDED.large_max_kg,
         updated_at = CURRENT_TIMESTAMP
       RETURNING updated_at;`,
      [numOpId, wr.minBillableKg, wr.defaultScaleKg, wr.smallMaxKg, wr.mediumMaxKg, wr.largeMaxKg]
    );
    if (wrRes.rows[0] && wrRes.rows[0].updated_at) {
      latestUpdatedAt = wrRes.rows[0].updated_at;
    }

    // 3. Sync operator_addons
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

  const [svcRes, wrRes, adRes] = await Promise.all([
    query(
      `SELECT service_key, label, description, rate_per_kg, active, recommended, is_custom, updated_at
       FROM operator_services
       WHERE operator_id = $1
       ORDER BY sort_order ASC, id ASC;`,
      [numOpId]
    ),
    query(
      `SELECT min_billable_kg, default_scale_kg, small_max_kg, medium_max_kg, large_max_kg, updated_at
       FROM operator_weight_rules
       WHERE operator_id = $1
       LIMIT 1;`,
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
    (wrRes.rows && wrRes.rows.length > 0) ||
    (adRes.rows && adRes.rows.length > 0);

  // Auto-migrate legacy JSONB row into the 3 normalized tables if present
  if (!hasNormalizedRows) {
    try {
      const legacyRes = await query(
        `SELECT services_json, weight_rules_json, addons_json, updated_at
         FROM operator_pricing_settings
         WHERE operator_id = $1
         LIMIT 1;`,
        [numOpId]
      );
      if (legacyRes.rows && legacyRes.rows.length > 0) {
        const legacy = legacyRes.rows[0];
        const migrated = sanitizePricingPayload({
          services: legacy.services_json,
          weightRules: legacy.weight_rules_json,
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
      return {
        id: row.service_key,
        label: row.label,
        description: row.description || '',
        price: svcPrice,
        ratePerKg: svcPrice,
        active: row.active !== false,
        recommended: Boolean(row.recommended),
        isCustom: Boolean(row.is_custom),
      };
    });
  }

  let weightRules = defaults.weightRules;
  if (wrRes.rows && wrRes.rows.length > 0) {
    const wrRow = wrRes.rows[0];
    weightRules = {
      minBillableKg: parseFloat(wrRow.min_billable_kg) || 0,
      defaultScaleKg: parseFloat(wrRow.default_scale_kg) || 0,
      smallMaxKg: parseFloat(wrRow.small_max_kg) || 0,
      mediumMaxKg: parseFloat(wrRow.medium_max_kg) || 0,
      largeMaxKg: parseFloat(wrRow.large_max_kg) || 0,
    };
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
    (wrRes.rows && wrRes.rows[0] && wrRes.rows[0].updated_at) ||
    (svcRes.rows && svcRes.rows[0] && svcRes.rows[0].updated_at) ||
    (adRes.rows && adRes.rows[0] && adRes.rows[0].updated_at) ||
    null;

  return {
    services: services,
    weightRules: weightRules,
    addons: addons,
    updatedAt: latestUpdatedAt,
  };
}

/**
 * Upserts operator service & pricing configuration across the 3 normalized PostgreSQL tables.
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
