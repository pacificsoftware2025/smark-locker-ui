import { query } from '../config/db.js';
import { ENV } from '../config/env.js';

// ==============================================================================
// SERVICE: Operator Laundry Services, Weight Rules, Soap & Surcharge Pricing
// Multi-tenant per operator (`operator_pricing_settings` linked to `operators.id`)
// ==============================================================================

export const DEFAULT_PRICING_CONFIG = {
  services: [
    {
      id: 'wash_only',
      label: 'Wash Only',
      ratePerKg: 0,
      description: 'Machine wash only with standard spin',
      active: true,
      isCustom: false,
    },
    {
      id: 'wash_dry',
      label: 'Wash & Dry',
      ratePerKg: 0,
      description: 'Complete wash and hot air tumble dry',
      active: true,
      isCustom: false,
    },
    {
      id: 'wash_dry_fold',
      label: 'Wash, Dry & Fold',
      ratePerKg: 0,
      description: 'Full service: wash, dry, neatly folded in bag',
      active: true,
      recommended: true,
      isCustom: false,
    },
    {
      id: 'wash_dry_press',
      label: 'Wash, Dry & Press',
      ratePerKg: 0,
      description: 'Full wash, dry, and steam press finish',
      active: false,
      isCustom: false,
    },
  ],
  weightRules: {
    minBillableKg: 0,
    defaultScaleKg: 0,
    smallMaxKg: 0,
    mediumMaxKg: 0,
    largeMaxKg: 0,
  },
  addons: [
    {
      id: 'detergent_soap',
      label: 'Liquid Detergent / Soap',
      description: 'Standard laundry detergent soap per load',
      price: 0,
      category: 'soap',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'fabric_softener',
      label: 'Fabric Softener / Conditioner',
      description: 'Applied when customer selects Fabric Softener',
      price: 0,
      category: 'soap',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'hypoallergenic_soap',
      label: 'Hypoallergenic / Baby Soap',
      description: 'Gentle fragrance-free detergent option',
      price: 0,
      category: 'soap',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'color_safe_bleach',
      label: 'Color-Safe Bleach / Sanitizer',
      description: 'Antibacterial and whitening wash booster',
      price: 0,
      category: 'soap',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'stain_treatment',
      label: 'Extra Stain Pre-Treatment',
      description: 'Collar and spot enzyme pre-wash treatment',
      price: 0,
      category: 'surcharge',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'heavy_blanket',
      label: 'Heavy Blanket / Comforter',
      description: 'Bulky item machine handling surcharge',
      price: 0,
      category: 'surcharge',
      autoApply: false,
      active: true,
      isCustom: false,
    },
    {
      id: 'express_rush',
      label: 'Express Priority Wash',
      description: 'Expedited priority wash and dry cycle',
      price: 0,
      category: 'surcharge',
      autoApply: false,
      active: true,
      isCustom: false,
    },
  ],
};

// In-memory fallback for local development without DATABASE_URL
const inMemoryPricingByOperator = new Map();

let pricingTableEnsured = false;

/**
 * Ensures `operator_pricing_settings` table exists in PostgreSQL on first request.
 */
export async function ensurePricingTable() {
  if (pricingTableEnsured || !ENV.databaseUrl) {
    return;
  }
  await query(`
    CREATE TABLE IF NOT EXISTS operator_pricing_settings (
      operator_id INT PRIMARY KEY REFERENCES operators(id) ON DELETE CASCADE,
      services_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      weight_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      addons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  pricingTableEnsured = true;
}

function cloneDefaultPricing() {
  return JSON.parse(JSON.stringify(DEFAULT_PRICING_CONFIG));
}

function sanitizePricingPayload(raw) {
  const defaults = cloneDefaultPricing();

  let services = defaults.services;
  if (raw && Array.isArray(raw.services) && raw.services.length > 0) {
    services = raw.services.map(function (svc, idx) {
      let cleanRate = parseFloat(svc.ratePerKg);
      if (isNaN(cleanRate) || cleanRate < 0) {
        cleanRate = 0;
      }
      return {
        id: String(svc.id || 'service_' + (idx + 1)).trim(),
        label: String(svc.label || 'Laundry Service').trim(),
        ratePerKg: Math.round(cleanRate * 100) / 100,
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
      let cleanCategory = 'surcharge';
      if (item.category === 'soap') {
        cleanCategory = 'soap';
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

  await ensurePricingTable();

  const res = await query(
    `SELECT services_json, weight_rules_json, addons_json, updated_at
     FROM operator_pricing_settings
     WHERE operator_id = $1`,
    [numOpId]
  );

  if (!res.rows || res.rows.length === 0) {
    return {
      ...cloneDefaultPricing(),
      updatedAt: null,
    };
  }

  const row = res.rows[0];
  const sanitized = sanitizePricingPayload({
    services: row.services_json,
    weightRules: row.weight_rules_json,
    addons: row.addons_json,
  });

  return {
    ...sanitized,
    updatedAt: row.updated_at,
  };
}

/**
 * Upserts operator service & pricing configuration in PostgreSQL.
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

  await ensurePricingTable();

  const upsertRes = await query(
    `INSERT INTO operator_pricing_settings (
       operator_id,
       services_json,
       weight_rules_json,
       addons_json,
       updated_at
     ) VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT (operator_id) DO UPDATE SET
       services_json = EXCLUDED.services_json,
       weight_rules_json = EXCLUDED.weight_rules_json,
       addons_json = EXCLUDED.addons_json,
       updated_at = CURRENT_TIMESTAMP
     RETURNING services_json, weight_rules_json, addons_json, updated_at;`,
    [
      numOpId,
      JSON.stringify(sanitized.services),
      JSON.stringify(sanitized.weightRules),
      JSON.stringify(sanitized.addons),
    ]
  );

  const savedRow = upsertRes.rows[0];
  return {
    services: savedRow.services_json,
    weightRules: savedRow.weight_rules_json,
    addons: savedRow.addons_json,
    updatedAt: savedRow.updated_at,
  };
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
