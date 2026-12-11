CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Private server-only keystore (completely inaccessible to anon/authenticated roles)
CREATE SCHEMA IF NOT EXISTS internal_secrets;
REVOKE ALL ON SCHEMA internal_secrets FROM PUBLIC;
REVOKE ALL ON SCHEMA internal_secrets FROM anon;
REVOKE ALL ON SCHEMA internal_secrets FROM authenticated;

CREATE TABLE IF NOT EXISTS internal_secrets.keystore (
  key_name TEXT PRIMARY KEY,
  key_value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Keystore populated at runtime via Supabase Edge Secrets (RMS_SESSION_SECRET / RMS_DATA_ENCRYPTION_KEY)
-- or provisioned securely out-of-band directly in Postgres; never store key material in git.
-- 1. Restaurants
CREATE TABLE IF NOT EXISTS public.restaurants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(160) NOT NULL,
  legal_name VARCHAR(200),
  gstin VARCHAR(32),
  fssai_number VARCHAR(32),
  phone VARCHAR(32),
  email VARCHAR(160),
  address TEXT,
  currency_code VARCHAR(8) NOT NULL DEFAULT 'INR',
  currency_symbol VARCHAR(8) NOT NULL DEFAULT '₹',
  default_cgst_rate NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  default_sgst_rate NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  default_service_charge_rate NUMERIC(5,2) NOT NULL DEFAULT 0.00,
  tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  invoice_prefix VARCHAR(16) NOT NULL DEFAULT 'INV',
  kot_prefix VARCHAR(16) NOT NULL DEFAULT 'KOT',
  receipt_footer TEXT DEFAULT 'Thank you for dining with us! Visit again.',
  payment_gateway VARCHAR(32) NOT NULL DEFAULT 'razorpay',
  razorpay_key_id TEXT DEFAULT '',
  razorpay_key_secret TEXT DEFAULT '',
  razorpay_webhook_secret TEXT DEFAULT '',
  n8n_webhook_base_url TEXT DEFAULT '',
  public_base_url TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Roles & Staff
CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_key VARCHAR(40) NOT NULL UNIQUE,
  display_name VARCHAR(80) NOT NULL,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS public.staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES public.user_roles(id),
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) UNIQUE,
  phone VARCHAR(32),
  pin_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Tables & Booking Slots
CREATE TABLE IF NOT EXISTS public.tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_code VARCHAR(24) NOT NULL,
  table_name VARCHAR(80) NOT NULL,
  zone VARCHAR(60) DEFAULT 'Main Hall',
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
  qr_token VARCHAR(64) NOT NULL UNIQUE,
  status VARCHAR(24) NOT NULL DEFAULT 'available',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (restaurant_id, table_code)
);

CREATE TABLE IF NOT EXISTS public.booking_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  slot_date DATE NOT NULL,
  slot_label VARCHAR(80) NOT NULL,
  max_slots INTEGER NOT NULL DEFAULT 2 CHECK (max_slots > 0),
  booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
  deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (restaurant_id, slot_date, slot_label)
);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  full_name VARCHAR(120) DEFAULT 'Walk-in Guest',
  phone VARCHAR(64) NOT NULL,
  phone_hash TEXT,
  phone_enc TEXT,
  email VARCHAR(160),
  email_enc TEXT,
  gstin VARCHAR(32),
  total_orders INTEGER NOT NULL DEFAULT 0,
  total_spent NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  last_visit_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.table_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  slot_id UUID NOT NULL REFERENCES public.booking_slots(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  booking_code VARCHAR(40) NOT NULL UNIQUE,
  idempotency_key VARCHAR(120) UNIQUE,
  access_token_hash TEXT NOT NULL,
  guest_count INTEGER NOT NULL DEFAULT 2,
  status VARCHAR(24) NOT NULL DEFAULT 'Pending',
  payment_status VARCHAR(24) NOT NULL DEFAULT 'unpaid',
  deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (slot_id, idempotency_key)
);

-- 4. Menu Categories, Items & Coupons
CREATE TABLE IF NOT EXISTS public.menu_categories (
  id TEXT PRIMARY KEY,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (restaurant_id, name)
);

CREATE TABLE IF NOT EXISTS public.menu_items (
  id TEXT PRIMARY KEY,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES public.menu_categories(id) ON DELETE CASCADE,
  sku VARCHAR(40),
  name VARCHAR(160) NOT NULL,
  description TEXT,
  price NUMERIC(10,2) NOT NULL CHECK (price >= 0),
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00 CHECK (tax_rate >= 0),
  dietary_type VARCHAR(16) NOT NULL DEFAULT 'veg',
  prep_minutes INTEGER NOT NULL DEFAULT 15,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.discount_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  code VARCHAR(40) NOT NULL,
  description TEXT,
  discount_type VARCHAR(20) NOT NULL DEFAULT 'percent',
  discount_value NUMERIC(10,2) NOT NULL,
  min_order_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  max_discount_amount NUMERIC(10,2),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (restaurant_id, code)
);

-- 5. Shifts, Orders, Items, KOT, Invoices, Payments
CREATE TABLE IF NOT EXISTS public.billing_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  staff_id UUID NOT NULL REFERENCES public.staff(id),
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  opening_float NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  total_cash_sales NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  total_online_sales NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  total_expenses NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  expected_cash NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  actual_cash NUMERIC(12,2),
  cash_variance NUMERIC(12,2),
  notes TEXT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.cash_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id UUID NOT NULL REFERENCES public.billing_shifts(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  movement_type VARCHAR(24) NOT NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_code VARCHAR(40) NOT NULL UNIQUE,
  idempotency_key VARCHAR(120) UNIQUE,
  access_token_hash TEXT,
  table_id UUID REFERENCES public.tables(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  shift_id UUID REFERENCES public.billing_shifts(id) ON DELETE SET NULL,
  order_type VARCHAR(24) NOT NULL DEFAULT 'dine_in',
  source VARCHAR(24) NOT NULL DEFAULT 'qr_menu',
  status VARCHAR(24) NOT NULL DEFAULT 'Pending',
  payment_status VARCHAR(24) NOT NULL DEFAULT 'unpaid',
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  discount_code VARCHAR(40),
  discount_type VARCHAR(20),
  discount_value NUMERIC(10,2) DEFAULT 0.00,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  cgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  sgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  service_charge_rate NUMERIC(5,2) NOT NULL DEFAULT 0.00,
  service_charge_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  packaging_charge NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  round_off NUMERIC(6,2) NOT NULL DEFAULT 0.00,
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  split_count INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  cancel_reason TEXT,
  synced_to_sheets BOOLEAN NOT NULL DEFAULT FALSE,
  confirmed_at TIMESTAMPTZ,
  preparing_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  served_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id TEXT REFERENCES public.menu_items(id) ON DELETE SET NULL,
  item_name VARCHAR(160) NOT NULL,
  dietary_type VARCHAR(16) NOT NULL DEFAULT 'veg',
  unit_price NUMERIC(10,2) NOT NULL,
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_subtotal NUMERIC(12,2) NOT NULL,
  line_tax NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  line_total NUMERIC(12,2) NOT NULL,
  special_instructions TEXT,
  kitchen_status VARCHAR(24) NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.kot_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  kot_number VARCHAR(40) NOT NULL UNIQUE,
  items_snapshot JSONB NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'Queued',
  printed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  invoice_number VARCHAR(40) NOT NULL UNIQUE,
  customer_name VARCHAR(120),
  customer_phone TEXT,
  customer_gstin VARCHAR(32),
  subtotal NUMERIC(12,2) NOT NULL,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  cgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  sgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  service_charge_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  packaging_charge NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  round_off NUMERIC(6,2) NOT NULL DEFAULT 0.00,
  grand_total NUMERIC(12,2) NOT NULL,
  split_count INTEGER NOT NULL DEFAULT 1,
  status VARCHAR(20) NOT NULL DEFAULT 'issued',
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE CASCADE,
  booking_id UUID REFERENCES public.table_bookings(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  shift_id UUID REFERENCES public.billing_shifts(id) ON DELETE SET NULL,
  provider VARCHAR(32) NOT NULL DEFAULT 'cash',
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  idempotency_key VARCHAR(120) UNIQUE,
  provider_order_id VARCHAR(120),
  provider_payment_id VARCHAR(120) UNIQUE,
  provider_payment_enc TEXT,
  provider_signature VARCHAR(256),
  verified_by_staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  verification_payload JSONB,
  failure_reason TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Consents, Campaigns, Automations, Counters, Rate Limits, Backups
CREATE TABLE IF NOT EXISTS public.whatsapp_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL UNIQUE REFERENCES public.customers(id) ON DELETE CASCADE,
  phone TEXT NOT NULL UNIQUE,
  transactional_opt_in BOOLEAN NOT NULL DEFAULT TRUE,
  marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  consent_source VARCHAR(40) NOT NULL DEFAULT 'qr_checkout',
  opted_in_at TIMESTAMPTZ,
  opted_out_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  campaign_name VARCHAR(160) NOT NULL,
  template_name VARCHAR(120) NOT NULL,
  template_language VARCHAR(16) NOT NULL DEFAULT 'en',
  message_preview TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  scheduled_for TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES public.marketing_campaigns(id) ON DELETE SET NULL,
  recipient_phone TEXT NOT NULL,
  direction VARCHAR(16) NOT NULL DEFAULT 'outbound',
  message_type VARCHAR(40) NOT NULL,
  template_name VARCHAR(120),
  provider_message_id VARCHAR(120),
  status VARCHAR(24) NOT NULL DEFAULT 'queued',
  error_message TEXT,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.automation_runs (
  id TEXT PRIMARY KEY,
  workflow_key TEXT NOT NULL,
  event_name TEXT NOT NULL,
  order_id UUID,
  status TEXT NOT NULL DEFAULT 'success',
  summary TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.counters (
  counter_key TEXT PRIMARY KEY,
  seq_value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  hits JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.db_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'manual',
  sha256 TEXT NOT NULL,
  row_counts JSONB NOT NULL,
  created_by_staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_customers_phone_hash ON public.customers(restaurant_id, phone_hash);
CREATE INDEX IF NOT EXISTS idx_orders_rest_created ON public.orders(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_table_status ON public.orders(table_id, status);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON public.payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_provider_order ON public.payments(provider_order_id);
CREATE INDEX IF NOT EXISTS idx_kot_tickets_order_id ON public.kot_tickets(order_id);
CREATE INDEX IF NOT EXISTS idx_invoices_order_id ON public.invoices(order_id);
CREATE INDEX IF NOT EXISTS idx_menu_items_rest_cat ON public.menu_items(restaurant_id, category_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_staff ON public.refresh_tokens(staff_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_bookings_slot_id ON public.table_bookings(slot_id, status);
CREATE INDEX IF NOT EXISTS idx_rate_limit_updated ON public.rate_limit_buckets(updated_at);

-- Strict RLS on all public tables (deny direct Data API anon/authenticated exposure; backend connects with DB service credentials)
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'restaurants','user_roles','staff','refresh_tokens','tables','booking_slots',
    'customers','table_bookings','menu_categories','menu_items','discount_coupons',
    'billing_shifts','cash_movements','orders','order_items','kot_tickets','invoices',
    'payments','whatsapp_consents','marketing_campaigns','whatsapp_message_logs',
    'automation_runs','counters','rate_limit_buckets','db_snapshots'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated;', t);
  END LOOP;
END $$;
