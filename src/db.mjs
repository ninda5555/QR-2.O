import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { encryptPii, blindIndex, maskPhone } from './crypto.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BCRYPT_ROUNDS = 12;
const MAX_PASSWORD_BYTES = 72; // Prevent Long-Password CPU DoS (bcrypt truncates at 72 bytes anyway)

export function hashPin(pin) {
  const s = String(pin ?? '');
  if (s.length === 0 || Buffer.byteLength(s, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new Error('Password/PIN must be between 1 and 72 bytes.');
  }
  return bcrypt.hashSync(s, BCRYPT_ROUNDS);
}

export function verifyPin(pin, storedHash) {
  if (!storedHash || typeof pin !== 'string' && typeof pin !== 'number') return false;
  const s = String(pin);
  if (s.length === 0 || Buffer.byteLength(s, 'utf8') > MAX_PASSWORD_BYTES) return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compareSync(s, storedHash);
  }
  // Backward compatibility for legacy scrypt hashes during non-destructive upgrade
  const [salt, key] = String(storedHash).split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(s, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function addColumnIfMissing(db, tableName, colName, colDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!cols.some(c => c.name === colName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef};`);
  }
}

export function initDatabase(dbPath = path.join(ROOT_DIR, 'data', 'rms.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      legal_name TEXT,
      gstin TEXT,
      fssai_number TEXT,
      phone TEXT,
      email TEXT,
      address TEXT,
      currency_code TEXT NOT NULL DEFAULT 'INR',
      currency_symbol TEXT NOT NULL DEFAULT '₹',
      default_cgst_rate REAL NOT NULL DEFAULT 2.5,
      default_sgst_rate REAL NOT NULL DEFAULT 2.5,
      default_service_charge_rate REAL NOT NULL DEFAULT 0,
      tax_inclusive INTEGER NOT NULL DEFAULT 0,
      invoice_prefix TEXT NOT NULL DEFAULT 'INV',
      kot_prefix TEXT NOT NULL DEFAULT 'KOT',
      receipt_footer TEXT DEFAULT 'Thank you for dining with us!',
      payment_gateway TEXT NOT NULL DEFAULT 'razorpay',
      razorpay_key_id TEXT DEFAULT '',
      razorpay_key_secret TEXT DEFAULT '',
      razorpay_webhook_secret TEXT DEFAULT '',
      n8n_webhook_base_url TEXT DEFAULT '',
      public_base_url TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_roles (
      id TEXT PRIMARY KEY,
      role_key TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      permissions TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL REFERENCES user_roles(id),
      full_name TEXT NOT NULL,
      email TEXT UNIQUE,
      phone TEXT,
      pin_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tables (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      table_code TEXT NOT NULL,
      table_name TEXT NOT NULL,
      zone TEXT NOT NULL DEFAULT 'Main Hall',
      capacity INTEGER NOT NULL DEFAULT 4,
      qr_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'available',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (restaurant_id, table_code)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone_hash TEXT,
      phone_enc TEXT,
      email TEXT,
      email_enc TEXT,
      gstin TEXT,
      total_orders INTEGER NOT NULL DEFAULT 0,
      total_spent REAL NOT NULL DEFAULT 0,
      last_visit_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (restaurant_id, phone)
    );

    CREATE TABLE IF NOT EXISTS table_sessions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      table_id TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      session_token TEXT NOT NULL UNIQUE,
      guest_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS booking_slots (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      slot_date TEXT NOT NULL,
      slot_label TEXT NOT NULL,
      max_slots INTEGER NOT NULL DEFAULT 2 CHECK (max_slots > 0),
      booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
      deposit_amount REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (restaurant_id, slot_date, slot_label)
    );

    CREATE TABLE IF NOT EXISTS table_bookings (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      slot_id TEXT NOT NULL REFERENCES booking_slots(id) ON DELETE CASCADE,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      booking_code TEXT NOT NULL UNIQUE,
      idempotency_key TEXT UNIQUE,
      access_token_hash TEXT NOT NULL,
      guest_count INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'Pending',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      deposit_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (slot_id, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS menu_categories (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (restaurant_id, name)
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES menu_categories(id) ON DELETE CASCADE,
      sku TEXT,
      name TEXT NOT NULL,
      description TEXT,
      image_url TEXT,
      price REAL NOT NULL,
      tax_rate REAL NOT NULL DEFAULT 5.0,
      dietary_type TEXT NOT NULL DEFAULT 'veg',
      prep_minutes INTEGER NOT NULL DEFAULT 15,
      is_available INTEGER NOT NULL DEFAULT 1,
      is_featured INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS discount_coupons (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      code TEXT NOT NULL UNIQUE,
      description TEXT,
      discount_type TEXT NOT NULL,
      discount_value REAL NOT NULL,
      min_order_amount REAL NOT NULL DEFAULT 0,
      max_discount_amount REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      valid_until TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS billing_shifts (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      staff_id TEXT NOT NULL REFERENCES staff(id),
      status TEXT NOT NULL DEFAULT 'open',
      opening_float REAL NOT NULL DEFAULT 0,
      expected_cash REAL NOT NULL DEFAULT 0,
      actual_cash REAL,
      cash_variance REAL,
      total_cash_sales REAL NOT NULL DEFAULT 0,
      total_online_sales REAL NOT NULL DEFAULT 0,
      total_expenses REAL NOT NULL DEFAULT 0,
      notes TEXT,
      opened_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cash_movements (
      id TEXT PRIMARY KEY,
      shift_id TEXT NOT NULL REFERENCES billing_shifts(id) ON DELETE CASCADE,
      staff_id TEXT REFERENCES staff(id),
      movement_type TEXT NOT NULL,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      order_code TEXT NOT NULL UNIQUE,
      idempotency_key TEXT UNIQUE,
      access_token_hash TEXT,
      table_id TEXT REFERENCES tables(id) ON DELETE SET NULL,
      table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
      shift_id TEXT REFERENCES billing_shifts(id) ON DELETE SET NULL,
      order_type TEXT NOT NULL DEFAULT 'dine_in',
      source TEXT NOT NULL DEFAULT 'pos',
      status TEXT NOT NULL DEFAULT 'Pending',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      payment_method TEXT DEFAULT 'cash',
      subtotal REAL NOT NULL DEFAULT 0,
      discount_code TEXT,
      discount_type TEXT,
      discount_value REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      cgst_amount REAL NOT NULL DEFAULT 0,
      sgst_amount REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      service_charge_amount REAL NOT NULL DEFAULT 0,
      packaging_charge REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      cancel_reason TEXT,
      synced_to_sheets INTEGER NOT NULL DEFAULT 0,
      confirmed_at TEXT,
      preparing_at TEXT,
      ready_at TEXT,
      served_at TEXT,
      cancelled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id TEXT REFERENCES menu_items(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      dietary_type TEXT NOT NULL DEFAULT 'veg',
      unit_price REAL NOT NULL,
      tax_rate REAL NOT NULL DEFAULT 5.0,
      quantity INTEGER NOT NULL,
      line_subtotal REAL NOT NULL,
      line_tax REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL,
      special_instructions TEXT,
      kitchen_status TEXT NOT NULL DEFAULT 'Pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kot_tickets (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      kot_number TEXT NOT NULL UNIQUE,
      items_snapshot TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Queued',
      printed_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL UNIQUE,
      customer_name TEXT,
      customer_phone TEXT,
      customer_gstin TEXT,
      subtotal REAL NOT NULL,
      discount_amount REAL NOT NULL DEFAULT 0,
      cgst_amount REAL NOT NULL DEFAULT 0,
      sgst_amount REAL NOT NULL DEFAULT 0,
      service_charge_amount REAL NOT NULL DEFAULT 0,
      packaging_charge REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL,
      split_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'issued',
      issued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT REFERENCES orders(id) ON DELETE CASCADE,
      booking_id TEXT REFERENCES table_bookings(id) ON DELETE CASCADE,
      invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      shift_id TEXT REFERENCES billing_shifts(id) ON DELETE SET NULL,
      provider TEXT NOT NULL DEFAULT 'cash',
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL DEFAULT 'pending',
      idempotency_key TEXT UNIQUE,
      provider_order_id TEXT,
      provider_payment_id TEXT UNIQUE,
      provider_payment_enc TEXT,
      provider_signature TEXT,
      verified_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
      verification_payload TEXT,
      failure_reason TEXT,
      paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS whatsapp_consents (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
      phone TEXT NOT NULL UNIQUE,
      transactional_opt_in INTEGER NOT NULL DEFAULT 1,
      marketing_opt_in INTEGER NOT NULL DEFAULT 0,
      consent_source TEXT NOT NULL DEFAULT 'qr_checkout',
      opted_in_at TEXT,
      opted_out_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS marketing_campaigns (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      campaign_name TEXT NOT NULL,
      template_name TEXT NOT NULL,
      template_language TEXT NOT NULL DEFAULT 'en',
      message_preview TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      scheduled_for TEXT,
      executed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
      id TEXT PRIMARY KEY,
      order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      campaign_id TEXT REFERENCES marketing_campaigns(id) ON DELETE SET NULL,
      recipient_phone TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'outbound',
      message_type TEXT NOT NULL,
      template_name TEXT,
      provider_message_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      error_message TEXT,
      payload TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS counters (
      counter_key TEXT PRIMARY KEY,
      seq_value INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Non-destructive additive migrations for existing DB files
  addColumnIfMissing(db, 'restaurants', 'payment_gateway', "TEXT NOT NULL DEFAULT 'razorpay'");
  addColumnIfMissing(db, 'restaurants', 'public_base_url', "TEXT DEFAULT ''");
  addColumnIfMissing(db, 'customers', 'phone_hash', 'TEXT');
  addColumnIfMissing(db, 'customers', 'phone_enc', 'TEXT');
  addColumnIfMissing(db, 'customers', 'email_enc', 'TEXT');
  addColumnIfMissing(db, 'orders', 'access_token_hash', 'TEXT');
  addColumnIfMissing(db, 'payments', 'booking_id', 'TEXT');
  addColumnIfMissing(db, 'payments', 'idempotency_key', 'TEXT');
  addColumnIfMissing(db, 'payments', 'provider_payment_enc', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_customers_phone_hash ON customers(restaurant_id, phone_hash);
    CREATE INDEX IF NOT EXISTS idx_orders_rest_created ON orders(restaurant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_table_status ON orders(table_id, status);
    CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
    CREATE INDEX IF NOT EXISTS idx_payments_provider_order ON payments(provider_order_id);
    CREATE INDEX IF NOT EXISTS idx_kot_tickets_order_id ON kot_tickets(order_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_order_id ON invoices(order_id);
    CREATE INDEX IF NOT EXISTS idx_menu_items_rest_cat ON menu_items(restaurant_id, category_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_staff ON refresh_tokens(staff_id, revoked_at);
    CREATE INDEX IF NOT EXISTS idx_bookings_slot_id ON table_bookings(slot_id, status);
  `);

  const existing = db.prepare('SELECT id FROM restaurants LIMIT 1').get();
  if (!existing) {
    seedInitialData(db);
  } else {
    db.prepare(`UPDATE restaurants SET receipt_footer = 'Thank you for dining with us! Visit again.' WHERE receipt_footer LIKE '%Powered by Free RMS%'`).run();
    // Ensure default booking slots exist on existing DBs
    const slotCount = db.prepare('SELECT COUNT(*) AS cnt FROM booking_slots').get().cnt;
    if (slotCount === 0) {
      seedBookingSlots(db, existing.id);
    }
  }
  return db;
}

export function hasDefaultAdminPin(db) {
  try {
    const checkPin = process.env.SEED_ADMIN_PIN || '';
    if (!checkPin) return false;
    const admins = db.prepare(`
      SELECT s.pin_hash FROM staff s
      JOIN user_roles r ON r.id = s.role_id
      WHERE r.role_key = 'admin' AND s.is_active = 1
    `).all();
    return admins.some(a => verifyPin(checkPin, a.pin_hash));
  } catch {
    return false;
  }
}

export function runDatabaseMaintenance(db) {
  try {
    db.prepare(`
      DELETE FROM refresh_tokens
      WHERE (revoked_at IS NOT NULL OR expires_at < datetime('now'))
        AND created_at < datetime('now', '-30 days')
    `).run();
    db.prepare(`DELETE FROM automation_runs WHERE created_at < datetime('now', '-180 days')`).run();
    db.prepare(`DELETE FROM whatsapp_message_logs WHERE created_at < datetime('now', '-180 days')`).run();
    db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  } catch (err) {
    console.error('[DB Maintenance Warning]', err.message);
  }
}

function seedBookingSlots(db, restId) {
  const today = new Date().toISOString().slice(0, 10);
  const insertSlot = db.prepare(`
    INSERT INTO booking_slots (id, restaurant_id, slot_date, slot_label, max_slots, booked_count, deposit_amount)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  insertSlot.run(crypto.randomUUID(), restId, today, '19:00 - 20:30 Dinner Prime', 2, 100);
  insertSlot.run(crypto.randomUUID(), restId, today, '20:45 - 22:15 Dinner Late', 4, 100);
}

function seedInitialData(db) {
  const restId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO restaurants (
      id, name, legal_name, gstin, fssai_number, phone, email, address,
      currency_code, currency_symbol, default_cgst_rate, default_sgst_rate,
      default_service_charge_rate, tax_inclusive, invoice_prefix, kot_prefix, receipt_footer, payment_gateway
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    restId,
    'Saffron & Ember Kitchen',
    'Saffron & Ember Hospitality Pvt. Ltd.',
    '19AABCS1429B1ZS',
    '12824019000452',
    '+91 98300 12345',
    'orders@saffronember.local',
    '42 Park Street, Kolkata 700016',
    'INR',
    '₹',
    2.5,
    2.5,
    0,
    0,
    'INV',
    'KOT',
    'Thank you for dining with us!',
    'razorpay'
  );

  const roles = [
    [crypto.randomUUID(), 'admin', 'Owner / Admin', JSON.stringify(['*'])],
    [crypto.randomUUID(), 'cashier', 'Cashier / POS Billing', JSON.stringify(['pos', 'billing', 'payment', 'shift', 'orders'])],
    [crypto.randomUUID(), 'kitchen', 'Kitchen Chef / KDS', JSON.stringify(['kitchen', 'orders', 'availability'])],
    [crypto.randomUUID(), 'waiter', 'Floor Captain / Waiter', JSON.stringify(['pos', 'orders', 'tables'])],
  ];
  const insertRole = db.prepare('INSERT INTO user_roles (id, role_key, display_name, permissions) VALUES (?, ?, ?, ?)');
  for (const r of roles) insertRole.run(...r);
  const roleMap = Object.fromEntries(roles.map(r => [r[1], r[0]]));

  const insertStaff = db.prepare(`
    INSERT INTO staff (id, restaurant_id, role_id, full_name, email, phone, pin_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const adminId = crypto.randomUUID();
  const cashierId = crypto.randomUUID();
  const kitchenId = crypto.randomUUID();
  const waiterId = crypto.randomUUID();

  const adminPin = process.env.SEED_ADMIN_PIN || crypto.randomBytes(6).toString('hex');
  const cashierPin = process.env.SEED_CASHIER_PIN || crypto.randomBytes(6).toString('hex');
  const kitchenPin = process.env.SEED_KITCHEN_PIN || crypto.randomBytes(6).toString('hex');
  const waiterPin = process.env.SEED_WAITER_PIN || crypto.randomBytes(6).toString('hex');

  insertStaff.run(adminId, restId, roleMap.admin, 'Demo Owner', 'admin@rms.local', maskPhone('+910000000001'), hashPin(adminPin));
  insertStaff.run(cashierId, restId, roleMap.cashier, 'Demo Cashier', 'cashier@rms.local', maskPhone('+910000000002'), hashPin(cashierPin));
  insertStaff.run(kitchenId, restId, roleMap.kitchen, 'Demo Chef', 'chef@rms.local', maskPhone('+910000000003'), hashPin(kitchenPin));
  insertStaff.run(waiterId, restId, roleMap.waiter, 'Demo Waiter', 'waiter@rms.local', maskPhone('+910000000004'), hashPin(waiterPin));

  const tableRows = [
    [crypto.randomUUID(), 'T1', 'Table 01', 'Main Hall', 2, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'T2', 'Table 02', 'Main Hall', 4, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'T3', 'Table 03', 'Main Hall', 4, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'T4', 'Table 04', 'Main Hall', 6, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'T5', 'Table 05', 'Window Side', 2, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'T6', 'Table 06', 'Family Booth', 8, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'P1', 'Patio 01', 'Garden Patio', 4, crypto.randomBytes(12).toString('hex')],
    [crypto.randomUUID(), 'P2', 'Patio 02', 'Garden Patio', 4, crypto.randomBytes(12).toString('hex')],
  ];
  const insertTable = db.prepare(`
    INSERT INTO tables (id, restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'available')
  `);
  for (const t of tableRows) insertTable.run(t[0], restId, t[1], t[2], t[3], t[4], t[5]);

  const cats = [
    ['cat-starters', 'Starters & Kebabs', 'Charcoal grills & crispy small plates', 1],
    ['cat-mains', 'Signature Curries', 'Rich slow-simmered Indian mains', 2],
    ['cat-biryani', 'Biryani & Rice', 'Dum-cooked fragrant basmati classics', 3],
    ['cat-breads', 'Tandoori Breads', 'Freshly baked clay-oven flatbreads', 4],
    ['cat-drinks', 'Beverages & Desserts', 'Coolers, chai, and artisan sweets', 5],
  ];
  const insertCat = db.prepare('INSERT INTO menu_categories (id, restaurant_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)');
  for (const c of cats) insertCat.run(c[0], restId, c[1], c[2], c[3]);

  const items = [
    ['item-1', 'cat-starters', 'STR-01', 'Paneer Tikka Angara', 'Charred cottage cheese cubes marinated in smoked Kashmiri chilli & curd', 280, 5, 'veg', 14, 1],
    ['item-2', 'cat-starters', 'STR-02', 'Crispy Lotus Stem', 'Tossed in honey-chilli sesame glaze with toasted scallions', 260, 5, 'veg', 12, 0],
    ['item-3', 'cat-starters', 'STR-03', 'Murgh Malai Kebab', 'Melt-in-mouth chicken supreme steeped in cardamom cream', 340, 5, 'non_veg', 16, 1],
    ['item-4', 'cat-starters', 'STR-04', 'Kolkata Bhetki Fry', 'Crumb-fried spiced barramundi fillet with kasundi mustard dip', 410, 5, 'non_veg', 15, 1],
    ['item-5', 'cat-mains', 'MAN-01', 'Dal Bukhara Ember', '24-hour slow-simmered black lentils finished with white butter', 310, 5, 'veg', 10, 1],
    ['item-6', 'cat-mains', 'MAN-02', 'Paneer Lababdar', 'Cottage cheese simmered in velvet tomato-cashew gravy', 340, 5, 'veg', 15, 0],
    ['item-7', 'cat-mains', 'MAN-03', 'Old Delhi Butter Chicken', 'Tandoori pulled chicken in spiced fenugreek tomato makhani', 420, 5, 'non_veg', 18, 1],
    ['item-8', 'cat-mains', 'MAN-04', 'Kosha Mangsho', 'Slow-braised Bengali mutton curry with caramelized onions', 490, 5, 'non_veg', 20, 1],
    ['item-9', 'cat-biryani', 'BIR-01', 'Subz Zafrani Dum Biryani', 'Saffron basmati layered with seasonal vegetables, rose water & raita', 330, 5, 'veg', 18, 0],
    ['item-10', 'cat-biryani', 'BIR-02', 'Royal Kolkata Chicken Biryani', 'Fragrant aged basmati, spiced chicken, golden potato & boiled egg', 390, 5, 'non_veg', 20, 1],
    ['item-11', 'cat-biryani', 'BIR-03', 'Awadhi Mutton Dum Biryani', 'Succulent mutton shanks sealed in saffron dum pukht rice', 480, 5, 'non_veg', 22, 0],
    ['item-12', 'cat-breads', 'BRD-01', 'Garlic Butter Naan', 'Clay-oven leavened bread brushed with roasted garlic & butter', 85, 5, 'veg', 6, 0],
    ['item-13', 'cat-breads', 'BRD-02', 'Flaky Laccha Paratha', 'Multi-layered crisp whole-wheat tandoori flatbread', 75, 5, 'veg', 7, 0],
    ['item-14', 'cat-drinks', 'DRK-01', 'Gondhoraj Mint Cooler', 'Sparkling Bengal aromatic lime & muddled mint refresher', 140, 5, 'veg', 4, 1],
    ['item-15', 'cat-drinks', 'DRK-02', 'Mango Lassi', 'Chilled Alphonso mango & hand-churned sweet yogurt', 160, 5, 'veg', 5, 0],
    ['item-16', 'cat-drinks', 'DRK-03', 'Warm Gulab Jamun (2 pcs)', 'Khoya dumplings steeped in saffron cardamom syrup', 150, 5, 'veg', 6, 0],
  ];
  const insertItem = db.prepare(`
    INSERT INTO menu_items (id, restaurant_id, category_id, sku, name, description, price, tax_rate, dietary_type, prep_minutes, is_featured)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const it of items) {
    insertItem.run(it[0], restId, it[1], it[2], it[3], it[4], it[5], it[6], it[7], it[8], it[9]);
  }

  db.prepare(`
    INSERT INTO discount_coupons (id, restaurant_id, code, description, discount_type, discount_value, min_order_amount, max_discount_amount)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), restId, 'WELCOME10', '10% off on orders above ₹300 (max ₹150)', 'percent', 10, 300, 150);
  db.prepare(`
    INSERT INTO discount_coupons (id, restaurant_id, code, description, discount_type, discount_value, min_order_amount, max_discount_amount)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), restId, 'FLAT50', 'Flat ₹50 off on orders above ₹499', 'flat', 50, 499, 50);

  db.prepare('INSERT INTO counters (counter_key, seq_value) VALUES (?, ?)').run('order', 1002);
  db.prepare('INSERT INTO counters (counter_key, seq_value) VALUES (?, ?)').run('invoice', 2);
  db.prepare('INSERT INTO counters (counter_key, seq_value) VALUES (?, ?)').run('kot', 2);

  const shiftId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO billing_shifts (id, restaurant_id, staff_id, status, opening_float, expected_cash, total_cash_sales, total_online_sales)
    VALUES (?, ?, ?, 'open', 2000, 2935, 935, 1187)
  `).run(shiftId, restId, cashierId);

  const cust1Id = crypto.randomUUID();
  const p1 = '+919831011223';
  db.prepare(`
    INSERT INTO customers (id, restaurant_id, full_name, phone, phone_hash, phone_enc, total_orders, total_spent, last_visit_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 935, datetime('now', '-25 minutes'))
  `).run(cust1Id, restId, 'Aarav Chatterjee', maskPhone(p1), blindIndex(p1), encryptPii(p1));
  db.prepare(`
    INSERT INTO whatsapp_consents (id, customer_id, phone, transactional_opt_in, marketing_opt_in, consent_source, opted_in_at)
    VALUES (?, ?, ?, 1, 1, 'qr_checkout', datetime('now', '-25 minutes'))
  `).run(crypto.randomUUID(), cust1Id, blindIndex(p1));

  const cust2Id = crypto.randomUUID();
  const p2 = '+919831099887';
  db.prepare(`
    INSERT INTO customers (id, restaurant_id, full_name, phone, phone_hash, phone_enc, total_orders, total_spent, last_visit_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1187, datetime('now', '-8 minutes'))
  `).run(cust2Id, restId, 'Meera Nair', maskPhone(p2), blindIndex(p2), encryptPii(p2));
  db.prepare(`
    INSERT INTO whatsapp_consents (id, customer_id, phone, transactional_opt_in, marketing_opt_in, consent_source, opted_in_at)
    VALUES (?, ?, ?, 1, 0, 'pos_billing', datetime('now', '-8 minutes'))
  `).run(crypto.randomUUID(), cust2Id, blindIndex(p2));

  const ord1Id = crypto.randomUUID();
  const inv1Id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO orders (
      id, restaurant_id, order_code, idempotency_key, access_token_hash, table_id, customer_id, staff_id, shift_id,
      order_type, source, status, payment_status, payment_method,
      subtotal, discount_amount, cgst_amount, sgst_amount, tax_amount, round_off, total_amount, paid_amount,
      confirmed_at, preparing_at, ready_at, served_at, created_at
    ) VALUES (
      ?, ?, 'ORD-20261209-1001', 'seed-1001', ?, ?, ?, ?, ?,
      'dine_in', 'pos', 'Served', 'paid', 'cash',
      890, 0, 22.25, 22.25, 44.50, 0.50, 935, 935,
      datetime('now', '-24 minutes'), datetime('now', '-22 minutes'), datetime('now', '-14 minutes'), datetime('now', '-10 minutes'), datetime('now', '-25 minutes')
    )
  `).run(ord1Id, restId, crypto.randomBytes(24).toString('hex'), tableRows[1][0], cust1Id, cashierId, shiftId);

  db.prepare(`
    INSERT INTO order_items (id, order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate, quantity, line_subtotal, line_tax, line_total, kitchen_status)
    VALUES
      (?, ?, 'item-7', 'Old Delhi Butter Chicken', 'non_veg', 420, 5, 1, 420, 21, 441, 'Served'),
      (?, ?, 'item-10', 'Royal Kolkata Chicken Biryani', 'non_veg', 390, 5, 1, 390, 19.5, 409.5, 'Served'),
      (?, ?, 'item-12', 'Garlic Butter Naan', 'veg', 85, 5, 1, 80, 4, 84, 'Served')
  `).run(crypto.randomUUID(), ord1Id, crypto.randomUUID(), ord1Id, crypto.randomUUID(), ord1Id);

  db.prepare(`
    INSERT INTO invoices (id, restaurant_id, order_id, invoice_number, customer_name, customer_phone, subtotal, discount_amount, cgst_amount, sgst_amount, round_off, grand_total)
    VALUES (?, ?, ?, 'INV-2026-00001', 'Aarav Chatterjee', ?, 890, 0, 22.25, 22.25, 0.50, 935)
  `).run(inv1Id, restId, ord1Id, encryptPii(p1));

  db.prepare(`
    INSERT INTO payments (id, order_id, invoice_id, shift_id, provider, amount, status, paid_at)
    VALUES (?, ?, ?, ?, 'cash', 935, 'verified', datetime('now', '-10 minutes'))
  `).run(crypto.randomUUID(), ord1Id, inv1Id, shiftId);

  const ord2Id = crypto.randomUUID();
  const inv2Id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO orders (
      id, restaurant_id, order_code, idempotency_key, access_token_hash, table_id, customer_id, staff_id, shift_id,
      order_type, source, status, payment_status, payment_method,
      subtotal, discount_amount, cgst_amount, sgst_amount, tax_amount, round_off, total_amount, paid_amount,
      confirmed_at, preparing_at, created_at
    ) VALUES (
      ?, ?, 'ORD-20261209-1002', 'seed-1002', ?, ?, ?, ?, ?,
      'dine_in', 'qr_menu', 'Preparing', 'paid', 'razorpay',
      1130, 0, 28.25, 28.25, 56.50, 0.50, 1187, 1187,
      datetime('now', '-7 minutes'), datetime('now', '-5 minutes'), datetime('now', '-8 minutes')
    )
  `).run(ord2Id, restId, crypto.randomBytes(24).toString('hex'), tableRows[2][0], cust2Id, waiterId, shiftId);

  db.prepare(`
    INSERT INTO order_items (id, order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate, quantity, line_subtotal, line_tax, line_total, kitchen_status)
    VALUES
      (?, ?, 'item-1', 'Paneer Tikka Angara', 'veg', 280, 5, 2, 560, 28, 588, 'Preparing'),
      (?, ?, 'item-5', 'Dal Bukhara Ember', 'veg', 310, 5, 1, 310, 15.5, 325.5, 'Preparing'),
      (?, ?, 'item-2', 'Crispy Lotus Stem', 'veg', 260, 5, 1, 260, 13, 273, 'Preparing')
  `).run(crypto.randomUUID(), ord2Id, crypto.randomUUID(), ord2Id, crypto.randomUUID(), ord2Id);

  db.prepare(`
    INSERT INTO kot_tickets (id, order_id, kot_number, items_snapshot, status)
    VALUES (?, ?, 'KOT-20261209-0002', '[{"name":"Paneer Tikka Angara","qty":2},{"name":"Dal Bukhara Ember","qty":1},{"name":"Crispy Lotus Stem","qty":1}]', 'Preparing')
  `).run(crypto.randomUUID(), ord2Id);

  db.prepare(`
    INSERT INTO invoices (id, restaurant_id, order_id, invoice_number, customer_name, customer_phone, subtotal, discount_amount, cgst_amount, sgst_amount, round_off, grand_total)
    VALUES (?, ?, ?, 'INV-2026-00002', 'Meera Nair', ?, 1130, 0, 28.25, 28.25, 0.50, 1187)
  `).run(inv2Id, restId, ord2Id, encryptPii(p2));

  db.prepare(`
    INSERT INTO payments (id, order_id, invoice_id, shift_id, provider, amount, status, provider_order_id, provider_payment_id, provider_payment_enc, paid_at)
    VALUES (?, ?, ?, ?, 'razorpay', 1187, 'verified', 'order_seed_rzp_002', 'pay_seed_rzp_002', ?, datetime('now', '-7 minutes'))
  `).run(crypto.randomUUID(), ord2Id, inv2Id, shiftId, encryptPii('pay_seed_rzp_002'));

  db.prepare(`UPDATE tables SET status = 'occupied' WHERE id = ?`).run(tableRows[2][0]);
  seedBookingSlots(db, restId);
}
