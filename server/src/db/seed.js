import { pool } from '../config/db.js';
import { ENV } from '../config/env.js';
import { hashPassword } from '../services/authService.js';

/**
 * Development-only seed script.
 * Separated from schema migrations so default demo accounts are never inserted in production.
 */
async function runDevSeed() {
  if (ENV.nodeEnv === 'production') {
    console.error('[Database Seed] Refusing to run dev seed script when NODE_ENV=production.');
    process.exit(1);
  }

  console.log('[Database Seed] Seeding development station and demo accounts...');

  try {
    await pool.query(
      `INSERT INTO locker_stations (id, name, address, total_compartments, status)
       VALUES ('CMH-01', 'Central Mall Hub', 'Ground Floor, Central Mall, Metro Manila', 16, 'online')
       ON CONFLICT (id) DO NOTHING;`
    );

    const sizes = [
      ...Array.from({ length: 4 }, (_, idx) => ({ box: String(idx + 1).padStart(2, '0'), size: 'small' })),
      ...Array.from({ length: 8 }, (_, idx) => ({ box: String(idx + 5).padStart(2, '0'), size: 'medium' })),
      ...Array.from({ length: 4 }, (_, idx) => ({ box: String(idx + 13).padStart(2, '0'), size: 'large' })),
    ];

    for (const item of sizes) {
      await pool.query(
        `INSERT INTO locker_compartments (station_id, box_number, size, status)
         VALUES ('CMH-01', $1, $2, 'available')
         ON CONFLICT (station_id, box_number) DO NOTHING;`,
        [item.box, item.size]
      );
    }

    const demoOpPassword = process.env.SEED_OPERATOR_PASSWORD || 'operator123';
    const demoRiderPassword = process.env.SEED_RIDER_PASSWORD || 'rider123';

    const opHash = hashPassword(demoOpPassword);
    await pool.query(
      `INSERT INTO operators (name, username, email, phone, password_hash, status)
       VALUES ('Elena Rostova', 'ggb_100001', 'elena@smartlocker.ph', '+639195553322', $1, 'active')
       ON CONFLICT (email) DO NOTHING;`,
      [opHash]
    );

    const riderHash = hashPassword(demoRiderPassword);
    await pool.query(
      `INSERT INTO riders (name, email, phone, password_hash, vehicle_plate, assigned_route, operator_id, status)
       SELECT
         'Marco Valdes',
         'marco@smartlocker.ph',
         '+639185557788',
         $1,
         'Van #04 (Route Metro)',
         'Metro Central Route',
         o.id,
         'active'
       FROM operators o
       WHERE o.email = 'elena@smartlocker.ph'
       ON CONFLICT (email) DO NOTHING;`,
      [riderHash]
    );

    console.log('[Database Seed] Development seed complete.');
    await pool.end();
  } catch (err) {
    console.error('[Database Seed Error]', err);
    await pool.end();
    process.exit(1);
  }
}

runDevSeed();
