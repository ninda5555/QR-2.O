# CLAUDE.md — EmberPOS Permanent Architecture & Engineering Rules

Welcome to **EmberPOS**, a commercial restaurant POS, Kitchen Display System (KDS), QR table ordering, reservation, and GST billing platform engineered around **zero recurring SaaS software license cost** (MIT / Apache-2.0 / PostgreSQL-compatible stack only; restaurant owners pay only direct Razorpay/Stripe gateway MDR fees).

> For live infrastructure IDs, current test metrics, complete API/table inventories, known bugs, and backlog items, see [`HANDOVER.md`](HANDOVER.md).

---

## 1. Architecture Summary

- **Browser Client (`React 19 + TypeScript + Vite 8 + Tailwind CSS v4`):** Source lives in `client/`, builds into gitignored `dist/` (`publicDir: false` in `vite.config.ts`). Uses `@react-bits` motion components styled in `client/styles/reactbits.css`.
- **Edge/CDN & First-Party Proxy (`Netlify`):** `netlify.toml` serves static `dist/` with strict security headers and routes `/api/*` via `netlify/functions/api.mts` to Supabase Edge Function `emberpos-api`.
- **Cloud API & Postgres (`Supabase`):** `supabase/functions/emberpos-api/` (`index.ts`, `billing.ts`, `security.ts`) executes atomic SQL transactions (`postgres` client with `SELECT ... FOR UPDATE`) against Supabase PostgreSQL 17 (`supabase/migrations/*.sql`).
- **Offline Local Fallback (`Node >=22.5`):** `server.mjs` + `src/*.mjs` + `database/schema.sql` run the same API contract locally with `node:sqlite` (`data/` gitignored) and execute the local E2E security suite (`tests/e2e.test.mjs`).

---

## 2. Mandatory Security & Architecture Rules (Do Not Break)

1. **Zero `'unsafe-inline'` in CSP (`script-src` and `style-src`):**
   - Never add inline `<style>` tags, inline `<script>` tags, or inline HTML `on*=` attributes.
   - All custom `@react-bits` component styles must live in `client/styles/reactbits.css` or `client/styles/index.css`.
   - `client/components/reactbits/GlassSurface.tsx` uses Shadow DOM / `adoptedStyleSheets` / inline `style={}` props and is **intentionally unused**; use the `.atelier-glass` CSS class instead.
2. **Cookies & Ownership Verification Only:**
   - Staff sessions use `HttpOnly; SameSite=Lax` cookies (`rms_token` 15 min JWT/HMAC access + `rms_refresh` 7-day rotating DB-backed refresh token) and guest tracking uses `rms_guest_token`.
   - Never persist auth/guest tokens in `localStorage` or URL query parameters.
   - Every guest order lookup, booking lookup, or payment request must enforce `verifyGuestOwnership` (`403 Access denied.` on mismatch).
3. **First-Party Proxy CSRF & Cookie Hygiene:**
   - `netlify/functions/api.mts` validates `Origin`/`Referer` against Netlify's incoming host **before** proxying upstream (Supabase gateway rewrites `x-forwarded-host`) and strips non-EmberPOS upstream `Set-Cookie` headers.
   - `supabase/functions/emberpos-api/security.ts` (`isAllowedCsrfHost`) must stay in sync with deployed hostnames or `restaurants.public_base_url`.
4. **Zero-Trust Billing & Concurrency:**
   - Never trust frontend prices, discounts, tax rates, or totals. Always recompute order totals server-side inside transactions (`computeOrderBreakdown` / `calculateOrderTotalsPostgres`).
   - Slot bookings, order creation, Running Table Tab appends (`POST /api/staff/orders/:id/items`), and payment confirmations must execute inside SQL transactions with `SELECT ... FOR UPDATE` and mandatory `Idempotency-Key` deduplication.
   - Official Razorpay/Stripe signature verification runs server-side (`verifyRazorpayPaymentEdge`, `verifyStripePaymentEdge`) with automatic gateway refund compensation (`attemptGatewayRefundEdge`) if post-payment confirmation fails.
5. **Credential DoS Guard & Secret Hygiene:**
   - Validate PIN/password byte length `<= 72` UTF-8 bytes before `bcrypt` (`cost 12`).
   - Runtime signing/encryption keys read from `RMS_SESSION_SECRET` / `RMS_DATA_ENCRYPTION_KEY` env vars or `internal_secrets.keystore` — **never** commit keys, `.env*` (except `.env.example`), PIN literals, DB dumps, or SQLite files to Git.
   - Keep `DEFAULT_SETUP_PIN_CHECK` strictly env-driven (`index.ts:isDefaultAdminPinActive`) rather than hardcoding demo PINs in source or tests.
6. **Legacy `public/` Exclusion:**
   - Legacy vanilla files in `public/` (`app.js`, `index.html`, `reactbits.js`, `styles.css`) are superseded by `client/`. Keep `publicDir: false` in `vite.config.ts` until `public/` is removed.

---

## 3. Standard Verification & Run Commands

### Linux / macOS
```bash
npx tsc --noEmit
npm run build
npm test
npm start
```

### Windows PowerShell (when execution policy blocks `.ps1` wrappers)
```powershell
npx.cmd tsc --noEmit
npm.cmd run build
npm.cmd test
npm.cmd start
```

- **Node requirement:** `>=22.5` (`.nvmrc` pinned to `v26.13.0`; required for built-in `node:sqlite`).
- **Role hierarchy & setup:** Four roles exist (`admin`, `cashier`, `kitchen`, `waiter`). `hasRole(user, allowed)` grants `admin` universal access. Provision local starter accounts via `.env` `SEED_*_PIN` variables (`npm run setup`), or reset cloud credentials via Studio -> Setup & Backups -> Handover Reset.
