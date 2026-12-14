import { query } from '../config/db.js';
import { ENV } from '../config/env.js';

const inMemoryFaceRows = [];
let tableEnsured = false;

// Ensures the temporary face_scan_testing table exists without requiring manual migration
async function ensureFaceTestTable() {
  if (tableEnsured || !ENV.databaseUrl) {
    return;
  }
  await query(`
    CREATE TABLE IF NOT EXISTS face_scan_testing (
      id SERIAL PRIMARY KEY,
      person_name VARCHAR(120) NOT NULL,
      door_number INTEGER,
      camera_source VARCHAR(30),
      embedding JSONB NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await query(`ALTER TABLE face_scan_testing ADD COLUMN IF NOT EXISTS door_number INTEGER;`);
  tableEnsured = true;
}

// Computes cosine similarity between two equal-length float vectors (-1.0 to 1.0)
export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return -1;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) {
    return -1;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function enrollTestFace({ personName, cameraSource, embedding, doorNumber }) {
  const parsedDoor = doorNumber != null ? Number(doorNumber) : null;
  const hasDoor = Number.isInteger(parsedDoor) && parsedDoor > 0;
  let cleanName = String(personName || '').trim();
  if (!cleanName && hasDoor) {
    cleanName = `Door ${parsedDoor} User`;
  }
  if (!cleanName) {
    throw new Error('personName is required.');
  }
  if (!Array.isArray(embedding) || embedding.length < 32) {
    throw new Error('Valid face embedding array is required.');
  }

  const cleanCam = String(cameraSource || 'unknown').slice(0, 30);

  if (!ENV.databaseUrl) {
    if (hasDoor) {
      for (let i = inMemoryFaceRows.length - 1; i >= 0; i -= 1) {
        if (inMemoryFaceRows[i].door_number === parsedDoor) {
          inMemoryFaceRows.splice(i, 1);
        }
      }
    }
    const row = {
      id: inMemoryFaceRows.length + 1,
      person_name: cleanName,
      door_number: hasDoor ? parsedDoor : null,
      camera_source: cleanCam,
      embedding: embedding,
      created_at: new Date().toISOString(),
    };
    inMemoryFaceRows.push(row);
    return row;
  }

  await ensureFaceTestTable();
  if (hasDoor) {
    await query(`DELETE FROM face_scan_testing WHERE door_number = $1;`, [parsedDoor]);
  }
  const res = await query(
    `INSERT INTO face_scan_testing (person_name, door_number, camera_source, embedding)
     VALUES ($1, $2, $3, $4::jsonb)
     RETURNING id, person_name, door_number, camera_source, created_at;`,
    [cleanName, hasDoor ? parsedDoor : null, cleanCam, JSON.stringify(embedding)]
  );
  return res.rows[0];
}

const FIXED_MATCH_THRESHOLD = 0.65;

export async function verifyTestFace({ embedding, doorNumber }) {
  const threshold = FIXED_MATCH_THRESHOLD;
  if (!Array.isArray(embedding) || embedding.length < 32) {
    throw new Error('Valid face embedding array is required.');
  }
  const parsedDoor = doorNumber != null ? Number(doorNumber) : null;
  const hasDoor = Number.isInteger(parsedDoor) && parsedDoor > 0;

  let rows = [];
  if (!ENV.databaseUrl) {
    rows = hasDoor
      ? inMemoryFaceRows.filter((r) => r.door_number === parsedDoor)
      : inMemoryFaceRows;
  } else {
    await ensureFaceTestTable();
    const res = hasDoor
      ? await query(
          `SELECT id, person_name, door_number, camera_source, embedding, created_at
           FROM face_scan_testing
           WHERE door_number = $1
           ORDER BY id DESC;`,
          [parsedDoor]
        )
      : await query(
          `SELECT id, person_name, door_number, camera_source, embedding, created_at
           FROM face_scan_testing
           ORDER BY id DESC;`
        );
    rows = res.rows || [];
  }

  let bestMatch = null;
  let bestScore = -1;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const storedVec = typeof row.embedding === 'string' ? JSON.parse(row.embedding) : row.embedding;
    const score = cosineSimilarity(embedding, storedVec);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = row;
    }
  }

  const matched = Boolean(bestMatch && bestScore >= threshold);

  // Immediately delete the registered face once it successfully unlocks the door
  if (matched && bestMatch) {
    if (!ENV.databaseUrl) {
      const idx = inMemoryFaceRows.findIndex((r) => r.id === bestMatch.id);
      if (idx !== -1) {
        inMemoryFaceRows.splice(idx, 1);
      }
    } else {
      await query(`DELETE FROM face_scan_testing WHERE id = $1;`, [bestMatch.id]);
    }
  }

  return {
    matched: matched,
    doorNumber: hasDoor ? parsedDoor : (bestMatch ? bestMatch.door_number : null),
    personName: matched ? bestMatch.person_name : null,
    bestCandidate: bestMatch ? bestMatch.person_name : null,
    similarity: bestScore > 0 ? Math.round(bestScore * 10000) / 10000 : 0,
    threshold: threshold,
    totalEnrolled: rows.length,
  };
}

export async function listTestFaces() {
  if (!ENV.databaseUrl) {
    return inMemoryFaceRows.map((r) => ({
      id: r.id,
      person_name: r.person_name,
      door_number: r.door_number,
      camera_source: r.camera_source,
      created_at: r.created_at,
    }));
  }
  await ensureFaceTestTable();
  const res = await query(
    `SELECT id, person_name, door_number, camera_source, created_at
     FROM face_scan_testing
     ORDER BY id DESC;`
  );
  return res.rows;
}

export async function clearTestFaces() {
  if (!ENV.databaseUrl) {
    inMemoryFaceRows.length = 0;
    return { cleared: true };
  }
  await ensureFaceTestTable();
  await query(`TRUNCATE TABLE face_scan_testing RESTART IDENTITY;`);
  return { cleared: true };
}
