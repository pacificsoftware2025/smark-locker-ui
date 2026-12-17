import crypto from 'crypto';

/**
 * Compares two non-empty strings (or encoded representations) in constant time
 * while checking decoded byte lengths first so crypto.timingSafeEqual never throws.
 *
 * In Express/Node analogy: prevents timing side-channel leaks when validating
 * API keys, Master PIN secrets, tracking tokens, or signature hashes.
 */
export function safeEqual(a, b, encoding = 'utf8') {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  if (a === '' || b === '') {
    return false;
  }
  const bufA = Buffer.from(a, encoding);
  const bufB = Buffer.from(b, encoding);
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
