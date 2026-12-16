import { ENV } from '../config/env.js';
import { pool } from '../config/db.js';

// Parses DATABASE_URL and verifies it points strictly to the local developer machine.
// Using URL() instead of string .includes('localhost') avoids false positives like "localhost.example.com".
function isLocalDatabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    const host = String(parsed.hostname || '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1';
  } catch (err) {
    return false;
  }
}

async function resetDatabase() {
  // Safety Guard 1: Require explicit opt-in flag before running any destructive SQL.
  if (process.env.ALLOW_DESTRUCTIVE_DB_RESET !== 'YES') {
    console.error(
      '[Reset DB ABORTED] Set ALLOW_DESTRUCTIVE_DB_RESET=YES explicitly to run this destructive reset script.'
    );
    await pool.end();
    process.exit(1);
  }

  // Safety Guard 2: Never allow truncating orders against a non-local or production database.
  if (!isLocalDatabaseUrl(ENV.databaseUrl)) {
    console.error(
      '[Reset DB ABORTED] DATABASE_URL must target localhost or 127.0.0.1. Refusing to reset a remote database.'
    );
    await pool.end();
    process.exit(1);
  }

  console.log('[Reset DB] Connecting to local PostgreSQL...');
  try {
    // 1. Truncate orders
    console.log('[Reset DB] Truncating orders table...');
    await pool.query('TRUNCATE TABLE orders CASCADE;');

    // 2. Reset all compartments to available and clear active order links
    console.log('[Reset DB] Resetting all 16 locker compartments to available...');
    await pool.query(`
      UPDATE locker_compartments
      SET status = 'available', current_order_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE station_id = 'CMH-01';
    `);

    // 3. Verify counts
    const orderCountRes = await pool.query('SELECT COUNT(*) FROM orders;');
    const compRes = await pool.query(`
      SELECT 
        size, 
        COUNT(*) AS total, 
        COUNT(*) FILTER (WHERE status = 'available') AS available 
      FROM locker_compartments 
      WHERE station_id = 'CMH-01' 
      GROUP BY size 
      ORDER BY size;
    `);

    console.log('[Reset DB] SUCCESS!');
    console.log(`- Total orders in database: ${orderCountRes.rows[0].count}`);
    console.log('- Compartments status:');
    compRes.rows.forEach(r => console.log(`  * ${r.size}: ${r.available}/${r.total} available`));

    await pool.end();
  } catch (err) {
    console.error('[Reset DB Error]', err);
    await pool.end();
    process.exit(1);
  }
}

resetDatabase();
