/**
 * playBilling.js — Google Play Billing (IAP) & Play Integrity client integration
 * for TreeMind AI Capacitor Android builds.
 */

import { Capacitor } from '@capacitor/core';
import { NativePurchases, PURCHASE_TYPE } from '@capgo/native-purchases';
import { PlayIntegrity } from '@capacitor-community/play-integrity';
import * as db from './storage.js';

const CURRENCY_RATES = {
  USD: { rate: 1, decimals: 2 },
  INR: { rate: 84, decimals: 0 },
  AED: { rate: 3.67, decimals: 2 },
  SAR: { rate: 3.75, decimals: 2 },
  GBP: { rate: 0.79, decimals: 2 },
  EUR: { rate: 0.92, decimals: 2 },
  CAD: { rate: 1.38, decimals: 2 },
  AUD: { rate: 1.52, decimals: 2 },
  SGD: { rate: 1.34, decimals: 2 },
  JPY: { rate: 152, decimals: 0 },
};

const REGION_TO_CURRENCY = {
  IN: 'INR',
  AE: 'AED',
  SA: 'SAR',
  GB: 'GBP',
  UK: 'GBP',
  CA: 'CAD',
  AU: 'AUD',
  SG: 'SGD',
  JP: 'JPY',
  DE: 'EUR',
  FR: 'EUR',
  IT: 'EUR',
  ES: 'EUR',
  NL: 'EUR',
  US: 'USD',
};

const TZ_TO_CURRENCY = {
  'Asia/Kolkata': 'INR',
  'Asia/Calcutta': 'INR',
  'Asia/Dubai': 'AED',
  'Asia/Riyadh': 'SAR',
  'Europe/London': 'GBP',
  'Asia/Tokyo': 'JPY',
  'Asia/Singapore': 'SGD',
  'Australia/Sydney': 'AUD',
  'Australia/Melbourne': 'AUD',
  'America/Toronto': 'CAD',
  'America/Vancouver': 'CAD',
};

export function detectLocalCurrency() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (TZ_TO_CURRENCY[tz]) return TZ_TO_CURRENCY[tz];
    if (tz.startsWith('Europe/')) return 'EUR';

    const locale = (typeof navigator !== 'undefined' && (navigator.language || navigator.languages?.[0])) || 'en-US';
    const parts = locale.split(/[-_]/);
    const region = parts.length > 1 ? parts[parts.length - 1].toUpperCase() : '';
    if (REGION_TO_CURRENCY[region]) return REGION_TO_CURRENCY[region];
  } catch {
    // Fallback to USD
  }
  return 'USD';
}

export function formatLocalPrice(usdAmount) {
  const currency = detectLocalCurrency();
  const cfg = CURRENCY_RATES[currency] || CURRENCY_RATES.USD;
  const converted = usdAmount * cfg.rate;
  const rounded = cfg.decimals === 0 ? Math.round(converted) : Number(converted.toFixed(cfg.decimals));
  try {
    const locale = (typeof navigator !== 'undefined' && navigator.language) || undefined;
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: cfg.decimals,
      maximumFractionDigits: cfg.decimals,
    }).format(rounded);
  } catch {
    return `${currency} ${rounded}`;
  }
}

export const PLAY_PRODUCTS = [
  {
    id: 'treemind_credits_20',
    amount: 20,
    consumable: true,
    title: '20 Summaries',
    subtitle: 'Starter Pack',
    usdPrice: 1.99,
    get fallbackPrice() { return formatLocalPrice(1.99); },
  },
  {
    id: 'treemind_credits_50',
    amount: 50,
    consumable: true,
    title: '50 Summaries',
    subtitle: 'Popular Pack',
    usdPrice: 3.99,
    get fallbackPrice() { return formatLocalPrice(3.99); },
    badge: 'Popular',
  },
  {
    id: 'treemind_credits_100',
    amount: 100,
    consumable: true,
    title: '100 Summaries',
    subtitle: 'Creator Pack',
    usdPrice: 6.99,
    get fallbackPrice() { return formatLocalPrice(6.99); },
  },
  {
    id: 'treemind_credits_250',
    amount: 250,
    consumable: true,
    title: '250 Summaries',
    subtitle: 'Power Pack',
    usdPrice: 14.99,
    get fallbackPrice() { return formatLocalPrice(14.99); },
  },
  {
    id: 'treemind_unlimited',
    amount: 'UNL',
    consumable: false,
    title: 'Unlimited Pass',
    subtitle: 'Lifetime Unlimited',
    usdPrice: 29.99,
    get fallbackPrice() { return formatLocalPrice(29.99); },
    badge: 'Best Value',
  },
];

const SESSION_CACHE_KEY = 'treemind_app_session';
let inFlightIntegrityPromise = null;

export function isAndroidNative() {
  return Capacitor.isNativePlatform();
}

/**
 * Fetch localized product prices from Google Play Billing.
 */
export async function fetchStoreProducts() {
  if (!isAndroidNative()) {
    return PLAY_PRODUCTS.map((p) => ({ ...p, priceString: p.fallbackPrice, storeLoaded: false }));
  }

  try {
    const { isBillingSupported } = await NativePurchases.isBillingSupported();
    if (!isBillingSupported) {
      return PLAY_PRODUCTS.map((p) => ({ ...p, priceString: p.fallbackPrice, storeLoaded: false }));
    }

    const { products } = await NativePurchases.getProducts({
      productIdentifiers: PLAY_PRODUCTS.map((p) => p.id),
      productType: PURCHASE_TYPE.INAPP,
    });

    const storeMap = new Map((products || []).map((prod) => [prod.identifier, prod]));
    return PLAY_PRODUCTS.map((meta) => {
      const storeProd = storeMap.get(meta.id);
      return {
        ...meta,
        priceString: storeProd?.priceString || meta.fallbackPrice,
        storeTitle: storeProd?.title || meta.title,
        storeDescription: storeProd?.description || meta.subtitle,
        storeLoaded: Boolean(storeProd),
      };
    });
  } catch (err) {
    console.warn('[PlayBilling] Failed to load Play Store products:', err.message);
    return PLAY_PRODUCTS.map((p) => ({ ...p, priceString: p.fallbackPrice, storeLoaded: false }));
  }
}

/**
 * Verify a Google Play transaction on the backend, finalize consumption/acknowledgement,
 * and apply credits locally.
 */
async function verifyAndApplyTransaction(transaction, apiUrl) {
  const productId = transaction?.productIdentifier;
  const purchaseToken = transaction?.purchaseToken || transaction?.transactionId;
  if (!productId || !purchaseToken) {
    throw new Error('Missing product identifier or purchase token from Google Play.');
  }

  const base = (apiUrl || '').replace(/\/$/, '');
  const verifyRes = await fetch(`${base}/api/billing/verify-android`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId, purchaseToken }),
  });

  const data = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !data.valid) {
    throw new Error(data.error || `Server verification failed (HTTP ${verifyRes.status}).`);
  }

  // Finalize with Google Play Billing after server verification succeeds
  if (data.consumable) {
    await NativePurchases.consumePurchase({ purchaseToken });
  } else {
    await NativePurchases.acknowledgePurchase({ purchaseToken }).catch(() => {});
  }

  const grantAmount = data.packageCode === 'UNL' || data.amount === null ? 'UNL' : Number(data.amount);
  const applied = await db.addCredits(grantAmount, data.orderId || purchaseToken);

  if (data.billingPassToken) {
    await db.setSetting('billingPassToken', data.billingPassToken);
  }

  return {
    applied,
    amount: grantAmount,
    productId,
    orderId: data.orderId,
  };
}

/**
 * Purchase a credit pack or Unlimited Pass via Google Play Billing.
 */
export async function purchasePlayProduct(productId, apiUrl) {
  if (!isAndroidNative()) {
    throw new Error('Google Play Billing is only available in the Android app.');
  }

  const transaction = await NativePurchases.purchaseProduct({
    productIdentifier: productId,
    productType: PURCHASE_TYPE.INAPP,
    isConsumable: false,
    autoAcknowledgePurchases: false,
  });

  return verifyAndApplyTransaction(transaction, apiUrl);
}

/**
 * Restore any owned non-consumable (Unlimited Pass) or unconsumed purchases.
 */
export async function restorePlayPurchases(apiUrl) {
  if (!isAndroidNative()) {
    return { restoredCount: 0 };
  }

  const { purchases } = await NativePurchases.getPurchases({
    productType: PURCHASE_TYPE.INAPP,
  });

  let restoredCount = 0;
  for (const tx of purchases || []) {
    try {
      const res = await verifyAndApplyTransaction(tx, apiUrl);
      if (res.applied) restoredCount += 1;
    } catch (err) {
      // Ignore already-credited consumable replays (409)
      if (!String(err.message || '').includes('already been credited')) {
        console.warn('[PlayBilling] Restore item warning:', err.message);
      }
    }
  }
  return { restoredCount };
}

/**
 * Obtain a cached or freshly attested Play Integrity session header for Android requests.
 */
export async function getRequestSecurityHeaders(apiUrl) {
  const headers = {
    'x-client-platform': isAndroidNative() ? 'android' : 'web',
  };

  try {
    const billingPassToken = await db.getSetting('billingPassToken');
    if (billingPassToken) {
      headers['x-billing-pass'] = billingPassToken;
    }
  } catch {
    // Ignore IndexedDB read failure
  }

  if (!isAndroidNative()) {
    return headers;
  }

  try {
    const cachedRaw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (cached?.token && cached?.exp && Date.now() < cached.exp - 60_000) {
        headers['x-app-session'] = cached.token;
        return headers;
      }
    }
  } catch {
    // Ignore corrupt cache
  }

  if (!inFlightIntegrityPromise) {
    inFlightIntegrityPromise = (async () => {
      try {
        const base = (apiUrl || '').replace(/\/$/, '');
        const nonceRes = await fetch(`${base}/api/integrity/nonce`);
        if (!nonceRes.ok) return null;
        const { nonce, challengeToken } = await nonceRes.json();
        if (!nonce || !challengeToken) return null;

        const cloudProjectNumber = Number(import.meta.env.VITE_GOOGLE_CLOUD_PROJECT_NUMBER || 0);
        const { token: integrityToken } = await PlayIntegrity.requestIntegrityToken({
          nonce,
          googleCloudProjectNumber: Number.isFinite(cloudProjectNumber) ? cloudProjectNumber : 0,
        });

        const verifyRes = await fetch(`${base}/api/integrity/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ integrityToken, nonce, challengeToken }),
        });

        if (!verifyRes.ok) return null;
        const verifyData = await verifyRes.json();
        if (verifyData?.valid && verifyData?.sessionToken) {
          const exp = Date.now() + (verifyData.expiresInMs || 60 * 60 * 1000);
          sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({ token: verifyData.sessionToken, exp }));
          return verifyData.sessionToken;
        }
        return null;
      } catch (err) {
        console.warn('[PlayIntegrity] Attestation skipped/unavailable:', err?.message || err);
        return null;
      } finally {
        inFlightIntegrityPromise = null;
      }
    })();
  }

  const sessionToken = await inFlightIntegrityPromise;
  if (sessionToken) {
    headers['x-app-session'] = sessionToken;
  }

  return headers;
}
