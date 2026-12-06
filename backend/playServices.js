/**
 * playServices.js — Google Play Integrity & Google Play Billing verification helpers.
 *
 * Uses GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (JSON string or base64-encoded JSON) from env
 * to authenticate against Google Play APIs via google-auth-library.
 */

const { GoogleAuth } = require('google-auth-library');
const crypto = require('crypto');

const ANDROID_PACKAGE_NAME = process.env.ANDROID_PACKAGE_NAME || 'com.treemindai.app';

// Authoritative SKU catalog matching Google Play Console In-App Products
const PLAY_PRODUCT_CATALOG = Object.freeze({
  treemind_credits_20: { amount: 20, consumable: true, label: '20 Summary Credits' },
  treemind_credits_50: { amount: 50, consumable: true, label: '50 Summary Credits' },
  treemind_credits_100: { amount: 100, consumable: true, label: '100 Summary Credits' },
  treemind_credits_250: { amount: 250, consumable: true, label: '250 Summary Credits' },
  treemind_unlimited: { amount: 'UNL', consumable: false, label: 'Unlimited Summaries Pass' },
});

function parseServiceAccountCredentials() {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!raw || !raw.trim()) return null;

  try {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      return JSON.parse(trimmed);
    }
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
    return JSON.parse(decoded);
  } catch (err) {
    console.error('[PlayServices] Invalid GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:', err.message);
    return null;
  }
}

function isPlayServiceConfigured() {
  return Boolean(parseServiceAccountCredentials());
}

async function getGoogleAccessToken(scopes) {
  const credentials = parseServiceAccountCredentials();
  if (!credentials) {
    throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not configured on the server.');
  }
  const auth = new GoogleAuth({ credentials, scopes });
  const client = await auth.getClient();
  const tokenResponse = await client.getAccessToken();
  const accessToken = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;
  if (!accessToken) {
    throw new Error('Failed to obtain Google OAuth access token.');
  }
  return accessToken;
}

/**
 * Decode and verify a Google Play Integrity token against Google's servers.
 */
async function verifyPlayIntegrityToken(integrityToken, expectedNonce) {
  if (!integrityToken || typeof integrityToken !== 'string') {
    return { valid: false, error: 'integrityToken is required.' };
  }

  const accessToken = await getGoogleAccessToken([
    'https://www.googleapis.com/auth/playintegrity',
  ]);

  const endpoint = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(ANDROID_PACKAGE_NAME)}:decodeIntegrityToken`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ integrity_token: integrityToken }),
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    const errText = await res.text();
    return { valid: false, error: `Play Integrity API error (${res.status}): ${errText.slice(0, 200)}` };
  }

  const data = await res.json();
  const payload = data?.tokenPayloadExternal;
  if (!payload) {
    return { valid: false, error: 'Empty tokenPayloadExternal in Play Integrity response.' };
  }

  const reqDetails = payload.requestDetails || {};
  if (reqDetails.requestPackageName !== ANDROID_PACKAGE_NAME) {
    return { valid: false, error: 'Package name mismatch in integrity verdict.' };
  }
  if (expectedNonce && reqDetails.nonce !== expectedNonce) {
    return { valid: false, error: 'Nonce mismatch in integrity verdict.' };
  }

  const appVerdict = payload.appIntegrity?.appRecognitionVerdict;
  const allowUnrecognized = process.env.ALLOW_UNRECOGNIZED_INTEGRITY_IN_TESTING === 'true';
  const validAppVerdicts = allowUnrecognized
    ? ['PLAY_RECOGNIZED', 'UNRECOGNIZED_VERSION']
    : ['PLAY_RECOGNIZED'];

  if (!validAppVerdicts.includes(appVerdict)) {
    return { valid: false, error: `Unverified app integrity verdict: ${appVerdict || 'UNKNOWN'}` };
  }

  const deviceVerdicts = payload.deviceIntegrity?.deviceRecognitionVerdict || [];
  const meetsDevice =
    deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY') ||
    deviceVerdicts.includes('MEETS_STRONG_INTEGRITY') ||
    (allowUnrecognized && deviceVerdicts.includes('MEETS_BASIC_INTEGRITY'));

  if (!meetsDevice) {
    return { valid: false, error: `Device failed integrity check (${deviceVerdicts.join(',') || 'NONE'})` };
  }

  const installKeySource = `${ANDROID_PACKAGE_NAME}:${reqDetails.timestampMillis || Date.now()}:${integrityToken.slice(0, 24)}`;
  const installId = crypto.createHash('sha256').update(installKeySource).digest('hex');

  return {
    valid: true,
    installId,
    appVerdict,
    deviceVerdicts,
  };
}

/**
 * Verify a Google Play Billing one-time product purchase via Google Play Developer API.
 */
async function verifyPlayPurchase(productId, purchaseToken) {
  const catalogEntry = PLAY_PRODUCT_CATALOG[productId];
  if (!catalogEntry) {
    return { valid: false, error: `Unknown productId: ${productId}` };
  }
  if (!purchaseToken || typeof purchaseToken !== 'string') {
    return { valid: false, error: 'purchaseToken is required.' };
  }

  const accessToken = await getGoogleAccessToken([
    'https://www.googleapis.com/auth/androidpublisher',
  ]);

  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
    ANDROID_PACKAGE_NAME
  )}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    const errText = await res.text();
    return { valid: false, error: `Play Developer API error (${res.status}): ${errText.slice(0, 200)}` };
  }

  const purchase = await res.json();
  // purchaseState: 0 = Purchased, 1 = Canceled, 2 = Pending
  if (purchase.purchaseState !== 0) {
    return {
      valid: false,
      error: purchase.purchaseState === 2
        ? 'Purchase is still pending payment confirmation.'
        : 'Purchase was canceled or is not active.',
      purchaseState: purchase.purchaseState,
    };
  }

  // Acknowledge non-consumable purchase server-side if not already acknowledged
  if (!catalogEntry.consumable && purchase.acknowledgementState === 0) {
    try {
      await fetch(`${url}:acknowledge`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ developerPayload: 'treemind-verified' }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (ackErr) {
      console.warn('[PlayBilling] Server-side acknowledge warning:', ackErr.message);
    }
  }

  return {
    valid: true,
    productId,
    amount: catalogEntry.amount,
    consumable: catalogEntry.consumable,
    orderId: purchase.orderId || purchaseToken.slice(0, 32),
    purchaseTimeMillis: purchase.purchaseTimeMillis,
    acknowledgementState: purchase.acknowledgementState,
  };
}

module.exports = {
  ANDROID_PACKAGE_NAME,
  PLAY_PRODUCT_CATALOG,
  isPlayServiceConfigured,
  verifyPlayIntegrityToken,
  verifyPlayPurchase,
};
