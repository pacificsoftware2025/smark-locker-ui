import pg from 'pg';
import { ENV } from './env.js';

const { Pool } = pg;

// PostgreSQL connection pool configuration
// Verifies SSL certificates in production instead of trusting arbitrary self-signed certs.
export function buildPoolConfig(databaseUrl = ENV.databaseUrl, nodeEnv = ENV.nodeEnv, sslCa = process.env.PG_SSL_CA) {
  const config = {
    connectionString: databaseUrl,
  };

  const isLocalDb =
    !databaseUrl ||
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1');

  if (databaseUrl && !isLocalDb) {
    let verifyCert = true;
    if (process.env.PG_SSL_REJECT_UNAUTHORIZED === 'false') {
      verifyCert = false;
      if (nodeEnv === 'production') {
        console.warn(
          '[DB Warning] PostgreSQL TLS certificate verification explicitly disabled in production via PG_SSL_REJECT_UNAUTHORIZED=false.'
        );
      }
    }

    const sslConfig = {
      rejectUnauthorized: verifyCert,
    };

    if (sslCa && String(sslCa).trim() !== '') {
      sslConfig.ca = String(sslCa).replace(/\\n/g, '\n');
    }

    config.ssl = sslConfig;
  }

  return config;
}

const poolConfig = buildPoolConfig();

export const pool = new Pool(poolConfig);

// Helper query function for clean SQL execution
export async function query(text, params) {
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  if (ENV.nodeEnv === 'development') {
    console.log('[DB Query]', { text, duration: `${duration}ms`, rows: res.rowCount });
  }
  return res;
}
