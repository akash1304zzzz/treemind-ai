/**
 * TreeMind AI - Cryptographic Token / Voucher Verification & Generation Service
 *
 * Token Format: TM-<amount>-<payload>-<signature>
 * - TM: Fixed prefix
 * - <amount>: Package size key ("20", "50", "100", "250", or "UNL")
 * - <payload>: Base64url-encoded JSON:
 *     { "id": "<uuid>", "amount": <number>, "created": <timestamp>, "note": "<optional>" }
 * - <signature>: First 8 lowercase hex chars of HMAC-SHA256("TM-<amount>-<payload>", secret)
 */

export const TOKEN_PREFIX = 'TM';
export const FREE_SUMMARIES_LIMIT = 20;

export const PACKAGE_SIZES = Object.freeze({
  20: 20,
  50: 50,
  100: 100,
  250: 250,
  UNL: Infinity,
});

const SIGNATURE_HEX_LENGTH = 8;
const TOKEN_REGEX = /^([A-Za-z0-9]+)-([A-Za-z0-9]+)-([A-Za-z0-9_-]+)-([0-9a-fA-F]{8})$/;

// SHA-256 round constants (first 32 bits of the fractional parts of the cube roots of the first 64 primes)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Encode a UTF-8 string to a Uint8Array.
 * @param {string} str
 * @returns {Uint8Array}
 */
function utf8ToBytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        bytes.push(0xef, 0xbf, 0xbd);
      }
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Decode a Uint8Array of UTF-8 bytes into a string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8 sequence');
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8 sequence');
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 sequence');
      }
      const cp =
        (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      i += 4;
    } else {
      throw new Error('Invalid UTF-8 sequence');
    }
  }
  return out;
}

/**
 * Convert a byte array to lowercase hex string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Encode a UTF-8 string to base64url (RFC 4648 Section 5, without padding).
 * @param {string} str
 * @returns {string}
 */
export function base64urlEncode(str) {
  if (typeof str !== 'string') {
    throw new TypeError('base64urlEncode expects a string');
  }
  const bytes = utf8ToBytes(str);
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    result += BASE64URL_ALPHABET[b0 >> 2];
    result += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (hasB1) {
      result += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    }
    if (hasB2) {
      result += BASE64URL_ALPHABET[b2 & 0x3f];
    }
  }
  return result;
}

/**
 * Decode a base64url-encoded UTF-8 string.
 * @param {string} str
 * @returns {string}
 */
export function base64urlDecode(str) {
  if (typeof str !== 'string') {
    throw new TypeError('base64urlDecode expects a string');
  }
  const clean = str.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]*$/.test(clean) || clean.length % 4 === 1) {
    throw new Error('Invalid base64url string');
  }

  const bytes = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64URL_ALPHABET.indexOf(clean[i]);
    const c1 = BASE64URL_ALPHABET.indexOf(clean[i + 1]);
    const c2 = i + 2 < clean.length ? BASE64URL_ALPHABET.indexOf(clean[i + 2]) : -1;
    const c3 = i + 3 < clean.length ? BASE64URL_ALPHABET.indexOf(clean[i + 3]) : -1;

    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 !== -1) {
      bytes.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    }
    if (c3 !== -1) {
      bytes.push(((c2 & 0x03) << 6) | c3);
    }
  }
  return bytesToUtf8(new Uint8Array(bytes));
}

/**
 * Generate a simple RFC 4122 UUID v4 string.
 * @returns {string}
 */
export function generateUUID() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytesToHex(bytes);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Pure-JS SHA-256 digest (FIPS 180-4) for environments without SubtleCrypto.
 * @param {Uint8Array} data
 * @returns {Uint8Array}
 */
function sha256Bytes(data) {
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));

  const bitLen = data.length * 8;
  // Message + 0x80 + padding zeros + 8-byte big-endian length, padded to multiple of 64 bytes
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/**
 * Pure-JS HMAC-SHA256 (RFC 2104) fallback when SubtleCrypto is unavailable.
 * @param {string} message
 * @param {string} secret
 * @returns {string}
 */
function hmacSHA256Fallback(message, secret) {
  const BLOCK_SIZE = 64;
  let keyBytes = utf8ToBytes(secret);
  if (keyBytes.length > BLOCK_SIZE) {
    keyBytes = sha256Bytes(keyBytes);
  }

  const paddedKey = new Uint8Array(BLOCK_SIZE);
  paddedKey.set(keyBytes);

  const oKeyPad = new Uint8Array(BLOCK_SIZE);
  const iKeyPad = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = utf8ToBytes(message);
  const innerInput = new Uint8Array(BLOCK_SIZE + msgBytes.length);
  innerInput.set(iKeyPad);
  innerInput.set(msgBytes, BLOCK_SIZE);
  const innerHash = sha256Bytes(innerInput);

  const outerInput = new Uint8Array(BLOCK_SIZE + innerHash.length);
  outerInput.set(oKeyPad);
  outerInput.set(innerHash, BLOCK_SIZE);
  return bytesToHex(sha256Bytes(outerInput));
}

/**
 * Compute HMAC-SHA256 hex digest using Web Crypto SubtleCrypto with pure-JS fallback.
 * @param {string} message
 * @param {string} secret
 * @returns {Promise<string>} Lowercase 64-character hex string
 */
export async function hmacSHA256(message, secret) {
  if (typeof message !== 'string') {
    throw new TypeError('hmacSHA256 expects message to be a string');
  }
  if (typeof secret !== 'string') {
    throw new TypeError('hmacSHA256 expects secret to be a string');
  }

  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.sign === 'function') {
    const keyBytes = utf8ToBytes(secret);
    // SubtleCrypto implementations reject zero-length HMAC keys; RFC 2104 pads them to 64 zero bytes.
    const importKeyBytes = keyBytes.length > 0 ? keyBytes : new Uint8Array(64);
    const cryptoKey = await subtle.importKey(
      'raw',
      importKeyBytes,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await subtle.sign('HMAC', cryptoKey, utf8ToBytes(message));
    return bytesToHex(new Uint8Array(signature));
  }

  return hmacSHA256Fallback(message, secret);
}

/**
 * Constant-time equality comparison for equal-length strings.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Resolve a user/admin-supplied package amount into canonical code, credit amount, and JSON payload amount.
 * @param {number|string} amount
 * @returns {{ code: string, creditAmount: number, payloadAmount: number }}
 */
function resolvePackage(amount) {
  if (amount === Infinity || (typeof amount === 'string' && amount.trim().toUpperCase() === 'UNL')) {
    return {
      code: 'UNL',
      creditAmount: PACKAGE_SIZES.UNL,
      // Store -1 in JSON because JSON.stringify(Infinity) produces null.
      payloadAmount: -1,
    };
  }

  const key = String(amount).trim();
  if (key !== 'UNL' && Object.prototype.hasOwnProperty.call(PACKAGE_SIZES, key)) {
    const numeric = PACKAGE_SIZES[key];
    return {
      code: key,
      creditAmount: numeric,
      payloadAmount: numeric,
    };
  }

  throw new Error(
    `Invalid package amount: ${String(amount)}. Supported packages: ${Object.keys(PACKAGE_SIZES).join(', ')}`
  );
}

/**
 * Check whether the decoded payload amount matches the token's <amount> code.
 * @param {string} amountCode
 * @param {unknown} payloadAmount
 * @returns {boolean}
 */
function isValidPayloadAmount(amountCode, payloadAmount) {
  if (amountCode === 'UNL') {
    return (
      payloadAmount === -1 ||
      payloadAmount === null ||
      payloadAmount === 'UNL' ||
      payloadAmount === 'Infinity' ||
      payloadAmount === Number.MAX_SAFE_INTEGER
    );
  }
  return payloadAmount === PACKAGE_SIZES[amountCode];
}

/**
 * Parse and validate token structure and payload format without verifying the HMAC signature.
 *
 * @param {string} tokenString
 * @returns {{
 *   valid: boolean,
 *   amount: number,
 *   tokenId: string | null,
 *   error: string | null,
 *   packageCode?: string,
 *   created?: number,
 *   note?: string | null,
 * }}
 */
export function parseToken(tokenString) {
  if (typeof tokenString !== 'string' || !tokenString.trim()) {
    return { valid: false, amount: 0, tokenId: null, error: 'Token must be a non-empty string' };
  }

  const trimmed = tokenString.trim();
  const match = TOKEN_REGEX.exec(trimmed);
  if (!match) {
    return {
      valid: false,
      amount: 0,
      tokenId: null,
      error: 'Invalid token format. Expected TM-<amount>-<payload>-<signature>',
    };
  }

  const [, prefix, amountCode, encodedPayload, signature] = match;

  if (prefix !== TOKEN_PREFIX) {
    return { valid: false, amount: 0, tokenId: null, error: `Invalid token prefix: ${prefix}` };
  }

  if (!Object.prototype.hasOwnProperty.call(PACKAGE_SIZES, amountCode)) {
    return { valid: false, amount: 0, tokenId: null, error: `Invalid package size: ${amountCode}` };
  }

  let payload;
  try {
    const json = base64urlDecode(encodedPayload);
    payload = JSON.parse(json);
  } catch {
    return { valid: false, amount: 0, tokenId: null, error: 'Malformed token payload' };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, amount: 0, tokenId: null, error: 'Token payload must be a JSON object' };
  }

  if (typeof payload.id !== 'string' || !payload.id.trim()) {
    return { valid: false, amount: 0, tokenId: null, error: 'Token payload missing valid id' };
  }

  if (typeof payload.created !== 'number' || !Number.isFinite(payload.created) || payload.created <= 0) {
    return { valid: false, amount: 0, tokenId: null, error: 'Token payload missing valid created timestamp' };
  }

  if (!isValidPayloadAmount(amountCode, payload.amount)) {
    return {
      valid: false,
      amount: 0,
      tokenId: null,
      error: 'Token payload amount does not match package code',
    };
  }

  if (payload.note !== undefined && payload.note !== null && typeof payload.note !== 'string') {
    return { valid: false, amount: 0, tokenId: null, error: 'Token payload note must be a string' };
  }

  return {
    valid: true,
    amount: PACKAGE_SIZES[amountCode],
    tokenId: payload.id,
    error: null,
    packageCode: amountCode,
    created: payload.created,
    note: payload.note ?? null,
    signature: signature.toLowerCase(),
    signingInput: `${prefix}-${amountCode}-${encodedPayload}`,
  };
}

/**
 * Verify a token remotely via the `/api/token/verify` backend endpoint.
 *
 * @param {string} tokenString
 * @param {{ apiUrl?: string, headers?: Record<string, string>, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ valid: boolean, amount: number, tokenId: string | null, error: string | null }>}
 */
export async function verifyTokenRemote(tokenString, options = {}) {
  const parsed = parseToken(tokenString);
  if (!parsed.valid) {
    return { valid: false, amount: 0, tokenId: null, error: parsed.error };
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return {
      valid: false,
      amount: 0,
      tokenId: null,
      error: 'Secret is required for local verification and fetch is unavailable',
    };
  }

  const baseUrl = (options.apiUrl ?? '').replace(/\/$/, '');
  try {
    const response = await fetchFn(`${baseUrl}/api/token/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: JSON.stringify({ token: tokenString.trim() }),
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok || !data?.valid) {
      return {
        valid: false,
        amount: 0,
        tokenId: null,
        error: data?.error || `Token verification failed (${response.status})`,
      };
    }

    // JSON serializes Infinity as null, so restore Infinity for UNL tokens.
    const resolvedAmount =
      parsed.packageCode === 'UNL' || data.amount === null || data.amount === 'UNL' || data.amount === -1
        ? PACKAGE_SIZES.UNL
        : Number(data.amount ?? parsed.amount);

    return {
      valid: true,
      amount: resolvedAmount,
      tokenId: data.tokenId ?? parsed.tokenId,
      error: null,
      packageCode: parsed.packageCode,
      created: parsed.created,
      note: parsed.note,
    };
  } catch (err) {
    return {
      valid: false,
      amount: 0,
      tokenId: null,
      error: err instanceof Error ? err.message : 'Token verification request failed',
    };
  }
}

/**
 * Perform full HMAC-SHA256 verification of a token.
 * - Self-hosted mode: pass `secret` to verify locally.
 * - Hosted/client mode: omit `secret` to verify via `/api/token/verify`.
 *
 * @param {string} tokenString
 * @param {string} [secret]
 * @param {{ apiUrl?: string, headers?: Record<string, string>, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ valid: boolean, amount: number, tokenId: string | null, error: string | null }>}
 */
export async function verifyToken(tokenString, secret, options = {}) {
  const parsed = parseToken(tokenString);
  if (!parsed.valid) {
    return { valid: false, amount: 0, tokenId: null, error: parsed.error };
  }

  if (typeof secret !== 'string' || !secret) {
    return verifyTokenRemote(tokenString, options);
  }

  const fullHex = await hmacSHA256(parsed.signingInput, secret);
  const expectedSig = fullHex.slice(0, SIGNATURE_HEX_LENGTH).toLowerCase();

  if (!timingSafeEqual(expectedSig, parsed.signature)) {
    return {
      valid: false,
      amount: 0,
      tokenId: null,
      error: 'Invalid token signature',
    };
  }

  return {
    valid: true,
    amount: parsed.amount,
    tokenId: parsed.tokenId,
    error: null,
    packageCode: parsed.packageCode,
    created: parsed.created,
    note: parsed.note,
  };
}

/**
 * Generate a signed voucher token for a given package size.
 *
 * @param {number|string} amount Package size (20, 50, 100, 250, 'UNL', or Infinity)
 * @param {string} secret HMAC signing secret
 * @param {string} [note] Optional note embedded in payload
 * @returns {Promise<string>}
 */
export async function generateToken(amount, secret, note) {
  if (typeof secret !== 'string' || !secret) {
    throw new Error('Secret key is required to generate a token');
  }

  const { code, payloadAmount } = resolvePackage(amount);
  const payload = {
    id: generateUUID(),
    amount: payloadAmount,
    created: Date.now(),
  };

  if (note !== undefined && note !== null && note !== '') {
    payload.note = String(note);
  }

  const encodedPayload = base64urlEncode(JSON.stringify(payload));
  const signingInput = `${TOKEN_PREFIX}-${code}-${encodedPayload}`;
  const fullHex = await hmacSHA256(signingInput, secret);
  const signature = fullHex.slice(0, SIGNATURE_HEX_LENGTH).toLowerCase();

  return `${signingInput}-${signature}`;
}

/**
 * Generate multiple signed voucher tokens for a given package size.
 *
 * @param {number|string} amount Package size (20, 50, 100, 250, 'UNL', or Infinity)
 * @param {number} count Number of tokens to generate
 * @param {string} secret HMAC signing secret
 * @param {string} [note] Optional note embedded in each payload
 * @returns {Promise<string[]>}
 */
export async function generateBatchTokens(amount, count, secret, note) {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('Token count must be a positive integer');
  }
  if (typeof secret !== 'string' || !secret) {
    throw new Error('Secret key is required to generate tokens');
  }
  // Validate package upfront before spawning batch generation.
  resolvePackage(amount);

  return Promise.all(
    Array.from({ length: count }, () => generateToken(amount, secret, note))
  );
}

export default {
  TOKEN_PREFIX,
  FREE_SUMMARIES_LIMIT,
  PACKAGE_SIZES,
  base64urlEncode,
  base64urlDecode,
  generateUUID,
  hmacSHA256,
  parseToken,
  verifyToken,
  verifyTokenRemote,
  generateToken,
  generateBatchTokens,
};
