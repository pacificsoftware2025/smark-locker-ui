import { query } from '../config/db.js';
import { ensureAdminTables } from './adminAuthService.js';
import {
  getMediaTypeInfo,
  safeDeleteUploadedFile,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
} from '../config/mediaStorage.js';

function makeHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function formatMediaAdRow(row) {
  return {
    id: row.id,
    operatorId: row.operator_id,
    stationId: row.station_id || null,
    stationName: row.station_name || null,
    title: row.title,
    mediaType: row.media_type,
    mediaUrl: row.media_url,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes || 0),
    displayDurationSec: Number(row.display_duration_sec || 8),
    sortOrder: Number(row.sort_order || 0),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeDisplayDuration(rawDuration) {
  if (rawDuration === undefined || rawDuration === null || rawDuration === '') {
    return 8;
  }
  const num = Number(rawDuration);
  if (!Number.isFinite(num)) {
    return 8;
  }
  return Math.min(120, Math.max(3, Math.round(num)));
}

function normalizeSortOrder(rawOrder) {
  if (rawOrder === undefined || rawOrder === null || rawOrder === '') {
    return 0;
  }
  const num = Number(rawOrder);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return Math.max(-9999, Math.min(9999, Math.round(num)));
}

async function validateOperatorTargetStation(operatorId, rawStationId) {
  const clean = String(rawStationId || '').trim().toUpperCase();
  if (!clean || clean === 'ALL') {
    return null;
  }

  const res = await query(
    `SELECT id, operator_id, binding_status
     FROM locker_stations
     WHERE UPPER(id) = UPPER($1)
     LIMIT 1;`,
    [clean]
  );
  if (res.rows.length === 0) {
    throw makeHttpError(`Station ${clean} not found.`, 404);
  }
  const station = res.rows[0];
  if (Number(station.operator_id) !== Number(operatorId)) {
    throw makeHttpError('Forbidden: You can only assign ads to your own locker stations.', 403);
  }
  return station.id;
}

export async function listOperatorMediaAds(operatorId, { stationId = '' } = {}) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw makeHttpError('Valid operatorId is required.', 400);
  }

  const params = [opId];
  const conditions = ['m.operator_id = $1'];

  const cleanStation = String(stationId || '').trim().toUpperCase();
  if (cleanStation === 'GLOBAL') {
    conditions.push('m.station_id IS NULL');
  } else if (cleanStation) {
    params.push(cleanStation);
    conditions.push(`UPPER(m.station_id) = $${params.length}`);
  }

  const result = await query(
    `SELECT
       m.*,
       s.name AS station_name
     FROM station_media_ads m
     LEFT JOIN locker_stations s ON UPPER(s.id) = UPPER(m.station_id)
     WHERE ${conditions.join(' AND ')}
     ORDER BY m.sort_order ASC, m.created_at DESC, m.id DESC;`,
    params
  );

  return result.rows.map(formatMediaAdRow);
}

export async function createOperatorMediaAd({
  operatorId,
  stationId = '',
  title = '',
  displayDurationSec,
  sortOrder,
  isActive = true,
  file,
}) {
  await ensureAdminTables();

  const opId = Number(operatorId);
  if (!Number.isInteger(opId) || opId <= 0) {
    if (file && file.filename) safeDeleteUploadedFile(file.filename);
    throw makeHttpError('Valid operatorId is required.', 400);
  }

  if (!file || !file.filename) {
    throw makeHttpError('Please upload an image or video file.', 400);
  }

  const typeInfo = getMediaTypeInfo(file.mimetype);
  if (!typeInfo) {
    safeDeleteUploadedFile(file.filename);
    throw makeHttpError('Unsupported file type. Upload JPG, PNG, WebP, MP4, or WebM.', 400);
  }

  if (typeInfo.mediaType === 'image' && file.size > MAX_IMAGE_BYTES) {
    safeDeleteUploadedFile(file.filename);
    throw makeHttpError('Images must be 5 MB or smaller.', 400);
  }
  if (typeInfo.mediaType === 'video' && file.size > MAX_VIDEO_BYTES) {
    safeDeleteUploadedFile(file.filename);
    throw makeHttpError('Videos must be 50 MB or smaller.', 400);
  }

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    safeDeleteUploadedFile(file.filename);
    throw makeHttpError('Media title is required.', 400);
  }

  let validatedStationId = null;
  try {
    validatedStationId = await validateOperatorTargetStation(opId, stationId);
  } catch (err) {
    safeDeleteUploadedFile(file.filename);
    throw err;
  }

  const safeDuration = normalizeDisplayDuration(displayDurationSec);
  const safeSortOrder = normalizeSortOrder(sortOrder);
  const safeActive = isActive === false || isActive === 'false' ? false : true;
  const relativeMediaUrl = `/media/${file.filename}`;

  try {
    const insertRes = await query(
      `INSERT INTO station_media_ads (
         operator_id,
         station_id,
         title,
         media_type,
         media_url,
         file_name,
         mime_type,
         file_size_bytes,
         display_duration_sec,
         sort_order,
         is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *;`,
      [
        opId,
        validatedStationId,
        cleanTitle.slice(0, 150),
        typeInfo.mediaType,
        relativeMediaUrl,
        file.filename,
        file.mimetype,
        Number(file.size || 0),
        safeDuration,
        safeSortOrder,
        safeActive,
      ]
    );

    const created = insertRes.rows[0];
    let stationName = null;
    if (created.station_id) {
      const stRes = await query(
        'SELECT name FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1;',
        [created.station_id]
      );
      stationName = stRes.rows[0] ? stRes.rows[0].name : null;
    }

    return formatMediaAdRow({ ...created, station_name: stationName });
  } catch (err) {
    safeDeleteUploadedFile(file.filename);
    throw err;
  }
}

export async function updateOperatorMediaAd({
  adId,
  operatorId,
  stationId,
  title,
  displayDurationSec,
  sortOrder,
  isActive,
}) {
  await ensureAdminTables();

  const idNum = Number(adId);
  const opId = Number(operatorId);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw makeHttpError('Invalid media ID.', 400);
  }

  const existingRes = await query(
    'SELECT * FROM station_media_ads WHERE id = $1 AND operator_id = $2 LIMIT 1;',
    [idNum, opId]
  );
  if (existingRes.rows.length === 0) {
    throw makeHttpError('Media item not found.', 404);
  }
  const existing = existingRes.rows[0];

  let nextTitle = existing.title;
  if (title !== undefined) {
    const clean = String(title || '').trim();
    if (!clean) {
      throw makeHttpError('Media title cannot be empty.', 400);
    }
    nextTitle = clean.slice(0, 150);
  }

  let nextStationId = existing.station_id;
  if (stationId !== undefined) {
    nextStationId = await validateOperatorTargetStation(opId, stationId);
  }

  const nextDuration =
    displayDurationSec !== undefined
      ? normalizeDisplayDuration(displayDurationSec)
      : existing.display_duration_sec;

  const nextSortOrder =
    sortOrder !== undefined ? normalizeSortOrder(sortOrder) : existing.sort_order;

  const nextActive =
    isActive !== undefined
      ? Boolean(isActive === true || isActive === 'true')
      : existing.is_active;

  const updateRes = await query(
    `UPDATE station_media_ads
     SET
       station_id = $1,
       title = $2,
       display_duration_sec = $3,
       sort_order = $4,
       is_active = $5,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $6 AND operator_id = $7
     RETURNING *;`,
    [nextStationId, nextTitle, nextDuration, nextSortOrder, nextActive, idNum, opId]
  );

  const updated = updateRes.rows[0];
  let stationName = null;
  if (updated.station_id) {
    const stRes = await query(
      'SELECT name FROM locker_stations WHERE UPPER(id) = UPPER($1) LIMIT 1;',
      [updated.station_id]
    );
    stationName = stRes.rows[0] ? stRes.rows[0].name : null;
  }

  return formatMediaAdRow({ ...updated, station_name: stationName });
}

export async function deleteOperatorMediaAd({ adId, operatorId }) {
  await ensureAdminTables();

  const idNum = Number(adId);
  const opId = Number(operatorId);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw makeHttpError('Invalid media ID.', 400);
  }

  const delRes = await query(
    'DELETE FROM station_media_ads WHERE id = $1 AND operator_id = $2 RETURNING id, file_name;',
    [idNum, opId]
  );
  if (delRes.rows.length === 0) {
    throw makeHttpError('Media item not found.', 404);
  }

  const deleted = delRes.rows[0];
  safeDeleteUploadedFile(deleted.file_name);
  return { deleted: true, id: deleted.id };
}

export async function listKioskStationMediaAds(stationId) {
  await ensureAdminTables();

  const cleanStationId = String(stationId || '').trim().toUpperCase();
  if (!cleanStationId) {
    return [];
  }

  const stRes = await query(
    `SELECT id, operator_id, binding_status
     FROM locker_stations
     WHERE UPPER(id) = UPPER($1)
     LIMIT 1;`,
    [cleanStationId]
  );
  if (stRes.rows.length === 0) {
    return [];
  }

  const station = stRes.rows[0];
  if (station.binding_status !== 'BOUND_ACTIVE' || !station.operator_id) {
    return [];
  }

  const adsRes = await query(
    `SELECT
       id,
       station_id,
       title,
       media_type,
       media_url,
       mime_type,
       display_duration_sec,
       sort_order,
       updated_at
     FROM station_media_ads
     WHERE operator_id = $1
       AND is_active = TRUE
       AND (station_id IS NULL OR UPPER(station_id) = UPPER($2))
     ORDER BY sort_order ASC, created_at DESC, id DESC;`,
    [station.operator_id, cleanStationId]
  );

  return adsRes.rows.map((row) => ({
    id: row.id,
    stationId: row.station_id || null,
    title: row.title,
    mediaType: row.media_type,
    mediaUrl: row.media_url,
    mimeType: row.mime_type,
    displayDurationSec: Number(row.display_duration_sec || 8),
    sortOrder: Number(row.sort_order || 0),
    updatedAt: row.updated_at,
  }));
}
