import crypto from 'crypto';
import { ENV } from '../config/env.js';

// ==============================================================================
// SECRET ENCRYPTION UTILITY: secretCrypto.js
// Encrypts/decrypts third-party gateway API keys using Node's built-in crypto
// (AES-256-GCM) with zero external packages.
// ==============================================================================

function getEncryptionKey() {
  let rawSecret = process.env.CREDENTIALS_ENCRYPTION_KEY;
  if (!rawSecret || rawSecret.trim() === '') {
    rawSecret = ENV.jwtSecret;
  }
  return crypto.createHash('sha256').update(String(rawSecret)).digest();
}

/**
 * Encrypts a plaintext secret using AES-256-GCM.
 * Returns a versioned string: v1:<ivHex>:<authTagHex>:<cipherHex>
 */
export function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined) {
    return null;
  }
  const cleanText = String(plaintext).trim();
  if (cleanText === '') {
    return null;
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const encryptedBuf = Buffer.concat([
    cipher.update(cleanText, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return (
    'v1:' +
    iv.toString('hex') +
    ':' +
    authTag.toString('hex') +
    ':' +
    encryptedBuf.toString('hex')
  );
}

/**
 * Decrypts a v1 AES-256-GCM secret produced by encryptSecret().
 * Returns null if input is empty or malformed.
 */
export function decryptSecret(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') {
    return null;
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    return null;
  }

  const ivHex = parts[1];
  const tagHex = parts[2];
  const cipherHex = parts[3];

  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const encryptedBuf = Buffer.from(cipherHex, 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    const decryptedBuf = Buffer.concat([
      decipher.update(encryptedBuf),
      decipher.final(),
    ]);
    return decryptedBuf.toString('utf8');
  } catch (err) {
    return null;
  }
}

/**
 * Masks a secret for safe display in API responses and UI (e.g. "••••1234").
 */
export function maskSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') {
    return '';
  }
  const clean = plaintext.trim();
  if (clean === '') {
    return '';
  }
  if (clean.length <= 4) {
    return '••••';
  }
  return '••••' + clean.slice(-4);
}
