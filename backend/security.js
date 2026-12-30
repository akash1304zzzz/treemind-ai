/**
 * security.js — Production security helpers, CORS allowlist, SSRF validation,
 * rate limiting (Upstash Redis + in-memory fallback), and HMAC attestation tokens.
 */

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const DEFAULT_ADMIN_PASSWORD = 'admin123';
const DEFAULT_TOKEN_SECRET = 'treemind-token-secret-v1';
const DEFAULT_DEV_SESSION_SECRET = 'treemind-dev-session-secret-v1';

// ── Environment & Secret Helpers ──

function isProductionEnv() {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

function getAdminPassword() {
  const configured = process.env.ADMIN_PASSWORD;
  if (isProductionEnv()) {
    if (!configured || configured === DEFAULT_ADMIN_PASSWORD) {
      return null; // Fail-closed in production
    }
    return configured;
  }
  return configured || DEFAULT_ADMIN_PASSWORD;
}

function getTokenSecret() {
  const configured = process.env.TOKEN_SECRET;
  if (isProductionEnv()) {
    if (!configured || configured === DEFAULT_TOKEN_SECRET) {
      return null; // Fail-closed in production
    }
    return configured;
  }
  return configured || DEFAULT_TOKEN_SECRET;
}

function getAppSessionSecret() {
  const configured = process.env.APP_SESSION_SECRET || process.env.TOKEN_SECRET;
  if (isProductionEnv()) {
    if (!configured || configured === DEFAULT_TOKEN_SECRET) {
      return null;
    }
    return configured;
  }
  return configured || DEFAULT_DEV_SESSION_SECRET;
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// ── CORS Allowlist ──

function buildAllowedOrigins() {
  const origins = new Set([
    'https://treemind-ai.vercel.app',
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
  ]);
  if (process.env.ALLOWED_ORIGINS) {
    process.env.ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((origin) => origins.add(origin));
  }
  if (!isProductionEnv()) {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add('http://localhost:4173');
    origins.add('http://127.0.0.1:4173');
  }
  return origins;
}

function createCorsOptions() {
  const allowedOrigins = buildAllowedOrigins();
  return {
    origin(origin, callback) {
      // Allow native mobile / curl / same-origin requests without an Origin header
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin)) return callback(null, true);
      if (!isProductionEnv() && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error('CORS origin not allowed'));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'x-admin-password',
      'x-app-session',
      'x-billing-pass',
      'x-client-platform',
      'Bypass-Tunnel-Reminder',
    ],
  };
}

// ── SSRF Protection ──

function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  let normalized = ip.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    normalized = normalized.slice(7);
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:')) return true; // link-local
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

function validateExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'URL is required.' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only http:// and https:// URLs are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs with embedded credentials are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { valid: false, error: 'URL hostname is missing.' };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { valid: false, error: 'Local or internal hostnames are not allowed.' };
  }

  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    return { valid: false, error: 'Private or reserved IP addresses are not allowed.' };
  }

  return { valid: true, url: parsed.toString(), hostname: host };
}

async function assertSafeUrlWithDns(rawUrl) {
  const basic = validateExternalUrl(rawUrl);
  if (!basic.valid) return basic;

  if (net.isIP(basic.hostname)) {
    return basic;
  }

  try {
    const records = await dns.lookup(basic.hostname, { all: true });
    if (!records || records.length === 0) {
      return { valid: false, error: 'Could not resolve hostname.' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { valid: false, error: 'Hostname resolves to a private or reserved IP address.' };
      }
    }
    return basic;
  } catch {
    return { valid: false, error: 'DNS lookup failed for target URL.' };
  }
}

// ── Sliding-Window / Replay Store (Upstash Redis REST + In-Memory Fallback) ──

const memoryCounters = new Map();
const memoryReplaySet = new Map();

function pruneMemoryMaps() {
  const now = Date.now();
  if (memoryCounters.size > 5000) {
    for (const [k, v] of memoryCounters.entries()) {
      if (v.resetAt <= now) memoryCounters.delete(k);
    }
  }
  if (memoryReplaySet.size > 5000) {
    for (const [k, exp] of memoryReplaySet.entries()) {
      if (exp <= now) memoryReplaySet.delete(k);
    }
  }
}

function hasUpstashConfig() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

async function upstashPipeline(commands) {
  const baseUrl = process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = await fetch(`${baseUrl}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) {
    throw new Error(`Upstash HTTP ${res.status}`);
  }
  return res.json();
}

async function incrementCounter(key, windowSec) {
  if (hasUpstashConfig()) {
    try {
      const results = await upstashPipeline([
        ['INCR', key],
        ['EXPIRE', key, String(windowSec), 'NX'],
      ]);
      const count = Number(results?.[0]?.result ?? 1);
      return { count, source: 'redis' };
    } catch (err) {
      console.warn('[RateLimit] Upstash Redis unavailable, falling back to memory:', err.message);
    }
  }

  pruneMemoryMaps();
  const now = Date.now();
  const existing = memoryCounters.get(key);
  if (!existing || existing.resetAt <= now) {
    const entry = { count: 1, resetAt: now + windowSec * 1000 };
    memoryCounters.set(key, entry);
    return { count: 1, source: 'memory' };
  }
  existing.count += 1;
  return { count: existing.count, source: 'memory' };
}

async function claimReplayKey(key, ttlSec = 60 * 60 * 24 * 30) {
  if (hasUpstashConfig()) {
    try {
      const baseUrl = process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, '');
      const token = process.env.UPSTASH_REDIS_REST_TOKEN;
      const res = await fetch(`${baseUrl}/set/${encodeURIComponent(key)}/1/EX/${ttlSec}/NX`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = await res.json();
        return data?.result === 'OK';
      }
    } catch (err) {
      console.warn('[ReplayGuard] Upstash error, falling back to memory:', err.message);
    }
  }

  pruneMemoryMaps();
  const now = Date.now();
  const exp = memoryReplaySet.get(key);
  if (exp && exp > now) {
    return false;
  }
  memoryReplaySet.set(key, now + ttlSec * 1000);
  return true;
}

// ── Client IP & Rate Limiter Middleware ──

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter({ name, limit, windowSec, keyFn }) {
  return async (req, res, next) => {
    try {
      const identifier = keyFn ? keyFn(req) : getClientIp(req);
      const bucketKey = `tm:rl:${name}:${identifier}`;
      const { count } = await incrementCounter(bucketKey, windowSec);
      const remaining = Math.max(0, limit - count);
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(remaining));

      if (count > limit) {
        return res.status(429).json({
          error: 'Too many requests. Please wait a moment and try again.',
          retryAfterSeconds: windowSec,
        });
      }
      return next();
    } catch (err) {
      console.warn(`[RateLimit:${name}] Middleware error:`, err.message);
      return next();
    }
  };
}

// ── Stateless HMAC Signed Tokens (Nonces, App Sessions, Billing Passes) ──

function base64urlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64urlDecode(str) {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  return Buffer.from(b64, 'base64').toString('utf8');
}

function signStatelessPayload(payload, secret) {
  if (!secret) throw new Error('Session signing secret is not configured.');
  const body = base64urlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return `${body}.${sig}`;
}

function verifyStatelessToken(token, secret) {
  if (!token || typeof token !== 'string' || !secret) {
    return { valid: false, error: 'Missing token or secret.' };
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: 'Invalid token structure.' };
  }
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  if (!/^[0-9a-f]{64}$/i.test(sig) || !timingSafeEqualStrings(sig.toLowerCase(), expectedSig)) {
    return { valid: false, error: 'Invalid token signature.' };
  }
  try {
    const payload = JSON.parse(base64urlDecode(body));
    if (payload.exp && Date.now() > payload.exp) {
      return { valid: false, error: 'Token expired.' };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, error: 'Malformed token payload.' };
  }
}

function issueIntegrityNonce() {
  const secret = getAppSessionSecret();
  if (!secret) throw new Error('APP_SESSION_SECRET or TOKEN_SECRET must be configured.');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const challengeToken = signStatelessPayload(
    { type: 'nonce', nonce, iat: now, exp: now + 5 * 60 * 1000 },
    secret
  );
  return { nonce, challengeToken, expiresInMs: 5 * 60 * 1000 };
}

function verifyIntegrityNonce(challengeToken, nonce) {
  const secret = getAppSessionSecret();
  if (!secret) return { valid: false, error: 'Session secret not configured.' };
  const res = verifyStatelessToken(challengeToken, secret);
  if (!res.valid) return res;
  if (res.payload.type !== 'nonce' || res.payload.nonce !== nonce) {
    return { valid: false, error: 'Nonce mismatch.' };
  }
  return { valid: true };
}

function issueAppSessionToken(installId) {
  const secret = getAppSessionSecret();
  if (!secret) throw new Error('APP_SESSION_SECRET or TOKEN_SECRET must be configured.');
  const now = Date.now();
  const installHash = crypto.createHash('sha256').update(String(installId)).digest('hex').slice(0, 24);
  return signStatelessPayload(
    { type: 'app_session', installHash, attested: true, iat: now, exp: now + 60 * 60 * 1000 },
    secret
  );
}

function verifyAppSessionToken(token) {
  const secret = getAppSessionSecret();
  if (!secret) return { valid: false, error: 'Session secret not configured.' };
  const res = verifyStatelessToken(token, secret);
  if (!res.valid) return res;
  if (res.payload.type !== 'app_session' || !res.payload.attested) {
    return { valid: false, error: 'Invalid app session.' };
  }
  return res;
}

function issueBillingPassToken(orderId, productId) {
  const secret = getAppSessionSecret();
  if (!secret) throw new Error('APP_SESSION_SECRET or TOKEN_SECRET must be configured.');
  const now = Date.now();
  return signStatelessPayload(
    {
      type: 'billing_pass',
      orderHash: crypto.createHash('sha256').update(String(orderId)).digest('hex').slice(0, 20),
      productId,
      iat: now,
      exp: now + 365 * 24 * 60 * 60 * 1000,
    },
    secret
  );
}

function verifyBillingPassToken(token) {
  const secret = getAppSessionSecret();
  if (!secret) return { valid: false };
  const res = verifyStatelessToken(token, secret);
  if (!res.valid || res.payload.type !== 'billing_pass') return { valid: false };
  return res;
}

/**
 * Quota & Play Integrity enforcement middleware for server-funded /api/extract requests.
 * - BYOK requests (req.body.geminiKey or req.body.nvidiaKey) bypass server-funded quota.
 * - Attested Android requests / paid Play Billing pass holders receive higher daily allowances.
 * - If REQUIRE_PLAY_INTEGRITY=true in Vercel env, Android requests without BYOK and without a valid
 *   x-app-session token are rejected with 403.
 */
async function extractQuotaMiddleware(req, res, next) {
  const hasByokKey = Boolean(req.body?.geminiKey || req.body?.nvidiaKey);
  if (hasByokKey) {
    return next();
  }

  const sessionToken = req.headers['x-app-session'];
  const billingPassToken = req.headers['x-billing-pass'];
  const clientPlatform = req.headers['x-client-platform'];

  const sessionCheck = sessionToken ? verifyAppSessionToken(sessionToken) : { valid: false };
  const billingCheck = billingPassToken ? verifyBillingPassToken(billingPassToken) : { valid: false };

  if (
    process.env.REQUIRE_PLAY_INTEGRITY === 'true' &&
    clientPlatform === 'android' &&
    !sessionCheck.valid
  ) {
    return res.status(403).json({
      error: 'App integrity verification required. Please update TreeMind AI from Google Play or provide your own API key in Advanced Settings.',
      code: 'INTEGRITY_REQUIRED',
    });
  }

  const ip = getClientIp(req);
  const dailyLimit = billingCheck.valid
    ? Number(process.env.PAID_DAILY_EXTRACT_LIMIT || 250)
    : sessionCheck.valid
      ? Number(process.env.ATTESTED_DAILY_EXTRACT_LIMIT || 40)
      : Number(process.env.PUBLIC_DAILY_EXTRACT_LIMIT || 20);

  const subjectKey = sessionCheck.valid
    ? `install:${sessionCheck.payload.installHash}`
    : `ip:${ip}`;

  const dayKey = new Date().toISOString().slice(0, 10);
  const quotaKey = `tm:quota:extract:${dayKey}:${subjectKey}`;

  try {
    const { count } = await incrementCounter(quotaKey, 86400);
    res.setHeader('X-Quota-Daily-Limit', String(dailyLimit));
    res.setHeader('X-Quota-Daily-Remaining', String(Math.max(0, dailyLimit - count)));

    if (count > dailyLimit) {
      return res.status(429).json({
        error: 'Daily server extraction limit reached. Try again tomorrow or add your own Gemini API key under Advanced Settings.',
        code: 'DAILY_QUOTA_EXCEEDED',
      });
    }
  } catch (err) {
    console.warn('[Quota] Failed to check quota:', err.message);
  }

  return next();
}

const memoryFeedbackStore = [];
const FEEDBACK_REDIS_KEY = 'treemind:feedback';
const MAX_FEEDBACK_ITEMS = 200;

async function saveFeedbackEntry(entry) {
  const normalized = {
    id: entry.id || `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    category: entry.category === 'feature' ? 'feature' : 'feedback',
    message: String(entry.message || '').trim().slice(0, 4000),
    email: entry.email ? String(entry.email).trim().slice(0, 200) : null,
    appVersion: entry.appVersion ? String(entry.appVersion).trim().slice(0, 64) : null,
    hasScreenshot: Boolean(entry.hasScreenshot),
    screenshotDataUrl: typeof entry.screenshotDataUrl === 'string' && entry.screenshotDataUrl.startsWith('data:image/') && entry.screenshotDataUrl.length <= 2_800_000
      ? entry.screenshotDataUrl
      : undefined,
    receivedAt: entry.receivedAt || new Date().toISOString(),
  };

  if (hasUpstashConfig()) {
    try {
      await upstashPipeline([
        ['LPUSH', FEEDBACK_REDIS_KEY, JSON.stringify(normalized)],
        ['LTRIM', FEEDBACK_REDIS_KEY, 0, MAX_FEEDBACK_ITEMS - 1],
      ]);
      return normalized;
    } catch (err) {
      console.warn('[Feedback] Upstash Redis save failed, falling back to memory:', err.message);
    }
  }

  memoryFeedbackStore.unshift(normalized);
  if (memoryFeedbackStore.length > MAX_FEEDBACK_ITEMS) {
    memoryFeedbackStore.length = MAX_FEEDBACK_ITEMS;
  }
  return normalized;
}

async function listFeedbackEntries(limit = 50) {
  const safeLimit = Math.max(1, Math.min(MAX_FEEDBACK_ITEMS, Number(limit) || 50));
  if (hasUpstashConfig()) {
    try {
      const results = await upstashPipeline([
        ['LRANGE', FEEDBACK_REDIS_KEY, 0, safeLimit - 1],
      ]);
      const rawList = Array.isArray(results?.[0]?.result) ? results[0].result : [];
      return rawList
        .map((item) => {
          try { return typeof item === 'string' ? JSON.parse(item) : item; } catch { return null; }
        })
        .filter(Boolean);
    } catch (err) {
      console.warn('[Feedback] Upstash Redis list failed, falling back to memory:', err.message);
    }
  }
  return memoryFeedbackStore.slice(0, safeLimit);
}

module.exports = {
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_TOKEN_SECRET,
  isProductionEnv,
  getAdminPassword,
  getTokenSecret,
  getAppSessionSecret,
  timingSafeEqualStrings,
  createCorsOptions,
  isPrivateOrReservedIp,
  validateExternalUrl,
  assertSafeUrlWithDns,
  hasUpstashConfig,
  incrementCounter,
  claimReplayKey,
  getClientIp,
  createRateLimiter,
  issueIntegrityNonce,
  verifyIntegrityNonce,
  issueAppSessionToken,
  verifyAppSessionToken,
  issueBillingPassToken,
  verifyBillingPassToken,
  extractQuotaMiddleware,
  saveFeedbackEntry,
  listFeedbackEntries,
};
