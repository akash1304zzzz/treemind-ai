/**
 * admin.js — Token Generation & Verification Utility for TreeMind AI v2
 *
 * Provides HMAC-SHA256 based token generation and verification.
 * All routes are behind adminMiddleware (checks x-admin-password header).
 * No database dependencies — purely stateless cryptographic operations.
 */

const express = require('express');
const crypto = require('crypto');
const {
  getAdminPassword,
  getTokenSecret,
  timingSafeEqualStrings,
  hasUpstashConfig,
  listFeedbackEntries,
} = require('./security');
const { isPlayServiceConfigured } = require('./playServices');

const router = express.Router();

// ── Valid token amounts ──
const VALID_AMOUNTS = [20, 50, 100, 250, 'UNL'];

// ── Middleware ──
function adminMiddleware(req, res, next) {
  const configuredPassword = getAdminPassword();
  if (!configuredPassword) {
    return res.status(503).json({
      error: 'Admin access is disabled until a custom ADMIN_PASSWORD environment variable is configured.',
    });
  }
  const pw = req.headers['x-admin-password'] || req.query.admin_password;
  if (typeof pw === 'string' && timingSafeEqualStrings(pw, configuredPassword)) {
    next();
  } else {
    res.status(401).json({ error: 'Unauthorized. Invalid admin password.' });
  }
}

router.use(adminMiddleware);

// ── Base64url helpers ──
function base64urlEncode(buffer) {
  return buffer.toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64urlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) base64 += '=';
  return Buffer.from(base64, 'base64');
}

// ══════════════════════════════════════════════════════════════════════════
// Token Generation
// ══════════════════════════════════════════════════════════════════════════

/**
 * Generate a TreeMind token using HMAC-SHA256.
 *
 * Token format: TM-<amount>-<payload>-<signature>
 *   payload  = base64url(JSON({ id, amount, created, note? }))
 *   signature = first 8 hex chars of HMAC-SHA256("TM-<amount>-<payload>", secret)
 *
 * @param {number|string} amount - One of 20, 50, 100, 250, 'UNL'
 * @param {string} secret - HMAC secret key
 * @param {string} [note] - Optional note/label for the token
 * @returns {string} The generated token string
 */
function generateToken(amount, secret, note) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('Secret is required for token generation.');
  }

  const normalizedAmount = amount === 'UNL' || amount === 'unl' ? 'UNL' : parseInt(amount, 10);
  if (!VALID_AMOUNTS.includes(normalizedAmount)) {
    throw new Error(`Invalid amount. Must be one of: ${VALID_AMOUNTS.join(', ')}`);
  }

  const payload = {
    id: crypto.randomUUID(),
    amount: normalizedAmount === 'UNL' ? Infinity : normalizedAmount,
    created: Date.now(),
  };
  if (note) payload.note = note;

  const payloadJson = JSON.stringify(payload, (key, value) => {
    // JSON.stringify turns Infinity into null; serialize as "Infinity" string
    if (value === Infinity) return 'Infinity';
    return value;
  });

  const payloadB64 = base64urlEncode(Buffer.from(payloadJson, 'utf8'));
  const amountLabel = normalizedAmount === 'UNL' ? 'UNL' : String(normalizedAmount);
  const signingInput = `TM-${amountLabel}-${payloadB64}`;
  const hmac = crypto.createHmac('sha256', secret).update(signingInput).digest('hex');
  const signature = hmac.substring(0, 8);

  return `${signingInput}-${signature}`;
}

// ══════════════════════════════════════════════════════════════════════════
// Token Verification
// ══════════════════════════════════════════════════════════════════════════

/**
 * Verify a TreeMind token.
 *
 * @param {string} tokenString - The full token string
 * @param {string} secret - HMAC secret key
 * @returns {{ valid: boolean, payload?: object, error?: string }}
 */
function verifyToken(tokenString, secret) {
  if (!tokenString || typeof tokenString !== 'string') {
    return { valid: false, error: 'Token string is required.' };
  }
  if (!secret || typeof secret !== 'string') {
    return { valid: false, error: 'Secret is required for verification.' };
  }

  // Parse: TM-<amount>-<payload>-<signature>
  const parts = tokenString.split('-');
  if (parts.length < 4 || parts[0] !== 'TM') {
    return { valid: false, error: 'Invalid token format.' };
  }

  const signature = parts[parts.length - 1];
  const amountLabel = parts[1];
  // Payload may contain dashes (base64url doesn't, but be safe)
  const payloadB64 = parts.slice(2, parts.length - 1).join('-');
  const signingInput = `TM-${amountLabel}-${payloadB64}`;

  // Recompute HMAC
  if (!/^[0-9a-fA-F]{8}$/.test(signature)) {
    return { valid: false, error: 'Invalid signature format.' };
  }
  const expectedHmac = crypto.createHmac('sha256', secret).update(signingInput).digest('hex');
  const expectedSignature = expectedHmac.substring(0, 8);

  if (!crypto.timingSafeEqual(Buffer.from(signature.toLowerCase(), 'hex'), Buffer.from(expectedSignature.toLowerCase(), 'hex'))) {
    return { valid: false, error: 'Invalid signature.' };
  }

  // Decode payload
  try {
    const payloadJson = base64urlDecode(payloadB64).toString('utf8');
    const payload = JSON.parse(payloadJson, (key, value) => {
      if (value === 'Infinity') return Infinity;
      return value;
    });

    return {
      valid: true,
      payload: {
        id: payload.id,
        amount: payload.amount,
        created: payload.created,
        note: payload.note || null,
        amountLabel: payload.amount === Infinity ? 'UNL' : String(payload.amount),
      },
    };
  } catch (e) {
    return { valid: false, error: 'Failed to decode token payload.' };
  }
}

// ══════════════════════════════════════════════════════════════════════════
// Routes
// ══════════════════════════════════════════════════════════════════════════

// 1. POST /generate-token — generate a single token
router.post('/generate-token', (req, res) => {
  const { amount, secret, note } = req.body;
  const effectiveSecret = secret || getTokenSecret();
  if (!effectiveSecret) {
    return res.status(503).json({ error: 'TOKEN_SECRET environment variable must be configured in production.' });
  }
  if (!amount) {
    return res.status(400).json({ error: 'amount is required.' });
  }

  try {
    const token = generateToken(amount, effectiveSecret, note);
    res.json({ success: true, token });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 2. POST /generate-batch — generate multiple tokens
router.post('/generate-batch', (req, res) => {
  const { amount, count, secret, note } = req.body;
  const effectiveSecret = secret || getTokenSecret();
  if (!effectiveSecret) {
    return res.status(503).json({ error: 'TOKEN_SECRET environment variable must be configured in production.' });
  }
  if (!amount || !count) {
    return res.status(400).json({ error: 'amount and count are required.' });
  }

  const batchCount = Math.min(parseInt(count, 10) || 1, 100); // cap at 100
  try {
    const tokens = [];
    for (let i = 0; i < batchCount; i++) {
      tokens.push(generateToken(amount, effectiveSecret, note));
    }
    res.json({ success: true, tokens, count: tokens.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 3. POST /verify-token — verify a token
router.post('/verify-token', (req, res) => {
  const { token, secret } = req.body;
  const effectiveSecret = secret || getTokenSecret();
  if (!effectiveSecret) {
    return res.status(503).json({ error: 'TOKEN_SECRET environment variable must be configured in production.' });
  }
  if (!token) {
    return res.status(400).json({ error: 'token is required.' });
  }

  const result = verifyToken(token, effectiveSecret);
  if (!result.valid) {
    return res.status(400).json(result);
  }
  res.json({
    valid: true,
    amount: result.payload.amount === Infinity ? null : result.payload.amount,
    tokenId: result.payload.id,
    packageCode: result.payload.amountLabel,
    payload: result.payload,
  });
});

// 4. GET /diagnostics — API key status (without revealing keys)
router.get('/diagnostics', (_req, res) => {
  const adminPwd = getAdminPassword();
  res.json({
    geminiKey: process.env.GEMINI_API_KEY ? 'configured' : 'not configured',
    geminiBackupKey: process.env.GEMINI_BACKUP_API_KEY ? 'configured' : 'not configured',
    nvidiaKey: process.env.NVIDIA_API_KEY ? 'configured' : 'not configured',
    nvidiaBackupKey: process.env.NVIDIA_BACKUP_API_KEY ? 'configured' : 'not configured',
    apifyToken: process.env.APIFY_TOKEN ? 'configured' : 'not configured',
    sentryDsn: process.env.SENTRY_DSN ? 'configured' : 'not configured',
    tokenSecret: getTokenSecret() ? 'configured' : 'not configured',
    upstashRedis: hasUpstashConfig() ? 'configured' : 'in-memory fallback',
    playServices: isPlayServiceConfigured() ? 'configured' : 'not configured',
    playIntegrityRequired: process.env.REQUIRE_PLAY_INTEGRITY === 'true',
    adminPassword: adminPwd && adminPwd !== 'admin123' ? 'custom' : 'default',
    serverTime: new Date().toISOString(),
  });
});

// 5. GET /feedback — List user feedback & feature requests
router.get('/feedback', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 100));
    const items = await listFeedbackEntries(limit);
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load feedback.' });
  }
});

module.exports = { router, adminMiddleware, generateToken, verifyToken };
