const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const security = require('../security');
const { PLAY_PRODUCT_CATALOG } = require('../playServices');

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

test('fail-closed secret enforcement in production', () => {
  const prevVercel = process.env.VERCEL;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAdmin = process.env.ADMIN_PASSWORD;
  const prevSecret = process.env.TOKEN_SECRET;
  const prevSession = process.env.APP_SESSION_SECRET;

  try {
    process.env.VERCEL = '1';
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_PASSWORD = 'admin123';
    process.env.TOKEN_SECRET = 'treemind-token-secret-v1';
    delete process.env.APP_SESSION_SECRET;

    assert.equal(security.getAdminPassword(), null);
    assert.equal(security.getTokenSecret(), null);
    assert.equal(security.getAppSessionSecret(), null);

    process.env.ADMIN_PASSWORD = 'super-strong-prod-admin-pw';
    process.env.TOKEN_SECRET = 'super-strong-prod-token-secret';
    assert.equal(security.getAdminPassword(), 'super-strong-prod-admin-pw');
    assert.equal(security.getTokenSecret(), 'super-strong-prod-token-secret');
    assert.equal(security.getAppSessionSecret(), 'super-strong-prod-token-secret');
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = prevVercel;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevAdmin === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = prevAdmin;
    if (prevSecret === undefined) delete process.env.TOKEN_SECRET; else process.env.TOKEN_SECRET = prevSecret;
    if (prevSession === undefined) delete process.env.APP_SESSION_SECRET; else process.env.APP_SESSION_SECRET = prevSession;
  }
});

test('timingSafeEqualStrings matches identical strings and rejects mismatches', () => {
  assert.equal(security.timingSafeEqualStrings('secret-abc', 'secret-abc'), true);
  assert.equal(security.timingSafeEqualStrings('secret-abc', 'secret-abd'), false);
  assert.equal(security.timingSafeEqualStrings('short', 'much-longer-string'), false);
  assert.equal(security.timingSafeEqualStrings(null, 'abc'), false);
});

test('SSRF URL validator blocks private, loopback, metadata, and non-http URLs', () => {
  const blockedUrls = [
    'http://127.0.0.1:5000/api/health',
    'http://localhost:3000',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/admin',
    'http://192.168.1.50/router',
    'http://172.16.0.5/',
    'http://[::1]/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com/path',
  ];

  for (const url of blockedUrls) {
    const res = security.validateExternalUrl(url);
    assert.equal(res.valid, false, `Expected blocked URL: ${url}`);
  }

  const ok = security.validateExternalUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(ok.valid, true);
  assert.equal(ok.hostname, 'www.youtube.com');
});

test('stateless integrity nonce, app session, and billing pass tokens sign and verify', () => {
  const { nonce, challengeToken } = security.issueIntegrityNonce();
  assert.ok(nonce.length >= 16);
  assert.equal(security.verifyIntegrityNonce(challengeToken, nonce).valid, true);
  assert.equal(security.verifyIntegrityNonce(challengeToken, 'wrong-nonce').valid, false);

  const sessionToken = security.issueAppSessionToken('install-xyz-123');
  const sessionCheck = security.verifyAppSessionToken(sessionToken);
  assert.equal(sessionCheck.valid, true);
  assert.equal(sessionCheck.payload.attested, true);

  const billingPass = security.issueBillingPassToken('GPA.1234-5678', 'treemind_credits_50');
  const billingCheck = security.verifyBillingPassToken(billingPass);
  assert.equal(billingCheck.valid, true);
  assert.equal(billingCheck.payload.productId, 'treemind_credits_50');
});

test('PLAY_PRODUCT_CATALOG defines all expected Play Store SKUs', () => {
  assert.deepEqual(
    Object.keys(PLAY_PRODUCT_CATALOG).sort(),
    [
      'treemind_credits_100',
      'treemind_credits_20',
      'treemind_credits_250',
      'treemind_credits_50',
      'treemind_unlimited',
    ]
  );
  assert.equal(PLAY_PRODUCT_CATALOG.treemind_credits_20.consumable, true);
  assert.equal(PLAY_PRODUCT_CATALOG.treemind_unlimited.consumable, false);
  assert.equal(PLAY_PRODUCT_CATALOG.treemind_unlimited.amount, 'UNL');
});

test('Express API enforces CORS, nonce issuance, billing input validation, and rate limits', async () => {
  const app = require('../index');
  const { server, baseUrl } = await startTestServer(app);

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');

    // Disallowed Origin triggers 403 CORS rejection
    const badCorsRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-phishing-site.example' },
    });
    assert.equal(badCorsRes.status, 403);

    // Allowed Origin succeeds
    const goodCorsRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://treemind-ai.vercel.app' },
    });
    assert.equal(goodCorsRes.status, 200);
    assert.equal(
      goodCorsRes.headers.get('access-control-allow-origin'),
      'https://treemind-ai.vercel.app'
    );

    // Integrity nonce endpoint
    const nonceRes = await fetch(`${baseUrl}/api/integrity/nonce`);
    assert.equal(nonceRes.status, 200);
    const nonceJson = await nonceRes.json();
    assert.ok(nonceJson.nonce && nonceJson.challengeToken);

    // Billing verification rejects missing fields with 400
    const billingBadRes = await fetch(`${baseUrl}/api/billing/verify-android`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(billingBadRes.status, 400);

    // Rate limit enforcement after threshold on /api/extract (limit 10 / 60s)
    let hit429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geminiKey: 'test-key-for-burst-limit' }), // hits 400 missing URL without calling external APIs
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'Expected /api/extract burst rate limiter to return 429');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('saveFeedbackEntry and listFeedbackEntries persist feedback and feature requests', async () => {
  const { saveFeedbackEntry, listFeedbackEntries } = require('../security');
  const saved = await saveFeedbackEntry({
    category: 'feature',
    message: 'Add dark mode toggle in quick bar',
    email: 'user@example.com',
    appVersion: '2.1.5',
  });
  assert.ok(saved.id);
  assert.equal(saved.category, 'feature');

  const items = await listFeedbackEntries(10);
  assert.ok(items.some((item) => item.id === saved.id && item.message === 'Add dark mode toggle in quick bar'));
});
