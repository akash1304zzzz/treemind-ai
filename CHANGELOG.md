# Changelog

All notable changes, architectural pivots, features, and fixes for **TreeMind AI** are documented in this file.

> **Maintainer Note:** Every release or feature update should append a new entry under `[Unreleased]` or a dated version section (`## [X.Y.Z] - YYYY-MM-DD`) before pushing to `main` so this document stays the single source of truth for version history.

---

## [2.1.3] - 2026-12-20 — Facebook Video & Description Extraction Fix (Build 4)

### Extraction Engine (`backend/ingest.js`, `scripts/ingest.py`)
- **Fixed Facebook `/share/v/`, `/reel/`, and `/watch/` Extraction**: Replaced `apify/facebook-reels-scraper` (which returned `error: "no_items"` on `/share/v/` links) with `apify/facebook-posts-scraper` (`captionText: true`).
- **Full Description & Video Content Summary**: Added `parseFacebookPostItem()` and `scrapeFacebookUrl()` to reject Apify error dataset items and extract full `message.text` descriptions, `short_form_video_context.video.seo_llm_content` video summaries/titles, native transcripts, thumbnails, and creator names.
- **AI Transcript Fallback**: Added conditional fallback to `sian.agency/facebook-ai-transcript-extractor` when a Facebook video has neither `seo_llm_content` nor native captions.
- **Tests (`backend/tests/ingest.test.js`)**: Added unit tests covering Facebook URL detection, `parseFacebookPostItem()`, error item filtering, primary scraping, and conditional transcript fallback.

---

## [2.1.2] - 2026-12-18 — Onboarding Experience & Localized Play Billing (Build 3)

- **Launch Screen & 4-Step Onboarding (`frontend/src/OnboardingFlow.jsx`, `frontend/src/App.jsx`)**: Added branded launch screen, interactive 4-step onboarding guide, and Help/Guide access from Profile.
- **Localized Pricing (`frontend/src/services/playBilling.js`)**: Added timezone/locale-based local currency formatting for credit pack pricing and purchase request fallback link.

---

## [2.1.0] - 2026-12-02 — Public Release & Google Play Store Readiness

### Google Play Billing & Compliance
- **In-App Purchases (`frontend/src/services/playBilling.js`, `backend/playServices.js`)**: Integrated `@capgo/native-purchases` (`^8.11.2`) for one-time credit packs (`20`, `50`, `100`, `250`) and non-consumable `Unlimited Pass` (`treemind_unlimited`), with server-side purchase verification and replay protection via Google Play Developer API (`/api/billing/verify-android`) and **Restore Purchases** support.
- **Play Policy Compliance**: Removed external web purchase CTA (`treemind.ai`) from the Android app, removed unused PII fields (`Email Address`), and added hosted [`privacy.html`](frontend/public/privacy.html) and [`terms.html`](frontend/public/terms.html) linked directly from Profile and Settings.

### Security, Rate Limiting & Play Integrity
- **Fail-Closed Production Secrets & CORS (`backend/security.js`, `backend/admin.js`, `backend/index.js`)**: Enforced non-default `ADMIN_PASSWORD`, `TOKEN_SECRET`, and `APP_SESSION_SECRET` in production with `crypto.timingSafeEqual` comparisons and restricted CORS origins.
- **Play Integrity & Quota Protection**: Integrated `@capacitor-community/play-integrity` (`^8.0.0`) with `/api/integrity/nonce` and `/api/integrity/verify`, sliding-window rate limiting, and daily server-funded quota enforcement (with Upstash Redis support and BYOK bypass).
- **SSRF Guard (`backend/ingest.js`)**: Validated external URLs and resolved DNS IPs to block localhost, private, and cloud-metadata addresses before scraping or downloading thumbnails.

### Consumer UX & Android API 36 Release Build
- **Consumer-Ready UI (`frontend/src/App.jsx`)**: Hid Admin UI from the Android app (web-only via `#admin` / `?admin=1`), tucked Server URL / BYOK keys inside an Advanced accordion, added offline banner, first-run welcome card, and per-item queue failure + Retry support.
- **Android 16 (API 36) & Signed `.aab` CI (`frontend/android/`, `.github/workflows/build-android.yml`)**: Upgraded `compileSdkVersion`/`targetSdkVersion` to `36`, AGP to `8.9.1`, Gradle to `8.11.1`, enabled R8 minification + ProGuard rules, enforced `usesCleartextTraffic="false"`, `allowBackup="false"`, `androidScheme: "https"`, and added signed `.aab` bundle builds.

---

## [2.0.0] - 2026-11-29 — Local-First Storage & Package Token Architecture

### Architecture & Storage Pivot
- **100% On-Device Storage (`frontend/src/services/storage.js`)**: Migrated all user data (notes, markdown summaries, tags, categories, queue items, per-note chat histories, settings, and credit balances) to local **IndexedDB** (`treemind_local_db`).
- **Offline Thumbnail Caching**: Extracted thumbnails are downloaded as `Blob`s and cached directly in IndexedDB for full offline viewing.
- **Data Ownership & Backup**: Added one-click **Export All Data (JSON)** and **Import Backup** in **My Account & Credits**.
- **Supabase Removed**: Deleted `backend/supabaseClient.js`, `backend/admin_schema.sql`, `backend/migrate.js`, and removed `@supabase/supabase-js` from `backend/package.json`. No user notes, URLs, or personal data are stored in a central database.
- **Zero-Login Boot + Optional Local PIN**: Removed remote server login blocking (`/api/login`); the app boots directly into the local workspace, with an optional device-only PIN lock configurable in Settings.

### Stateless Backend (`backend/`)
- **`POST /api/extract`**: Stateless extraction endpoint (`backend/ingest.js` `extractUrl`) that scrapes metadata (YouTube, Instagram, Facebook, webpages), generates structured notes via Gemini / NVIDIA NIM, streams progress logs, and returns the completed note + base64 thumbnail directly to the device without DB writes.
- **`POST /api/chat`**: Stateless follow-up Q&A endpoint scoped to the provided note summary and local chat history.
- **`POST /api/token/verify` & `POST /api/token/generate`**: Stateless cryptographic voucher verification and admin generation endpoints.

### Credit Packages & Admin Pivot
- **Credit & Package Token System (`frontend/src/services/tokenService.js`)**:
  - New installs start with **20 free summaries** tracked locally on the device.
  - Users can purchase summary packages (`20`, `50`, `100`, `250`, or `UNL` Unlimited) and redeem HMAC-SHA256 signed voucher codes (`TM-<amount>-<payload>-<signature>`) directly in **My Account & Credits**.
  - Duplicate token redemption is blocked locally per token ID.
- **Admin Voucher Generator (`frontend/src/AdminView.jsx`, `backend/admin.js`)**:
  - Replaced database user/notes/audit management with a **Token Voucher Generator** (single or batch generation up to 50, copy-all, CSV export) and a **Diagnostics** panel (server health, API key status, live extraction test).

### Release & CI Updates
- Bumped frontend and Android CI release version from `0.1.0` to `2.0.0`.
- Updated GitHub Release notes template in `.github/workflows/build-android.yml` for the local-first workflow.

---

## [0.1.0-75+] - 2026-11-01 — Offline Fallback & User Note Support
- `af28645` — Added resilient offline fallback for paused Supabase and local dev proxy.
- `c3c574b` — Persisted `userNote` to queue and injected user context into the LLM prompt.

---

## [0.1.0-64 .. 0.1.0-75] - 2026-08-16 to 2026-08-23 — Android Share Intents, Calendar View & UI Polish
- `d04e81f` (`v0.1.0-75`) — Added "Why are you saving this?" User Note input to queue UI and LLM prompt.
- `88390f3` (`v0.1.0-74`) — Added **Calendar View** (`CalendarView.jsx`) for tracking daily saved reels.
- `1ac51d4` (`v0.1.0-73`) — Fixed explicit intent handover for Android warm starts.
- `901fcac` (`v0.1.0-72`) — Replaced Share Modal select dropdown with native custom accordion folder selector.
- `dbe179c` (`v0.1.0-71`) — Fixed Android app lifecycle intent listeners and dynamic version codes in `build-android.yml`.
- `fce9589` (`v0.1.0-70`) — Added automated "What's New" commit message section to GitHub Releases.
- `1e9da20` (`v0.1.0-69`) & `6f71514` (`v0.1.0-68`) — Integrated Capacitor `SendIntent` plugin and full Android Share Target modal.
- `cf3e1ff` (`v0.1.0-67`) — Fixed mobile Folders tab layout and added app version badge.
- `c2b2be9` (`v0.1.0-66`) — Configured default Vercel cloud backend URL for Android builds.
- `325f9d7` (`v0.1.0-65`) — Sorted notes newest-first, removed duplicate buttons, replaced terminal drawer with Processing Modal.
- `604f290` (`v0.1.0-64`) — Fixed note content loading, duplicate entries, and added custom toast/confirm dialogs (`ui.jsx`).

---

## [0.1.0-50 .. 0.1.0-63] - 2026-07-10 to 2026-07-17 — Admin Dashboard, Analytics & Limits
- `0bc0041` .. `1ad6612` (`v0.1.0-55`..`62`) — Built Admin Dashboard (`AdminView.jsx` & `admin.js`) for user management, global settings, content control, and audit logging.
- `16f4f6d` (`v0.1.0-52`) — Added Profile settings form and monthly 20-video usage limit enforcement.
- `3f2c5b9` (`v0.1.0-51`) — Added interactive Visual Tech Tree Mind Map view with zoom/pan controls.
- `bc20703` (`v0.1.0-50`) — Integrated Sentry error tracking and PostHog analytics.

---

## [0.1.0-31 .. 0.1.0-49 / v1.0.0-stable] - 2026-07-07 to 2026-07-09 — Serverless Vercel & Supabase Cloud Migration
- `49cc59e` (`v1.0.0-stable`, `v0.1.0-49`) — Added `repairJson` and `parseRobustJson` helpers for Llama 8b / LLM JSON output resilience.
- `b15ab6f` .. `5880875` (`v0.1.0-42`..`48`) — Implemented real-time streaming + keep-alive heartbeats, recursive batch processing, and fast YouTube fallback scraping to prevent 60s Vercel timeouts.
- `5c8012a` .. `d9fdb58` (`v0.1.0-37`..`40`) — Added Vercel serverless compatibility (`vercel.json` v2, EROFS filesystem workarounds).
- `1f301ac` (`v0.1.0-32`) — Replaced Python/`yt-dlp` pipeline with native JS ingestion (`backend/ingest.js`) and Supabase dual-write support.

---

## [0.1.0-1 .. 0.1.0-30] - 2026-07-02 to 2026-07-07 — MVP, Capacitor Android & Obsidian Vault
- `23175b8` (`v0.1.0-25`) — Added double-click inline category renaming.
- `61e2ddb` (`v0.1.0-24`) — Implemented minimalist Home dashboard with toggleable Ingest panel and Recent Processing list.
- `f314a31` (`v0.1.0-20`) — Added Delete Note flow and mobile bottom navigation bar.
- `9943ebd` (`v0.1.0-16`) — Added multi-user isolated Obsidian-compatible `vault/` folder structure.
- `a1db736` — Added Capacitor Android project and GitHub Actions APK release pipeline.
- `60a5dc7` / `a4e1b3d` — Added category moving, custom category creation, mass-rename, and tag editing.
- `4822f94` — Added NVIDIA NIM (`Llama-3.1-70b-instruct`) LLM support alongside Google Gemini.
- `a9160e9` / `5c6fb50` — Added Facebook Reels scraping via Apify.
- `c501852` (2026-07-02) — Initial TreeMind AI MVP release with responsive UI and local thumbnail caching.
