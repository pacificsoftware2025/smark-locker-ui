import { query } from '../config/db.js';
import { ENV } from '../config/env.js';

let systemLogsSchemaEnsured = false;
let systemLogsTablePromise = null;

const HEARTBEAT_THROTTLE_MS = 30000;
const lastHeartbeatWriteByStation = new Map();

/**
 * Ensures the system_logs table and locker_stations.last_heartbeat_at column exist.
 */
export async function ensureSystemLogsTable() {
  if (!ENV.databaseUrl || systemLogsSchemaEnsured) {
    return;
  }

  if (!systemLogsTablePromise) {
    systemLogsTablePromise = (async () => {
      await query(`
        ALTER TABLE locker_stations
        ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMP WITH TIME ZONE;
      `);

      await query(`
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
      `);

      await query(`
        CREATE INDEX IF NOT EXISTS idx_system_logs_cat_created
        ON system_logs(category, created_at DESC);
      `);

      systemLogsSchemaEnsured = true;
    })().catch((err) => {
      systemLogsTablePromise = null;
      throw err;
    });
  }

  return systemLogsTablePromise;
}

/**
 * Writes an operational event to system_logs without blocking the calling workflow.
 * category: 'system' | 'error'
 */
export async function recordSystemLog({
  category = 'system',
  sourceId = 'SYSTEM',
  tag = 'Event',
  severity = null,
  message = '',
  details = {},
}) {
  if (!ENV.databaseUrl) {
    return null;
  }

  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) {
    return null;
  }

  const normCategory = category === 'error' ? 'error' : 'system';
  const normSeverity = severity || (normCategory === 'error' ? 'error' : 'info');

  try {
    await ensureSystemLogsTable();
    const res = await query(
      `INSERT INTO system_logs (category, source_id, tag, severity, message, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, category, source_id, tag, severity, message, details, created_at;`,
      [
        normCategory,
        String(sourceId || 'SYSTEM').trim().slice(0, 100),
        String(tag || 'Event').trim().slice(0, 60),
        String(normSeverity).trim().slice(0, 20),
        cleanMsg,
        JSON.stringify(details || {}),
      ]
    );
    return res.rows[0] || null;
  } catch (err) {
    console.warn('[SystemLogService] Non-blocking system_logs write failed:', err.message);
    return null;
  }
}

/**
 * Records a live kiosk heartbeat and logs a recovery System Message if the station was previously offline.
 */
export async function touchStationHeartbeat(stationId) {
  if (!ENV.databaseUrl || !stationId) {
    return;
  }

  const normStationId = String(stationId).trim().toUpperCase();
  if (!normStationId || normStationId === 'SETUP REQUIRED') {
    return;
  }

  const nowMs = Date.now();
  const lastWriteMs = lastHeartbeatWriteByStation.get(normStationId) || 0;
  if (nowMs - lastWriteMs < HEARTBEAT_THROTTLE_MS) {
    return;
  }
  lastHeartbeatWriteByStation.set(normStationId, nowMs);

  try {
    await ensureSystemLogsTable();
    const res = await query(
      `WITH prev AS (
         SELECT id, name, binding_status, status AS prev_status
         FROM locker_stations
         WHERE UPPER(id) = $1
         LIMIT 1
       )
       UPDATE locker_stations ls
       SET last_heartbeat_at = CURRENT_TIMESTAMP,
           status = CASE WHEN prev.binding_status = 'BOUND_ACTIVE' AND prev.prev_status = 'offline' THEN 'online' ELSE ls.status END,
           updated_at = CURRENT_TIMESTAMP
       FROM prev
       WHERE ls.id = prev.id
       RETURNING ls.id, ls.name, ls.binding_status, ls.status, prev.prev_status;`,
      [normStationId]
    );

    const updated = res.rows && res.rows[0];
    if (updated && updated.binding_status === 'BOUND_ACTIVE' && updated.prev_status === 'offline' && updated.status === 'online') {
      await recordSystemLog({
        category: 'system',
        sourceId: updated.id,
        tag: 'Machine Online',
        severity: 'info',
        message: `[${updated.id}] Machine (${updated.name || updated.id}) reconnected and is back online.`,
        details: { stationId: updated.id, stationName: updated.name || null },
      });
    }
  } catch (err) {
    // Non-blocking heartbeat update
  }
}

/**
 * Marks bound online stations whose last_heartbeat_at is older than 3 minutes as 'offline'
 * and logs a 'Network Connection' error message for each station that went silent.
 */
export async function syncOfflineStations() {
  if (!ENV.databaseUrl) {
    return [];
  }

  try {
    await ensureSystemLogsTable();
    const res = await query(`
      UPDATE locker_stations
      SET status = 'offline',
          updated_at = CURRENT_TIMESTAMP
      WHERE binding_status = 'BOUND_ACTIVE'
        AND status = 'online'
        AND last_heartbeat_at IS NOT NULL
        AND last_heartbeat_at < NOW() - INTERVAL '3 minutes'
      RETURNING id, name, last_heartbeat_at;
    `);

    const wentOffline = res.rows || [];
    for (let i = 0; i < wentOffline.length; i += 1) {
      const st = wentOffline[i];
      await recordSystemLog({
        category: 'error',
        sourceId: st.id,
        tag: 'Network Connection',
        severity: 'error',
        message: `[${st.id}] Machine (${st.name || st.id}) lost network connection for more than 3 minutes.`,
        details: {
          stationId: st.id,
          stationName: st.name || null,
          lastHeartbeatAt: st.last_heartbeat_at,
        },
      });
    }
    return wentOffline;
  } catch (err) {
    console.warn('[SystemLogService] syncOfflineStations warning:', err.message);
    return [];
  }
}

/**
 * Lists paginated system or error logs for Super Admin System Logs views,
 * plus available distinct tags for the active category.
 */
export async function listSystemLogs({ category = '', search = '', tag = '', page = 1, limit = 25 } = {}) {
  if (!ENV.databaseUrl) {
    return {
      logs: [],
      tags: [],
      pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
    };
  }

  await ensureSystemLogsTable();
  await syncOfflineStations();

  const conditions = [];
  const params = [];
  let idx = 1;

  if (category === 'system' || category === 'error') {
    conditions.push(`category = $${idx}`);
    params.push(category);
    idx += 1;
  }

  if (tag && String(tag).trim() !== '' && String(tag).trim().toUpperCase() !== 'ALL') {
    conditions.push(`LOWER(tag) = LOWER($${idx})`);
    params.push(String(tag).trim());
    idx += 1;
  }

  if (search && String(search).trim() !== '') {
    conditions.push(`(LOWER(source_id) LIKE $${idx} OR LOWER(message) LIKE $${idx} OR LOWER(tag) LIKE $${idx})`);
    params.push('%' + String(search).trim().toLowerCase() + '%');
    idx += 1;
  }

  let safePage = Number(page);
  if (!Number.isInteger(safePage) || safePage < 1) {
    safePage = 1;
  }

  let parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
    parsedLimit = 25;
  }
  if (parsedLimit > 200) {
    parsedLimit = 200;
  }
  const offset = (safePage - 1) * parsedLimit;

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const countRes = await query(
    `SELECT COUNT(*) AS total FROM system_logs ${whereClause};`,
    params
  );
  const total = Number(countRes.rows[0]?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / parsedLimit));

  const tagParams = [];
  const tagWhere = category === 'system' || category === 'error' ? 'WHERE category = $1' : '';
  if (category === 'system' || category === 'error') {
    tagParams.push(category);
  }
  const tagsRes = await query(
    `SELECT DISTINCT tag FROM system_logs ${tagWhere} ORDER BY tag ASC;`,
    tagParams
  );
  const availableTags = (tagsRes.rows || []).map((r) => r.tag).filter(Boolean);

  const res = await query(
    `SELECT id, category, source_id, tag, severity, message, details, created_at
     FROM system_logs
     ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${idx}
     OFFSET $${idx + 1};`,
    [...params, parsedLimit, offset]
  );

  return {
    logs: res.rows || [],
    tags: availableTags,
    pagination: {
      page: safePage,
      limit: parsedLimit,
      total,
      totalPages,
    },
  };
}
