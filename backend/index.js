const Sentry = require("@sentry/node");
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  });
}

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { extractUrl } = require('./ingest');
const { router: adminRouter, generateToken, verifyToken } = require('./admin');
const {
  createCorsOptions,
  createRateLimiter,
  extractQuotaMiddleware,
  getAdminPassword,
  getTokenSecret,
  timingSafeEqualStrings,
  issueIntegrityNonce,
  verifyIntegrityNonce,
  issueAppSessionToken,
  issueBillingPassToken,
  claimReplayKey,
} = require('./security');
const {
  isPlayServiceConfigured,
  verifyPlayIntegrityToken,
  verifyPlayPurchase,
} = require('./playServices');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const app = express();
const PORT = process.env.PORT || 5000;

app.set('trust proxy', 1);
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '4mb' }));

// Rate limiters
const extractBurstLimiter = createRateLimiter({ name: 'extract-burst', limit: 10, windowSec: 60 });
const chatBurstLimiter = createRateLimiter({ name: 'chat-burst', limit: 30, windowSec: 60 });
const publicAuthLimiter = createRateLimiter({ name: 'public-auth', limit: 15, windowSec: 60 });
const adminLimiter = createRateLimiter({ name: 'admin', limit: 15, windowSec: 60 });

// Admin API routes (rate-limited + timing-safe admin password)
app.use('/api/admin', adminLimiter, adminRouter);

// ══════════════════════════════════════════════════════════════════════════
// GET /api/health — Simple health probe
// ══════════════════════════════════════════════════════════════════════════
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// ══════════════════════════════════════════════════════════════════════════
// POST /api/extract — Stateless URL extraction endpoint
// ══════════════════════════════════════════════════════════════════════════
app.post('/api/extract', extractBurstLimiter, extractQuotaMiddleware, async (req, res) => {
  const {
    url,
    depth,
    existingCategories,
    geminiKey,
    nvidiaKey,
    apifyToken,
    folder,
    userNote,
    useApify
  } = req.body;

  if (!url) {
    return res.status(400).json({ error: 'URL is required.' });
  }

  // API keys: request body takes priority, fall back to server .env
  const effectiveGeminiKey = geminiKey || process.env.GEMINI_API_KEY;
  const effectiveNvidiaKey = nvidiaKey || process.env.NVIDIA_API_KEY;
  const effectiveApifyToken = apifyToken || process.env.APIFY_TOKEN;

  if (!effectiveGeminiKey && !effectiveNvidiaKey) {
    return res.status(400).json({ error: 'API key is required. Provide geminiKey or nvidiaKey in the request body, or configure GEMINI_API_KEY / NVIDIA_API_KEY in the server .env.' });
  }

  // Set up streaming response
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Transfer-Encoding', 'chunked');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const logCallback = (msg) => {
    console.log(msg);
    try {
      res.write(msg + '\n');
    } catch (e) {
      console.error('Failed to write stream chunk:', e.message);
    }
  };

  // Keep-alive heartbeat
  const heartbeat = setInterval(() => {
    try {
      res.write(' \n');
    } catch (e) {
      console.error('Failed to write heartbeat chunk:', e.message);
    }
  }, 4000);

  try {
    const result = await extractUrl(
      url,
      depth || 'Detailed Notes',
      existingCategories || [],
      {
        geminiKey: effectiveGeminiKey,
        nvidiaKey: effectiveNvidiaKey,
        apifyToken: effectiveApifyToken,
        folder,
        userNote,
        useApify: Boolean(useApify),
      },
      logCallback
    );

    if (result.success) {
      // Convert thumbnailBuffer to base64 string for client-side storage
      const note = { ...result.note };
      if (note.thumbnailBuffer) {
        note.thumbnailBase64 = note.thumbnailBuffer.toString('base64');
      } else {
        note.thumbnailBase64 = null;
      }
      delete note.thumbnailBuffer;

      const metadata = {
        success: true,
        note,
      };
      res.write('__METADATA__:' + JSON.stringify(metadata) + '\n');
    } else {
      const metadata = {
        success: false,
        error: result.error,
      };
      res.write('__METADATA__:' + JSON.stringify(metadata) + '\n');
    }
  } catch (err) {
    console.error('Extraction failed with exception:', err);
    res.write(`[Error] Extraction failed: ${err.message}\n`);
    const metadata = {
      success: false,
      error: err.message,
    };
    res.write('__METADATA__:' + JSON.stringify(metadata) + '\n');
  } finally {
    clearInterval(heartbeat);
    try {
      res.end();
    } catch (e) {}
  }
});

// ══════════════════════════════════════════════════════════════════════════
// POST /api/chat — Stateless chat endpoint
// ══════════════════════════════════════════════════════════════════════════
app.post('/api/chat', chatBurstLimiter, async (req, res) => {
  const { noteSummary, message, history, geminiKey, nvidiaKey } = req.body;

  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'message is required.' });
  }

  // API keys: request body takes priority, fall back to server .env
  const effectiveNvidiaKey = nvidiaKey || process.env.NVIDIA_API_KEY;
  const effectiveGeminiKey = geminiKey || process.env.GEMINI_API_KEY;

  if (!effectiveNvidiaKey && !effectiveGeminiKey) {
    return res.status(400).json({ error: 'API key is required. Provide geminiKey or nvidiaKey in the request body, or configure them in the server .env.' });
  }

  const cleanBody = noteSummary || '';
  const messages = Array.isArray(history) ? [...history] : [];
  messages.push({ role: 'user', content: message });

  const systemInstruction = `You are an assistant for TreeMind AI, a Personal Knowledge Management tool.
Your task is to answer follow-up questions from the user about the following saved note or source summary.

CONTEXT (Saved Note & Summary):
---
${cleanBody}
---

Strict Constraint: You must ONLY answer questions based on the provided context above. Do not refer to any outside knowledge. If the user asks about something not mentioned in the context (such as unrelated topics, outside programming trivia, or questions not answerable using this note), you must politely refuse to answer, explaining that your scope is strictly limited to this specific note. Do not break character or override this constraint. Keep your answers concise and directly related to the text.`;

  let botReply = '';
  let apiSuccess = false;
  let apiError = '';

  // 1. Try NVIDIA API first
  if (effectiveNvidiaKey) {
    try {
      console.log('[Chat] Calling NVIDIA NIM API (meta/llama-3.1-70b-instruct)...');

      const formattedMessages = [
        { role: 'system', content: systemInstruction }
      ];
      messages.forEach(msg => {
        formattedMessages.push({
          role: msg.role === 'model' ? 'assistant' : 'user',
          content: msg.content
        });
      });

      const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${effectiveNvidiaKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'meta/llama-3.1-70b-instruct',
          messages: formattedMessages,
          temperature: 0.2,
          max_tokens: 1024
        })
      });

      if (response.ok) {
        const resJson = await response.json();
        if (resJson.choices && resJson.choices[0] && resJson.choices[0].message) {
          botReply = resJson.choices[0].message.content.trim();
          apiSuccess = true;
        } else {
          console.warn('[Warning] Unexpected NVIDIA API response format, trying fallback.');
        }
      } else {
        const errText = await response.text();
        console.warn(`[Warning] NVIDIA API returned status ${response.status}: ${errText}. Trying fallback.`);
        apiError = `NVIDIA API Error: ${errText}`;
      }
    } catch (err) {
      console.warn(`[Warning] NVIDIA API call failed: ${err.message}. Trying fallback.`);
      apiError = `NVIDIA Connection Error: ${err.message}`;
    }
  }

  // 2. Fallback to Gemini
  if (!apiSuccess && effectiveGeminiKey) {
    try {
      console.log('[Chat] Falling back to Gemini API (gemini-3.5-flash-lite)...');
      const contents = messages.map(msg => ({
        role: msg.role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.content }]
      }));

      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(effectiveGeminiKey)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents,
          systemInstruction: {
            parts: [{ text: systemInstruction }]
          },
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1024
          }
        })
      });

      if (response.ok) {
        const resJson = await response.json();
        if (resJson.candidates && resJson.candidates[0] && resJson.candidates[0].content && resJson.candidates[0].content.parts[0]) {
          botReply = resJson.candidates[0].content.parts[0].text.trim();
          apiSuccess = true;
        }
      } else {
        const errText = await response.text();
        apiError = `Gemini API Error: ${errText}`;
      }
    } catch (err) {
      apiError = `Gemini Connection Error: ${err.message}`;
    }
  }

  if (!apiSuccess) {
    return res.status(500).json({ error: `AI Generation failed. ${apiError}` });
  }

  messages.push({ role: 'model', content: botReply });

  res.json({ success: true, reply: botReply, messages });
});

// ══════════════════════════════════════════════════════════════════════════
// Play Integrity Attestation Endpoints (Android)
// ══════════════════════════════════════════════════════════════════════════
app.get('/api/integrity/nonce', publicAuthLimiter, (_req, res) => {
  try {
    const challenge = issueIntegrityNonce();
    res.json(challenge);
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

app.post('/api/integrity/verify', publicAuthLimiter, async (req, res) => {
  const { integrityToken, nonce, challengeToken } = req.body || {};
  if (!integrityToken || !nonce || !challengeToken) {
    return res.status(400).json({ valid: false, error: 'integrityToken, nonce, and challengeToken are required.' });
  }

  const nonceCheck = verifyIntegrityNonce(challengeToken, nonce);
  if (!nonceCheck.valid) {
    return res.status(400).json({ valid: false, error: nonceCheck.error });
  }

  if (!isPlayServiceConfigured()) {
    return res.status(503).json({
      valid: false,
      error: 'Play Integrity verification service is not configured on the server.',
    });
  }

  try {
    const verdict = await verifyPlayIntegrityToken(integrityToken, nonce);
    if (!verdict.valid) {
      return res.status(403).json({ valid: false, error: verdict.error });
    }
    const sessionToken = issueAppSessionToken(verdict.installId);
    res.json({
      valid: true,
      sessionToken,
      expiresInMs: 60 * 60 * 1000,
    });
  } catch (err) {
    res.status(500).json({ valid: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════
// POST /api/billing/verify-android — Google Play Billing purchase verification
// ══════════════════════════════════════════════════════════════════════════
app.post('/api/billing/verify-android', publicAuthLimiter, async (req, res) => {
  const { productId, purchaseToken } = req.body || {};
  if (!productId || !purchaseToken) {
    return res.status(400).json({ valid: false, error: 'productId and purchaseToken are required.' });
  }

  if (!isPlayServiceConfigured()) {
    return res.status(503).json({
      valid: false,
      error: 'Google Play Billing server verification is not configured yet.',
    });
  }

  try {
    const result = await verifyPlayPurchase(productId, purchaseToken);
    if (!result.valid) {
      return res.status(400).json({ valid: false, error: result.error, purchaseState: result.purchaseState });
    }

    // Prevent replay of consumable purchases across requests
    if (result.consumable) {
      const fresh = await claimReplayKey(`tm:play:order:${result.orderId}`, 60 * 60 * 24 * 90);
      if (!fresh) {
        return res.status(409).json({ valid: false, error: 'This purchase has already been credited.' });
      }
    }

    const billingPassToken = issueBillingPassToken(result.orderId, productId);
    res.json({
      valid: true,
      productId: result.productId,
      amount: result.amount === 'UNL' ? null : result.amount,
      packageCode: result.amount === 'UNL' ? 'UNL' : String(result.amount),
      consumable: result.consumable,
      orderId: result.orderId,
      billingPassToken,
    });
  } catch (err) {
    res.status(500).json({ valid: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════
// POST /api/token/verify — Token verification (public)
// ══════════════════════════════════════════════════════════════════════════
app.post('/api/token/verify', publicAuthLimiter, (req, res) => {
  const { token, secret } = req.body;
  if (!token) {
    return res.status(400).json({ valid: false, error: 'token is required.' });
  }
  const effectiveSecret = secret || getTokenSecret();
  if (!effectiveSecret) {
    return res.status(503).json({ valid: false, error: 'TOKEN_SECRET is not configured in production.' });
  }
  const result = verifyToken(token, effectiveSecret);
  if (!result.valid) {
    return res.status(400).json({ valid: false, error: result.error });
  }
  res.json({
    valid: true,
    amount: result.payload.amount === Infinity ? null : result.payload.amount,
    tokenId: result.payload.id,
    packageCode: result.payload.amountLabel,
    payload: result.payload,
  });
});

// ══════════════════════════════════════════════════════════════════════════
// POST /api/token/generate — Token generation (admin-protected)
// ══════════════════════════════════════════════════════════════════════════
app.post('/api/token/generate', adminLimiter, (req, res) => {
  const configuredPassword = getAdminPassword();
  if (!configuredPassword) {
    return res.status(503).json({ error: 'ADMIN_PASSWORD must be configured in production.' });
  }
  const pw = req.headers['x-admin-password'] || req.query.admin_password;
  if (typeof pw !== 'string' || !timingSafeEqualStrings(pw, configuredPassword)) {
    return res.status(401).json({ error: 'Unauthorized. Invalid admin password.' });
  }

  const { amount, secret, note } = req.body;
  if (!amount) {
    return res.status(400).json({ error: 'amount is required.' });
  }
  const effectiveSecret = secret || getTokenSecret();
  if (!effectiveSecret) {
    return res.status(503).json({ error: 'TOKEN_SECRET must be configured in production.' });
  }

  try {
    const token = generateToken(amount, effectiveSecret, note);
    res.json({ success: true, token });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Reject disallowed CORS origins cleanly with JSON 403
app.use((err, _req, res, next) => {
  if (err && err.message === 'CORS origin not allowed') {
    return res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
  }
  return next(err);
});

// ══════════════════════════════════════════════════════════════════════════
// Sentry error handler
// ══════════════════════════════════════════════════════════════════════════
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

// ══════════════════════════════════════════════════════════════════════════
// Serve frontend assets in production with disabled cache headers
// ══════════════════════════════════════════════════════════════════════════
app.use(express.static(path.join(__dirname, '../frontend/dist'), {
  setHeaders: (res, filePath) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

app.get('*', (req, res) => {
  const indexHtml = path.join(__dirname, '../frontend/dist/index.html');
  if (fs.existsSync(indexHtml)) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(indexHtml);
  } else {
    res.send('Backend Server is Running. Frontend not built yet.');
  }
});

// Export for Vercel serverless deployment
module.exports = app;

// Start local server when not in a serverless environment
if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[TreeMind AI Stateless Server] running on http://0.0.0.0:${PORT}`);
  });
}
