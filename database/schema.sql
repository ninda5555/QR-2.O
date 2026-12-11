-- ============================================================================
-- AI-Powered Restaurant Management System + Super Billing POS
-- Complete PostgreSQL 16 Schema (100% Free Self-Hosted Stack)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. RESTAURANTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS restaurants (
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
    receipt_footer TEXT DEFAULT 'Thank you for dining with us!',
    public_base_url TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. USER ROLES & STAFF (RBAC)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_key VARCHAR(40) NOT NULL UNIQUE, -- admin, cashier, kitchen, waiter
    display_name VARCHAR(80) NOT NULL,
    permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES user_roles(id),
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(160) UNIQUE,
    phone VARCHAR(32),
    pin_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. TABLES & CUSTOMER TABLE SESSIONS (QR Ordering)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tables (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    table_code VARCHAR(24) NOT NULL,
    table_name VARCHAR(80) NOT NULL,
    zone VARCHAR(60) NOT NULL DEFAULT 'Main Hall',
    capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
    qr_token VARCHAR(64) NOT NULL UNIQUE,
    status VARCHAR(24) NOT NULL DEFAULT 'available'
        CHECK (status IN ('available', 'occupied', 'billing', 'reserved')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, table_code)
);

CREATE TABLE IF NOT EXISTS customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    full_name VARCHAR(120) NOT NULL,
    phone VARCHAR(32) NOT NULL,
    phone_hash TEXT,
    phone_enc TEXT,
    email VARCHAR(160),
    email_enc TEXT,
    gstin VARCHAR(32),
    total_orders INTEGER NOT NULL DEFAULT 0,
    total_spent NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    last_visit_at TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, phone)
);

CREATE TABLE IF NOT EXISTS table_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    table_id UUID NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    session_token VARCHAR(64) NOT NULL UNIQUE,
    guest_count INTEGER NOT NULL DEFAULT 1,
    status VARCHAR(24) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'billing', 'closed', 'expired')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '6 hours')
);

CREATE TABLE IF NOT EXISTS booking_slots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    slot_date DATE NOT NULL,
    slot_label VARCHAR(120) NOT NULL,
    max_slots INTEGER NOT NULL DEFAULT 2 CHECK (max_slots > 0),
    booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
    deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, slot_date, slot_label)
);

CREATE TABLE IF NOT EXISTS table_bookings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    slot_id UUID NOT NULL REFERENCES booking_slots(id) ON DELETE CASCADE,
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    booking_code VARCHAR(32) NOT NULL UNIQUE,
    idempotency_key VARCHAR(100) UNIQUE,
    access_token_hash TEXT NOT NULL,
    guest_count INTEGER NOT NULL DEFAULT 2 CHECK (guest_count > 0),
    status VARCHAR(24) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Confirmed', 'Cancelled')),
    payment_status VARCHAR(24) NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded', 'needs_manual_review')),
    deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (slot_id, idempotency_key)
);

-- ----------------------------------------------------------------------------
-- 4. MENU CATEGORIES & MENU ITEMS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS menu_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (restaurant_id, name)
);

CREATE TABLE IF NOT EXISTS menu_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    category_id UUID NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
    sku VARCHAR(40),
    name VARCHAR(160) NOT NULL,
    description TEXT,
    image_url TEXT,
    price NUMERIC(10,2) NOT NULL CHECK (price >= 0),
    tax_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00, -- 5% restaurant GST default
    dietary_type VARCHAR(16) NOT NULL DEFAULT 'veg'
        CHECK (dietary_type IN ('veg', 'non_veg', 'egg', 'vegan')),
    prep_minutes INTEGER NOT NULL DEFAULT 15,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. DISCOUNT COUPONS & CASHIER SHIFTS (Super Billing)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS discount_coupons (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    code VARCHAR(40) NOT NULL UNIQUE,
    description TEXT,
    discount_type VARCHAR(16) NOT NULL CHECK (discount_type IN ('percent', 'flat')),
    discount_value NUMERIC(10,2) NOT NULL CHECK (discount_value >= 0),
    min_order_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    max_discount_amount NUMERIC(10,2),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    valid_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS billing_shifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    staff_id UUID NOT NULL REFERENCES staff(id),
    status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    opening_float NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    expected_cash NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    actual_cash NUMERIC(12,2),
    cash_variance NUMERIC(12,2),
    total_cash_sales NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    total_online_sales NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    total_expenses NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    notes TEXT,
    opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cash_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shift_id UUID NOT NULL REFERENCES billing_shifts(id) ON DELETE CASCADE,
    staff_id UUID REFERENCES staff(id),
    movement_type VARCHAR(16) NOT NULL CHECK (movement_type IN ('cash_in', 'cash_out', 'expense')),
    amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. ORDERS, ORDER ITEMS, KOT TICKETS & INVOICES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    order_code VARCHAR(32) NOT NULL UNIQUE,
    idempotency_key VARCHAR(100) UNIQUE,
    access_token_hash TEXT,
    table_id UUID REFERENCES tables(id) ON DELETE SET NULL,
    table_session_id UUID REFERENCES table_sessions(id) ON DELETE SET NULL,
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    staff_id UUID REFERENCES staff(id) ON DELETE SET NULL,
    shift_id UUID REFERENCES billing_shifts(id) ON DELETE SET NULL,
    order_type VARCHAR(20) NOT NULL DEFAULT 'dine_in'
        CHECK (order_type IN ('dine_in', 'takeaway', 'delivery', 'quick_bill')),
    source VARCHAR(24) NOT NULL DEFAULT 'pos'
        CHECK (source IN ('qr_menu', 'pos', 'whatsapp', 'api')),
    status VARCHAR(20) NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending', 'Confirmed', 'Preparing', 'Ready', 'Served', 'Cancelled')),
    payment_status VARCHAR(24) NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'pending_verification', 'partial', 'paid', 'refunded', 'failed')),
    payment_method VARCHAR(24) DEFAULT 'cash',
    subtotal NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    discount_code VARCHAR(40),
    discount_type VARCHAR(16),
    discount_value NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    cgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    sgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    service_charge_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    packaging_charge NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    round_off NUMERIC(6,2) NOT NULL DEFAULT 0.00,
    total_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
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

CREATE TABLE IF NOT EXISTS order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id UUID REFERENCES menu_items(id) ON DELETE SET NULL,
    item_name VARCHAR(160) NOT NULL,
    dietary_type VARCHAR(16) NOT NULL DEFAULT 'veg',
    unit_price NUMERIC(10,2) NOT NULL,
    tax_rate NUMERIC(5,2) NOT NULL DEFAULT 5.00,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    line_subtotal NUMERIC(12,2) NOT NULL,
    line_tax NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    line_total NUMERIC(12,2) NOT NULL,
    special_instructions TEXT,
    kitchen_status VARCHAR(24) NOT NULL DEFAULT 'Pending'
        CHECK (kitchen_status IN ('Pending', 'Preparing', 'Ready', 'Served', 'Cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kot_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    kot_number VARCHAR(32) NOT NULL UNIQUE,
    items_snapshot JSONB NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'Queued'
        CHECK (status IN ('Queued', 'Preparing', 'Ready', 'Served', 'Cancelled')),
    printed_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    order_id UUID NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    invoice_number VARCHAR(32) NOT NULL UNIQUE,
    customer_name VARCHAR(120),
    customer_phone VARCHAR(32),
    customer_gstin VARCHAR(32),
    subtotal NUMERIC(12,2) NOT NULL,
    discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    cgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    sgst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    service_charge_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    packaging_charge NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    round_off NUMERIC(6,2) NOT NULL DEFAULT 0.00,
    grand_total NUMERIC(12,2) NOT NULL,
    split_count INTEGER NOT NULL DEFAULT 1,
    status VARCHAR(24) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void', 'refunded')),
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. PAYMENTS (Razorpay + Cash-at-Counter + Split Tenders)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
    shift_id UUID REFERENCES billing_shifts(id) ON DELETE SET NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'cash'
        CHECK (provider IN ('razorpay', 'cash', 'upi_counter', 'card_counter')),
    amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'INR',
    status VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'authorized', 'captured', 'verified', 'failed', 'refunded')),
    provider_order_id VARCHAR(120),
    provider_payment_id VARCHAR(120) UNIQUE,
    provider_signature VARCHAR(256),
    verified_by_staff_id UUID REFERENCES staff(id) ON DELETE SET NULL,
    verification_payload JSONB,
    failure_reason TEXT,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 8. WHATSAPP CONSENTS, MESSAGE LOGS & MARKETING CAMPAIGNS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
    phone VARCHAR(32) NOT NULL UNIQUE,
    transactional_opt_in BOOLEAN NOT NULL DEFAULT TRUE,
    marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
    consent_source VARCHAR(60) NOT NULL DEFAULT 'qr_checkout',
    opted_in_at TIMESTAMPTZ,
    opted_out_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS marketing_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    campaign_name VARCHAR(160) NOT NULL,
    template_name VARCHAR(120) NOT NULL,
    template_language VARCHAR(16) NOT NULL DEFAULT 'en',
    message_preview TEXT,
    status VARCHAR(24) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'scheduled', 'sent', 'completed', 'cancelled')),
    total_recipients INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    scheduled_for TIMESTAMPTZ,
    executed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    campaign_id UUID REFERENCES marketing_campaigns(id) ON DELETE SET NULL,
    recipient_phone VARCHAR(32) NOT NULL,
    direction VARCHAR(16) NOT NULL DEFAULT 'outbound' CHECK (direction IN ('outbound', 'inbound')),
    message_type VARCHAR(48) NOT NULL, -- order_confirmation, payment_confirmation, preparing, ready, cancelled, marketing
    template_name VARCHAR(120),
    provider_message_id VARCHAR(160),
    status VARCHAR(24) NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'skipped')),
    error_message TEXT,
    payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sheets_sync_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    sheet_row_key VARCHAR(64) NOT NULL,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 9. INDEXES
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_table_id ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_synced_sheets ON orders(synced_to_sheets) WHERE synced_to_sheets = FALSE;
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_invoices_issued_at ON invoices(issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_menu_items_category ON menu_items(category_id, is_available);
CREATE INDEX IF NOT EXISTS idx_whatsapp_consents_marketing ON whatsapp_consents(marketing_opt_in) WHERE marketing_opt_in = TRUE;
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_order ON whatsapp_message_logs(order_id);

-- ----------------------------------------------------------------------------
-- 10. SEQUENCES & DATABASE FUNCTIONS
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS order_code_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START 1;
CREATE SEQUENCE IF NOT EXISTS kot_number_seq START 1;

CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION generate_order_code()
RETURNS TEXT AS $$
BEGIN
    RETURN 'ORD-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || LPAD(nextval('order_code_seq')::TEXT, 4, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION generate_invoice_number(p_prefix TEXT DEFAULT 'INV')
RETURNS TEXT AS $$
BEGIN
    RETURN p_prefix || '-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD(nextval('invoice_number_seq')::TEXT, 5, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION generate_kot_number(p_prefix TEXT DEFAULT 'KOT')
RETURNS TEXT AS $$
BEGIN
    RETURN p_prefix || '-' || TO_CHAR(NOW(), 'YYYYMMDD') || '-' || LPAD(nextval('kot_number_seq')::TEXT, 4, '0');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION recalculate_order_totals(p_order_id UUID)
RETURNS TABLE(subtotal NUMERIC, cgst NUMERIC, sgst NUMERIC, total NUMERIC) AS $$
DECLARE
    v_sub NUMERIC(12,2);
    v_tax NUMERIC(12,2);
    v_disc NUMERIC(12,2);
    v_svc NUMERIC(12,2);
    v_pkg NUMERIC(12,2);
    v_raw NUMERIC(12,2);
    v_round NUMERIC(6,2);
    v_final NUMERIC(12,2);
BEGIN
    SELECT COALESCE(SUM(line_subtotal), 0), COALESCE(SUM(line_tax), 0)
    INTO v_sub, v_tax
    FROM order_items
    WHERE order_id = p_order_id AND kitchen_status <> 'Cancelled';

    SELECT discount_amount, service_charge_amount, packaging_charge
    INTO v_disc, v_svc, v_pkg
    FROM orders WHERE id = p_order_id;

    v_raw := GREATEST(0, v_sub - COALESCE(v_disc, 0)) + v_tax + COALESCE(v_svc, 0) + COALESCE(v_pkg, 0);
    v_final := ROUND(v_raw, 0);
    v_round := v_final - v_raw;

    UPDATE orders
    SET subtotal = v_sub,
        cgst_amount = ROUND(v_tax / 2.0, 2),
        sgst_amount = ROUND(v_tax / 2.0, 2),
        tax_amount = v_tax,
        round_off = v_round,
        total_amount = v_final,
        updated_at = NOW()
    WHERE id = p_order_id;

    RETURN QUERY SELECT v_sub, ROUND(v_tax / 2.0, 2), ROUND(v_tax / 2.0, 2), v_final;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION upsert_whatsapp_consent(
    p_customer_id UUID,
    p_phone TEXT,
    p_marketing_opt_in BOOLEAN,
    p_source TEXT DEFAULT 'qr_checkout'
) RETURNS VOID AS $$
BEGIN
    INSERT INTO whatsapp_consents (customer_id, phone, transactional_opt_in, marketing_opt_in, consent_source, opted_in_at, opted_out_at)
    VALUES (
        p_customer_id,
        p_phone,
        TRUE,
        p_marketing_opt_in,
        p_source,
        CASE WHEN p_marketing_opt_in THEN NOW() ELSE NULL END,
        CASE WHEN NOT p_marketing_opt_in THEN NOW() ELSE NULL END
    )
    ON CONFLICT (phone) DO UPDATE SET
        marketing_opt_in = EXCLUDED.marketing_opt_in,
        consent_source = EXCLUDED.consent_source,
        opted_in_at = CASE WHEN EXCLUDED.marketing_opt_in THEN NOW() ELSE whatsapp_consents.opted_in_at END,
        opted_out_at = CASE WHEN NOT EXCLUDED.marketing_opt_in THEN NOW() ELSE NULL END,
        updated_at = NOW();
END;
$$ LANGUAGE plpgsql;

-- Updated-at triggers
DROP TRIGGER IF EXISTS trg_restaurants_updated ON restaurants;
CREATE TRIGGER trg_restaurants_updated BEFORE UPDATE ON restaurants FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
DROP TRIGGER IF EXISTS trg_tables_updated ON tables;
CREATE TRIGGER trg_tables_updated BEFORE UPDATE ON tables FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
DROP TRIGGER IF EXISTS trg_menu_items_updated ON menu_items;
CREATE TRIGGER trg_menu_items_updated BEFORE UPDATE ON menu_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
DROP TRIGGER IF EXISTS trg_orders_updated ON orders;
CREATE TRIGGER trg_orders_updated BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
DROP TRIGGER IF EXISTS trg_payments_updated ON payments;
CREATE TRIGGER trg_payments_updated BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ----------------------------------------------------------------------------
-- 11. DEFAULT SEED DATA (Idempotent)
-- ----------------------------------------------------------------------------
INSERT INTO user_roles (role_key, display_name, permissions) VALUES
    ('admin', 'Restaurant Owner / Admin', '["*"]'::jsonb),
    ('cashier', 'Cashier / Billing', '["pos:read","pos:write","billing:write","payment:verify","shift:manage","orders:read"]'::jsonb),
    ('kitchen', 'Kitchen Chef / KDS', '["kitchen:read","kitchen:write","orders:read","menu:availability"]'::jsonb),
    ('waiter', 'Floor Captain / Waiter', '["pos:read","orders:create","tables:read"]'::jsonb)
ON CONFLICT (role_key) DO NOTHING;
