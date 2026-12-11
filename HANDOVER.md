# HANDOVER.md — EmberPOS v2 Technical Handover State

This document describes the exact current state of **EmberPOS** in `QR-2.O` for seamless engineering continuation in a Linux cloud environment.

---

## 1. Architecture Overview

### Production Cloud Request Flow
```text
Diner / Staff Browser (HTTPS)
   │
   ├─── Static UI & Assets (/, /*) ──► Netlify CDN (dist/, SPA rewrite -> /index.html)
   │                                       └─ Applies HSTS, X-Frame-Options: DENY,
   │                                          Referrer-Policy, Permissions-Policy, strict CSP
   │
   └─── API Requests (/api/*) ───────► netlify/functions/api.mts (Node 24 Netlify Function)
                                           ├─ Enforces first-party Origin/Referer CSRF check
                                           ├─ Injects x-forwarded-host, x-forwarded-proto, IP
                                           ├─ Proxies to Supabase Edge Function emberpos-api
                                           └─ Filters Set-Cookie to rms_token / rms_refresh / rms_guest_token
                                                  │
                                                  ▼
                                       supabase/functions/emberpos-api/ (Deno Edge Runtime)
                                           ├─ index.ts (Router, TXs, Auth, Guest Ownership)
                                           ├─ billing.ts (Tax/Discount engine, Razorpay/Stripe, Refunds)
                                           └─ security.ts (HMAC/AES-GCM, bcrypt, RateLimit, CSRF, SSRF)
                                                  │
                                                  ▼
                                       Supabase PostgreSQL 17 (ap-south-1)
                                           ├─ 25 public.* tables (RLS enabled, anon/auth revoked)
                                           └─ internal_secrets.keystore (runtime HMAC/AES key fallback)
```

### Offline / Local PC Fallback Architecture
- When running offline without Netlify/Supabase (`npm start` or `npm test`), `server.mjs` serves the built `dist/` bundle (or falls back to `public/` only if `dist/index.html` is absent) and runs the REST API against local `node:sqlite` (`database/schema.sql` + dynamic tables in `src/db.mjs` / `src/workflows.mjs`).
- Local modules in `src/*.mjs` (`auth.mjs`, `billing.mjs`, `crypto.mjs`, `db.mjs`, `env.mjs`, `payments.mjs`, `rateLimit.mjs`, `validate.mjs`, `workflows.mjs`) mirror the cloud Edge contract for local tests (`tests/e2e.test.mjs`) and offline CLI tooling (`scripts/*.mjs`).

---

## 2. Directory Map

| Path | Role & Status |
| :--- | :--- |
| `client/` | Active React 19 + TypeScript frontend (`App.tsx`, `main.tsx`, `views/`, `components/`, `lib/`, `styles/`). |
| `client/components/reactbits/` | 20 `@react-bits` TypeScript/Tailwind components (note `GlassSurface.tsx` is unused; see §7). |
| `netlify/functions/api.mts` | Active Netlify Function proxying `/api/*` to Supabase `emberpos-api` with CSRF + cookie filtering. |
| `netlify.toml` | Active Netlify build config (`dist/`, `netlify/functions`), SPA redirect, and security headers/CSP. |
| `supabase/functions/emberpos-api/` | Active production cloud API (`index.ts`, `billing.ts`, `security.ts`) matching deployed `v4`. |
| `supabase/migrations/` | Canonical ordered Postgres DDL migrations exported from live project `yqlwyucduziscffoqnwd`. |
| `supabase/seed.sql` | Sanitized demo seed SQL (placeholder emails/phones, random `pgcrypto` bcrypt hashes — no PIN literals). |
| `supabase/config.toml` | Supabase CLI local/linked configuration (`verify_jwt = false`, PG 17, seed enabled). |
| `server.mjs` | Local offline HTTP server + API fallback using `node:sqlite` (`Node >=22.5`). |
| `src/` | Modular JS backend helpers used exclusively by `server.mjs`, `scripts/`, and `tests/e2e.test.mjs`. |
| `database/schema.sql` | Canonical SQLite DDL loaded by `src/db.mjs` (differs slightly from Postgres migrations; see §5). |
| `scripts/` | Local SQLite utilities: `setup-restaurant.mjs`, `backup.mjs`, `restore.mjs`. |
| `tests/e2e.test.mjs` | Automated Node security/concurrency/billing test suite running against local `server.mjs`. |
| `public/` | **LEGACY / DEAD:** Old v1 vanilla HTML/CSS/JS UI (`app.js`, `index.html`, `reactbits.js`, `styles.css`). Excluded from Vite builds (`publicDir: false` in `vite.config.ts`); safe to delete once local fallback no longer references it. |
| `index.html`, `vite.config.ts`, `tsconfig.json`, `components.json` | Root Vite 8 + Tailwind v4 + TypeScript + shadcn/@react-bits configuration. |
| `.env.example`, `.nvmrc`, `package.json`, `package-lock.json`, `docker-compose.yml` | Project runtime config, dependency lockfile, and optional local container scaffolding (Node/Activepieces/Postgres). |

---

## 3. Live Infrastructure Inventory

### Netlify (`emberpos-atelier`)
- **Site Name / ID:** `emberpos-atelier` / `b319adee-90c8-45c8-8d53-b57854d1776e`
- **Team ID:** `6b1448f2b4888c3f70c22820`
- **Live URL:** `https://emberpos-atelier.netlify.app` (`requiresSSOTeamLogin: false`, `requiresPassword: false`)
- **Active Production Deploy ID:** `6b19bc85f52bf316f5e967d5` (`build_id: 6b19bc85f52bf316f5e967d3`, `published_at: 2026-12-09T20:40:19.848Z`)
- **How Deployed:** Manual API upload (`deploy_source: "api"`) from local workspace `c:\Users\D\Downloads\rms-super-billing`; **GitHub continuous deployment is NOT linked yet** (`branch: null`, `commit_ref: null`).
- **Build Settings (`netlify.toml`):** `command = "npm run build"`, `publish = "dist"`, `functions = "netlify/functions"`, `node_bundler = "esbuild"`. Deployed `api` function runs on `nodejs24.x` (`us-east-2`), mapped to `/api/*`.
- **Netlify Env Vars Configured:** None (`[]`). `api.mts` falls back to `DEFAULT_UPSTREAM` when `EMBERPOS_API_URL` is unset. Optional build-time variables (`VITE_DEV_OWNER_EMAIL`, `VITE_DEV_CASHIER_EMAIL`, `VITE_DEV_KITCHEN_EMAIL`, `VITE_DEV_WAITER_EMAIL`) are unset.

### Supabase (`emberpos-prod`)
- **Project Ref / Region:** `yqlwyucduziscffoqnwd` / `ap-south-1` (`PostgreSQL 17.12.0.002`, status `ACTIVE_HEALTHY`)
- **Edge Function Name / ID:** `emberpos-api` / `288b0b7b-89f0-4db2-a1a3-eaa26d7c245b`
- **Deployed Version:** **`v4`** (`status: ACTIVE`, `verify_jwt: false`) — byte-for-byte synced with `supabase/functions/emberpos-api/{index.ts,billing.ts,security.ts}` after moving the hardcoded default setup PIN check out of `index.ts` into `DEFAULT_SETUP_PIN_CHECK`.
- **Live Health Check (`GET https://emberpos-atelier.netlify.app/api/health`):** Returns HTTP `200`, `engine: "emberpos-cloud-postgres"`, `postgresSchemaReady: true`, `demoMode: false`, restaurant `"Laurel & Ember"`.
- **Edge Env Vars Read by `emberpos-api` (Names Only):**
  - Auto-injected by Supabase runtime: `SUPABASE_DB_URL`
  - Optional secrets / config env vars: `RMS_SESSION_SECRET`, `RMS_DATA_ENCRYPTION_KEY`, `PUBLIC_BASE_URL`, `DEFAULT_SETUP_PIN_CHECK`, `DISABLE_DEMO_FILL`, `PAYMENT_GATEWAY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
  - When `RMS_SESSION_SECRET` / `RMS_DATA_ENCRYPTION_KEY` are unset or placeholders, `loadSecrets(sql)` loads the active keypair from `internal_secrets.keystore`. Because `DEFAULT_SETUP_PIN_CHECK` is currently unset, `isDefaultAdminPinActive()` safely returns `false` (`demoMode: false`).

---

## 4. Security Model

| Control | Implementation Location | Behaviour |
| :--- | :--- | :--- |
| **Strict HTTP CSP & Headers** | `netlify.toml` (`[[headers]]`), `server.mjs:securityHeaders`, `netlify/functions/api.mts`, `emberpos-api/index.ts:securityHeaders` | Sets `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. Static HTML & local responses enforce `Content-Security-Policy` with **zero `'unsafe-inline'`** in `script-src` and `style-src` (external allowlist: Razorpay Checkout/API, Stripe JS/API, Google Fonts). |
| **Auth Cookies & Token Rotation** | `emberpos-api/security.ts` (`createSessionToken`, `verifySessionToken`, `createRefreshTokenRecord`, `rotateRefreshToken`), `emberpos-api/index.ts:cookieFlags` | Issues 15-min HMAC-SHA256 `rms_token` and 7-day DB-stored `rms_refresh` (`HttpOnly; SameSite=Lax; Secure` over HTTPS). Refresh rotation detects token reuse on already-revoked records and immediately revokes all active tokens for that staff member. |
| **Guest Cookies & IDOR Ownership** | `emberpos-api/index.ts` (`cookieFlags`, `verifyGuestOwnership`, `createOrderTransaction`, `createBookingTransaction`) | Issues per-resource random guest token stored as `sha256` hash (`access_token_hash`) on `orders` / `table_bookings` and sets `HttpOnly` `rms_guest_token` cookie (also supports `x-order-token` header). `verifyGuestOwnership` validates timing-safely unless requester is authenticated staff; mismatches return `403`. |
| **CSRF Origin Check & Proxy Cookie Filtering** | `netlify/functions/api.mts`, `emberpos-api/security.ts` (`verifyCsrfOrigin`, `isAllowedCsrfHost`) | Supabase's gateway overwrites `x-forwarded-host` to `*.supabase.co`, which would break standard same-host Origin validation upstream. Therefore `api.mts` checks `Origin`/`Referer` against Netlify's true host *before* proxying (`403` on mismatch), and `isAllowedCsrfHost` upstream allowlists `emberpos-atelier.netlify.app`, preview subdomains, and `restaurants.public_base_url`. `api.mts` also strips all upstream `Set-Cookie` headers except `rms_token`, `rms_refresh`, and `rms_guest_token`. |
| **PIN Hashing & DoS Bound** | `emberpos-api/security.ts` (`hashPin`, `verifyPin`), `emberpos-api/index.ts` (`/api/auth/login`, `change-pin`, `handover-reset`, `members`), `src/auth.mjs` | Enforces UTF-8 byte length `<= 72` (`400`) before `bcryptjs` (`cost 12`) to block long-password CPU DoS. Account locks for 15 minutes after 8 consecutive failed login attempts. |
| **Atomic Concurrency & Zero-Trust Billing** | `emberpos-api/billing.ts` (`computeOrderBreakdown`, `calculateOrderTotalsPostgres`, `nextSequencePostgres`), `emberpos-api/index.ts` | All prices, GST (`cgst` + `sgst`), service charges, coupon discounts, and round-offs are calculated server-side from DB rows. Booking slots, order creation, round-2 item appends, invoice numbering, and payments run inside `sql.begin` with `SELECT ... FOR UPDATE` and DB unique constraints (`idempotency_key`). |
| **Distributed Rate Limiting** | `emberpos-api/security.ts:checkDistributedRateLimit` (`public.rate_limit_buckets`) / `src/rateLimit.mjs` (local) | Postgres-persisted sliding-window buckets protect login (`15/15m`), refresh (`20/15m`), public writes (`30/m`), payments (`25/m`), and public reads (`120/m`) across serverless cold starts. |
| **Gateway Webhooks & Auto-Refund** | `emberpos-api/billing.ts` (`verifyRazorpayPaymentEdge`, `verifyStripePaymentEdge`, `attemptGatewayRefundEdge`), `emberpos-api/index.ts` (`/api/webhooks/*`) | Verifies Razorpay HMAC-SHA256 signatures & Stripe `t=...,v1=...` timestamps/HMAC using raw request bodies. If verified payment capture fails post-payment booking/order confirmation, `recordVerifiedPayment` triggers `attemptGatewayRefundEdge` and records `needs_manual_review` / `refunded`. |
| **PII Encryption & SSRF / CSV Hardening** | `emberpos-api/security.ts` (`encryptPii`, `decryptPii`, `blindIndex`, `validateWebhookUrl`), `emberpos-api/index.ts` (`/gst-csv`) | Phone numbers, emails, and saved gateway API/webhook secrets are encrypted at rest with AES-256-GCM (`enc:v1:...`), paired with HMAC-SHA256 `phone_hash` blind indexes. `validateWebhookUrl` blocks private/loopback/link-local/`.local` targets (SSRF). `/gst-csv` prefixes cells starting with `= + - @` with `'` against CSV formula injection. |

---

## 5. Data Model

All **25 `public.*` tables** in Supabase Postgres (`supabase/migrations/20261209194940_emberpos_v2_initial_schema.sql` + `20261209195051_emberpos_v2_fk_indexes.sql`) have **Row Level Security enabled** (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with **zero permissive policies** (default-deny) and privileges **revoked from `anon` and `authenticated`**, meaning access happens exclusively via `emberpos-api`'s privileged Postgres connection:

1. `public.restaurants`: Store profile, tax/service defaults, currency, GSTIN/FSSAI, `public_base_url`, active gateway, and AES-GCM encrypted gateway secrets. *(RLS enabled, no anon/auth access)*
2. `public.user_roles`: Normalized RBAC role catalog (`admin`, `cashier`, `kitchen`, `waiter`) and JSON permissions metadata. *(RLS enabled)*
3. `public.staff`: Staff directory with `bcrypt` `pin_hash`, login lockout counters (`failed_attempts`, `locked_until`), and `is_active` flag. *(RLS enabled)*
4. `public.refresh_tokens`: Rotating 7-day refresh token hashes (`token_hash`) and `revoked_at` timestamps for reuse detection. *(RLS enabled)*
5. `public.tables`: Floor dining tables (`table_code` unique per restaurant, zone, seats, occupancy status). *(RLS enabled)*
6. `public.booking_slots`: Date-bound table reservation slots with `max_slots` capacity and atomic `booked_count`. *(RLS enabled)*
7. `public.customers`: Diner CRM records with masked display phone, AES-GCM encrypted `phone_enc`/`email_enc`, `phone_hash` blind index, visit/spend counters. *(RLS enabled)*
8. `public.table_bookings`: Slot reservations with `booking_code`, unique `idempotency_key`, `access_token_hash`, payment state, and arrival status. *(RLS enabled)*
9. `public.menu_categories`: Menu section ordering (`display_order`, `is_active`). *(RLS enabled)*
10. `public.menu_items`: Dishes with unit price, tax rate, dietary tag (`is_veg`), prep time, `is_available` (Kitchen 86 toggle), and `is_featured`. *(RLS enabled)*
11. `public.discount_coupons`: Promo codes (`percent` or `flat`), min-order threshold, max discount cap, active toggle. *(RLS enabled)*
12. `public.billing_shifts`: Cashier cash-drawer shifts tracking opening float, expected cash, actual cash, variance, and Z-report summary JSON. *(RLS enabled)*
13. `public.cash_movements`: Auditable drawer `cash_in`, `cash_out`, and `expense` entries linked to `billing_shifts`. *(RLS enabled)*
14. `public.orders`: Primary order ledger storing server-computed subtotals/discounts/taxes/round-off/total, status lifecycle, table FK, unique `idempotency_key`, and guest `access_token_hash`. *(RLS enabled)*
15. `public.order_items`: Immutable snapshot of ordered line items, tax rates, kitchen status, and `kot_round` number for Running Tabs. *(RLS enabled)*
16. `public.kot_tickets`: Kitchen Order Tickets grouped by order and round (`kot_number`, `status`, `round_number`). *(RLS enabled)*
17. `public.invoices`: Tax invoices (`invoice_number`, active/`void` status, `split_count`, decrypted copy snapshot fields at billing). *(RLS enabled)*
18. `public.payments`: Payment attempts and captured settlements (`razorpay`, `stripe`, `cash`, `upi_counter`, `card_counter`) with encrypted gateway payment IDs, webhook payload JSON, and `idempotency_key`. *(RLS enabled)*
19. `public.whatsapp_consents`: Customer WhatsApp opt-in audit table (`consent_status`, `source`). *(RLS enabled)*
20. `public.marketing_campaigns`: Promo campaign records schema (dormant in cloud Edge; see §11). *(RLS enabled)*
21. `public.whatsapp_message_logs`: Audit log table for outbound WhatsApp dispatch records. *(RLS enabled)*
22. `public.automation_runs`: Operational ledger of kitchen/order/payment/marketing/backup events shown in Studio -> Pulse. *(RLS enabled)*
23. `public.counters`: Atomic transactional sequence table (`order`, `invoice`, `kot`) incremented under row lock. *(RLS enabled)*
24. `public.rate_limit_buckets`: Serverless-persistent API rate-limit hit counters keyed by `bucket_key` and `reset_at`. *(RLS enabled)*
25. `public.db_snapshots`: Checksum and row-count audit log recorded before client handover resets and during manual snapshot runs. *(RLS enabled)*
26. `internal_secrets.keystore`: Non-public table holding `pgcrypto`-generated `session_secret` and `data_encryption_key` (`REVOKE ALL` from `PUBLIC, anon, authenticated`; **currently has `rls_disabled`** per Supabase Security Advisor — see §11).

**Schema Parity Note (`database/schema.sql` vs Postgres):** Local SQLite includes `table_sessions` and `sheets_sync_log`, creates `counters`, `refresh_tokens`, and `automation_runs` dynamically in `src/db.mjs`/`src/workflows.mjs`, and omits Postgres-only `rate_limit_buckets` and `db_snapshots`.

---

## 6. API Reference (`supabase/functions/emberpos-api/index.ts`)

Role note: `hasRole(user, allowed)` always permits `'admin'` on every `/api/staff/*` endpoint.

### System & Auth Routes
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Returns DB readiness, sanitized restaurant settings, `demoMode` flag, and resolved `publicUrl`. |
| `POST` | `/api/auth/login` | Public (RL 15/15m) | Email + `<=72`-byte PIN login; verifies `bcrypt`, checks 8-fail lockout, sets `rms_token` & `rms_refresh` cookies. |
| `POST` | `/api/auth/refresh` | Public + Refresh Cookie/Body | Rotates single-use refresh token, revokes token family on replay, reissues cookies + JSON tokens. |
| `POST` | `/api/auth/logout` | Public / Optional Cookie | Revokes active `rms_refresh` token in DB and expires `rms_token` & `rms_refresh` cookies. |
| `GET` | `/api/auth/me` | Public | Returns `{ user, demoMode }` (`user: null` if unauthenticated). |
| `POST` | `/api/auth/change-pin` | Any Staff (`admin`, `cashier`, `kitchen`, `waiter`) | Verifies current PIN, enforces `<=72` bytes & `>=4` chars, updates `pin_hash`, revokes existing refresh tokens. |

### Public Diner & Reservation Routes
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/public/menu` | Public (RL 120/m) | Active menu categories/items, active coupons, dining tables, upcoming open booking slots. |
| `GET` | `/api/public/qr/:tableCode` | Public (RL 120/m) | Resolves live QR URL (`?view=customer&table=...`) and returns table SVG QR markup. |
| `POST` | `/api/public/orders` | Public (RL 30/m) | Creates atomic customer order (`idempotencyKey` required), computes taxes/totals server-side, sets `rms_guest_token` cookie, returns `guestAccessToken`. |
| `GET` | `/api/public/orders/:idOrCode` | Guest Ownership (`rms_guest_token`/`x-order-token`) or Staff | Returns order details + status timeline (`403` on ownership mismatch). |
| `POST` | `/api/public/bookings` | Public (RL 30/m) | Atomically locks `booking_slots` row (`SELECT ... FOR UPDATE`), rejects `409 Slot full.` when capacity exhausted, sets `rms_guest_token`. |
| `GET` | `/api/public/bookings/:idOrCode` | Guest Ownership or Staff | Returns booking confirmation (`403` on ownership mismatch). |

### Payment & Webhook Routes
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/payments/create-order` *(alias `/api/payments/razorpay/create-order`)* | Guest Ownership or Staff | Creates Razorpay order / Stripe Checkout/Intent using server-verified balance due (`idempotencyKey` required). |
| `POST` | `/api/payments/razorpay/simulate-sign` | Public **(Sandbox Only)** | Generates test signature only when selected gateway has no live secret configured (`403` if live keys configured). |
| `POST` | `/api/payments/verify` *(alias `/api/payments/razorpay/verify`)* | Guest Ownership or Staff | Verifies gateway signature/status, records payment atomically inside transaction, triggers auto-refund compensation on confirmation errors. |
| `POST` | `/api/webhooks/razorpay` | `x-razorpay-signature` HMAC | Handles `payment.captured` & `payment.failed` Razorpay webhook events (CSRF origin bypassed, cryptographic HMAC required). |
| `POST` | `/api/webhooks/stripe` | `stripe-signature` HMAC (`t=,v1=`) | Verifies replay timestamp window (`<=300s`) and Stripe signature for Checkout / PaymentIntent captured/failed events. |

### Protected Staff Routes (`/api/staff/*` — `401` if unauthenticated)
| Method | Path | Allowed Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/staff/overview` | All Staff (`kitchen`/`waiter` see masked customer phones; `staffMembers` only returned to `admin`) | Operational snapshot: shifts, tables, bookings, categories, items, coupons, active/recent orders, customers, KOTS, automations, audit stats. |
| `POST` | `/api/staff/orders` | `admin`, `cashier`, `waiter` | Creates POS dine-in/takeaway/delivery order (`autoConfirm: true`). |
| `POST` | `/api/staff/orders/:id/items` | `admin`, `cashier`, `waiter` | **Running Table Tab** append: locks open unpaid order, adds Round-2+ items, recomputes totals/taxes/invoice, emits next KOT round. |
| `PATCH` | `/api/staff/orders/:id/status` | `admin`, `kitchen`, `cashier`, `waiter` | Advances order/items/KOT status (`Pending` -> `Confirmed` -> `Preparing` -> `Ready` -> `Served` / `Cancelled`) and frees table when complete. |
| `POST` | `/api/staff/orders/:id/pay` | `admin`, `cashier` | Records partial or full counter tender (`cash`, `upi_counter`, `card_counter`). |
| `POST` | `/api/staff/orders/:id/void` | `admin`, `cashier` | Voids order/invoice with mandatory `>=3`-char reason and marks verified payments `refunded` locally. |
| `POST` | `/api/staff/menu/items` | `admin` | Creates new menu dish under verified category. |
| `PATCH` | `/api/staff/menu/items/:id` | `admin`, `kitchen` (`kitchen` restricted to `isAvailable` / `is_available` toggle only) | Enables "Chef 86" instant out-of-stock toggle or full dish/price edit by Admin. |
| `POST` | `/api/staff/tables` | `admin` | Adds new dining table (`table_code` unique). |
| `PATCH` | `/api/staff/tables/:id` | `admin`, `cashier`, `waiter` | Updates table status (`available`, `occupied`, `reserved`, `cleaning`). |
| `POST` | `/api/staff/booking-slots` | `admin` | Creates new date-specific table reservation slot capacity. |
| `PATCH` | `/api/staff/bookings/:id` | `admin`, `cashier`, `waiter` | Updates reservation status (`confirmed`, `seated`, `completed`, `cancelled`, `no_show`). |
| `POST` | `/api/staff/shifts/open` | `admin`, `cashier` | Opens cash register shift with opening float (`409` if already open). |
| `POST` | `/api/staff/shifts/cash-movement` | `admin`, `cashier` | Logs drawer `cash_in`, `cash_out`, or `expense`. |
| `POST` | `/api/staff/shifts/close` | `admin`, `cashier` | Reconciles cash collected + movements against counted physical cash, computes variance, saves Z-report. |
| `GET` | `/api/staff/reports/gst-csv` | `admin`, `cashier` | Streams formula-injection-safe GST sales report CSV (decrypts customer phone for CA export). |
| `PATCH` | `/api/staff/settings` | `admin` | Updates restaurant tax/profile, `publicBaseUrl`, payment gateway selection, and AES-GCM encrypted API/webhook secrets. |
| `POST` | `/api/staff/coupons` | `admin` | Creates percentage or flat promotional discount coupon. |
| `POST` | `/api/staff/members` | `admin` | Provisions new staff login (`admin`/`cashier`/`kitchen`/`waiter`) with bcrypt-hashed PIN. |
| `PATCH` | `/api/staff/members/:id` | `admin` | Activates/deactivates staff or rotates member PIN (revoking active refresh tokens). |
| `POST` | `/api/staff/handover-reset` | `admin` | Verifies current Admin PIN, logs pre-handover `db_snapshots` row, optionally clears demo orders/customers/shifts/counters, updates restaurant name/URL/email/PIN. |
| `POST` | `/api/staff/backups/run` | `admin` | Records snapshot row + SHA-256 metadata in `public.db_snapshots` (no physical file written on Edge). |
| `GET` | `/api/staff/backups/export` | `admin` | Downloads JSON backup bundle (`restaurant`, `menuItems`, `tables`, `orders`, `invoices`, `bookings`, `shifts`) with `X-Backup-SHA256` header. |

*Local-only routes in `server.mjs` not present in Edge `emberpos-api`: `GET /api/events` (SSE stream), `GET /api/staff/members` (Edge includes `staffMembers` in `/api/staff/overview`), `POST /api/staff/marketing/run`, and `GET /api/staff/backups/:id`.*

---

## 7. Frontend Architecture (`client/`)

### Routing, Views & State Management
- **URL Routing (`client/App.tsx`):** Query-string driven without a router package: `?view=customer&table=T1` enters `CustomerView` directly; default routes unauthenticated staff to `LoginView`, then opens `'pos'` (`kitchen` role defaults to `'kitchen'`). Authenticated staff switch among views via the header buttons or floating `@react-bits/Dock` (`PosView`, `KitchenView`, `StudioView`, `CustomerView`).
- **State & Sync (`App.tsx`, `CustomerView.tsx`):** Global React state in `App.tsx` holds `user`, `overview`, `restaurant`, `demoMode`, `printPayload`, and toast notifications. Authenticated sessions rely purely on `HttpOnly` cookies (never `localStorage`), with transparent `401 -> POST /api/auth/refresh` retry in `client/lib/api.ts`. Only non-sensitive last guest order code (`ember_last_order`) is cached in `sessionStorage` to resume status tracking across page refreshes. Live updates run via **4.5-second visibility-aware `setInterval` polling** (`/api/staff/overview` and `/api/public/orders/:code`) rather than SSE so Netlify Functions stay stateless.

### `@react-bits` Component Usage by View
All component styling lives strictly in `client/styles/reactbits.css` (`10,607` bytes) + `client/styles/index.css` — **never add inline `<style>` tags in JSX** to preserve zero `'unsafe-inline'` CSP compliance.
- **`App.tsx`:** `Dock`, `StatusMark`, `SwipeToast`.
- **`LoginView.tsx`:** `Aurora`, `BlurText`, `Magnet`, `ShinyText`, `ClickSpark`.
- **`CustomerView.tsx`:** `Aurora`, `BlurText`, `ClickSpark`, `CountUp`, `Magnet`, `PillNav`, `ShinyText`, `SpotlightCard`, `Stepper`, `TiltedCard`.
- **`PosView.tsx`:** `BlurText`, `ClickSpark`, `CountUp`, `HoldButton`, `Magnet`, `PillNav`, `SpotlightCard`.
- **`KitchenView.tsx`:** `BlurText`, `SpotlightCard`.
- **`StudioView.tsx`:** `BlurText`, `CountUp`, `HoldButton`, `MagicBento`, `PillNav`, `SlideCommit`, `Stepper`, `TiltedCard`.
- **Caveat on `GlassSurface.tsx`:** Present in `client/components/reactbits/GlassSurface.tsx` (`attachShadow`, `adoptedStyleSheets`, inline `style={}`), **intentionally unused** because shadow-DOM style attachment conflicts with strict `style-src 'self'` CSP policies. Use the `.atelier-glass` class defined in `client/styles/index.css` instead.

---

## 8. Run & Deployment Guide

### Run Locally (Linux / macOS)
```bash
# Requires Node >=22.5 (see .nvmrc: v26.13.0)
cp .env.example .env
# Edit .env: set RMS_SESSION_SECRET, RMS_DATA_ENCRYPTION_KEY, SEED_*_PIN
npm install
npm run build
npm start        # Starts offline SQLite server on http://localhost:3456 serving dist/
```

### Run Locally (Windows PowerShell)
```powershell
Copy-Item .env.example .env
npm.cmd install
npm.cmd run build
npm.cmd start
```

### Deploy Frontend + Proxy to Netlify
- **Manual CLI:** `npm run build` then `npx netlify deploy --prod` (after connecting Netlify CLI / setting GitHub CD; `netlify.toml` publishes `dist/` and bundles `netlify/functions/api.mts`).
- **Continuous Deployment:** Link `ninda5555/QR-2.O` (`main`) in Netlify UI only when ready; build command `npm run build`, publish `dist`.

### Deploy Supabase Edge Function & Migrations
```bash
supabase link --project-ref yqlwyucduziscffoqnwd
supabase db push                                      # Applies supabase/migrations/*.sql
supabase functions deploy emberpos-api --no-verify-jwt
```
*(In Netlify build/Supabase dashboards, configure `PUBLIC_BASE_URL`, `EMBERPOS_API_URL`, and payment/HMAC secrets as needed.)*

---

## 9. How to Log In for Testing (Without Hardcoded Credentials)

- **Roles Supported:** `admin` (Owner — full access), `cashier` (POS, shifts, void, GST CSV), `kitchen` (KDS ticket advance + menu `is_available` 86 toggle), `waiter` (POS orders, table status, reservations).
- **Local SQLite (`npm start` / `npm test`):**
  1. Set `SEED_ADMIN_PIN`, `SEED_CASHIER_PIN`, `SEED_KITCHEN_PIN`, `SEED_WAITER_PIN` in `.env` before the very first boot (`src/db.mjs:seedInitialData` hashes them via `bcryptjs`), **or** run `npm run setup` (`scripts/setup-restaurant.mjs` interactive CLI) to set custom owner email, PIN, restaurant name, and `PUBLIC_BASE_URL` on a fresh DB. *(If `SEED_*_PIN` env vars are omitted on fresh local init, `src/db.mjs` generates random 12-hex-char fallback PINs so defaults are never predictable.)*
  2. Starter dev emails in local SQLite follow `<admin|cashier|chef|waiter>@rms.local`; optional quick-fill email chips on `LoginView` only render when `!import.meta.env.PROD`, `demoMode === true`, and `VITE_DEV_*_EMAIL` build env vars are set.
- **Cloud Supabase (`yqlwyucduziscffoqnwd`):**
  - On fresh DB initialization, `supabase/seed.sql` seeds 4 placeholder staff rows (`*@demo-restaurant.example`) with randomized `extensions.crypt(gen_random_bytes(18), gen_salt('bf', 12))` hashes (not guessable).
  - Provision or rotate real test logins via **Owner Studio -> Setup & Backups -> Staff Roster** (`POST /api/staff/members`, `PATCH /api/staff/members/:id`), **Change PIN** (`POST /api/auth/change-pin`), or direct SQL using Postgres `crypt('<your-test-pin>', gen_salt('bf', 12))` against `public.staff`.

---

## 10. Verification Status & Coverage Gaps

Exact command output captured on commit preparation (`Node v26.13.0`, Windows PowerShell):

```text
=== CMD 1: npx.cmd tsc --noEmit ===
EXIT_TSC=0

=== CMD 2: npm.cmd run build ===

> rms-super-billing@1.0.0 build
> vite build

vite v8.4.2 building client environment for production...
transforming...
✓ 8751 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                           0.90 kB │ gzip:   0.52 kB
dist/assets/index-AiLoRR4M.css          129.85 kB │ gzip:  22.77 kB
dist/assets/measure-DuqkQ-nC.js           2.84 kB │ gzip:   1.27 kB
dist/assets/drag-measure-BuDGwfyX.js     14.65 kB │ gzip:   5.13 kB
dist/assets/layout-fetched-DbzALleT.js   36.52 kB │ gzip:  11.63 kB
dist/assets/index-YXVzMa6-.js           682.83 kB │ gzip: 212.03 kB

[plugin builtin:vite-reporter]
(!) Some chunks are larger than 500 kB after minification. Consider:
- Using dynamic import() to code-split the application
- Use build.rolldownOptions.output.codeSplitting to improve chunking:
https://rolldown.rs/reference/OutputOptions.codeSplitting
- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
✓ built in 6.32s
EXIT_BUILD=0

=== CMD 3: npm.cmd test ===

> rms-super-billing@1.0.0 test
> node tests/e2e.test.mjs

ALL SECURITY, ANTI-OVERBOOKING, PRIVACY, STRIPE/RAZORPAY, REFRESH ROTATION, CSP, ENCRYPTION & BACKUP TESTS PASSED!
EXIT_TEST=0
```

### Observed Test Coverage Gaps (`tests/e2e.test.mjs`)
- **Local SQLite Only:** `npm test` boots `server.mjs` (`node:sqlite`); it does **not** exercise `supabase/functions/emberpos-api/` (Deno + Postgres `SELECT ... FOR UPDATE`) or `netlify/functions/api.mts`.
- **No Browser / Visual E2E:** Zero Playwright/Chromium UI assertions exist for responsive viewports (`375px` mobile QR menu, POS split drawer, KDS 3-column board, Studio modals, 80mm thermal print sheets).
- **Untested Endpoints in `e2e.test.mjs`:**
  - Webhook verification endpoints (`/api/webhooks/razorpay`, `/api/webhooks/stripe`) and `needs_manual_review` auto-refund compensation path.
  - Invoice void flow (`/api/staff/orders/:id/void`).
  - Cash drawer shift open/movement/close Z-report variance (`/api/staff/shifts/*`).
  - Formula-safe GST CSV export (`/api/staff/reports/gst-csv`).

---

## 11. Known Issues, Half-Finished Features & Abandoned Paths

1. **Main JS Bundle > 500 kB (`682.83 kB` / `212.03 kB` gzip):** `vite build` triggers chunk-size warning because all 4 views + `framer-motion` + `lucide-react` load eagerly in one entry chunk.
2. **Netlify `/api/*` Responses Lack `Content-Security-Policy`:** `netlify.toml` `[[headers]]` applies CSP to static assets (`/*`), whereas `netlify/functions/api.mts` manually sets `HSTS`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control`, omitting `Content-Security-Policy` on JSON responses.
3. **`isAllowedCsrfHost` Hardcodes Site Hostname:** `supabase/functions/emberpos-api/security.ts` checks `emberpos-atelier.netlify.app` + `restaurants.public_base_url`. Custom domains or renamed Netlify sites will fail CSRF unless `restaurants.public_base_url` is updated or the allowlist reads an env var (`ALLOWED_ORIGINS`).
4. **Supabase Security Advisor on `internal_secrets.keystore`:** `rls_disabled` is flagged on `internal_secrets.keystore`. Schema privileges are revoked from `PUBLIC, anon, authenticated` (`PostgREST` exposes only `public`), and `emberpos-api` connects via DB owner (`SUPABASE_DB_URL`), so enabling RLS cleanly is an easy owner check (`ALTER TABLE internal_secrets.keystore ENABLE ROW LEVEL SECURITY;`).
5. **Cloud Edge vs Local Server Feature Drift:**
   - Cloud `emberpos-api` omits `GET /api/events` (SSE), `GET /api/staff/members` (merged into `/api/staff/overview`), `POST /api/staff/marketing/run`, and `GET /api/staff/backups/:id`.
   - `public.marketing_campaigns` and `public.whatsapp_message_logs` exist in schema, while live guest WhatsApp billing currently uses zero-cost `wa.me` deep links in `CustomerView` (no Meta WhatsApp Cloud API integration implemented on Edge).
   - Edge `POST /api/staff/backups/run` writes checksum metadata to `public.db_snapshots` rather than writing/storing a full dump file, while `GET /api/staff/backups/export` streams JSON excluding `customers`, `cash_movements`, and `kot_tickets`.
6. **Abandoned v1 Vanilla UI (`public/`):** Replaced by React/Vite v2 due to poor ergonomics, popup dialogs, and lack of real `@react-bits` craft; legacy files remain on disk unused by production builds.
7. **Abandoned `GlassSurface.tsx`:** Replaced visually by `.atelier-glass` because shadow-DOM/inline styles tripped strict `style-src` CSP rules.

---

## 12. Prioritized Backlog

1. **Cross-Viewport Chrome Visual & UX QA:** Inspect `?view=customer&table=T1` (`375x812`), POS, Kitchen, and Studio (`1280x800` / `1440x900`), verify 80mm thermal print & QR standee print layouts, and verify zero ReactBits text flicker or console/CSP errors.
2. **Link GitHub -> Netlify Continuous Deployment:** Connect `ninda5555/QR-2.O` (`main`) in Netlify dashboard so pushes automatically build `dist/` + `api.mts`, replacing manual API uploads.
3. **Vite Code Splitting:** Lazy-load `PosView`, `KitchenView`, `StudioView`, and `CustomerView` (`React.lazy` + `Suspense`) and configure `build.rolldownOptions.output.codeSplitting` to drop chunks cleanly below `500 kB`.
4. **Remove Legacy `public/` Files:** Once `server.mjs` offline fallback is confirmed unnecessary without `dist/`, remove `public/` (`app.js`, `index.html`, `reactbits.js`, `styles.css`).
5. **Expand Integration & Security Tests:** Add automated Deno/HTTP tests against `emberpos-api` (`webhooks/razorpay`, `webhooks/stripe`, `void`, `shifts/*`, `/gst-csv`) + Playwright UI smoke tests.
6. **Cloud Database Hygiene:** Enable RLS on `internal_secrets.keystore`, verify/extend `GET /api/staff/backups/export` to include full restore parity (`customers`, `cash_movements`, `kot_tickets`), and set `RMS_SESSION_SECRET` / `RMS_DATA_ENCRYPTION_KEY` explicitly in Supabase Edge Secrets (rotating out DB fallback if preferred).
7. **Resolve Marketing/WhatsApp Parity:** Either implement `POST /api/staff/marketing/run` safely via queued webhook dispatch on Edge or prune unused `marketing_campaigns` UI stubs cleanly.

---

## 13. Decisions & Gotchas

- **`vite.config.ts` sets `publicDir: false`:** Removing this will copy dead v1 `public/index.html` and break the v2 React build on deploy.
- **Node `>=22.5` required:** `src/db.mjs` imports built-in `node:sqlite` (`DatabaseSync`), unavailable on older Node LTS releases unless swapped cleanly for Postgres or `better-sqlite3`.
- **Supabase `x-forwarded-host` overwrite:** Never remove the origin allowlist in `security.ts:isAllowedCsrfHost` or the pre-proxy check in `api.mts`, or browser `POST` calls from Netlify to Supabase will 403.
- **No Netlify Env Vars Set Today:** `api.mts` relies on its fallback `DEFAULT_UPSTREAM` (`https://yqlwyucduziscffoqnwd.supabase.co/functions/v1/emberpos-api`). Set `EMBERPOS_API_URL` in Netlify UI whenever switching Supabase projects.
- **Windows vs Linux CLI:** On Windows machines with restricted PowerShell execution policy, use `npm.cmd` / `npx.cmd`; CI/Linux containers should use standard `npm` / `npx` (`package.json` scripts are cross-platform).
- **Live DB Has Demo Venue Seeded:** `emberpos-prod` (`yqlwyucduziscffoqnwd`) currently holds `"Laurel & Ember"` seed data. Before commercial client onboarding, run **Owner Studio -> Setup & Backups -> Handover Reset Wizard** (with current Admin PIN + new client email, PIN, restaurant name, and live domain).
