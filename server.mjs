import './src/env.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { initDatabase, hashPin, verifyPin, hasDefaultAdminPin, runDatabaseMaintenance } from './src/db.mjs';
import {
  computeOrderBreakdown,
  calculateOrderTotals,
  nextSequence,
  formatOrderCode,
  formatInvoiceNumber,
  formatKotNumber,
  round2,
} from './src/billing.mjs';
import {
  getPaymentConfig,
  createGatewayOrder,
  verifyRazorpaySignatureOfficial,
  verifyRazorpayWebhookOfficial,
  verifyStripePaymentOfficial,
  verifyStripeWebhookOfficial,
  attemptGatewayRefund,
  signSimulatedRazorpay,
  signSimulatedStripe,
} from './src/payments.mjs';
import {
  createSessionToken,
  createRefreshTokenRecord,
  rotateRefreshToken,
  revokeRefreshToken,
  parseCookies,
  parseAuthUser,
  hasRole,
} from './src/auth.mjs';
import { createAutomationEngine } from './src/workflows.mjs';
import { encryptPii, decryptPii, blindIndex, hashToken, maskPhone } from './src/crypto.mjs';
import { createRateLimiter } from './src/rateLimit.mjs';
import {
  sanitizeText,
  validatePhone,
  validateOptionalEmail,
  validatePositiveNumber,
  validateWebhookUrl,
  verifyCsrfOrigin,
} from './src/validate.mjs';
import { runBackup } from './scripts/backup.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createRmsServer({
  dbPath = path.join(__dirname, 'data', 'rms.sqlite'),
  backupDir = path.join(__dirname, 'backups'),
  port = Number(process.env.PORT || 3456),
  enableAutoBackup = true,
} = {}) {
  const db = initDatabase(dbPath);
  let defaultAdminPinActive = hasDefaultAdminPin(db);
  const sseClients = new Set();
  const automations = createAutomationEngine({
    db,
    getRestaurant,
    broadcast: (event, data) => broadcast(event, data),
  });
  runDatabaseMaintenance(db);

  function getLanIpv4() {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(nets)) {
      for (const a of addrs || []) {
        if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
        const lower = name.toLowerCase();
        if (lower.includes('vethernet') || lower.includes('wsl') || lower.includes('virtual') || lower.includes('vmware') || lower.includes('loopback')) continue;
        const score = lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan') ? 3 : a.address.startsWith('192.168.') || a.address.startsWith('10.') ? 2 : 1;
        candidates.push({ address: a.address, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.address || null;
  }

  function validateOptionalPublicUrl(raw) {
    const clean = sanitizeText(raw || '', 300);
    if (!clean) return '';
    let u;
    try {
      u = new URL(clean);
    } catch {
      throw new HttpError(400, 'Public Website URL must be a valid URL like https://menu.yourrestaurant.com');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new HttpError(400, 'Public Website URL must start with https:// or http://');
    }
    return `${u.protocol}//${u.host}`;
  }

  function resolvePublicOrigin(req, restaurant = null) {
    const rest = restaurant || getRestaurant();
    const configured = (rest?.public_base_url || process.env.PUBLIC_BASE_URL || '').trim();
    if (configured) {
      try {
        const u = new URL(configured);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          return `${u.protocol}//${u.host}`;
        }
      } catch {}
    }
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const rawHost = req.headers.host || `localhost:${port}`;
    try {
      const parsed = new URL(`http://${rawHost}`);
      const isLoopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname);
      const lanIp = isLoopback ? getLanIpv4() : null;
      if (lanIp) {
        return `${proto}://${lanIp}${parsed.port ? `:${parsed.port}` : ''}`;
      }
      return `${proto}://${parsed.host}`;
    } catch {
      return `${proto}://${rawHost}`;
    }
  }

  function isDemoModeEnabled() {
    return process.env.NODE_ENV !== 'production' && process.env.DISABLE_DEMO_FILL !== 'true' && defaultAdminPinActive;
  }

  // Rate limiters
  const loginLimiter = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 15, message: 'Too many login attempts. Try again in 15 minutes.' });
  const orderLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30, message: 'Too many order/booking requests. Slow down.' });
  const paymentLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 25, message: 'Too many payment requests. Try again shortly.' });
  const publicReadLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 90, message: 'Too many requests. Please slow down.' });

  // Short-TTL (30s) in-memory cache for repeated public menu reads with explicit invalidation
  let menuCache = { data: null, expiresAt: 0 };
  function invalidateMenuCache() {
    menuCache = { data: null, expiresAt: 0 };
  }

  // Automatic daily backup & DB maintenance scheduler (never blocks startup)
  let backupTimer = null;
  if (enableAutoBackup && fs.existsSync(dbPath)) {
    try {
      const existingBackups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).filter(f => f.endsWith('.sqlite')) : [];
      if (existingBackups.length === 0) {
        runBackup({ dbPath, backupDir, label: 'auto-init' });
      }
    } catch (err) {
      console.error('[Backup] Initial snapshot skipped:', err.message);
    }
    backupTimer = setInterval(() => {
      try {
        runDatabaseMaintenance(db);
        runBackup({ dbPath, backupDir, label: 'daily' });
      } catch (err) {
        console.error('[Backup] Daily backup error:', err.message);
      }
    }, 24 * 60 * 60 * 1000);
    backupTimer.unref();
  }

  function getRestaurant() {
    return db.prepare('SELECT * FROM restaurants LIMIT 1').get();
  }

  function sanitizeRestaurant(r) {
    if (!r) return null;
    const cfg = getPaymentConfig(r);
    return {
      id: r.id,
      name: r.name,
      legal_name: r.legal_name,
      gstin: r.gstin,
      fssai_number: r.fssai_number,
      phone: r.phone,
      email: r.email,
      address: r.address,
      currency_code: r.currency_code,
      currency_symbol: r.currency_symbol,
      default_cgst_rate: r.default_cgst_rate,
      default_sgst_rate: r.default_sgst_rate,
      default_service_charge_rate: r.default_service_charge_rate,
      tax_inclusive: Boolean(r.tax_inclusive),
      invoice_prefix: r.invoice_prefix,
      kot_prefix: r.kot_prefix,
      receipt_footer: r.receipt_footer,
      payment_gateway: cfg.activeGateway,
      razorpay_configured: cfg.razorpay.configured,
      razorpay_key_id: cfg.razorpay.configured ? cfg.razorpay.keyId : '',
      stripe_configured: cfg.stripe.configured,
      stripe_publishable_key: cfg.stripe.configured ? cfg.stripe.publishableKey : '',
      n8n_webhook_base_url: process.env.ACTIVEPIECES_WEBHOOK_URL || r.n8n_webhook_base_url || '',
      public_base_url: r.public_base_url || process.env.PUBLIC_BASE_URL || '',
    };
  }

  function broadcast(event, data) {
    // Strip sensitive PII from SSE broadcast; clients fetch authorized details if permitted
    const safeData = data?.order
      ? { orderId: data.order.id, orderCode: data.order.order_code, status: data.order.status, paymentStatus: data.order.payment_status }
      : data;
    const payload = `event: ${event}\ndata: ${JSON.stringify(safeData)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function getFullOrdersBatch(restaurantId, limit = 120) {
    const orders = db.prepare(`
      SELECT o.*, t.table_code, t.table_name, t.zone,
             c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc AS customer_phone_enc,
             c.gstin AS customer_gstin,
             inv.invoice_number, inv.issued_at AS invoice_issued_at, inv.split_count, inv.status AS invoice_status
      FROM orders o
      LEFT JOIN tables t ON t.id = o.table_id
      LEFT JOIN customers c ON c.id = o.customer_id
      LEFT JOIN invoices inv ON inv.order_id = o.id
      WHERE o.restaurant_id = ?
      ORDER BY o.created_at DESC
      LIMIT ?
    `).all(restaurantId, limit);

    if (orders.length === 0) return [];
    const ids = orders.map(o => o.id);
    const placeholders = ids.map(() => '?').join(',');

    const allItems = db.prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC`).all(...ids);
    const allPayments = db.prepare(`
      SELECT id, order_id, provider, amount, currency, status, provider_order_id, provider_payment_id, failure_reason, paid_at, created_at
      FROM payments WHERE order_id IN (${placeholders}) ORDER BY created_at ASC
    `).all(...ids);
    const allKots = db.prepare(`SELECT * FROM kot_tickets WHERE order_id IN (${placeholders}) ORDER BY created_at ASC`).all(...ids);

    const itemsByOrder = new Map();
    for (const it of allItems) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push(it);
    }
    const paymentsByOrder = new Map();
    for (const p of allPayments) {
      if (!paymentsByOrder.has(p.order_id)) paymentsByOrder.set(p.order_id, []);
      paymentsByOrder.get(p.order_id).push(p);
    }
    const kotsByOrder = new Map();
    for (const k of allKots) {
      if (!kotsByOrder.has(k.order_id)) kotsByOrder.set(k.order_id, []);
      kotsByOrder.get(k.order_id).push(k);
    }

    return orders.map((order) => {
      const customerPhone = decryptPii(order.customer_phone_enc) || order.customer_phone_masked || '';
      const { customer_phone_enc, customer_phone_masked, access_token_hash, ...safeOrder } = order;
      return {
        ...safeOrder,
        customer_phone: customerPhone,
        items: itemsByOrder.get(order.id) || [],
        payments: paymentsByOrder.get(order.id) || [],
        kots: kotsByOrder.get(order.id) || [],
      };
    });
  }

  function getFullOrder(orderIdOrCode, { includeDecryptedPii = true } = {}) {
    const order = db.prepare(`
      SELECT o.*, t.table_code, t.table_name, t.zone,
             c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc AS customer_phone_enc,
             c.gstin AS customer_gstin,
             inv.invoice_number, inv.issued_at AS invoice_issued_at, inv.split_count, inv.status AS invoice_status
      FROM orders o
      LEFT JOIN tables t ON t.id = o.table_id
      LEFT JOIN customers c ON c.id = o.customer_id
      LEFT JOIN invoices inv ON inv.order_id = o.id
      WHERE o.id = ? OR o.order_code = ?
    `).get(orderIdOrCode, orderIdOrCode);

    if (!order) return null;
    const customerPhone = includeDecryptedPii
      ? (decryptPii(order.customer_phone_enc) || order.customer_phone_masked || '')
      : (order.customer_phone_masked || '');

    const { customer_phone_enc, customer_phone_masked, access_token_hash, ...safeOrder } = order;
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at ASC').all(order.id);
    const payments = db.prepare(`
      SELECT id, provider, amount, currency, status, provider_order_id, provider_payment_id, failure_reason, paid_at, created_at
      FROM payments WHERE order_id = ? ORDER BY created_at ASC
    `).all(order.id);
    const kots = db.prepare('SELECT * FROM kot_tickets WHERE order_id = ? ORDER BY created_at ASC').all(order.id);
    return {
      ...safeOrder,
      customer_phone: customerPhone,
      items,
      payments,
      kots,
    };
  }

  function getBooking(bookingIdOrCode) {
    const row = db.prepare(`
      SELECT b.*, s.slot_date, s.slot_label, c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc
      FROM table_bookings b
      JOIN booking_slots s ON s.id = b.slot_id
      LEFT JOIN customers c ON c.id = b.customer_id
      WHERE b.id = ? OR b.booking_code = ?
    `).get(bookingIdOrCode, bookingIdOrCode);
    if (!row) return null;
    const customerPhone = decryptPii(row.phone_enc) || row.customer_phone_masked || '';
    const { phone_enc, customer_phone_masked, access_token_hash, ...safeBooking } = row;
    return { ...safeBooking, customer_phone: customerPhone };
  }

  function getGuestToken(req) {
    const headerTok = req.headers['x-order-token'];
    if (headerTok) return String(headerTok).trim();
    const cookieHeader = req.headers.cookie || '';
    const found = cookieHeader.split(';').map(s => s.trim()).find(s => s.startsWith('rms_guest_token='));
    return found ? decodeURIComponent(found.slice('rms_guest_token='.length)) : '';
  }

  function verifyGuestOwnership(accessTokenHash, req, staffUser) {
    if (staffUser) return true;
    const tok = getGuestToken(req);
    if (!tok || !accessTokenHash) return false;
    const providedHash = Buffer.from(hashToken(tok));
    const expectedHash = Buffer.from(accessTokenHash);
    if (providedHash.length !== expectedHash.length) return false;
    return crypto.timingSafeEqual(providedHash, expectedHash);
  }

  function upsertCustomer({ restaurantId, fullName, phone, email = null, gstin = null, marketingOptIn = false, source = 'qr_checkout' }) {
    const cleanPhone = validatePhone(phone);
    const cleanEmail = validateOptionalEmail(email);
    const cleanName = sanitizeText(fullName || 'Walk-in Guest', 120) || 'Walk-in Guest';
    const pHash = blindIndex(cleanPhone);
    const pEnc = encryptPii(cleanPhone);
    const pMask = maskPhone(cleanPhone);
    const eEnc = cleanEmail ? encryptPii(cleanEmail) : null;

    let customer = db.prepare('SELECT * FROM customers WHERE restaurant_id = ? AND (phone_hash = ? OR phone = ?)').get(restaurantId, pHash, cleanPhone);
    if (!customer) {
      const custId = crypto.randomUUID();
      db.prepare(`
        INSERT INTO customers (id, restaurant_id, full_name, phone, phone_hash, phone_enc, email, email_enc, gstin, last_visit_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).run(custId, restaurantId, cleanName, pMask, pHash, pEnc, cleanEmail ? '***' : null, eEnc, gstin ? sanitizeText(gstin, 32) : null);
      customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    } else {
      db.prepare(`
        UPDATE customers
        SET full_name = COALESCE(NULLIF(?, ''), full_name),
            phone_hash = COALESCE(phone_hash, ?),
            phone_enc = ?,
            email_enc = COALESCE(?, email_enc),
            gstin = COALESCE(?, gstin),
            last_visit_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(cleanName, pHash, pEnc, eEnc, gstin ? sanitizeText(gstin, 32) : null, customer.id);
    }

    const existingConsent = db.prepare('SELECT id FROM whatsapp_consents WHERE phone = ? OR customer_id = ?').get(pHash, customer.id);
    if (!existingConsent) {
      db.prepare(`
        INSERT INTO whatsapp_consents (id, customer_id, phone, transactional_opt_in, marketing_opt_in, consent_source, opted_in_at)
        VALUES (?, ?, ?, 1, ?, ?, CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END)
      `).run(crypto.randomUUID(), customer.id, pHash, marketingOptIn ? 1 : 0, source, marketingOptIn ? 1 : 0);
    } else if (marketingOptIn) {
      db.prepare(`
        UPDATE whatsapp_consents
        SET marketing_opt_in = 1, opted_in_at = datetime('now'), opted_out_at = NULL, updated_at = datetime('now')
        WHERE id = ?
      `).run(existingConsent.id);
    }

    return { ...customer, decryptedPhone: cleanPhone };
  }

  function createOrderTransaction(body, staffUser = null) {
    const rest = getRestaurant();
    const idempotencyKey = body.idempotencyKey ? sanitizeText(body.idempotencyKey, 100) : '';
    if (!idempotencyKey) {
      throw new HttpError(400, 'Idempotency key is required for order creation.');
    }
    const existing = db.prepare('SELECT id FROM orders WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing) {
      return { duplicatePrevented: true, order: getFullOrder(existing.id), guestAccessToken: null };
    }

    let table = null;
    if (body.tableId || body.tableCode) {
      table = db.prepare('SELECT * FROM tables WHERE restaurant_id = ? AND (id = ? OR table_code = ?) AND is_active = 1').get(
        rest.id,
        sanitizeText(body.tableId || '', 64),
        sanitizeText(body.tableCode || '', 24)
      );
      if (!table) throw new HttpError(400, 'Selected table does not exist.');
    }

    const totals = calculateOrderTotals({
      db,
      restaurant: rest,
      items: body.items,
      couponCode: body.couponCode ? sanitizeText(body.couponCode, 40) : null,
      manualDiscountType: staffUser ? body.manualDiscountType : null,
      manualDiscountValue: staffUser ? validatePositiveNumber(body.manualDiscountValue || 0, 'Discount', { min: 0, max: 100000 }) : 0,
      serviceChargeRate: staffUser && body.serviceChargeRate !== undefined
        ? validatePositiveNumber(body.serviceChargeRate, 'Service charge', { min: 0, max: 30 })
        : null,
      packagingCharge: validatePositiveNumber(body.packagingCharge || 0, 'Packaging charge', { min: 0, max: 5000 }),
    });

    const customer = body.customerPhone
      ? upsertCustomer({
          restaurantId: rest.id,
          fullName: body.customerName,
          phone: body.customerPhone,
          email: body.customerEmail || null,
          gstin: body.customerGstin || null,
          marketingOptIn: Boolean(body.marketingOptIn),
          source: body.source === 'qr_menu' ? 'qr_checkout' : 'pos_billing',
        })
      : null;

    const openShift = db.prepare(`SELECT id FROM billing_shifts WHERE restaurant_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1`).get(rest.id);
    const guestAccessToken = crypto.randomBytes(24).toString('base64url');
    const accessTokenHash = hashToken(guestAccessToken);

    let orderId;
    let orderCode;
    let invoiceNumber;
    let kotNumber;

    db.exec('BEGIN IMMEDIATE;');
    try {
      const orderSeq = nextSequence(db, 'order');
      const invoiceSeq = nextSequence(db, 'invoice');
      const kotSeq = nextSequence(db, 'kot');

      orderId = crypto.randomUUID();
      orderCode = formatOrderCode(orderSeq);
      invoiceNumber = formatInvoiceNumber(rest.invoice_prefix, invoiceSeq);
      kotNumber = formatKotNumber(rest.kot_prefix, kotSeq);
      const orderType = ['dine_in', 'takeaway', 'delivery', 'quick_bill'].includes(body.orderType)
        ? body.orderType
        : table
          ? 'dine_in'
          : 'takeaway';
      const source = ['qr_menu', 'pos', 'whatsapp', 'api'].includes(body.source) ? body.source : 'pos';
      const initialStatus = staffUser && body.autoConfirm ? 'Confirmed' : 'Pending';
      const paymentMethod = ['cash', 'upi_counter', 'card_counter', 'razorpay', 'stripe'].includes(body.paymentMethod)
        ? body.paymentMethod
        : 'cash';

      db.prepare(`
        INSERT INTO orders (
          id, restaurant_id, order_code, idempotency_key, access_token_hash, table_id, customer_id, staff_id, shift_id,
          order_type, source, status, payment_status, payment_method,
          subtotal, discount_code, discount_type, discount_value, discount_amount,
          cgst_amount, sgst_amount, tax_amount, service_charge_amount, packaging_charge,
          round_off, total_amount, paid_amount, notes, confirmed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        orderId,
        rest.id,
        orderCode,
        idempotencyKey,
        accessTokenHash,
        table ? table.id : null,
        customer ? customer.id : null,
        staffUser ? staffUser.staffId : null,
        openShift ? openShift.id : null,
        orderType,
        source,
        initialStatus,
        paymentMethod,
        totals.subtotal,
        totals.discountCode,
        totals.discountType,
        totals.discountValue,
        totals.discountAmount,
        totals.cgstAmount,
        totals.sgstAmount,
        totals.taxAmount,
        totals.serviceChargeAmount,
        totals.packagingCharge,
        totals.roundOff,
        totals.totalAmount,
        sanitizeText(body.notes || '', 400),
        initialStatus === 'Confirmed' ? new Date().toISOString() : null
      );

      const insertLine = db.prepare(`
        INSERT INTO order_items (
          id, order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate,
          quantity, line_subtotal, line_tax, line_total, special_instructions, kitchen_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')
      `);
      for (const line of totals.items) {
        insertLine.run(
          crypto.randomUUID(),
          orderId,
          line.menu_item_id,
          line.item_name,
          line.dietary_type,
          line.unit_price,
          line.tax_rate,
          line.quantity,
          line.line_subtotal,
          line.line_tax,
          line.line_total,
          line.special_instructions
        );
      }

      db.prepare(`
        INSERT INTO kot_tickets (id, order_id, kot_number, items_snapshot, status)
        VALUES (?, ?, ?, ?, 'Queued')
      `).run(
        crypto.randomUUID(),
        orderId,
        kotNumber,
        JSON.stringify(totals.items.map(i => ({ name: i.item_name, qty: i.quantity, notes: i.special_instructions, dietary: i.dietary_type })))
      );

      db.prepare(`
        INSERT INTO invoices (
          id, restaurant_id, order_id, invoice_number, customer_name, customer_phone, customer_gstin,
          subtotal, discount_amount, cgst_amount, sgst_amount, service_charge_amount,
          packaging_charge, round_off, grand_total, split_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        rest.id,
        orderId,
        invoiceNumber,
        customer ? customer.full_name : sanitizeText(body.customerName || 'Walk-in Guest', 120),
        customer ? encryptPii(customer.decryptedPhone) : '',
        customer ? customer.gstin : null,
        totals.subtotal,
        totals.discountAmount,
        totals.cgstAmount,
        totals.sgstAmount,
        totals.serviceChargeAmount,
        totals.packagingCharge,
        totals.roundOff,
        totals.totalAmount,
        Math.max(1, Math.min(20, Number(body.splitCount || 1)))
      );

      if (table) {
        db.prepare(`UPDATE tables SET status = 'occupied', updated_at = datetime('now') WHERE id = ?`).run(table.id);
      }

      if (customer) {
        db.prepare(`
          UPDATE customers
          SET total_orders = total_orders + 1, last_visit_at = datetime('now'), updated_at = datetime('now')
          WHERE id = ?
        `).run(customer.id);
      }

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const fullOrder = getFullOrder(orderId);
    automations.handleOrderCreated(fullOrder);
    broadcast('order.created', { order: fullOrder });
    return { duplicatePrevented: false, order: fullOrder, guestAccessToken };
  }

  function appendOrderItemsTransaction(orderId, body, staffUser) {
    const rest = getRestaurant();
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) throw new HttpError(400, 'At least one item is required to add a round.');

    let newKotNumber = '';
    let appendedCount = 0;

    db.exec('BEGIN IMMEDIATE;');
    try {
      const order = db.prepare('SELECT * FROM orders WHERE id = ? AND restaurant_id = ?').get(orderId, rest.id);
      if (!order) throw new HttpError(404, 'Order not found.');
      if (order.status === 'Cancelled' || order.payment_status === 'paid') {
        throw new HttpError(400, 'Cannot add items to a paid or cancelled bill.');
      }

      const addedTotals = calculateOrderTotals({ db, restaurant: rest, items: rawItems });
      const insertItemStmt = db.prepare(`
        INSERT INTO order_items (
          id, order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate,
          quantity, line_subtotal, line_tax, line_total, special_instructions
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const line of addedTotals.items) {
        insertItemStmt.run(
          crypto.randomUUID(), orderId, line.menu_item_id, line.item_name, line.dietary_type, line.unit_price, line.tax_rate,
          line.quantity, line.line_subtotal, line.line_tax, line.line_total, line.special_instructions
        );
      }

      const kotSeq = nextSequence(db, 'kot');
      newKotNumber = formatKotNumber(rest.kot_prefix, kotSeq);
      db.prepare(`
        INSERT INTO kot_tickets (id, order_id, kot_number, items_snapshot, status)
        VALUES (?, ?, ?, ?, 'Queued')
      `).run(
        crypto.randomUUID(),
        orderId,
        newKotNumber,
        JSON.stringify(addedTotals.items.map(i => ({ name: i.item_name, qty: i.quantity, notes: i.special_instructions, dietary: i.dietary_type })))
      );

      const allRows = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at ASC').all(orderId);
      const combinedResolved = allRows.map((r) => ({
        id: r.id,
        menu_item_id: r.menu_item_id,
        item_name: r.item_name,
        dietary_type: r.dietary_type,
        unit_price: round2(r.unit_price),
        tax_rate: Number(r.tax_rate),
        quantity: Number(r.quantity),
        line_subtotal: round2(r.line_subtotal),
        line_tax: round2(r.line_tax),
        line_total: round2(r.line_total),
        special_instructions: r.special_instructions || '',
      }));

      let couponRow = null;
      if (order.discount_code) {
        couponRow = db.prepare('SELECT * FROM discount_coupons WHERE code = ? AND restaurant_id = ? AND is_active = 1').get(order.discount_code, rest.id) || null;
      }

      const recalc = computeOrderBreakdown({
        restaurant: rest,
        resolvedItems: combinedResolved,
        coupon: couponRow,
        manualDiscountType: !couponRow ? order.discount_type : null,
        manualDiscountValue: !couponRow ? Number(order.discount_value || 0) : 0,
        serviceChargeRate: Number(order.service_charge_rate ?? rest.default_service_charge_rate ?? 0),
        packagingCharge: Number(order.packaging_charge || 0),
      });

      const updLineStmt = db.prepare('UPDATE order_items SET line_tax = ?, line_total = ? WHERE id = ?');
      for (const line of recalc.items) {
        updLineStmt.run(line.line_tax, line.line_total, line.id);
      }

      const paidAmt = round2(order.paid_amount);
      const nextPayStatus = paidAmt > 0 ? (paidAmt >= recalc.totalAmount ? 'paid' : 'partial') : 'unpaid';
      const nextStatus = (order.status === 'Ready' || order.status === 'Served') ? 'Confirmed' : order.status;

      db.prepare(`
        UPDATE orders
        SET subtotal = ?, discount_amount = ?, cgst_amount = ?, sgst_amount = ?, tax_amount = ?,
            service_charge_amount = ?, round_off = ?, total_amount = ?, payment_status = ?, status = ?,
            staff_id = COALESCE(staff_id, ?), updated_at = datetime('now')
        WHERE id = ?
      `).run(
        recalc.subtotal, recalc.discountAmount, recalc.cgstAmount, recalc.sgstAmount, recalc.taxAmount,
        recalc.serviceChargeAmount, recalc.roundOff, recalc.totalAmount, nextPayStatus, nextStatus,
        staffUser.staffId, orderId
      );

      db.prepare(`
        UPDATE invoices
        SET subtotal = ?, discount_amount = ?, cgst_amount = ?, sgst_amount = ?,
            service_charge_amount = ?, round_off = ?, grand_total = ?
        WHERE order_id = ?
      `).run(
        recalc.subtotal, recalc.discountAmount, recalc.cgstAmount, recalc.sgstAmount,
        recalc.serviceChargeAmount, recalc.roundOff, recalc.totalAmount, orderId
      );

      if (order.table_id) {
        db.prepare(`UPDATE tables SET status = 'occupied', updated_at = datetime('now') WHERE id = ?`).run(order.table_id);
      }

      appendedCount = addedTotals.items.length;
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const updated = getFullOrder(orderId);
    automations.logRun({
      workflowKey: 'rms-kitchen-management',
      eventName: 'kot.round_added',
      orderId,
      summary: `Appended ${appendedCount} item(s) to ${updated.order_code} -> ${newKotNumber}`,
    });
    broadcast('order.updated', { order: updated });
    return { order: updated, kotNumber: newKotNumber };
  }

  /**
   * Atomic Dining Slot Reservation with row locking (`BEGIN IMMEDIATE`) to guarantee zero overbooking.
   */
  function createSlotBookingTransaction(body) {
    const rest = getRestaurant();
    const idempotencyKey = body.idempotencyKey ? sanitizeText(body.idempotencyKey, 100) : null;
    if (!idempotencyKey) {
      throw new HttpError(400, 'Idempotency key is required for bookings.');
    }

    const existing = db.prepare('SELECT id FROM table_bookings WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing) {
      return { duplicatePrevented: true, booking: getBooking(existing.id), guestAccessToken: null };
    }

    const slotId = sanitizeText(body.slotId, 64);
    if (!slotId) throw new HttpError(400, 'slotId is required.');
    const guestCount = validatePositiveNumber(body.guestCount || 2, 'Guest count', { min: 1, max: 20 });
    const customer = upsertCustomer({
      restaurantId: rest.id,
      fullName: body.customerName,
      phone: body.customerPhone,
      email: body.customerEmail || null,
      marketingOptIn: Boolean(body.marketingOptIn),
      source: 'slot_booking',
    });

    const guestAccessToken = crypto.randomBytes(24).toString('base64url');
    const accessTokenHash = hashToken(guestAccessToken);
    const bookingId = crypto.randomUUID();
    const bookingCode = `BK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    db.exec('BEGIN IMMEDIATE;');
    try {
      const slot = db.prepare('SELECT * FROM booking_slots WHERE id = ? AND restaurant_id = ? AND is_active = 1').get(slotId, rest.id);
      if (!slot) throw new HttpError(404, 'Booking slot not found.');

      const upd = db.prepare(`
        UPDATE booking_slots
        SET booked_count = booked_count + 1
        WHERE id = ? AND booked_count < max_slots
      `).run(slotId);

      if (upd.changes === 0) {
        throw new HttpError(409, 'Slot full. No remaining capacity for this time slot.');
      }

      db.prepare(`
        INSERT INTO table_bookings (
          id, restaurant_id, slot_id, customer_id, booking_code, idempotency_key,
          access_token_hash, guest_count, status, payment_status, deposit_amount, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', 'unpaid', ?, ?)
      `).run(
        bookingId,
        rest.id,
        slotId,
        customer.id,
        bookingCode,
        idempotencyKey,
        accessTokenHash,
        guestCount,
        slot.deposit_amount,
        sanitizeText(body.notes || '', 300)
      );

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    return { duplicatePrevented: false, booking: getBooking(bookingId), guestAccessToken };
  }

  function recordVerifiedPayment({
    orderId = null,
    bookingId = null,
    provider,
    amount,
    idempotencyKey = null,
    providerOrderId = null,
    providerPaymentId = null,
    providerSignature = null,
    staffId = null,
    payload = null,
  }) {
    const payAmount = round2(amount);
    if (payAmount <= 0) throw new HttpError(400, 'Payment amount must be positive.');

    if (idempotencyKey) {
      const existingByIdem = db.prepare('SELECT * FROM payments WHERE idempotency_key = ? AND status = \'verified\'').get(idempotencyKey);
      if (existingByIdem) {
        return {
          duplicatePayment: true,
          order: orderId ? getFullOrder(orderId) : null,
          booking: bookingId ? getBooking(bookingId) : null,
        };
      }
    }

    if (providerPaymentId) {
      const existingPay = db.prepare('SELECT * FROM payments WHERE provider_payment_id = ?').get(providerPaymentId);
      if (existingPay && existingPay.status === 'verified') {
        return {
          duplicatePayment: true,
          order: orderId ? getFullOrder(orderId) : null,
          booking: bookingId ? getBooking(bookingId) : null,
        };
      }
    }

    if (bookingId) {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const booking = db.prepare('SELECT * FROM table_bookings WHERE id = ?').get(bookingId);
        if (!booking) throw new HttpError(404, 'Booking not found.');
        db.prepare(`
          INSERT INTO payments (
            id, booking_id, provider, amount, status, provider_order_id, provider_payment_id,
            provider_payment_enc, provider_signature, verification_payload, paid_at
          ) VALUES (?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, datetime('now'))
        `).run(
          crypto.randomUUID(),
          bookingId,
          provider,
          payAmount,
          providerOrderId,
          providerPaymentId,
          providerPaymentId ? encryptPii(providerPaymentId) : null,
          providerSignature,
          payload ? JSON.stringify(payload) : null
        );
        db.prepare(`UPDATE table_bookings SET status = 'Confirmed', payment_status = 'paid', updated_at = datetime('now') WHERE id = ?`).run(bookingId);
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
      return { duplicatePayment: false, booking: getBooking(bookingId) };
    }

    db.exec('BEGIN IMMEDIATE;');
    let lockedOrder;
    try {
      lockedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      if (!lockedOrder) throw new HttpError(404, 'Order not found.');
      if (lockedOrder.status === 'Cancelled') throw new HttpError(400, 'Cannot record payment on a cancelled order.');
      const lockedBalance = round2(lockedOrder.total_amount - lockedOrder.paid_amount);
      if (lockedBalance <= 0) throw new HttpError(400, 'Order is already fully paid.');
      if (payAmount > lockedBalance + 0.01) {
        throw new HttpError(400, `Payment exceeds remaining balance of ₹${lockedBalance}.`);
      }

      const invoice = db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(orderId);
      const openShift = db.prepare(`SELECT id FROM billing_shifts WHERE restaurant_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1`).get(lockedOrder.restaurant_id);

      const existingPending = providerOrderId
        ? db.prepare('SELECT id FROM payments WHERE provider_order_id = ?').get(providerOrderId)
        : null;

      if (existingPending) {
        db.prepare(`
          UPDATE payments
          SET status = 'verified', provider_payment_id = ?, provider_payment_enc = ?, provider_signature = ?,
              verified_by_staff_id = ?, verification_payload = ?, paid_at = datetime('now'), updated_at = datetime('now')
          WHERE id = ?
        `).run(
          providerPaymentId,
          providerPaymentId ? encryptPii(providerPaymentId) : null,
          providerSignature,
          staffId,
          payload ? JSON.stringify(payload) : null,
          existingPending.id
        );
      } else {
        db.prepare(`
          INSERT INTO payments (
            id, order_id, invoice_id, shift_id, provider, amount, status,
            idempotency_key, provider_order_id, provider_payment_id, provider_payment_enc, provider_signature,
            verified_by_staff_id, verification_payload, paid_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        `).run(
          crypto.randomUUID(),
          orderId,
          invoice ? invoice.id : null,
          openShift ? openShift.id : lockedOrder.shift_id,
          provider,
          payAmount,
          idempotencyKey || null,
          providerOrderId,
          providerPaymentId,
          providerPaymentId ? encryptPii(providerPaymentId) : null,
          providerSignature,
          staffId,
          payload ? JSON.stringify(payload) : null
        );
      }

      const sumRow = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = ? AND status = 'verified'`).get(orderId);
      const totalPaid = round2(sumRow.paid);
      const nextPayStatus = totalPaid >= lockedOrder.total_amount ? 'paid' : 'partial';
      const nextOrderStatus = lockedOrder.status === 'Pending' ? 'Confirmed' : lockedOrder.status;

      db.prepare(`
        UPDATE orders
        SET paid_amount = ?, payment_status = ?, payment_method = ?,
            status = ?, confirmed_at = COALESCE(confirmed_at, datetime('now')),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(totalPaid, nextPayStatus, provider, nextOrderStatus, orderId);

      if (lockedOrder.customer_id) {
        db.prepare(`UPDATE customers SET total_spent = total_spent + ?, updated_at = datetime('now') WHERE id = ?`).run(payAmount, lockedOrder.customer_id);
      }

      if (openShift) {
        if (provider === 'cash') {
          db.prepare(`
            UPDATE billing_shifts
            SET total_cash_sales = total_cash_sales + ?, expected_cash = expected_cash + ?
            WHERE id = ?
          `).run(payAmount, payAmount, openShift.id);
        } else {
          db.prepare(`
            UPDATE billing_shifts
            SET total_online_sales = total_online_sales + ?
            WHERE id = ?
          `).run(payAmount, openShift.id);
        }
      }

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const updated = getFullOrder(orderId);
    automations.handlePaymentVerified(updated);
    broadcast('payment.verified', { order: updated });
    return { duplicatePayment: false, order: updated };
  }

  function cookieFlags(req, maxAgeSec = 43200) {
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || process.env.FORCE_HTTPS_COOKIE === 'true';
    return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
  }

  function securityHeaders(extraHeaders = {}) {
    return {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://checkout.razorpay.com https://js.stripe.com; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://api.razorpay.com https://api.stripe.com; frame-src https://api.razorpay.com https://js.stripe.com;",
      ...extraHeaders,
    };
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, securityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    }));
    res.end(body);
  }

  async function readRawBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_048_576) throw new HttpError(413, 'Request payload too large.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function readJsonBody(req) {
    const raw = await readRawBody(req);
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Invalid JSON request body.');
    }
  }

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method.toUpperCase();
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').split(',')[0].trim();

    try {
      // HTTPS redirect enforcement when behind production reverse proxy
      if (process.env.FORCE_HTTPS === 'true' && req.headers['x-forwarded-proto'] === 'http') {
        res.writeHead(301, { Location: `https://${req.headers.host}${req.url}` });
        return res.end();
      }

      // CSRF Origin/Header check on all mutating requests
      if (!verifyCsrfOrigin(req)) {
        return sendJson(res, 403, { error: 'CSRF validation failed.' });
      }

      // ---- SSE Live Stream ----
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, securityHeaders({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        }));
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // ---- Health ----
      if (method === 'GET' && pathname === '/api/health') {
        const rest = getRestaurant();
        const lanOrigin = resolvePublicOrigin(req, rest);
        return sendJson(res, 200, {
          ok: true,
          engine: 'emberpos',
          postgresSchemaReady: fs.existsSync(path.join(__dirname, 'database', 'schema.sql')),
          demoMode: isDemoModeEnabled(),
          lanUrl: lanOrigin,
          restaurant: sanitizeRestaurant(rest),
        });
      }

      // ---- Auth (Rate-limited, bcrypt verified, 15m access + rotating refresh tokens) ----
      if (method === 'POST' && pathname === '/api/auth/login') {
        const limit = loginLimiter(clientIp);
        if (!limit.allowed) {
          return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        }
        const body = await readJsonBody(req);
        const email = validateOptionalEmail(body.email);
        if (body.pin === undefined || body.pin === null) {
          return sendJson(res, 400, { error: 'Staff email and PIN are required.' });
        }
        const rawPin = String(body.pin);
        if (Buffer.byteLength(rawPin, 'utf8') > 72) {
          return sendJson(res, 400, { error: 'Password/PIN exceeds maximum allowed length (72 bytes).' });
        }
        const pin = sanitizeText(rawPin, 72);
        if (!email || !pin) {
          return sendJson(res, 400, { error: 'Staff email and PIN are required.' });
        }
        const staff = db.prepare(`
          SELECT s.*, r.role_key, r.display_name AS role_name
          FROM staff s
          JOIN user_roles r ON r.id = s.role_id
          WHERE lower(s.email) = ? AND s.is_active = 1
        `).get(email);
        if (!staff || !verifyPin(pin, staff.pin_hash)) {
          return sendJson(res, 401, { error: 'Invalid credentials.' });
        }
        if (!staff.pin_hash.startsWith('$2')) {
          db.prepare('UPDATE staff SET pin_hash = ? WHERE id = ?').run(hashPin(pin), staff.id);
        }
        db.prepare(`UPDATE staff SET last_login_at = datetime('now') WHERE id = ?`).run(staff.id);
        const token = createSessionToken(staff);
        const refreshToken = createRefreshTokenRecord(db, staff.id);
        return sendJson(
          res,
          200,
          {
            token,
            refreshToken,
            user: {
              staffId: staff.id,
              fullName: staff.full_name,
              roleKey: staff.role_key,
              roleName: staff.role_name,
            },
          },
          {
            'Set-Cookie': [
              `rms_token=${encodeURIComponent(token)}; ${cookieFlags(req, 900)}`,
              `rms_refresh=${encodeURIComponent(refreshToken)}; ${cookieFlags(req, 604800)}`,
            ],
          }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/refresh') {
        const limit = loginLimiter(clientIp);
        if (!limit.allowed) {
          return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        }
        const body = await readJsonBody(req);
        const rawRefresh = body.refreshToken || parseCookies(req).rms_refresh || '';
        const rotated = rotateRefreshToken(db, rawRefresh);
        if (!rotated) {
          return sendJson(res, 401, { error: 'Refresh token invalid or expired.' });
        }
        return sendJson(
          res,
          200,
          {
            token: rotated.accessToken,
            refreshToken: rotated.refreshToken,
            user: {
              staffId: rotated.staff.id,
              fullName: rotated.staff.full_name,
              roleKey: rotated.staff.role_key,
              roleName: rotated.staff.role_name,
            },
          },
          {
            'Set-Cookie': [
              `rms_token=${encodeURIComponent(rotated.accessToken)}; ${cookieFlags(req, 900)}`,
              `rms_refresh=${encodeURIComponent(rotated.refreshToken)}; ${cookieFlags(req, 604800)}`,
            ],
          }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const rawRefresh = parseCookies(req).rms_refresh || '';
        revokeRefreshToken(db, rawRefresh);
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': [
              `rms_token=; ${cookieFlags(req, 0)}`,
              `rms_refresh=; ${cookieFlags(req, 0)}`,
            ],
          }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/change-pin') {
        const user = parseAuthUser(req);
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
        const limit = loginLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });

        const body = await readJsonBody(req);
        const curRaw = String(body.currentPin ?? '');
        const newRaw = String(body.newPin ?? '');
        if (!curRaw || !newRaw || Buffer.byteLength(curRaw, 'utf8') > 72 || Buffer.byteLength(newRaw, 'utf8') > 72) {
          return sendJson(res, 400, { error: 'PINs must be between 4 and 72 bytes.' });
        }
        const newClean = sanitizeText(newRaw, 72);
        if (newClean.length < 4) {
          return sendJson(res, 400, { error: 'New PIN must be at least 4 characters.' });
        }

        const staff = db.prepare(`
          SELECT s.*, r.role_key, r.display_name AS role_name
          FROM staff s
          JOIN user_roles r ON r.id = s.role_id
          WHERE s.id = ? AND s.is_active = 1
        `).get(user.staffId);
        if (!staff || !verifyPin(curRaw, staff.pin_hash)) {
          return sendJson(res, 401, { error: 'Current PIN is incorrect.' });
        }

        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`UPDATE staff SET pin_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(hashPin(newClean), staff.id);
          db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE staff_id = ? AND revoked_at IS NULL`).run(staff.id);
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        defaultAdminPinActive = hasDefaultAdminPin(db);

        const nextAccess = createSessionToken(staff);
        const nextRefresh = createRefreshTokenRecord(db, staff.id);
        return sendJson(
          res,
          200,
          { ok: true, defaultAdminPinWarning: defaultAdminPinActive },
          {
            'Set-Cookie': [
              `rms_token=${encodeURIComponent(nextAccess)}; ${cookieFlags(req, 900)}`,
              `rms_refresh=${encodeURIComponent(nextRefresh)}; ${cookieFlags(req, 604800)}`,
            ],
          }
        );
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = parseAuthUser(req);
        return sendJson(res, 200, { user, demoMode: isDemoModeEnabled() });
      }

      // ---- Public Customer QR Menu & Slots (Rate-limited + 30s TTL Cache) ----
      if (method === 'GET' && pathname === '/api/public/menu') {
        const limit = publicReadLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });

        const rest = getRestaurant();
        const tableCode = sanitizeText(urlObj.searchParams.get('table') || '', 24);
        const table = tableCode
          ? db.prepare('SELECT id, table_code, table_name, zone, capacity, status FROM tables WHERE restaurant_id = ? AND table_code = ? AND is_active = 1').get(rest.id, tableCode)
          : null;

        if (!menuCache.data || menuCache.expiresAt < Date.now()) {
          menuCache = {
            expiresAt: Date.now() + 30_000,
            data: {
              restaurant: sanitizeRestaurant(rest),
              categories: db.prepare('SELECT id, name, description, sort_order FROM menu_categories WHERE restaurant_id = ? AND is_active = 1 ORDER BY sort_order ASC').all(rest.id),
              items: db.prepare('SELECT id, category_id, name, description, price, tax_rate, dietary_type, prep_minutes, is_available, is_featured FROM menu_items WHERE restaurant_id = ? ORDER BY sort_order ASC, name ASC').all(rest.id),
              coupons: db.prepare('SELECT code, description, discount_type, discount_value, min_order_amount FROM discount_coupons WHERE restaurant_id = ? AND is_active = 1').all(rest.id),
            },
          };
        }
        const slots = db.prepare('SELECT id, slot_date, slot_label, max_slots, booked_count, (max_slots - booked_count) AS remaining, deposit_amount FROM booking_slots WHERE restaurant_id = ? AND is_active = 1 ORDER BY slot_date ASC, slot_label ASC').all(rest.id);
        return sendJson(res, 200, {
          ...menuCache.data,
          table,
          slots,
        });
      }

      if (method === 'GET' && pathname.startsWith('/api/public/qr/')) {
        const limit = publicReadLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const tableCode = sanitizeText(decodeURIComponent(pathname.slice('/api/public/qr/'.length)), 24);
        const rest = getRestaurant();
        const origin = resolvePublicOrigin(req, rest);
        const targetUrl = `${origin}/?view=customer&table=${encodeURIComponent(tableCode)}`;
        const svg = await QRCode.toString(targetUrl, { type: 'svg', margin: 2, width: 240, color: { dark: '#07140F', light: '#FFFFFF' } });
        return sendJson(res, 200, {
          tableCode,
          url: targetUrl,
          origin,
          usesPublicBaseUrl: Boolean(rest?.public_base_url || process.env.PUBLIC_BASE_URL),
          svg,
        });
      }

      // ---- Public Orders (Rate-limited, Idempotent, Sets Ownership Cookie) ----
      if (method === 'POST' && pathname === '/api/public/orders') {
        const limit = orderLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const body = await readJsonBody(req);
        const result = createOrderTransaction({ ...body, source: 'qr_menu' }, null);
        const headers = result.guestAccessToken
          ? { 'Set-Cookie': `rms_guest_token=${encodeURIComponent(result.guestAccessToken)}; ${cookieFlags(req, 86400)}` }
          : {};
        return sendJson(res, result.duplicatePrevented ? 200 : 201, result, headers);
      }

      // GET-only confirmation/tracker with strict ownership check & rate limit (Test Case 3 & 4)
      if (method === 'GET' && pathname.startsWith('/api/public/orders/')) {
        const limit = publicReadLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const code = sanitizeText(decodeURIComponent(pathname.slice('/api/public/orders/'.length)), 80);
        const rawOrder = db.prepare('SELECT id, access_token_hash FROM orders WHERE id = ? OR order_code = ?').get(code, code);
        if (!rawOrder) return sendJson(res, 404, { error: 'Order not found.' });
        const staffUser = parseAuthUser(req);
        if (!verifyGuestOwnership(rawOrder.access_token_hash, req, staffUser)) {
          return sendJson(res, 403, { error: 'Access denied. You do not have permission to view this order.' });
        }
        return sendJson(res, 200, { order: getFullOrder(rawOrder.id) });
      }

      // ---- Atomic Table Slot Bookings (Anti-Overbooking Test Case 2) ----
      if (method === 'POST' && pathname === '/api/public/bookings') {
        const limit = orderLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const body = await readJsonBody(req);
        const result = createSlotBookingTransaction(body);
        const headers = result.guestAccessToken
          ? { 'Set-Cookie': `rms_guest_token=${encodeURIComponent(result.guestAccessToken)}; ${cookieFlags(req, 86400)}` }
          : {};
        return sendJson(res, result.duplicatePrevented ? 200 : 201, result, headers);
      }

      if (method === 'GET' && pathname.startsWith('/api/public/bookings/')) {
        const limit = publicReadLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const code = sanitizeText(decodeURIComponent(pathname.slice('/api/public/bookings/'.length)), 80);
        const rawBooking = db.prepare('SELECT id, access_token_hash FROM table_bookings WHERE id = ? OR booking_code = ?').get(code, code);
        if (!rawBooking) return sendJson(res, 404, { error: 'Booking not found.' });
        const staffUser = parseAuthUser(req);
        if (!verifyGuestOwnership(rawBooking.access_token_hash, req, staffUser)) {
          return sendJson(res, 403, { error: 'Access denied. You do not own this booking.' });
        }
        return sendJson(res, 200, { booking: getBooking(rawBooking.id) });
      }

      // ---- Unified Payments (Official Razorpay + Stripe SDKs, Rate-Limited, Ownership Verified) ----
      if (method === 'POST' && (pathname === '/api/payments/create-order' || pathname === '/api/payments/razorpay/create-order')) {
        const limit = paymentLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });

        const body = await readJsonBody(req);
        const staffUser = parseAuthUser(req);
        const rest = getRestaurant();
        const cfg = getPaymentConfig(rest);
        const gateway = (body.gateway || cfg.activeGateway || 'razorpay').toLowerCase();

        let targetType = 'order';
        let targetRow = null;
        let amountDue = 0;

        if (body.bookingId) {
          targetType = 'booking';
          targetRow = db.prepare('SELECT * FROM table_bookings WHERE id = ? OR booking_code = ?').get(body.bookingId, body.bookingId);
          if (!targetRow) return sendJson(res, 404, { error: 'Booking not found.' });
          if (!verifyGuestOwnership(targetRow.access_token_hash, req, staffUser)) {
            return sendJson(res, 403, { error: 'Access denied.' });
          }
          amountDue = round2(targetRow.deposit_amount);
        } else {
          targetRow = db.prepare('SELECT * FROM orders WHERE id = ? OR order_code = ?').get(body.orderId || '', body.orderId || '');
          if (!targetRow) return sendJson(res, 404, { error: 'Order not found.' });
          if (!verifyGuestOwnership(targetRow.access_token_hash, req, staffUser)) {
            return sendJson(res, 403, { error: 'Access denied.' });
          }
          // Backend calculates payable balance; never trusts frontend amount
          amountDue = round2(targetRow.total_amount - targetRow.paid_amount);
        }

        if (amountDue <= 0) {
          return sendJson(res, 400, { error: 'Nothing left to pay.' });
        }

        const payIdem = sanitizeText(body.idempotencyKey || '', 100);
        if (!payIdem) {
          return sendJson(res, 400, { error: 'Idempotency key is required for payment requests.' });
        }
        const existingPending = db.prepare("SELECT * FROM payments WHERE idempotency_key = ? AND status = 'pending'").get(payIdem);
        if (existingPending && existingPending.provider_order_id) {
          return sendJson(res, 200, {
            gateway,
            testMode: existingPending.provider === 'razorpay' ? !cfg.razorpay.configured : !cfg.stripe.configured,
            id: existingPending.provider_order_id,
            amount: Math.round(amountDue * 100),
            currency: rest.currency_code || 'INR',
            orderId: targetType === 'order' ? targetRow.id : null,
            bookingId: targetType === 'booking' ? targetRow.id : null,
            orderCode: targetRow.order_code || targetRow.booking_code,
            displayAmountInr: amountDue,
            restaurantName: rest.name,
            keyId: cfg.razorpay.keyId,
            publishableKey: cfg.stripe.publishableKey,
          });
        }

        const originUrl = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || `localhost:${port}`}`;
        const retParam = targetType === 'order' ? `view=customer&table=${encodeURIComponent(body.tableCode || 'T1')}&stripe_order=${encodeURIComponent(targetRow.id)}` : 'view=customer';
        const gwOrder = await createGatewayOrder({
          gateway,
          amount: amountDue,
          currency: rest.currency_code || 'INR',
          receipt: targetRow.order_code || targetRow.booking_code,
          idempotencyKey: payIdem,
          checkoutMode: body.checkoutMode === 'hosted' ? 'hosted' : 'intent',
          successUrl: `${originUrl}/?${retParam}&session_id={CHECKOUT_SESSION_ID}`,
          cancelUrl: `${originUrl}/?${retParam}&payment=cancelled`,
          notes: {
            target_type: targetType,
            order_id: targetType === 'order' ? targetRow.id : '',
            booking_id: targetType === 'booking' ? targetRow.id : '',
          },
          config: cfg,
        });

        db.prepare(`
          INSERT INTO payments (id, order_id, booking_id, provider, amount, currency, status, idempotency_key, provider_order_id)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        `).run(
          crypto.randomUUID(),
          targetType === 'order' ? targetRow.id : null,
          targetType === 'booking' ? targetRow.id : null,
          gateway,
          amountDue,
          rest.currency_code || 'INR',
          payIdem,
          gwOrder.id
        );

        return sendJson(res, 200, {
          ...gwOrder,
          orderId: targetType === 'order' ? targetRow.id : null,
          bookingId: targetType === 'booking' ? targetRow.id : null,
          orderCode: targetRow.order_code || targetRow.booking_code,
          displayAmountInr: amountDue,
          restaurantName: rest.name,
          simulatorHint: gwOrder.testMode
            ? { samplePaymentId: gateway === 'stripe' ? gwOrder.id : `pay_sim_${crypto.randomBytes(6).toString('hex')}` }
            : null,
        });
      }

      if (method === 'POST' && pathname === '/api/payments/razorpay/simulate-sign') {
        const rest = getRestaurant();
        const cfg = getPaymentConfig(rest);
        if (cfg.razorpay.configured && cfg.stripe.configured) {
          return sendJson(res, 403, { error: 'Simulator disabled in live gateway mode.' });
        }
        const body = await readJsonBody(req);
        if (body.gateway === 'stripe' && body.paymentIntentId) {
          return sendJson(res, 200, { stripeSignature: signSimulatedStripe(body.paymentIntentId) });
        }
        if (!body.razorpayOrderId || !body.razorpayPaymentId) {
          return sendJson(res, 400, { error: 'Missing required simulator parameters.' });
        }
        return sendJson(res, 200, {
          razorpaySignature: signSimulatedRazorpay(body.razorpayOrderId, body.razorpayPaymentId),
        });
      }

      if (method === 'POST' && (pathname === '/api/payments/verify' || pathname === '/api/payments/razorpay/verify')) {
        const limit = paymentLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });

        const body = await readJsonBody(req);
        const staffUser = parseAuthUser(req);
        const rest = getRestaurant();
        const cfg = getPaymentConfig(rest);
        const gateway = (body.gateway || (body.paymentIntentId ? 'stripe' : 'razorpay')).toLowerCase();

        let targetType = 'order';
        let targetRow = null;
        if (body.bookingId) {
          targetType = 'booking';
          targetRow = db.prepare('SELECT * FROM table_bookings WHERE id = ? OR booking_code = ?').get(body.bookingId, body.bookingId);
        } else {
          targetRow = db.prepare('SELECT * FROM orders WHERE id = ? OR order_code = ?').get(body.orderId || '', body.orderId || '');
        }
        if (!targetRow) return sendJson(res, 404, { error: 'Order or booking not found.' });
        if (!verifyGuestOwnership(targetRow.access_token_hash, req, staffUser)) {
          return sendJson(res, 403, { error: 'Access denied.' });
        }

        const expectedAmount = targetType === 'booking'
          ? round2(targetRow.deposit_amount)
          : round2(targetRow.total_amount - targetRow.paid_amount);
        const gwOrderId = gateway === 'stripe' ? (body.paymentIntentId || body.sessionId) : body.razorpayOrderId;
        let gwPaymentId = gateway === 'stripe' ? (body.paymentIntentId || body.sessionId) : body.razorpayPaymentId;

        if (gateway === 'stripe') {
          const check = await verifyStripePaymentOfficial({
            paymentIntentId: body.paymentIntentId,
            sessionId: body.sessionId,
            expectedAmountMinor: Math.round(expectedAmount * 100),
            signature: body.stripeSignature,
            config: cfg,
          });
          if (!check.valid) return sendJson(res, 400, { error: check.reason || 'Stripe verification failed.' });
          if (check.paymentIntentId) gwPaymentId = check.paymentIntentId;
        } else {
          const check = verifyRazorpaySignatureOfficial({
            razorpayOrderId: body.razorpayOrderId,
            razorpayPaymentId: body.razorpayPaymentId,
            razorpaySignature: body.razorpaySignature,
            config: cfg,
          });
          if (!check.valid) {
            db.prepare(`UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = datetime('now') WHERE provider_order_id = ?`).run(check.reason, body.razorpayOrderId || '');
            return sendJson(res, 400, { error: check.reason || 'Payment verification failed.' });
          }
        }

        const pendingPay = db.prepare('SELECT amount FROM payments WHERE provider_order_id = ?').get(gwOrderId || '');
        const payAmt = pendingPay ? pendingPay.amount : expectedAmount;

        try {
          const result = recordVerifiedPayment({
            orderId: targetType === 'order' ? targetRow.id : null,
            bookingId: targetType === 'booking' ? targetRow.id : null,
            provider: gateway,
            amount: payAmt,
            providerOrderId: gwOrderId,
            providerPaymentId: gwPaymentId,
            providerSignature: body.razorpaySignature || body.stripeSignature || null,
            payload: { verifiedAt: new Date().toISOString() },
          });
          return sendJson(res, 200, result);
        } catch (confirmErr) {
          // Compensation rule: never keep money without confirming booking/order
          const refundRes = await attemptGatewayRefund({
            gateway,
            paymentId: gwPaymentId,
            amountMinor: Math.round(payAmt * 100),
            config: cfg,
            reason: 'Order/booking confirmation failed',
          });
          if (pendingPay) {
            db.prepare(`UPDATE payments SET status = ?, failure_reason = ? WHERE provider_order_id = ?`).run(
              refundRes.refunded ? 'refunded' : 'needs_manual_review',
              'Post-payment confirmation failed',
              gwOrderId
            );
          }
          console.error('[Payment Compensation]', confirmErr.message);
          return sendJson(res, 409, { error: 'Booking confirmation failed; payment has been queued for refund/review.' });
        }
      }

      if (method === 'POST' && pathname === '/api/webhooks/razorpay') {
        const raw = await readRawBody(req);
        const rest = getRestaurant();
        const cfg = getPaymentConfig(rest);
        if (!verifyRazorpayWebhookOfficial(raw, req.headers['x-razorpay-signature'], cfg.razorpay.webhookSecret)) {
          return sendJson(res, 401, { error: 'Invalid webhook signature.' });
        }
        const event = JSON.parse(raw);
        if (event.event === 'payment.captured') {
          const payEntity = event.payload?.payment?.entity;
          const orderId = payEntity?.notes?.order_id || null;
          const bookingId = payEntity?.notes?.booking_id || null;
          if (orderId || bookingId) {
            recordVerifiedPayment({
              orderId,
              bookingId,
              provider: 'razorpay',
              amount: round2((payEntity.amount || 0) / 100),
              providerOrderId: payEntity.order_id,
              providerPaymentId: payEntity.id,
              providerSignature: String(req.headers['x-razorpay-signature']),
              payload: { webhookEvent: event.event },
            });
          }
        }
        return sendJson(res, 200, { received: true });
      }

      if (method === 'POST' && pathname === '/api/webhooks/stripe') {
        const raw = await readRawBody(req);
        const rest = getRestaurant();
        const cfg = getPaymentConfig(rest);
        let event;
        try {
          event = verifyStripeWebhookOfficial(raw, req.headers['stripe-signature'], cfg.stripe.webhookSecret, cfg.stripe.secretKey);
        } catch {
          return sendJson(res, 401, { error: 'Invalid Stripe webhook signature.' });
        }
        if (event?.type === 'payment_intent.succeeded') {
          const pi = event.data.object;
          const orderId = pi.metadata?.order_id || null;
          const bookingId = pi.metadata?.booking_id || null;
          if (orderId || bookingId) {
            recordVerifiedPayment({
              orderId,
              bookingId,
              provider: 'stripe',
              amount: round2((pi.amount_received || 0) / 100),
              providerOrderId: pi.id,
              providerPaymentId: pi.id,
              payload: { webhookEvent: event.type },
            });
          }
        } else if (event?.type === 'checkout.session.completed') {
          const sess = event.data.object;
          if (sess.payment_status === 'paid') {
            const orderId = sess.metadata?.order_id || null;
            const bookingId = sess.metadata?.booking_id || null;
            if (orderId || bookingId) {
              recordVerifiedPayment({
                orderId,
                bookingId,
                provider: 'stripe',
                amount: round2((sess.amount_total || 0) / 100),
                providerOrderId: sess.id,
                providerPaymentId: typeof sess.payment_intent === 'string' ? sess.payment_intent : sess.id,
                payload: { webhookEvent: event.type },
              });
            }
          }
        }
        return sendJson(res, 200, { received: true });
      }

      // ---- Protected Staff / POS / Kitchen / Admin Routes ----
      const user = parseAuthUser(req);
      if (pathname.startsWith('/api/staff/')) {
        if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
      }

      if (method === 'GET' && pathname === '/api/staff/overview') {
        const rest = getRestaurant();
        const tables = db.prepare('SELECT * FROM tables WHERE restaurant_id = ? ORDER BY table_code ASC').all(rest.id);
        const categories = db.prepare('SELECT * FROM menu_categories WHERE restaurant_id = ? ORDER BY sort_order ASC').all(rest.id);
        const menuItems = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY sort_order ASC, name ASC').all(rest.id);
        const coupons = db.prepare('SELECT * FROM discount_coupons WHERE restaurant_id = ? ORDER BY created_at DESC').all(rest.id);
        const orders = getFullOrdersBatch(rest.id, 120);
        const activeShift = db.prepare(`
          SELECT bs.*, s.full_name AS staff_name
          FROM billing_shifts bs
          JOIN staff s ON s.id = bs.staff_id
          WHERE bs.restaurant_id = ? AND bs.status = 'open'
          ORDER BY bs.opened_at DESC LIMIT 1
        `).get(rest.id);
        const recentShifts = db.prepare(`
          SELECT bs.*, s.full_name AS staff_name
          FROM billing_shifts bs
          JOIN staff s ON s.id = bs.staff_id
          WHERE bs.restaurant_id = ?
          ORDER BY bs.opened_at DESC LIMIT 15
        `).all(rest.id);
        const cashMovements = activeShift
          ? db.prepare('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY created_at DESC').all(activeShift.id)
          : [];
        const customersRaw = db.prepare(`
          SELECT c.id, c.full_name, c.phone, c.phone_enc, c.total_orders, c.total_spent, c.last_visit_at,
                 COALESCE(wc.marketing_opt_in, 0) AS marketing_opt_in, COALESCE(wc.transactional_opt_in, 1) AS transactional_opt_in
          FROM customers c
          LEFT JOIN whatsapp_consents wc ON wc.customer_id = c.id
          WHERE c.restaurant_id = ?
          ORDER BY c.last_visit_at DESC, c.created_at DESC
        `).all(rest.id);
        const customers = customersRaw.map(c => ({
          id: c.id,
          full_name: c.full_name,
          phone: hasRole(user, ['cashier']) ? (decryptPii(c.phone_enc) || c.phone) : c.phone,
          total_orders: c.total_orders,
          total_spent: c.total_spent,
          last_visit_at: c.last_visit_at,
          marketing_opt_in: c.marketing_opt_in,
          transactional_opt_in: c.transactional_opt_in,
        }));
        const automationRuns = automations.getRecentRuns(40);
        const whatsappLogsRaw = db.prepare('SELECT id, message_type, template_name, status, recipient_phone, created_at FROM whatsapp_message_logs ORDER BY created_at DESC LIMIT 40').all();
        const whatsappLogs = whatsappLogsRaw.map(w => ({
          ...w,
          recipient_phone: maskPhone(decryptPii(w.recipient_phone) || w.recipient_phone),
        }));
        const slots = db.prepare('SELECT * FROM booking_slots WHERE restaurant_id = ? ORDER BY slot_date ASC, slot_label ASC').all(rest.id);
        const bookings = db.prepare('SELECT id FROM table_bookings WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 40').all(rest.id).map(b => getBooking(b.id));
        const backups = fs.existsSync(backupDir)
          ? fs.readdirSync(backupDir).filter(f => f.endsWith('.sqlite')).sort().reverse().slice(0, 10)
          : [];
        const topDishes = db.prepare(`
          SELECT oi.item_name, oi.dietary_type,
                 SUM(oi.quantity) AS qty_sold,
                 ROUND(COALESCE(SUM(oi.line_total), 0), 2) AS revenue
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE o.restaurant_id = ? AND o.status != 'Cancelled'
          GROUP BY oi.item_name, oi.dietary_type
          ORDER BY qty_sold DESC, revenue DESC
          LIMIT 5
        `).all(rest.id);
        const voidRow = db.prepare(`
          SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(total_amount), 0), 2) AS amount
          FROM orders
          WHERE restaurant_id = ? AND status = 'Cancelled'
        `).get(rest.id);
        const voidAudit = { count: Number(voidRow?.count || 0), amount: round2(voidRow?.amount || 0) };
        const staffMembers = hasRole(user, ['admin'])
          ? db.prepare(`
              SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.last_login_at, s.created_at,
                     r.role_key, r.display_name AS role_name
              FROM staff s
              JOIN user_roles r ON r.id = s.role_id
              WHERE s.restaurant_id = ?
              ORDER BY s.created_at ASC
            `).all(rest.id)
          : [];

        return sendJson(res, 200, {
          restaurant: sanitizeRestaurant(rest),
          lanUrl: resolvePublicOrigin(req),
          tables,
          categories,
          menuItems,
          coupons,
          orders,
          activeShift,
          recentShifts,
          cashMovements,
          customers,
          automationRuns,
          whatsappLogs,
          slots,
          bookings,
          backups,
          topDishes,
          voidAudit,
          staffMembers,
          defaultAdminPinWarning: hasRole(user, ['admin']) ? defaultAdminPinActive : false,
        });
      }

      if (method === 'POST' && pathname === '/api/staff/orders') {
        if (!hasRole(user, ['cashier', 'waiter'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const limit = orderLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });
        const body = await readJsonBody(req);
        const result = createOrderTransaction({ ...body, source: body.source || 'pos', autoConfirm: body.autoConfirm ?? true }, user);
        return sendJson(res, result.duplicatePrevented ? 200 : 201, result);
      }

      if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/items$/)) {
        if (!hasRole(user, ['cashier', 'waiter'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
        const body = await readJsonBody(req);
        const result = appendOrderItemsTransaction(orderId, body, user);
        return sendJson(res, 200, result);
      }

      if (method === 'PATCH' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/status$/)) {
        if (!hasRole(user, ['kitchen', 'cashier', 'waiter'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
        const { status, cancelReason } = await readJsonBody(req);
        const valid = ['Pending', 'Confirmed', 'Preparing', 'Ready', 'Served', 'Cancelled'];
        if (!valid.includes(status)) return sendJson(res, 400, { error: 'Invalid order status.' });
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        if (!order) return sendJson(res, 404, { error: 'Order not found.' });

        const cleanReason = cancelReason ? sanitizeText(cancelReason, 200) : null;
        if (status === 'Confirmed') {
          db.prepare(`UPDATE orders SET status = 'Confirmed', confirmed_at = COALESCE(confirmed_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`).run(orderId);
        } else if (status === 'Preparing') {
          db.prepare(`UPDATE orders SET status = 'Preparing', preparing_at = COALESCE(preparing_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`).run(orderId);
        } else if (status === 'Ready') {
          db.prepare(`UPDATE orders SET status = 'Ready', ready_at = COALESCE(ready_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`).run(orderId);
        } else if (status === 'Served') {
          db.prepare(`UPDATE orders SET status = 'Served', served_at = COALESCE(served_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`).run(orderId);
        } else if (status === 'Cancelled') {
          db.prepare(`UPDATE orders SET status = 'Cancelled', cancel_reason = COALESCE(?, cancel_reason), cancelled_at = COALESCE(cancelled_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`).run(cleanReason, orderId);
        } else {
          db.prepare(`UPDATE orders SET status = 'Pending', updated_at = datetime('now') WHERE id = ?`).run(orderId);
        }

        db.prepare(`UPDATE order_items SET kitchen_status = ? WHERE order_id = ?`).run(status === 'Confirmed' ? 'Pending' : status, orderId);
        db.prepare(`UPDATE kot_tickets SET status = ?, updated_at = datetime('now') WHERE order_id = ?`).run(
          status === 'Pending' || status === 'Confirmed' ? 'Queued' : status,
          orderId
        );

        if ((status === 'Served' || status === 'Cancelled') && order.table_id) {
          const otherActive = db.prepare(`SELECT id FROM orders WHERE table_id = ? AND id <> ? AND status NOT IN ('Served', 'Cancelled') LIMIT 1`).get(order.table_id, orderId);
          if (!otherActive) {
            db.prepare(`UPDATE tables SET status = 'available', updated_at = datetime('now') WHERE id = ?`).run(order.table_id);
          }
        }

        const updated = getFullOrder(orderId);
        automations.handleOrderStatusChanged(updated);
        broadcast('order.updated', { order: updated });
        return sendJson(res, 200, { order: updated });
      }

      if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/pay$/)) {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Only Cashiers or Admins can record payments.' });
        const limit = paymentLimiter(clientIp);
        if (!limit.allowed) return sendJson(res, 429, { error: limit.message }, { 'Retry-After': String(limit.retryAfterSec) });

        const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
        const { provider = 'cash', amount, referenceId = null, idempotencyKey = null } = await readJsonBody(req);
        if (!['cash', 'upi_counter', 'card_counter'].includes(provider)) {
          return sendJson(res, 400, { error: 'Unsupported counter payment provider.' });
        }
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        if (!order) return sendJson(res, 404, { error: 'Order not found.' });

        const balance = round2(order.total_amount - order.paid_amount);
        const payAmt = amount ? validatePositiveNumber(amount, 'Amount', { min: 0.01, max: Math.max(0.01, balance + 0.01) }) : balance;
        if (payAmt <= 0 || payAmt > balance + 0.01) {
          return sendJson(res, 400, { error: `Amount must be between ₹0.01 and ₹${balance}.` });
        }

        const result = recordVerifiedPayment({
          orderId,
          provider,
          amount: payAmt,
          idempotencyKey: idempotencyKey ? sanitizeText(idempotencyKey, 100) : null,
          providerPaymentId: referenceId ? sanitizeText(referenceId, 80) : `${provider}_${crypto.randomBytes(6).toString('hex')}`,
          staffId: user.staffId,
          payload: { collectedBy: user.fullName },
        });
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/void$/)) {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Only Cashiers or Admins can void invoices.' });
        const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
        const { reason } = await readJsonBody(req);
        const cleanReason = sanitizeText(reason, 200);
        if (cleanReason.length < 3) return sendJson(res, 400, { error: 'Void/refund reason is required (min 3 characters).' });

        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`UPDATE orders SET status = 'Cancelled', payment_status = 'refunded', cancel_reason = ?, cancelled_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(cleanReason, orderId);
          db.prepare(`UPDATE invoices SET status = 'void' WHERE order_id = ?`).run(orderId);
          db.prepare(`UPDATE payments SET status = 'refunded', updated_at = datetime('now') WHERE order_id = ? AND status = 'verified'`).run(orderId);
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        const updated = getFullOrder(orderId);
        broadcast('order.updated', { order: updated });
        return sendJson(res, 200, { order: updated });
      }

      if (method === 'POST' && pathname === '/api/staff/menu/items') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const name = sanitizeText(b.name, 160);
        if (!name) return sendJson(res, 400, { error: 'Dish name is required.' });
        const price = validatePositiveNumber(b.price, 'Price', { min: 0, max: 100000 });
        const taxRate = validatePositiveNumber(b.taxRate ?? 5, 'GST %', { min: 0, max: 40 });
        const prepMinutes = validatePositiveNumber(b.prepMinutes ?? 15, 'Prep minutes', { min: 1, max: 240 });
        const dietaryType = ['veg', 'non_veg', 'egg', 'vegan'].includes(b.dietaryType) ? b.dietaryType : 'veg';

        const id = crypto.randomUUID();
        db.prepare(`
          INSERT INTO menu_items (id, restaurant_id, category_id, sku, name, description, price, tax_rate, dietary_type, prep_minutes, is_available, is_featured)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, rest.id, sanitizeText(b.categoryId, 64), sanitizeText(b.sku || `SKU-${crypto.randomBytes(2).toString('hex')}`, 40), name, sanitizeText(b.description || '', 300), price, taxRate, dietaryType, prepMinutes, b.isAvailable === false ? 0 : 1, b.isFeatured ? 1 : 0);
        invalidateMenuCache();
        broadcast('menu.updated', { id });
        return sendJson(res, 201, { item: db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id) });
      }

      if (method === 'PATCH' && pathname.startsWith('/api/staff/menu/items/')) {
        if (!hasRole(user, ['kitchen', 'admin'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/menu/items/'.length)), 64);
        const b = await readJsonBody(req);
        const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
        if (!item) return sendJson(res, 404, { error: 'Menu item not found.' });
        if (user.roleKey !== 'admin' && (b.price !== undefined || b.name !== undefined || b.taxRate !== undefined || b.categoryId !== undefined)) {
          return sendJson(res, 403, { error: 'Only Admin can change dish prices, names, or GST.' });
        }
        const dietary = b.dietaryType !== undefined && ['veg', 'non_veg', 'egg', 'vegan'].includes(b.dietaryType)
          ? b.dietaryType
          : null;
        db.prepare(`
          UPDATE menu_items
          SET name = COALESCE(?, name),
              description = COALESCE(?, description),
              category_id = COALESCE(?, category_id),
              dietary_type = COALESCE(?, dietary_type),
              price = COALESCE(?, price),
              tax_rate = COALESCE(?, tax_rate),
              prep_minutes = COALESCE(?, prep_minutes),
              is_available = COALESCE(?, is_available),
              updated_at = datetime('now')
          WHERE id = ?
        `).run(
          b.name !== undefined ? sanitizeText(b.name, 160) : null,
          b.description !== undefined ? sanitizeText(b.description, 300) : null,
          b.categoryId !== undefined ? sanitizeText(b.categoryId, 64) : null,
          dietary,
          b.price !== undefined ? validatePositiveNumber(b.price, 'Price', { min: 0, max: 100000 }) : null,
          b.taxRate !== undefined ? validatePositiveNumber(b.taxRate, 'GST %', { min: 0, max: 40 }) : null,
          b.prepMinutes !== undefined ? validatePositiveNumber(b.prepMinutes, 'Prep minutes', { min: 1, max: 240 }) : null,
          b.isAvailable !== undefined ? (b.isAvailable ? 1 : 0) : null,
          id
        );
        invalidateMenuCache();
        broadcast('menu.updated', { id });
        return sendJson(res, 200, { item: db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id) });
      }

      if (method === 'POST' && pathname === '/api/staff/tables') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const code = sanitizeText(b.tableCode, 24).toUpperCase();
        if (!code) return sendJson(res, 400, { error: 'Table code is required.' });
        const id = crypto.randomUUID();
        db.prepare(`
          INSERT INTO tables (id, restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'available')
        `).run(id, rest.id, code, sanitizeText(b.tableName || `Table ${code}`, 80), sanitizeText(b.zone || 'Main Hall', 60), validatePositiveNumber(b.capacity || 4, 'Capacity', { min: 1, max: 40 }), crypto.randomBytes(12).toString('hex'));
        broadcast('table.updated', { id });
        return sendJson(res, 201, { table: db.prepare('SELECT * FROM tables WHERE id = ?').get(id) });
      }

      if (method === 'PATCH' && pathname.startsWith('/api/staff/tables/')) {
        if (!hasRole(user, ['cashier', 'waiter'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/tables/'.length)), 64);
        const { status } = await readJsonBody(req);
        if (!['available', 'occupied', 'billing', 'reserved'].includes(status)) return sendJson(res, 400, { error: 'Invalid table status.' });
        db.prepare(`UPDATE tables SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, id);
        broadcast('table.updated', { id, status });
        return sendJson(res, 200, { table: db.prepare('SELECT * FROM tables WHERE id = ?').get(id) });
      }

      if (method === 'POST' && pathname === '/api/staff/shifts/open') {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Cashier or Admin required.' });
        const rest = getRestaurant();
        const already = db.prepare(`SELECT id FROM billing_shifts WHERE restaurant_id = ? AND status = 'open'`).get(rest.id);
        if (already) return sendJson(res, 400, { error: 'An active shift is already open.' });
        const { openingFloat = 0 } = await readJsonBody(req);
        const fl = round2(validatePositiveNumber(openingFloat, 'Opening float', { min: 0, max: 500000 }));
        const id = crypto.randomUUID();
        db.prepare(`INSERT INTO billing_shifts (id, restaurant_id, staff_id, status, opening_float, expected_cash) VALUES (?, ?, ?, 'open', ?, ?)`).run(id, rest.id, user.staffId, fl, fl);
        return sendJson(res, 201, { shift: db.prepare('SELECT * FROM billing_shifts WHERE id = ?').get(id) });
      }

      if (method === 'POST' && pathname === '/api/staff/shifts/cash-movement') {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Cashier or Admin required.' });
        const rest = getRestaurant();
        const shift = db.prepare(`SELECT * FROM billing_shifts WHERE restaurant_id = ? AND status = 'open' LIMIT 1`).get(rest.id);
        if (!shift) return sendJson(res, 400, { error: 'No open shift found.' });
        const { movementType, amount, reason } = await readJsonBody(req);
        const amt = round2(validatePositiveNumber(amount, 'Amount', { min: 0.01, max: 500000 }));
        const cleanReason = sanitizeText(reason, 200);
        if (!['cash_in', 'cash_out', 'expense'].includes(movementType) || !cleanReason) {
          return sendJson(res, 400, { error: 'Valid movementType, amount, and reason are required.' });
        }
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`INSERT INTO cash_movements (id, shift_id, staff_id, movement_type, amount, reason) VALUES (?, ?, ?, ?, ?, ?)`).run(crypto.randomUUID(), shift.id, user.staffId, movementType, amt, cleanReason);
          const delta = movementType === 'cash_in' ? amt : -amt;
          const expInc = movementType === 'expense' ? amt : 0;
          db.prepare(`UPDATE billing_shifts SET expected_cash = expected_cash + ?, total_expenses = total_expenses + ? WHERE id = ?`).run(delta, expInc, shift.id);
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        return sendJson(res, 201, { shift: db.prepare('SELECT * FROM billing_shifts WHERE id = ?').get(shift.id) });
      }

      if (method === 'POST' && pathname === '/api/staff/shifts/close') {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Cashier or Admin required.' });
        const rest = getRestaurant();
        const shift = db.prepare(`SELECT * FROM billing_shifts WHERE restaurant_id = ? AND status = 'open' LIMIT 1`).get(rest.id);
        if (!shift) return sendJson(res, 400, { error: 'No open shift to close.' });
        const { actualCash, notes = '' } = await readJsonBody(req);
        const actual = round2(validatePositiveNumber(actualCash, 'Actual cash', { min: 0, max: 1000000 }));
        const variance = round2(actual - shift.expected_cash);
        db.prepare(`UPDATE billing_shifts SET status = 'closed', actual_cash = ?, cash_variance = ?, notes = ?, closed_at = datetime('now') WHERE id = ?`).run(actual, variance, sanitizeText(notes, 300), shift.id);
        return sendJson(res, 200, { shift: db.prepare('SELECT * FROM billing_shifts WHERE id = ?').get(shift.id) });
      }

      if (method === 'GET' && pathname === '/api/staff/reports/gst-csv') {
        if (!hasRole(user, ['cashier'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const rows = db.prepare(`
          SELECT i.invoice_number, i.issued_at, o.order_code, o.order_type, o.status AS order_status,
                 o.payment_status, o.payment_method, i.customer_name, i.customer_phone, i.customer_gstin,
                 i.subtotal, i.discount_amount, i.cgst_amount, i.sgst_amount, i.service_charge_amount,
                 i.packaging_charge, i.round_off, i.grand_total
          FROM invoices i
          JOIN orders o ON o.id = i.order_id
          ORDER BY i.issued_at DESC
        `).all();
        const header = [
          'Invoice Number', 'Issued At', 'Order Code', 'Order Type', 'Order Status',
          'Payment Status', 'Payment Method', 'Customer Name', 'Phone', 'Customer GSTIN',
          'Subtotal', 'Discount', 'CGST', 'SGST', 'Service Charge', 'Packaging', 'Round Off', 'Grand Total',
        ];
        const escapeCsv = (v) => {
          const s = String(v ?? '');
          const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
          return `"${safe.replace(/"/g, '""')}"`;
        };
        const csvLines = [header.map(escapeCsv).join(',')];
        for (const r of rows) {
          const phone = decryptPii(r.customer_phone) || r.customer_phone;
          csvLines.push([
            r.invoice_number, r.issued_at, r.order_code, r.order_type, r.order_status,
            r.payment_status, r.payment_method, r.customer_name, phone, r.customer_gstin,
            r.subtotal, r.discount_amount, r.cgst_amount, r.sgst_amount, r.service_charge_amount,
            r.packaging_charge, r.round_off, r.grand_total,
          ].map(escapeCsv).join(','));
        }
        res.writeHead(200, securityHeaders({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="gst-sales-report.csv"',
        }));
        return res.end(csvLines.join('\n'));
      }

      if (method === 'PATCH' && pathname === '/api/staff/settings') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const webhookUrl = b.n8n_webhook_base_url !== undefined ? validateWebhookUrl(b.n8n_webhook_base_url) : null;
        const publicBaseUrl = b.public_base_url !== undefined ? validateOptionalPublicUrl(b.public_base_url) : null;
        const gw = b.payment_gateway && ['razorpay', 'stripe'].includes(b.payment_gateway) ? b.payment_gateway : null;

        const encKeySecret = b.razorpay_key_secret ? encryptPii(sanitizeText(b.razorpay_key_secret, 160)) : null;
        const encWebhookSecret = b.razorpay_webhook_secret ? encryptPii(sanitizeText(b.razorpay_webhook_secret, 160)) : null;

        db.prepare(`
          UPDATE restaurants
          SET name = COALESCE(?, name),
              legal_name = COALESCE(?, legal_name),
              gstin = COALESCE(?, gstin),
              fssai_number = COALESCE(?, fssai_number),
              phone = COALESCE(?, phone),
              address = COALESCE(?, address),
              default_cgst_rate = COALESCE(?, default_cgst_rate),
              default_sgst_rate = COALESCE(?, default_sgst_rate),
              default_service_charge_rate = COALESCE(?, default_service_charge_rate),
              tax_inclusive = COALESCE(?, tax_inclusive),
              receipt_footer = COALESCE(?, receipt_footer),
              payment_gateway = COALESCE(?, payment_gateway),
              razorpay_key_id = COALESCE(?, razorpay_key_id),
              razorpay_key_secret = CASE WHEN ? IS NOT NULL AND ? <> '' THEN ? ELSE razorpay_key_secret END,
              razorpay_webhook_secret = CASE WHEN ? IS NOT NULL AND ? <> '' THEN ? ELSE razorpay_webhook_secret END,
              n8n_webhook_base_url = COALESCE(?, n8n_webhook_base_url),
              public_base_url = COALESCE(?, public_base_url),
              updated_at = datetime('now')
          WHERE id = ?
        `).run(
          b.name !== undefined ? sanitizeText(b.name, 160) : null,
          b.legal_name !== undefined ? sanitizeText(b.legal_name, 200) : null,
          b.gstin !== undefined ? sanitizeText(b.gstin, 32) : null,
          b.fssai_number !== undefined ? sanitizeText(b.fssai_number, 32) : null,
          b.phone !== undefined ? sanitizeText(b.phone, 32) : null,
          b.address !== undefined ? sanitizeText(b.address, 300) : null,
          b.default_cgst_rate !== undefined ? validatePositiveNumber(b.default_cgst_rate, 'CGST %', { min: 0, max: 25 }) : null,
          b.default_sgst_rate !== undefined ? validatePositiveNumber(b.default_sgst_rate, 'SGST %', { min: 0, max: 25 }) : null,
          b.default_service_charge_rate !== undefined ? validatePositiveNumber(b.default_service_charge_rate, 'Service %', { min: 0, max: 30 }) : null,
          b.tax_inclusive !== undefined ? (b.tax_inclusive ? 1 : 0) : null,
          b.receipt_footer !== undefined ? sanitizeText(b.receipt_footer, 300) : null,
          gw,
          b.razorpay_key_id !== undefined ? sanitizeText(b.razorpay_key_id, 120) : null,
          encKeySecret, encKeySecret, encKeySecret,
          encWebhookSecret, encWebhookSecret, encWebhookSecret,
          webhookUrl,
          publicBaseUrl,
          rest.id
        );
        invalidateMenuCache();
        return sendJson(res, 200, { restaurant: sanitizeRestaurant(getRestaurant()) });
      }

      if (method === 'POST' && pathname === '/api/staff/handover-reset') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const curRaw = String(b.currentPin ?? '');
        if (!curRaw || Buffer.byteLength(curRaw, 'utf8') > 72) {
          return sendJson(res, 400, { error: 'Confirm your current Admin PIN first.' });
        }
        const adminRow = db.prepare(`SELECT * FROM staff WHERE id = ? AND is_active = 1`).get(user.staffId);
        if (!adminRow || !verifyPin(curRaw, adminRow.pin_hash)) {
          return sendJson(res, 401, { error: 'Current Admin PIN is incorrect.' });
        }

        const rest = getRestaurant();
        const nextName = b.restaurantName ? sanitizeText(b.restaurantName, 160) : rest.name;
        const nextOwnerName = b.ownerName ? sanitizeText(b.ownerName, 120) : adminRow.full_name;
        const nextOwnerEmail = b.ownerEmail ? validateOptionalEmail(b.ownerEmail) : adminRow.email;
        const nextPublicUrl = b.publicBaseUrl !== undefined ? validateOptionalPublicUrl(b.publicBaseUrl) : (rest.public_base_url || '');

        let nextPinHash = null;
        if (b.newPin && String(b.newPin).length > 0) {
          const newRaw = String(b.newPin);
          if (Buffer.byteLength(newRaw, 'utf8') > 72) return sendJson(res, 400, { error: 'New PIN exceeds 72 bytes.' });
          const cleanNew = sanitizeText(newRaw, 72);
          if (cleanNew.length < 4) return sendJson(res, 400, { error: 'New PIN must be at least 4 characters.' });
          nextPinHash = hashPin(cleanNew);
        }

        if (nextOwnerEmail && nextOwnerEmail !== adminRow.email) {
          const collision = db.prepare('SELECT id FROM staff WHERE lower(email) = ? AND id <> ?').get(nextOwnerEmail, adminRow.id);
          if (collision) return sendJson(res, 409, { error: 'That email already belongs to another staff member.' });
        }

        // Safety first: always snapshot the DB before resetting sample transactions
        let safetyBackup = null;
        if (fs.existsSync(dbPath)) {
          safetyBackup = runBackup({ dbPath, backupDir, label: 'pre-handover' }).fileName;
        }

        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`
            UPDATE restaurants
            SET name = ?, public_base_url = ?, receipt_footer = 'Thank you for dining with us! Visit again.', updated_at = datetime('now')
            WHERE id = ?
          `).run(nextName, nextPublicUrl, rest.id);

          db.prepare(`
            UPDATE staff
            SET full_name = ?, email = ?, pin_hash = COALESCE(?, pin_hash), updated_at = datetime('now')
            WHERE id = ?
          `).run(nextOwnerName, nextOwnerEmail, nextPinHash, adminRow.id);

          if (b.clearDemoOrders !== false) {
            db.prepare(`DELETE FROM cash_movements WHERE shift_id IN (SELECT id FROM billing_shifts WHERE restaurant_id = ?)`).run(rest.id);
            db.prepare(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?) OR booking_id IN (SELECT id FROM table_bookings WHERE restaurant_id = ?)`).run(rest.id, rest.id);
            db.prepare(`DELETE FROM kot_tickets WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?)`).run(rest.id);
            db.prepare(`DELETE FROM invoices WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?)`).run(rest.id);
            db.prepare(`DELETE FROM orders WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`DELETE FROM table_bookings WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`UPDATE booking_slots SET booked_count = 0 WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`DELETE FROM billing_shifts WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`DELETE FROM customers WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`DELETE FROM automation_runs WHERE workflow_key IS NOT NULL`).run();
            db.prepare(`DELETE FROM whatsapp_message_logs WHERE id IS NOT NULL`).run();
            db.prepare(`UPDATE tables SET status = 'available' WHERE restaurant_id = ?`).run(rest.id);
            db.prepare(`UPDATE counters SET seq_value = 0 WHERE counter_key IN ('order', 'invoice', 'kot')`).run();
          }

          if (nextPinHash) {
            db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE staff_id = ? AND revoked_at IS NULL`).run(adminRow.id);
          }
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        invalidateMenuCache();
        defaultAdminPinActive = hasDefaultAdminPin(db);

        return sendJson(res, 200, {
          ok: true,
          backupCreated: safetyBackup,
          restaurant: sanitizeRestaurant(getRestaurant()),
          defaultAdminPinWarning: defaultAdminPinActive,
        });
      }

      if (method === 'POST' && pathname === '/api/staff/marketing/run') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const result = automations.runMarketingCampaign({
          campaignName: sanitizeText(b.campaignName || 'Monthly Chef Special Offer', 160),
          templateName: sanitizeText(b.templateName || 'rms_monthly_promo', 120),
          messagePreview: sanitizeText(b.messagePreview || 'Enjoy 15% off this weekend!', 300),
        });
        return sendJson(res, 201, { campId: result.campId, recipientCount: result.recipientCount });
      }

      if (method === 'POST' && pathname === '/api/staff/coupons') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const code = sanitizeText(b.code, 40).toUpperCase();
        if (!code) return sendJson(res, 400, { error: 'Coupon code is required.' });
        db.prepare(`
          INSERT INTO discount_coupons (id, restaurant_id, code, description, discount_type, discount_value, min_order_amount, max_discount_amount)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          crypto.randomUUID(),
          rest.id,
          code,
          sanitizeText(b.description || '', 200),
          b.discountType === 'flat' ? 'flat' : 'percent',
          validatePositiveNumber(b.discountValue || 10, 'Discount value', { min: 0.01, max: 50000 }),
          validatePositiveNumber(b.minOrderAmount || 0, 'Min order', { min: 0, max: 100000 }),
          b.maxDiscountAmount ? validatePositiveNumber(b.maxDiscountAmount, 'Max discount', { min: 1, max: 50000 }) : null
        );
        invalidateMenuCache();
        return sendJson(res, 201, { coupons: db.prepare('SELECT * FROM discount_coupons WHERE restaurant_id = ?').all(rest.id) });
      }

      if (method === 'POST' && pathname === '/api/staff/backups/run') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const snap = runBackup({ dbPath, backupDir, label: 'manual' });
        return sendJson(res, 201, { backup: snap.fileName, sha256: snap.sha256, createdAt: snap.createdAt });
      }

      if (method === 'GET' && pathname.startsWith('/api/staff/backups/')) {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const rawFile = path.basename(decodeURIComponent(pathname.slice('/api/staff/backups/'.length)));
        if (!/^rms-[a-zA-Z0-9._-]+\.sqlite(\.sha256)?$/.test(rawFile)) {
          return sendJson(res, 400, { error: 'Invalid backup filename.' });
        }
        const targetFile = path.join(backupDir, rawFile);
        if (!fs.existsSync(targetFile)) {
          return sendJson(res, 404, { error: 'Backup file not found.' });
        }
        res.writeHead(200, securityHeaders({
          'Content-Type': rawFile.endsWith('.sha256') ? 'text/plain; charset=utf-8' : 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${rawFile}"`,
        }));
        return fs.createReadStream(targetFile).pipe(res);
      }

      if (method === 'GET' && pathname === '/api/staff/members') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const rest = getRestaurant();
        const members = db.prepare(`
          SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.last_login_at, s.created_at,
                 r.role_key, r.display_name AS role_name
          FROM staff s
          JOIN user_roles r ON r.id = s.role_id
          WHERE s.restaurant_id = ?
          ORDER BY s.created_at ASC
        `).all(rest.id);
        return sendJson(res, 200, { members });
      }

      if (method === 'POST' && pathname === '/api/staff/members') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const fullName = sanitizeText(b.fullName, 120);
        const email = validateOptionalEmail(b.email);
        const roleKey = sanitizeText(b.roleKey, 32);
        const rawPin = String(b.pin ?? '');
        if (!fullName || !email) return sendJson(res, 400, { error: 'Full name and valid email are required.' });
        if (!rawPin || Buffer.byteLength(rawPin, 'utf8') > 72) return sendJson(res, 400, { error: 'PIN must be between 4 and 72 bytes.' });
        const pinClean = sanitizeText(rawPin, 72);
        if (pinClean.length < 4) return sendJson(res, 400, { error: 'PIN must be at least 4 characters.' });
        const roleRow = db.prepare('SELECT id FROM user_roles WHERE role_key = ?').get(roleKey);
        if (!roleRow) return sendJson(res, 400, { error: 'Invalid role selected.' });
        const dup = db.prepare('SELECT id FROM staff WHERE lower(email) = ?').get(email);
        if (dup) return sendJson(res, 409, { error: 'A staff account with this email already exists.' });

        const id = crypto.randomUUID();
        const phoneMasked = b.phone ? maskPhone(validatePhone(b.phone)) : '';
        db.prepare(`
          INSERT INTO staff (id, restaurant_id, role_id, full_name, email, phone, pin_hash, is_active)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `).run(id, rest.id, roleRow.id, fullName, email, phoneMasked, hashPin(pinClean));
        const created = db.prepare(`
          SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.created_at, r.role_key, r.display_name AS role_name
          FROM staff s JOIN user_roles r ON r.id = s.role_id WHERE s.id = ?
        `).get(id);
        return sendJson(res, 201, { member: created });
      }

      if (method === 'PATCH' && pathname.startsWith('/api/staff/members/')) {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/members/'.length)), 64);
        const b = await readJsonBody(req);
        const target = db.prepare(`
          SELECT s.*, r.role_key FROM staff s JOIN user_roles r ON r.id = s.role_id WHERE s.id = ?
        `).get(id);
        if (!target) return sendJson(res, 404, { error: 'Staff member not found.' });

        if (b.isActive === false && target.id === user.staffId) {
          return sendJson(res, 400, { error: 'You cannot deactivate your own active Admin account.' });
        }
        if (b.isActive === false && target.role_key === 'admin') {
          const activeAdmins = db.prepare(`
            SELECT COUNT(*) AS cnt FROM staff s JOIN user_roles r ON r.id = s.role_id
            WHERE s.restaurant_id = ? AND r.role_key = 'admin' AND s.is_active = 1
          `).get(target.restaurant_id).cnt;
          if (activeAdmins <= 1) return sendJson(res, 400, { error: 'At least one active Admin must remain.' });
        }

        let newRoleId = target.role_id;
        if (b.roleKey !== undefined) {
          const roleRow = db.prepare('SELECT id FROM user_roles WHERE role_key = ?').get(sanitizeText(b.roleKey, 32));
          if (!roleRow) return sendJson(res, 400, { error: 'Invalid role selected.' });
          newRoleId = roleRow.id;
        }

        let newHash = null;
        if (b.pin !== undefined && String(b.pin).length > 0) {
          const rawPin = String(b.pin);
          if (Buffer.byteLength(rawPin, 'utf8') > 72) return sendJson(res, 400, { error: 'PIN exceeds 72 bytes.' });
          const cleanPin = sanitizeText(rawPin, 72);
          if (cleanPin.length < 4) return sendJson(res, 400, { error: 'PIN must be at least 4 characters.' });
          newHash = hashPin(cleanPin);
        }

        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare(`
            UPDATE staff
            SET full_name = COALESCE(?, full_name),
                role_id = ?,
                is_active = COALESCE(?, is_active),
                pin_hash = COALESCE(?, pin_hash),
                updated_at = datetime('now')
            WHERE id = ?
          `).run(
            b.fullName !== undefined ? sanitizeText(b.fullName, 120) : null,
            newRoleId,
            b.isActive !== undefined ? (b.isActive ? 1 : 0) : null,
            newHash,
            id
          );
          if (newHash || b.isActive === false) {
            db.prepare(`UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE staff_id = ? AND revoked_at IS NULL`).run(id);
          }
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        defaultAdminPinActive = hasDefaultAdminPin(db);
        const updated = db.prepare(`
          SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.last_login_at, s.created_at,
                 r.role_key, r.display_name AS role_name
          FROM staff s JOIN user_roles r ON r.id = s.role_id WHERE s.id = ?
        `).get(id);
        return sendJson(res, 200, { member: updated, defaultAdminPinWarning: defaultAdminPinActive });
      }

      if (method === 'POST' && pathname === '/api/staff/booking-slots') {
        if (!hasRole(user, ['admin'])) return sendJson(res, 403, { error: 'Admin role required.' });
        const b = await readJsonBody(req);
        const rest = getRestaurant();
        const slotDate = sanitizeText(b.slotDate, 20);
        const slotLabel = sanitizeText(b.slotLabel, 80);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate) || !slotLabel) {
          return sendJson(res, 400, { error: 'Valid YYYY-MM-DD slotDate and slotLabel are required.' });
        }
        const maxSlots = validatePositiveNumber(b.maxSlots || 4, 'Max bookings', { min: 1, max: 100 });
        const depositAmount = validatePositiveNumber(b.depositAmount ?? 0, 'Deposit amount', { min: 0, max: 50000 });
        const id = crypto.randomUUID();
        db.prepare(`
          INSERT INTO booking_slots (id, restaurant_id, slot_date, slot_label, max_slots, booked_count, deposit_amount)
          VALUES (?, ?, ?, ?, ?, 0, ?)
        `).run(id, rest.id, slotDate, slotLabel, maxSlots, depositAmount);
        return sendJson(res, 201, { slot: db.prepare('SELECT * FROM booking_slots WHERE id = ?').get(id) });
      }

      if (method === 'PATCH' && pathname.startsWith('/api/staff/bookings/')) {
        if (!hasRole(user, ['cashier', 'waiter'])) return sendJson(res, 403, { error: 'Forbidden.' });
        const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/bookings/'.length)), 64);
        const { status } = await readJsonBody(req);
        if (!['Pending', 'Confirmed', 'Seated', 'Completed', 'Cancelled'].includes(status)) {
          return sendJson(res, 400, { error: 'Invalid booking status.' });
        }
        const booking = db.prepare('SELECT * FROM table_bookings WHERE id = ?').get(id);
        if (!booking) return sendJson(res, 404, { error: 'Booking not found.' });

        db.exec('BEGIN IMMEDIATE;');
        try {
          if (status === 'Cancelled' && booking.status !== 'Cancelled') {
            db.prepare(`UPDATE booking_slots SET booked_count = MAX(0, booked_count - 1) WHERE id = ?`).run(booking.slot_id);
          }
          db.prepare(`UPDATE table_bookings SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, id);
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
        return sendJson(res, 200, { booking: getBooking(id) });
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const distDir = path.join(__dirname, 'dist');
        const publicDir = fs.existsSync(path.join(distDir, 'index.html')) ? distDir : path.join(__dirname, 'public');
        const safePath = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
        let filePath = path.join(publicDir, safePath);
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(publicDir, 'index.html');
        }
        const ext = path.extname(filePath);
        res.writeHead(200, securityHeaders({ 'Content-Type': MIME[ext] || 'application/octet-stream' }));
        return fs.createReadStream(filePath).pipe(res);
      }

      return sendJson(res, 404, { error: 'Resource not found.' });
    } catch (err) {
      if (err instanceof HttpError || err?.name === 'ValidationError') {
        return sendJson(res, err.status || 400, { error: err.message });
      }
      if (err.message && (err.message.includes('out of stock') || err.message.includes('Coupon') || err.message.includes('Menu item not found'))) {
        return sendJson(res, 400, { error: err.message });
      }
      // Log full error privately on server; never expose stack trace or internal DB details to client
      console.error('[Server Error]', pathname, err.message);
      return sendJson(res, 500, { error: 'An internal error occurred. Please try again.' });
    }
  });

  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  server.on('close', () => {
    if (backupTimer) clearInterval(backupTimer);
  });

  return { server, db };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3456);
  const { server } = createRmsServer({ port });
  server.listen(port, () => {
    console.log(`EmberPOS Secure Server running at http://localhost:${port}`);
  });
}
