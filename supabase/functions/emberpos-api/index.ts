import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import postgres from 'npm:postgres@3.4.5';
import QRCode from 'npm:qrcode@1.5.4';
import {
  HttpError,
  sanitizeText,
  validatePhone,
  validateOptionalEmail,
  validatePositiveNumber,
  validateWebhookUrl,
  validateOptionalPublicUrl,
  maskPhone,
  hashPin,
  verifyPin,
  sha256Hex,
  hmacSha256,
  timingSafeEqualStr,
  loadSecrets,
  encryptPii,
  decryptPii,
  blindIndex,
  createSessionToken,
  createRefreshTokenRecord,
  rotateRefreshToken,
  parseCookies,
  parseAuthUser,
  hasRole,
  verifyCsrfOrigin,
  checkDistributedRateLimit,
  type SecretBundle,
  type AuthUser,
} from './security.ts';
import {
  round2,
  computeOrderBreakdown,
  calculateOrderTotalsPostgres,
  nextSequencePostgres,
  formatOrderCode,
  formatInvoiceNumber,
  formatKotNumber,
  getPaymentConfigPostgres,
  createGatewayOrderEdge,
  verifyRazorpayPaymentEdge,
  verifyStripePaymentEdge,
  attemptGatewayRefundEdge,
} from './billing.ts';

const dbUrl = Deno.env.get('SUPABASE_DB_URL') || '';
const sql = postgres(dbUrl, { max: 5, idle_timeout: 20, connect_timeout: 10 });

function numFields<T extends Record<string, any>>(row: T, keys: string[]): T {
  if (!row) return row;
  const copy: any = { ...row };
  for (const k of keys) {
    if (copy[k] !== null && copy[k] !== undefined) copy[k] = Number(copy[k]);
  }
  return copy;
}

const ORDER_NUM_KEYS = [
  'subtotal', 'discount_value', 'discount_amount', 'cgst_amount', 'sgst_amount', 'tax_amount',
  'service_charge_rate', 'service_charge_amount', 'packaging_charge', 'round_off', 'total_amount', 'paid_amount',
];

function normalizeOrder(o: any) {
  return numFields(o, ORDER_NUM_KEYS);
}

function getClientIp(req: Request): string {
  const nf = req.headers.get('x-nf-client-connection-ip');
  if (nf) return nf.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'edge-client';
}

function securityHeaders(extra: Record<string, string> = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store',
    ...extra,
  };
}

function appendCookies(headers: Headers, cookies: string[]) {
  for (const c of cookies) headers.append('Set-Cookie', c);
}

function cookieFlags(req: Request, maxAgeSec: number): string {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || '';
  const proto = req.headers.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');
  const isHttps = proto === 'https';
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
}

function jsonResp(data: any, status = 200, extraHeaders: Record<string, string> = {}, cookies: string[] = []): Response {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...securityHeaders(extraHeaders) });
  appendCookies(h, cookies);
  return new Response(JSON.stringify(data), { status, headers: h });
}

function normalizePathname(rawUrl: string): { pathname: string; urlObj: URL } {
  const urlObj = new URL(rawUrl);
  let p = urlObj.pathname;
  p = p.replace(/^\/functions\/v1\/emberpos-api/, '');
  p = p.replace(/^\/emberpos-api/, '');
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.startsWith('/api') && p !== '/health') p = `/api${p}`;
  if (p === '/health') p = '/api/health';
  return { pathname: p, urlObj };
}

function resolvePublicOrigin(req: Request, restaurant: any): string {
  const conf = String(restaurant?.public_base_url || Deno.env.get('PUBLIC_BASE_URL') || '').trim();
  if (conf) {
    try {
      const u = new URL(conf);
      if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.protocol}//${u.host}`;
    } catch {}
  }
  const proto = req.headers.get('x-forwarded-proto') || 'https';
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || 'emberpos-atelier.netlify.app';
  return `${proto}://${host}`;
}

async function readJsonBody(req: Request): Promise<any> {
  const raw = await readRawBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON request body.');
  }
}

async function readRawBody(req: Request): Promise<string> {
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > 1_048_576) throw new HttpError(413, 'Request payload too large.');
  return new TextDecoder().decode(buf);
}

async function getRestaurant() {
  const rows = await sql<any[]>`SELECT * FROM public.restaurants LIMIT 1`;
  return rows[0] || null;
}

async function sanitizeRestaurant(r: any, secrets: SecretBundle) {
  if (!r) return null;
  const cfg = await getPaymentConfigPostgres(r, secrets);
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
    default_cgst_rate: Number(r.default_cgst_rate),
    default_sgst_rate: Number(r.default_sgst_rate),
    default_service_charge_rate: Number(r.default_service_charge_rate),
    tax_inclusive: Boolean(r.tax_inclusive),
    invoice_prefix: r.invoice_prefix,
    kot_prefix: r.kot_prefix,
    receipt_footer: r.receipt_footer,
    payment_gateway: cfg.activeGateway,
    razorpay_configured: cfg.razorpay.configured,
    razorpay_key_id: cfg.razorpay.configured ? cfg.razorpay.keyId : '',
    stripe_configured: cfg.stripe.configured,
    stripe_publishable_key: cfg.stripe.configured ? cfg.stripe.publishableKey : '',
    n8n_webhook_base_url: r.n8n_webhook_base_url || '',
    public_base_url: r.public_base_url || '',
  };
}

async function isDefaultAdminPinActive(): Promise<boolean> {
  const defaultPin = Deno.env.get('DEFAULT_SETUP_PIN_CHECK') || '';
  if (!defaultPin) return false;
  const rows = await sql<{ pin_hash: string }[]>`
    SELECT s.pin_hash FROM public.staff s
    JOIN public.user_roles r ON r.id = s.role_id
    WHERE r.role_key = 'admin' AND s.is_active = TRUE
  `;
  return rows.some((r) => verifyPin(defaultPin, r.pin_hash));
}

async function logAutomation(workflowKey: string, eventName: string, orderId: string | null, summary: string, status = 'success') {
  try {
    const id = `auto-${crypto.randomUUID().slice(0, 8)}`;
    await sql`
      INSERT INTO public.automation_runs (id, workflow_key, event_name, order_id, status, summary)
      VALUES (${id}, ${workflowKey}, ${eventName}, ${orderId}, ${status}, ${summary})
    `;
  } catch {}
}

async function getFullOrder(idOrCode: string, secrets: SecretBundle, includeDecryptedPii = true) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
  const rows = isUuid
    ? await sql<any[]>`
        SELECT o.*, t.table_code, t.table_name, t.zone,
               c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc AS customer_phone_enc,
               c.gstin AS customer_gstin,
               inv.invoice_number, inv.issued_at AS invoice_issued_at, inv.split_count, inv.status AS invoice_status
        FROM public.orders o
        LEFT JOIN public.tables t ON t.id = o.table_id
        LEFT JOIN public.customers c ON c.id = o.customer_id
        LEFT JOIN public.invoices inv ON inv.order_id = o.id
        WHERE o.id = ${idOrCode} LIMIT 1
      `
    : await sql<any[]>`
        SELECT o.*, t.table_code, t.table_name, t.zone,
               c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc AS customer_phone_enc,
               c.gstin AS customer_gstin,
               inv.invoice_number, inv.issued_at AS invoice_issued_at, inv.split_count, inv.status AS invoice_status
        FROM public.orders o
        LEFT JOIN public.tables t ON t.id = o.table_id
        LEFT JOIN public.customers c ON c.id = o.customer_id
        LEFT JOIN public.invoices inv ON inv.order_id = o.id
        WHERE o.order_code = ${idOrCode} LIMIT 1
      `;

  const order = rows[0];
  if (!order) return null;
  const decPhone = includeDecryptedPii
    ? ((await decryptPii(order.customer_phone_enc, secrets)) || order.customer_phone_masked || '')
    : (order.customer_phone_masked || '');
  const { customer_phone_enc, customer_phone_masked, access_token_hash, ...safe } = order;
  const items = await sql<any[]>`SELECT * FROM public.order_items WHERE order_id = ${order.id} ORDER BY created_at ASC`;
  const payments = await sql<any[]>`
    SELECT id, provider, amount, currency, status, provider_order_id, provider_payment_id, failure_reason, paid_at, created_at
    FROM public.payments WHERE order_id = ${order.id} ORDER BY created_at ASC
  `;
  const kots = await sql<any[]>`SELECT * FROM public.kot_tickets WHERE order_id = ${order.id} ORDER BY created_at ASC`;

  return {
    ...normalizeOrder(safe),
    customer_phone: decPhone,
    items: items.map((it) => numFields(it, ['unit_price', 'tax_rate', 'line_subtotal', 'line_tax', 'line_total'])),
    payments: payments.map((p) => numFields(p, ['amount'])),
    kots,
  };
}

async function getFullOrdersBatch(restaurantId: string, secrets: SecretBundle, limit = 120) {
  const orders = await sql<any[]>`
    SELECT o.*, t.table_code, t.table_name, t.zone,
           c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc AS customer_phone_enc,
           c.gstin AS customer_gstin,
           inv.invoice_number, inv.issued_at AS invoice_issued_at, inv.split_count, inv.status AS invoice_status
    FROM public.orders o
    LEFT JOIN public.tables t ON t.id = o.table_id
    LEFT JOIN public.customers c ON c.id = o.customer_id
    LEFT JOIN public.invoices inv ON inv.order_id = o.id
    WHERE o.restaurant_id = ${restaurantId}
    ORDER BY o.created_at DESC
    LIMIT ${limit}
  `;
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const allItems = await sql<any[]>`SELECT * FROM public.order_items WHERE order_id = ANY(${ids}::uuid[]) ORDER BY created_at ASC`;
  const allPayments = await sql<any[]>`
    SELECT id, order_id, provider, amount, currency, status, provider_order_id, provider_payment_id, failure_reason, paid_at, created_at
    FROM public.payments WHERE order_id = ANY(${ids}::uuid[]) ORDER BY created_at ASC
  `;
  const allKots = await sql<any[]>`SELECT * FROM public.kot_tickets WHERE order_id = ANY(${ids}::uuid[]) ORDER BY created_at ASC`;

  const itemsMap = new Map<string, any[]>();
  for (const it of allItems) {
    if (!itemsMap.has(it.order_id)) itemsMap.set(it.order_id, []);
    itemsMap.get(it.order_id)!.push(numFields(it, ['unit_price', 'tax_rate', 'line_subtotal', 'line_tax', 'line_total']));
  }
  const payMap = new Map<string, any[]>();
  for (const p of allPayments) {
    if (!payMap.has(p.order_id)) payMap.set(p.order_id, []);
    payMap.get(p.order_id)!.push(numFields(p, ['amount']));
  }
  const kotMap = new Map<string, any[]>();
  for (const k of allKots) {
    if (!kotMap.has(k.order_id)) kotMap.set(k.order_id, []);
    kotMap.get(k.order_id)!.push(k);
  }

  return await Promise.all(orders.map(async (order) => {
    const decPhone = (await decryptPii(order.customer_phone_enc, secrets)) || order.customer_phone_masked || '';
    const { customer_phone_enc, customer_phone_masked, access_token_hash, ...safe } = order;
    return {
      ...normalizeOrder(safe),
      customer_phone: decPhone,
      items: itemsMap.get(order.id) || [],
      payments: payMap.get(order.id) || [],
      kots: kotMap.get(order.id) || [],
    };
  }));
}

async function getBooking(idOrCode: string, secrets: SecretBundle) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
  const rows = isUuid
    ? await sql<any[]>`
        SELECT b.*, s.slot_date, s.slot_label, c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc
        FROM public.table_bookings b
        JOIN public.booking_slots s ON s.id = b.slot_id
        LEFT JOIN public.customers c ON c.id = b.customer_id
        WHERE b.id = ${idOrCode} LIMIT 1
      `
    : await sql<any[]>`
        SELECT b.*, s.slot_date, s.slot_label, c.full_name AS customer_name, c.phone AS customer_phone_masked, c.phone_enc
        FROM public.table_bookings b
        JOIN public.booking_slots s ON s.id = b.slot_id
        LEFT JOIN public.customers c ON c.id = b.customer_id
        WHERE b.booking_code = ${idOrCode} LIMIT 1
      `;
  const row = rows[0];
  if (!row) return null;
  const phone = (await decryptPii(row.phone_enc, secrets)) || row.customer_phone_masked || '';
  const { phone_enc, customer_phone_masked, access_token_hash, ...safe } = row;
  return { ...numFields(safe, ['deposit_amount']), customer_phone: phone };
}

function getGuestToken(req: Request): string {
  const hdr = req.headers.get('x-order-token');
  if (hdr) return hdr.trim();
  return parseCookies(req).rms_guest_token || '';
}

async function verifyGuestOwnership(accessTokenHash: string | null, req: Request, staffUser: AuthUser | null): Promise<boolean> {
  if (staffUser) return true;
  const tok = getGuestToken(req);
  if (!tok || !accessTokenHash) return false;
  const provided = await sha256Hex(tok);
  return timingSafeEqualStr(provided, accessTokenHash);
}

async function upsertCustomerTx(
  tx: ReturnType<typeof postgres>,
  secrets: SecretBundle,
  { restaurantId, fullName, phone, email = null, gstin = null, marketingOptIn = false, source = 'qr_checkout' }: any
) {
  const cleanPhone = validatePhone(phone);
  const cleanEmail = validateOptionalEmail(email);
  const cleanName = sanitizeText(fullName || 'Walk-in Guest', 120) || 'Walk-in Guest';
  const pHash = await blindIndex(cleanPhone, secrets);
  const pEnc = await encryptPii(cleanPhone, secrets);
  const pMask = maskPhone(cleanPhone);
  const eEnc = cleanEmail ? await encryptPii(cleanEmail, secrets) : null;

  const existing = await tx<any[]>`
    SELECT * FROM public.customers
    WHERE restaurant_id = ${restaurantId} AND (phone_hash = ${pHash} OR phone = ${cleanPhone})
    LIMIT 1
  `;
  let customer = existing[0];
  if (!customer) {
    const ins = await tx<any[]>`
      INSERT INTO public.customers (restaurant_id, full_name, phone, phone_hash, phone_enc, email, email_enc, gstin, last_visit_at)
      VALUES (${restaurantId}, ${cleanName}, ${pMask}, ${pHash}, ${pEnc}, ${cleanEmail ? '***' : null}, ${eEnc}, ${gstin ? sanitizeText(gstin, 32) : null}, NOW())
      RETURNING *
    `;
    customer = ins[0];
  } else {
    await tx`
      UPDATE public.customers
      SET full_name = COALESCE(NULLIF(${cleanName}, ''), full_name),
          phone_hash = COALESCE(phone_hash, ${pHash}),
          phone_enc = ${pEnc},
          email_enc = COALESCE(${eEnc}, email_enc),
          gstin = COALESCE(${gstin ? sanitizeText(gstin, 32) : null}, gstin),
          last_visit_at = NOW(),
          updated_at = NOW()
      WHERE id = ${customer.id}
    `;
  }

  const consentRows = await tx<any[]>`SELECT id FROM public.whatsapp_consents WHERE phone = ${pHash} OR customer_id = ${customer.id} LIMIT 1`;
  if (!consentRows[0]) {
    await tx`
      INSERT INTO public.whatsapp_consents (customer_id, phone, transactional_opt_in, marketing_opt_in, consent_source, opted_in_at)
      VALUES (${customer.id}, ${pHash}, TRUE, ${Boolean(marketingOptIn)}, ${source}, ${marketingOptIn ? new Date().toISOString() : null})
    `;
  } else if (marketingOptIn) {
    await tx`UPDATE public.whatsapp_consents SET marketing_opt_in = TRUE, opted_in_at = NOW(), opted_out_at = NULL, updated_at = NOW() WHERE id = ${consentRows[0].id}`;
  }
  return { ...customer, decryptedPhone: cleanPhone };
}

async function createOrderTransaction(body: any, staffUser: AuthUser | null, secrets: SecretBundle) {
  const rest = await getRestaurant();
  const idempotencyKey = body.idempotencyKey ? sanitizeText(body.idempotencyKey, 100) : '';
  if (!idempotencyKey) throw new HttpError(400, 'Idempotency key is required for order creation.');

  const existing = await sql<any[]>`SELECT id FROM public.orders WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
  if (existing[0]) {
    return { duplicatePrevented: true, order: await getFullOrder(existing[0].id, secrets), guestAccessToken: null };
  }

  let table: any = null;
  if (body.tableId || body.tableCode) {
    const tId = sanitizeText(body.tableId || '', 64);
    const tCode = sanitizeText(body.tableCode || '', 24);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tId);
    const tRows = isUuid
      ? await sql<any[]>`SELECT * FROM public.tables WHERE restaurant_id = ${rest.id} AND id = ${tId} AND is_active = TRUE LIMIT 1`
      : await sql<any[]>`SELECT * FROM public.tables WHERE restaurant_id = ${rest.id} AND table_code = ${tCode} AND is_active = TRUE LIMIT 1`;
    table = tRows[0];
    if (!table) throw new HttpError(400, 'Selected table does not exist.');
  }

  const rawGuestBytes = crypto.getRandomValues(new Uint8Array(24));
  const guestAccessToken = Array.from(rawGuestBytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  const accessTokenHash = await sha256Hex(guestAccessToken);

  let createdOrderId = '';
  let orderCode = '';
  let invoiceNumber = '';
  let kotNumber = '';
  let totalAmt = 0;
  let itemsLen = 0;
  let customerPhonePlain = '';
  let customerId: string | null = null;

  await sql.begin(async (tx) => {
    const totals = await calculateOrderTotalsPostgres({
      tx,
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
      ? await upsertCustomerTx(tx, secrets, {
          restaurantId: rest.id,
          fullName: body.customerName,
          phone: body.customerPhone,
          email: body.customerEmail || null,
          gstin: body.customerGstin || null,
          marketingOptIn: Boolean(body.marketingOptIn),
          source: body.source === 'qr_menu' ? 'qr_checkout' : 'pos_billing',
        })
      : null;

    customerId = customer?.id || null;
    customerPhonePlain = customer?.decryptedPhone || '';

    const shiftRows = await tx<any[]>`SELECT id FROM public.billing_shifts WHERE restaurant_id = ${rest.id} AND status = 'open' ORDER BY opened_at DESC LIMIT 1`;
    const openShift = shiftRows[0] || null;

    const oSeq = await nextSequencePostgres(tx, 'order');
    const iSeq = await nextSequencePostgres(tx, 'invoice');
    const kSeq = await nextSequencePostgres(tx, 'kot');
    orderCode = formatOrderCode(oSeq);
    invoiceNumber = formatInvoiceNumber(rest.invoice_prefix, iSeq);
    kotNumber = formatKotNumber(rest.kot_prefix, kSeq);

    const orderType = ['dine_in', 'takeaway', 'delivery', 'quick_bill'].includes(body.orderType)
      ? body.orderType
      : (table ? 'dine_in' : 'takeaway');
    const source = ['qr_menu', 'pos', 'whatsapp', 'api'].includes(body.source) ? body.source : 'pos';
    const initialStatus = staffUser && body.autoConfirm ? 'Confirmed' : 'Pending';
    const payMethod = ['cash', 'upi_counter', 'card_counter', 'razorpay', 'stripe'].includes(body.paymentMethod) ? body.paymentMethod : 'cash';
    const splitCnt = Math.max(1, Math.min(20, Number(body.splitCount || 1)));

    const oIns = await tx<{ id: string }[]>`
      INSERT INTO public.orders (
        restaurant_id, order_code, idempotency_key, access_token_hash, table_id, customer_id,
        staff_id, shift_id, order_type, source, status, payment_status, payment_method,
        subtotal, discount_code, discount_type, discount_value, discount_amount,
        cgst_amount, sgst_amount, tax_amount, service_charge_rate, service_charge_amount,
        packaging_charge, round_off, total_amount, paid_amount, split_count, notes, confirmed_at
      ) VALUES (
        ${rest.id}, ${orderCode}, ${idempotencyKey}, ${accessTokenHash}, ${table?.id || null}, ${customerId},
        ${staffUser?.staffId || null}, ${openShift?.id || null}, ${orderType}, ${source}, ${initialStatus}, 'unpaid', ${payMethod},
        ${totals.subtotal}, ${totals.discountCode}, ${totals.discountType}, ${totals.discountValue}, ${totals.discountAmount},
        ${totals.cgstAmount}, ${totals.sgstAmount}, ${totals.taxAmount}, ${totals.serviceChargeRate}, ${totals.serviceChargeAmount},
        ${totals.packagingCharge}, ${totals.roundOff}, ${totals.totalAmount}, 0, ${splitCnt},
        ${sanitizeText(body.notes || '', 300)}, ${initialStatus === 'Confirmed' ? new Date().toISOString() : null}
      ) RETURNING id
    `;
    createdOrderId = oIns[0].id;
    totalAmt = totals.totalAmount;
    itemsLen = totals.resolvedItems.length;

    for (const line of totals.resolvedItems) {
      await tx`
        INSERT INTO public.order_items (
          order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate,
          quantity, line_subtotal, line_tax, line_total, special_instructions
        ) VALUES (
          ${createdOrderId}, ${line.menu_item_id}, ${line.item_name}, ${line.dietary_type}, ${line.unit_price}, ${line.tax_rate},
          ${line.quantity}, ${line.line_subtotal}, ${line.line_tax}, ${line.line_total}, ${line.special_instructions}
        )
      `;
    }

    const kotSnap = totals.resolvedItems.map((i) => ({ name: i.item_name, qty: i.quantity, notes: i.special_instructions }));
    await tx`
      INSERT INTO public.kot_tickets (order_id, kot_number, items_snapshot, status)
      VALUES (${createdOrderId}, ${kotNumber}, ${JSON.stringify(kotSnap)}::jsonb, 'Queued')
    `;

    const invPhoneEnc = customer ? await encryptPii(customer.decryptedPhone, secrets) : '';
    await tx`
      INSERT INTO public.invoices (
        restaurant_id, order_id, invoice_number, customer_name, customer_phone, customer_gstin,
        subtotal, discount_amount, cgst_amount, sgst_amount, service_charge_amount, packaging_charge,
        round_off, grand_total, split_count
      ) VALUES (
        ${rest.id}, ${createdOrderId}, ${invoiceNumber},
        ${customer ? customer.full_name : sanitizeText(body.customerName || 'Walk-in Guest', 120)},
        ${invPhoneEnc}, ${customer ? customer.gstin : null},
        ${totals.subtotal}, ${totals.discountAmount}, ${totals.cgstAmount}, ${totals.sgstAmount},
        ${totals.serviceChargeAmount}, ${totals.packagingCharge}, ${totals.roundOff}, ${totals.totalAmount}, ${splitCnt}
      )
    `;

    if (table) {
      await tx`UPDATE public.tables SET status = 'occupied', updated_at = NOW() WHERE id = ${table.id}`;
    }
    if (customer) {
      await tx`UPDATE public.customers SET total_orders = total_orders + 1, last_visit_at = NOW(), updated_at = NOW() WHERE id = ${customer.id}`;
    }
  });

  await logAutomation('rms-order-management', 'order.created', createdOrderId, `Validated ${orderCode} (${itemsLen} items, ₹${totalAmt}), generated ${kotNumber} & ${invoiceNumber}`);
  if (customerPhonePlain) {
    const encPhone = await encryptPii(customerPhonePlain, secrets);
    await sql`
      INSERT INTO public.whatsapp_message_logs (order_id, customer_id, recipient_phone, direction, message_type, template_name, status)
      VALUES (${createdOrderId}, ${customerId}, ${encPhone}, 'outbound', 'order_confirmation', 'rms_order_confirmed', 'queued')
    `;
    await logAutomation('rms-whatsapp-notifications', 'order.created', createdOrderId, `Queued order confirmation for ${maskPhone(customerPhonePlain)}`);
  }

  return { duplicatePrevented: false, order: await getFullOrder(createdOrderId, secrets), guestAccessToken };
}

async function appendOrderItemsTransaction(orderId: string, body: any, staffUser: AuthUser, secrets: SecretBundle) {
  const rest = await getRestaurant();
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) throw new HttpError(400, 'At least one item is required to add a round.');

  let updatedOrderCode = '';
  let newKotNumber = '';
  let appendedCount = 0;

  await sql.begin(async (tx) => {
    const oRows = await tx<any[]>`SELECT * FROM public.orders WHERE id = ${orderId} AND restaurant_id = ${rest.id} LIMIT 1 FOR UPDATE`;
    const order = oRows[0];
    if (!order) throw new HttpError(404, 'Order not found.');
    if (order.status === 'Cancelled' || order.payment_status === 'paid') {
      throw new HttpError(400, 'Cannot add items to a paid or cancelled bill.');
    }

    const addedTotals = await calculateOrderTotalsPostgres({ tx, restaurant: rest, items: rawItems });
    for (const line of addedTotals.resolvedItems) {
      await tx`
        INSERT INTO public.order_items (
          order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate,
          quantity, line_subtotal, line_tax, line_total, special_instructions
        ) VALUES (
          ${orderId}, ${line.menu_item_id}, ${line.item_name}, ${line.dietary_type}, ${line.unit_price}, ${line.tax_rate},
          ${line.quantity}, ${line.line_subtotal}, ${line.line_tax}, ${line.line_total}, ${line.special_instructions}
        )
      `;
    }

    const kotSeq = await nextSequencePostgres(tx, 'kot');
    newKotNumber = formatKotNumber(rest.kot_prefix, kotSeq);
    const kotSnap = addedTotals.resolvedItems.map((i) => ({ name: i.item_name, qty: i.quantity, notes: i.special_instructions }));
    await tx`
      INSERT INTO public.kot_tickets (order_id, kot_number, items_snapshot, status)
      VALUES (${orderId}, ${newKotNumber}, ${JSON.stringify(kotSnap)}::jsonb, 'Queued')
    `;

    const allRows = await tx<any[]>`SELECT * FROM public.order_items WHERE order_id = ${orderId} ORDER BY created_at ASC`;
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

    let couponRow: any | null = null;
    if (order.discount_code) {
      const cRows = await tx<any[]>`SELECT * FROM public.discount_coupons WHERE code = ${order.discount_code} AND restaurant_id = ${rest.id} AND is_active = TRUE LIMIT 1`;
      couponRow = cRows[0] || null;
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

    for (const line of recalc.resolvedItems as any[]) {
      await tx`UPDATE public.order_items SET line_tax = ${line.line_tax}, line_total = ${line.line_total} WHERE id = ${line.id}`;
    }

    const paidAmt = round2(order.paid_amount);
    const nextPayStatus = paidAmt > 0 ? (paidAmt >= recalc.totalAmount ? 'paid' : 'partial') : 'unpaid';
    const nextStatus = order.status === 'Ready' || order.status === 'Served' ? 'Confirmed' : order.status;

    await tx`
      UPDATE public.orders
      SET subtotal = ${recalc.subtotal},
          discount_amount = ${recalc.discountAmount},
          cgst_amount = ${recalc.cgstAmount},
          sgst_amount = ${recalc.sgstAmount},
          tax_amount = ${recalc.taxAmount},
          service_charge_amount = ${recalc.serviceChargeAmount},
          round_off = ${recalc.roundOff},
          total_amount = ${recalc.totalAmount},
          payment_status = ${nextPayStatus},
          status = ${nextStatus},
          staff_id = COALESCE(staff_id, ${staffUser.staffId}),
          updated_at = NOW()
      WHERE id = ${orderId}
    `;

    await tx`
      UPDATE public.invoices
      SET subtotal = ${recalc.subtotal},
          discount_amount = ${recalc.discountAmount},
          cgst_amount = ${recalc.cgstAmount},
          sgst_amount = ${recalc.sgstAmount},
          service_charge_amount = ${recalc.serviceChargeAmount},
          round_off = ${recalc.roundOff},
          grand_total = ${recalc.totalAmount}
      WHERE order_id = ${orderId}
    `;

    if (order.table_id) {
      await tx`UPDATE public.tables SET status = 'occupied', updated_at = NOW() WHERE id = ${order.table_id}`;
    }

    updatedOrderCode = order.order_code;
    appendedCount = addedTotals.resolvedItems.length;
  });

  await logAutomation('rms-kitchen-management', 'kot.round_added', orderId, `Appended ${appendedCount} item(s) to ${updatedOrderCode} -> ${newKotNumber}`);
  return { order: await getFullOrder(orderId, secrets), kotNumber: newKotNumber };
}

async function createSlotBookingTransaction(body: any, secrets: SecretBundle) {
  const rest = await getRestaurant();
  const idempotencyKey = body.idempotencyKey ? sanitizeText(body.idempotencyKey, 100) : '';
  if (!idempotencyKey) throw new HttpError(400, 'Idempotency key is required for bookings.');

  const existing = await sql<any[]>`SELECT id FROM public.table_bookings WHERE idempotency_key = ${idempotencyKey} LIMIT 1`;
  if (existing[0]) {
    return { duplicatePrevented: true, booking: await getBooking(existing[0].id, secrets), guestAccessToken: null };
  }

  const slotId = sanitizeText(body.slotId, 64);
  if (!slotId) throw new HttpError(400, 'slotId is required.');
  const guestCount = validatePositiveNumber(body.guestCount || 2, 'Guest count', { min: 1, max: 20 });

  const rawGuestBytes = crypto.getRandomValues(new Uint8Array(24));
  const guestAccessToken = Array.from(rawGuestBytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  const accessTokenHash = await sha256Hex(guestAccessToken);
  const randCode = Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const bookingCode = `BK-${randCode}`;

  let createdBookingId = '';
  await sql.begin(async (tx) => {
    const slotRows = await tx<any[]>`
      SELECT * FROM public.booking_slots
      WHERE id = ${slotId} AND restaurant_id = ${rest.id} AND is_active = TRUE
      FOR UPDATE
    `;
    const slot = slotRows[0];
    if (!slot) throw new HttpError(404, 'Booking slot not found.');
    if (slot.booked_count >= slot.max_slots) {
      throw new HttpError(409, 'Slot full. No remaining capacity for this time slot.');
    }

    const customer = await upsertCustomerTx(tx, secrets, {
      restaurantId: rest.id,
      fullName: body.customerName,
      phone: body.customerPhone,
      email: body.customerEmail || null,
      marketingOptIn: Boolean(body.marketingOptIn),
      source: 'slot_booking',
    });

    await tx`UPDATE public.booking_slots SET booked_count = booked_count + 1 WHERE id = ${slotId}`;
    const bIns = await tx<{ id: string }[]>`
      INSERT INTO public.table_bookings (
        restaurant_id, slot_id, customer_id, booking_code, idempotency_key,
        access_token_hash, guest_count, status, payment_status, deposit_amount, notes
      ) VALUES (
        ${rest.id}, ${slotId}, ${customer.id}, ${bookingCode}, ${idempotencyKey},
        ${accessTokenHash}, ${guestCount}, 'Pending', 'unpaid', ${Number(slot.deposit_amount)}, ${sanitizeText(body.notes || '', 300)}
      ) RETURNING id
    `;
    createdBookingId = bIns[0].id;
  });

  return { duplicatePrevented: false, booking: await getBooking(createdBookingId, secrets), guestAccessToken };
}

async function recordVerifiedPayment({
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
  secrets,
}: any) {
  const payAmount = round2(amount);
  if (payAmount <= 0) throw new HttpError(400, 'Payment amount must be positive.');

  if (idempotencyKey) {
    const dupIdem = await sql<any[]>`SELECT id FROM public.payments WHERE idempotency_key = ${idempotencyKey} AND status = 'verified' LIMIT 1`;
    if (dupIdem[0]) {
      return {
        duplicatePayment: true,
        order: orderId ? await getFullOrder(orderId, secrets) : null,
        booking: bookingId ? await getBooking(bookingId, secrets) : null,
      };
    }
  }
  if (providerPaymentId) {
    const dupPay = await sql<any[]>`SELECT id FROM public.payments WHERE provider_payment_id = ${providerPaymentId} AND status = 'verified' LIMIT 1`;
    if (dupPay[0]) {
      return {
        duplicatePayment: true,
        order: orderId ? await getFullOrder(orderId, secrets) : null,
        booking: bookingId ? await getBooking(bookingId, secrets) : null,
      };
    }
  }

  const encPayId = providerPaymentId ? await encryptPii(providerPaymentId, secrets) : null;

  if (bookingId) {
    await sql.begin(async (tx) => {
      const bRows = await tx<any[]>`SELECT * FROM public.table_bookings WHERE id = ${bookingId} FOR UPDATE`;
      if (!bRows[0]) throw new HttpError(404, 'Booking not found.');
      await tx`
        INSERT INTO public.payments (
          booking_id, provider, amount, status, provider_order_id, provider_payment_id,
          provider_payment_enc, provider_signature, verification_payload, paid_at
        ) VALUES (
          ${bookingId}, ${provider}, ${payAmount}, 'verified', ${providerOrderId}, ${providerPaymentId},
          ${encPayId}, ${providerSignature}, ${payload ? JSON.stringify(payload) : null}::jsonb, NOW()
        )
      `;
      await tx`UPDATE public.table_bookings SET status = 'Confirmed', payment_status = 'paid', updated_at = NOW() WHERE id = ${bookingId}`;
    });
    return { duplicatePayment: false, booking: await getBooking(bookingId, secrets) };
  }

  await sql.begin(async (tx) => {
    const oRows = await tx<any[]>`SELECT * FROM public.orders WHERE id = ${orderId} FOR UPDATE`;
    const lockedOrder = oRows[0];
    if (!lockedOrder) throw new HttpError(404, 'Order not found.');
    if (lockedOrder.status === 'Cancelled') throw new HttpError(400, 'Cannot record payment on a cancelled order.');
    const lockedBalance = round2(Number(lockedOrder.total_amount) - Number(lockedOrder.paid_amount));
    if (lockedBalance <= 0) throw new HttpError(400, 'Order is already fully paid.');
    if (payAmount > lockedBalance + 0.01) {
      throw new HttpError(400, `Payment exceeds remaining balance of ₹${lockedBalance}.`);
    }

    const invRows = await tx<any[]>`SELECT id FROM public.invoices WHERE order_id = ${orderId} LIMIT 1`;
    const shiftRows = await tx<any[]>`SELECT id FROM public.billing_shifts WHERE restaurant_id = ${lockedOrder.restaurant_id} AND status = 'open' ORDER BY opened_at DESC LIMIT 1`;
    const openShift = shiftRows[0] || null;

    const existingPend = providerOrderId
      ? await tx<any[]>`SELECT id FROM public.payments WHERE provider_order_id = ${providerOrderId} LIMIT 1`
      : [];

    if (existingPend[0]) {
      await tx`
        UPDATE public.payments
        SET status = 'verified', provider_payment_id = ${providerPaymentId}, provider_payment_enc = ${encPayId},
            provider_signature = ${providerSignature}, verified_by_staff_id = ${staffId},
            verification_payload = ${payload ? JSON.stringify(payload) : null}::jsonb,
            paid_at = NOW(), updated_at = NOW()
        WHERE id = ${existingPend[0].id}
      `;
    } else {
      await tx`
        INSERT INTO public.payments (
          order_id, invoice_id, shift_id, provider, amount, status, idempotency_key,
          provider_order_id, provider_payment_id, provider_payment_enc, provider_signature,
          verified_by_staff_id, verification_payload, paid_at
        ) VALUES (
          ${orderId}, ${invRows[0]?.id || null}, ${openShift?.id || lockedOrder.shift_id || null}, ${provider}, ${payAmount}, 'verified',
          ${idempotencyKey || null}, ${providerOrderId}, ${providerPaymentId}, ${encPayId}, ${providerSignature},
          ${staffId}, ${payload ? JSON.stringify(payload) : null}::jsonb, NOW()
        )
      `;
    }

    const sumRows = await tx<{ paid: string }[]>`SELECT COALESCE(SUM(amount), 0) AS paid FROM public.payments WHERE order_id = ${orderId} AND status = 'verified'`;
    const totalPaid = round2(sumRows[0].paid);
    const nextPayStatus = totalPaid >= Number(lockedOrder.total_amount) ? 'paid' : 'partial';
    const nextStatus = lockedOrder.status === 'Pending' ? 'Confirmed' : lockedOrder.status;

    await tx`
      UPDATE public.orders
      SET paid_amount = ${totalPaid}, payment_status = ${nextPayStatus}, payment_method = ${provider},
          status = ${nextStatus}, confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW()
      WHERE id = ${orderId}
    `;

    if (lockedOrder.customer_id) {
      await tx`UPDATE public.customers SET total_spent = total_spent + ${payAmount}, updated_at = NOW() WHERE id = ${lockedOrder.customer_id}`;
    }

    if (openShift) {
      if (provider === 'cash') {
        await tx`UPDATE public.billing_shifts SET total_cash_sales = total_cash_sales + ${payAmount}, expected_cash = expected_cash + ${payAmount} WHERE id = ${openShift.id}`;
      } else {
        await tx`UPDATE public.billing_shifts SET total_online_sales = total_online_sales + ${payAmount} WHERE id = ${openShift.id}`;
      }
    }
  });

  const updated = await getFullOrder(orderId, secrets);
  await logAutomation('rms-payment-management', 'payment.verified', orderId, `Verified ${updated.payment_method} payment (₹${updated.paid_amount} / ₹${updated.total_amount}) for ${updated.invoice_number}`);
  return { duplicatePayment: false, order: updated };
}

Deno.serve(async (req: Request) => {
  const { pathname, urlObj } = normalizePathname(req.url);
  const method = req.method.toUpperCase();
  const clientIp = getClientIp(req);

  try {
    const secrets = await loadSecrets(sql);

    if (!verifyCsrfOrigin(req, pathname)) {
      const rest = await getRestaurant();
      const extraHosts: string[] = [];
      if (rest?.public_base_url) {
        try { extraHosts.push(new URL(rest.public_base_url).host); } catch {}
      }
      if (!verifyCsrfOrigin(req, pathname, extraHosts)) {
        return jsonResp({ error: 'CSRF validation failed.' }, 403);
      }
    }

    if (method === 'GET' && pathname === '/api/health') {
      const rest = await getRestaurant();
      const demoMode = Deno.env.get('DISABLE_DEMO_FILL') !== 'true' && (await isDefaultAdminPinActive());
      return jsonResp({
        ok: true,
        engine: 'emberpos-cloud-postgres',
        postgresSchemaReady: true,
        demoMode,
        publicUrl: resolvePublicOrigin(req, rest),
        restaurant: await sanitizeRestaurant(rest, secrets),
      });
    }

    // Auth Login
    if (method === 'POST' && pathname === '/api/auth/login') {
      const limit = await checkDistributedRateLimit(sql, `login:${clientIp}`, 15 * 60_000, 15, 'Too many login attempts. Try again in 15 minutes.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });

      const body = await readJsonBody(req);
      const email = validateOptionalEmail(body.email);
      if (body.pin === undefined || body.pin === null) return jsonResp({ error: 'Staff email and PIN are required.' }, 400);
      const rawPin = String(body.pin);
      if (new TextEncoder().encode(rawPin).length > 72) {
        return jsonResp({ error: 'Password/PIN exceeds maximum allowed length (72 bytes).' }, 400);
      }
      const pin = sanitizeText(rawPin, 72);
      if (!email || !pin) return jsonResp({ error: 'Staff email and PIN are required.' }, 400);

      const rows = await sql<any[]>`
        SELECT s.*, r.role_key, r.display_name AS role_name
        FROM public.staff s
        JOIN public.user_roles r ON r.id = s.role_id
        WHERE lower(s.email) = ${email} AND s.is_active = TRUE
        LIMIT 1
      `;
      const staff = rows[0];
      if (staff?.locked_until && new Date(staff.locked_until).getTime() > Date.now()) {
        return jsonResp({ error: 'Account temporarily locked due to failed attempts. Try again in 15 minutes.' }, 429);
      }
      if (!staff || !verifyPin(pin, staff.pin_hash)) {
        if (staff) {
          const nextFail = Number(staff.failed_attempts || 0) + 1;
          const lockExpr = nextFail >= 8 ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
          await sql`UPDATE public.staff SET failed_attempts = ${nextFail}, locked_until = ${lockExpr} WHERE id = ${staff.id}`;
        }
        return jsonResp({ error: 'Invalid credentials.' }, 401);
      }

      await sql`UPDATE public.staff SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE id = ${staff.id}`;
      const token = await createSessionToken(staff, secrets);
      const refreshToken = await createRefreshTokenRecord(sql, staff.id);
      return jsonResp(
        {
          token,
          refreshToken,
          user: { staffId: staff.id, fullName: staff.full_name, roleKey: staff.role_key, roleName: staff.role_name },
        },
        200,
        {},
        [
          `rms_token=${encodeURIComponent(token)}; ${cookieFlags(req, 900)}`,
          `rms_refresh=${encodeURIComponent(refreshToken)}; ${cookieFlags(req, 604800)}`,
        ]
      );
    }

    if (method === 'POST' && pathname === '/api/auth/refresh') {
      const limit = await checkDistributedRateLimit(sql, `login:${clientIp}`, 15 * 60_000, 20, 'Too many session refresh attempts.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });

      const body = await readJsonBody(req);
      const rawRefresh = body.refreshToken || parseCookies(req).rms_refresh || '';
      const rotated = await rotateRefreshToken(sql, rawRefresh, secrets);
      if (!rotated) return jsonResp({ error: 'Refresh token invalid or expired.' }, 401);

      return jsonResp(
        {
          token: rotated.accessToken,
          refreshToken: rotated.refreshToken,
          user: { staffId: rotated.staff.id, fullName: rotated.staff.full_name, roleKey: rotated.staff.role_key, roleName: rotated.staff.role_name },
        },
        200,
        {},
        [
          `rms_token=${encodeURIComponent(rotated.accessToken)}; ${cookieFlags(req, 900)}`,
          `rms_refresh=${encodeURIComponent(rotated.refreshToken)}; ${cookieFlags(req, 604800)}`,
        ]
      );
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const rawRefresh = parseCookies(req).rms_refresh || '';
      if (rawRefresh) {
        const hash = await sha256Hex(rawRefresh);
        await sql`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE token_hash = ${hash} AND revoked_at IS NULL`;
      }
      return jsonResp(
        { ok: true },
        200,
        {},
        [`rms_token=; ${cookieFlags(req, 0)}`, `rms_refresh=; ${cookieFlags(req, 0)}`]
      );
    }

    if (method === 'POST' && pathname === '/api/auth/change-pin') {
      const user = await parseAuthUser(req, secrets);
      if (!user) return jsonResp({ error: 'Authentication required.' }, 401);
      const body = await readJsonBody(req);
      const curRaw = String(body.currentPin ?? '');
      const newRaw = String(body.newPin ?? '');
      if (!curRaw || !newRaw || new TextEncoder().encode(curRaw).length > 72 || new TextEncoder().encode(newRaw).length > 72) {
        return jsonResp({ error: 'PINs must be between 4 and 72 bytes.' }, 400);
      }
      const newClean = sanitizeText(newRaw, 72);
      if (newClean.length < 4) return jsonResp({ error: 'New PIN must be at least 4 characters.' }, 400);

      const sRows = await sql<any[]>`
        SELECT s.*, r.role_key, r.display_name AS role_name
        FROM public.staff s JOIN public.user_roles r ON r.id = s.role_id
        WHERE s.id = ${user.staffId} AND s.is_active = TRUE LIMIT 1
      `;
      const staff = sRows[0];
      if (!staff || !verifyPin(curRaw, staff.pin_hash)) return jsonResp({ error: 'Current PIN is incorrect.' }, 401);

      await sql.begin(async (tx) => {
        await tx`UPDATE public.staff SET pin_hash = ${hashPin(newClean)}, updated_at = NOW() WHERE id = ${staff.id}`;
        await tx`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE staff_id = ${staff.id} AND revoked_at IS NULL`;
      });
      const nextAccess = await createSessionToken(staff, secrets);
      const nextRefresh = await createRefreshTokenRecord(sql, staff.id);
      const warn = await isDefaultAdminPinActive();
      return jsonResp(
        { ok: true, defaultAdminPinWarning: warn },
        200,
        {},
        [
          `rms_token=${encodeURIComponent(nextAccess)}; ${cookieFlags(req, 900)}`,
          `rms_refresh=${encodeURIComponent(nextRefresh)}; ${cookieFlags(req, 604800)}`,
        ]
      );
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const user = await parseAuthUser(req, secrets);
      const demoMode = Deno.env.get('DISABLE_DEMO_FILL') !== 'true' && (await isDefaultAdminPinActive());
      return jsonResp({ user, demoMode });
    }

    // Public Menu & QR
    if (method === 'GET' && pathname === '/api/public/menu') {
      const limit = await checkDistributedRateLimit(sql, `pub:${clientIp}`, 60_000, 120, 'Too many requests. Please slow down.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });

      const rest = await getRestaurant();
      const tableCode = sanitizeText(urlObj.searchParams.get('table') || '', 24);
      const tables = tableCode
        ? await sql<any[]>`SELECT id, table_code, table_name, zone, capacity, status FROM public.tables WHERE restaurant_id = ${rest.id} AND table_code = ${tableCode} AND is_active = TRUE LIMIT 1`
        : [];
      const categories = await sql<any[]>`SELECT id, name, description, sort_order FROM public.menu_categories WHERE restaurant_id = ${rest.id} AND is_active = TRUE ORDER BY sort_order ASC`;
      const itemsRaw = await sql<any[]>`SELECT id, category_id, name, description, price, tax_rate, dietary_type, prep_minutes, is_available, is_featured FROM public.menu_items WHERE restaurant_id = ${rest.id} ORDER BY sort_order ASC, name ASC`;
      const couponsRaw = await sql<any[]>`SELECT code, description, discount_type, discount_value, min_order_amount FROM public.discount_coupons WHERE restaurant_id = ${rest.id} AND is_active = TRUE`;
      const slotsRaw = await sql<any[]>`
        SELECT id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date, slot_label, max_slots, booked_count,
               (max_slots - booked_count) AS remaining, deposit_amount
        FROM public.booking_slots WHERE restaurant_id = ${rest.id} AND is_active = TRUE ORDER BY slot_date ASC, slot_label ASC
      `;

      return jsonResp({
        restaurant: await sanitizeRestaurant(rest, secrets),
        table: tables[0] || null,
        categories,
        items: itemsRaw.map((i) => numFields(i, ['price', 'tax_rate'])),
        coupons: couponsRaw.map((c) => numFields(c, ['discount_value', 'min_order_amount'])),
        slots: slotsRaw.map((s) => numFields(s, ['deposit_amount'])),
      });
    }

    if (method === 'GET' && pathname.startsWith('/api/public/qr/')) {
      const limit = await checkDistributedRateLimit(sql, `pub:${clientIp}`, 60_000, 120, 'Too many requests.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });
      const tableCode = sanitizeText(decodeURIComponent(pathname.slice('/api/public/qr/'.length)), 24);
      const rest = await getRestaurant();
      const origin = resolvePublicOrigin(req, rest);
      const targetUrl = `${origin}/?view=customer&table=${encodeURIComponent(tableCode)}`;
      const svg = await QRCode.toString(targetUrl, { type: 'svg', margin: 2, width: 240, color: { dark: '#07140F', light: '#FFFFFF' } });
      return jsonResp({
        tableCode,
        url: targetUrl,
        origin,
        usesPublicBaseUrl: Boolean(rest?.public_base_url || Deno.env.get('PUBLIC_BASE_URL')),
        svg,
      });
    }

    // Public Orders & Bookings
    if (method === 'POST' && pathname === '/api/public/orders') {
      const limit = await checkDistributedRateLimit(sql, `ord:${clientIp}`, 60_000, 30, 'Too many order requests. Slow down.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });
      const body = await readJsonBody(req);
      const result = await createOrderTransaction({ ...body, source: 'qr_menu' }, null, secrets);
      const cookies = result.guestAccessToken ? [`rms_guest_token=${encodeURIComponent(result.guestAccessToken)}; ${cookieFlags(req, 86400)}`] : [];
      return jsonResp(result, result.duplicatePrevented ? 200 : 201, {}, cookies);
    }

    if (method === 'GET' && pathname.startsWith('/api/public/orders/')) {
      const limit = await checkDistributedRateLimit(sql, `pub:${clientIp}`, 60_000, 120, 'Too many requests.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });
      const code = sanitizeText(decodeURIComponent(pathname.slice('/api/public/orders/'.length)), 80);
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code);
      const rows = isUuid
        ? await sql<any[]>`SELECT id, access_token_hash FROM public.orders WHERE id = ${code} LIMIT 1`
        : await sql<any[]>`SELECT id, access_token_hash FROM public.orders WHERE order_code = ${code} LIMIT 1`;
      if (!rows[0]) return jsonResp({ error: 'Order not found.' }, 404);
      const staffUser = await parseAuthUser(req, secrets);
      if (!(await verifyGuestOwnership(rows[0].access_token_hash, req, staffUser))) {
        return jsonResp({ error: 'Access denied. You do not have permission to view this order.' }, 403);
      }
      return jsonResp({ order: await getFullOrder(rows[0].id, secrets) });
    }

    if (method === 'POST' && pathname === '/api/public/bookings') {
      const limit = await checkDistributedRateLimit(sql, `ord:${clientIp}`, 60_000, 30, 'Too many booking requests. Slow down.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });
      const body = await readJsonBody(req);
      const result = await createSlotBookingTransaction(body, secrets);
      const cookies = result.guestAccessToken ? [`rms_guest_token=${encodeURIComponent(result.guestAccessToken)}; ${cookieFlags(req, 86400)}`] : [];
      return jsonResp(result, result.duplicatePrevented ? 200 : 201, {}, cookies);
    }

    if (method === 'GET' && pathname.startsWith('/api/public/bookings/')) {
      const limit = await checkDistributedRateLimit(sql, `pub:${clientIp}`, 60_000, 120, 'Too many requests.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });
      const code = sanitizeText(decodeURIComponent(pathname.slice('/api/public/bookings/'.length)), 80);
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code);
      const rows = isUuid
        ? await sql<any[]>`SELECT id, access_token_hash FROM public.table_bookings WHERE id = ${code} LIMIT 1`
        : await sql<any[]>`SELECT id, access_token_hash FROM public.table_bookings WHERE booking_code = ${code} LIMIT 1`;
      if (!rows[0]) return jsonResp({ error: 'Booking not found.' }, 404);
      const staffUser = await parseAuthUser(req, secrets);
      if (!(await verifyGuestOwnership(rows[0].access_token_hash, req, staffUser))) {
        return jsonResp({ error: 'Access denied. You do not own this booking.' }, 403);
      }
      return jsonResp({ booking: await getBooking(rows[0].id, secrets) });
    }

    // Payments
    if (method === 'POST' && (pathname === '/api/payments/create-order' || pathname === '/api/payments/razorpay/create-order')) {
      const limit = await checkDistributedRateLimit(sql, `pay:${clientIp}`, 60_000, 25, 'Too many payment requests.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });

      const body = await readJsonBody(req);
      const staffUser = await parseAuthUser(req, secrets);
      const rest = await getRestaurant();
      const cfg = await getPaymentConfigPostgres(rest, secrets);
      const gateway = (body.gateway || cfg.activeGateway || 'razorpay').toLowerCase();

      let targetType = 'order';
      let targetRow: any = null;
      let amountDue = 0;

      if (body.bookingId) {
        targetType = 'booking';
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(body.bookingId));
        const rows = isUuid
          ? await sql<any[]>`SELECT * FROM public.table_bookings WHERE id = ${body.bookingId} LIMIT 1`
          : await sql<any[]>`SELECT * FROM public.table_bookings WHERE booking_code = ${body.bookingId} LIMIT 1`;
        targetRow = rows[0];
        if (!targetRow) return jsonResp({ error: 'Booking not found.' }, 404);
        if (!(await verifyGuestOwnership(targetRow.access_token_hash, req, staffUser))) return jsonResp({ error: 'Access denied.' }, 403);
        amountDue = round2(targetRow.deposit_amount);
      } else {
        const oid = String(body.orderId || '');
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(oid);
        const rows = isUuid
          ? await sql<any[]>`SELECT * FROM public.orders WHERE id = ${oid} LIMIT 1`
          : await sql<any[]>`SELECT * FROM public.orders WHERE order_code = ${oid} LIMIT 1`;
        targetRow = rows[0];
        if (!targetRow) return jsonResp({ error: 'Order not found.' }, 404);
        if (!(await verifyGuestOwnership(targetRow.access_token_hash, req, staffUser))) return jsonResp({ error: 'Access denied.' }, 403);
        amountDue = round2(Number(targetRow.total_amount) - Number(targetRow.paid_amount));
      }

      if (amountDue <= 0) return jsonResp({ error: 'Nothing left to pay.' }, 400);
      const payIdem = sanitizeText(body.idempotencyKey || '', 100);
      if (!payIdem) return jsonResp({ error: 'Idempotency key is required for payment requests.' }, 400);

      const pendRows = await sql<any[]>`SELECT * FROM public.payments WHERE idempotency_key = ${payIdem} AND status = 'pending' LIMIT 1`;
      if (pendRows[0]?.provider_order_id) {
        return jsonResp({
          gateway,
          testMode: pendRows[0].provider === 'razorpay' ? !cfg.razorpay.configured : !cfg.stripe.configured,
          id: pendRows[0].provider_order_id,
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

      const originUrl = resolvePublicOrigin(req, rest);
      const retParam = targetType === 'order' ? `view=customer&table=${encodeURIComponent(body.tableCode || 'T1')}&stripe_order=${encodeURIComponent(targetRow.id)}` : 'view=customer';
      const gwOrder = await createGatewayOrderEdge({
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

      await sql`
        INSERT INTO public.payments (order_id, booking_id, provider, amount, currency, status, idempotency_key, provider_order_id)
        VALUES (
          ${targetType === 'order' ? targetRow.id : null},
          ${targetType === 'booking' ? targetRow.id : null},
          ${gateway}, ${amountDue}, ${rest.currency_code || 'INR'}, 'pending', ${payIdem}, ${gwOrder.id}
        )
      `;

      const simHex = Array.from(crypto.getRandomValues(new Uint8Array(6))).map((b) => b.toString(16).padStart(2, '0')).join('');
      return jsonResp({
        ...gwOrder,
        orderId: targetType === 'order' ? targetRow.id : null,
        bookingId: targetType === 'booking' ? targetRow.id : null,
        orderCode: targetRow.order_code || targetRow.booking_code,
        displayAmountInr: amountDue,
        restaurantName: rest.name,
        simulatorHint: gwOrder.testMode ? { samplePaymentId: gateway === 'stripe' ? gwOrder.id : `pay_sim_${simHex}` } : null,
      });
    }

    if (method === 'POST' && pathname === '/api/payments/razorpay/simulate-sign') {
      const rest = await getRestaurant();
      const cfg = await getPaymentConfigPostgres(rest, secrets);
      if (cfg.razorpay.configured && cfg.stripe.configured) return jsonResp({ error: 'Sandbox disabled in live mode.' }, 403);
      const body = await readJsonBody(req);
      if (body.gateway === 'stripe' && body.paymentIntentId) {
        return jsonResp({ stripeSignature: await hmacSha256(secrets.ephemeralSimSecret, String(body.paymentIntentId), 'hex') });
      }
      if (!body.razorpayOrderId || !body.razorpayPaymentId) return jsonResp({ error: 'Missing required parameters.' }, 400);
      return jsonResp({
        razorpaySignature: await hmacSha256(secrets.ephemeralSimSecret, `${body.razorpayOrderId}|${body.razorpayPaymentId}`, 'hex'),
      });
    }

    if (method === 'POST' && (pathname === '/api/payments/verify' || pathname === '/api/payments/razorpay/verify')) {
      const limit = await checkDistributedRateLimit(sql, `pay:${clientIp}`, 60_000, 25, 'Too many payment requests.');
      if (!limit.allowed) return jsonResp({ error: limit.message }, 429, { 'Retry-After': String(limit.retryAfterSec) });

      const body = await readJsonBody(req);
      const staffUser = await parseAuthUser(req, secrets);
      const rest = await getRestaurant();
      const cfg = await getPaymentConfigPostgres(rest, secrets);
      const gateway = (body.gateway || (body.paymentIntentId || body.sessionId ? 'stripe' : 'razorpay')).toLowerCase();

      let targetType = 'order';
      let targetRow: any = null;
      if (body.bookingId) {
        targetType = 'booking';
        const rows = await sql<any[]>`SELECT * FROM public.table_bookings WHERE id = ${body.bookingId} OR booking_code = ${body.bookingId} LIMIT 1`;
        targetRow = rows[0];
      } else {
        const oid = String(body.orderId || '');
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(oid);
        const rows = isUuid
          ? await sql<any[]>`SELECT * FROM public.orders WHERE id = ${oid} LIMIT 1`
          : await sql<any[]>`SELECT * FROM public.orders WHERE order_code = ${oid} LIMIT 1`;
        targetRow = rows[0];
      }
      if (!targetRow) return jsonResp({ error: 'Order or booking not found.' }, 404);
      if (!(await verifyGuestOwnership(targetRow.access_token_hash, req, staffUser))) return jsonResp({ error: 'Access denied.' }, 403);

      const expectedAmt = targetType === 'booking'
        ? round2(targetRow.deposit_amount)
        : round2(Number(targetRow.total_amount) - Number(targetRow.paid_amount));
      const gwOrderId = gateway === 'stripe' ? (body.paymentIntentId || body.sessionId) : body.razorpayOrderId;
      let gwPaymentId = gateway === 'stripe' ? (body.paymentIntentId || body.sessionId) : body.razorpayPaymentId;

      if (gateway === 'stripe') {
        const chk = await verifyStripePaymentEdge({
          paymentIntentId: body.paymentIntentId,
          sessionId: body.sessionId,
          expectedAmountMinor: Math.round(expectedAmt * 100),
          signature: body.stripeSignature,
          config: cfg,
          secrets,
        });
        if (!chk.valid) return jsonResp({ error: chk.reason || 'Stripe verification failed.' }, 400);
        if (chk.paymentIntentId) gwPaymentId = chk.paymentIntentId;
      } else {
        const chk = await verifyRazorpayPaymentEdge({
          razorpayOrderId: body.razorpayOrderId,
          razorpayPaymentId: body.razorpayPaymentId,
          razorpaySignature: body.razorpaySignature,
          config: cfg,
          secrets,
        });
        if (!chk.valid) {
          await sql`UPDATE public.payments SET status = 'failed', failure_reason = ${chk.reason}, updated_at = NOW() WHERE provider_order_id = ${body.razorpayOrderId || ''}`;
          return jsonResp({ error: chk.reason || 'Payment verification failed.' }, 400);
        }
      }

      const pendRows = await sql<any[]>`SELECT amount FROM public.payments WHERE provider_order_id = ${gwOrderId || ''} LIMIT 1`;
      const payAmt = pendRows[0] ? Number(pendRows[0].amount) : expectedAmt;

      try {
        const result = await recordVerifiedPayment({
          orderId: targetType === 'order' ? targetRow.id : null,
          bookingId: targetType === 'booking' ? targetRow.id : null,
          provider: gateway,
          amount: payAmt,
          providerOrderId: gwOrderId,
          providerPaymentId: gwPaymentId,
          providerSignature: body.razorpaySignature || body.stripeSignature || null,
          payload: { verifiedAt: new Date().toISOString() },
          secrets,
        });
        return jsonResp(result);
      } catch (confirmErr: any) {
        const refundRes = await attemptGatewayRefundEdge({
          gateway,
          paymentId: gwPaymentId,
          amountMinor: Math.round(payAmt * 100),
          config: cfg,
          reason: 'Post-payment confirmation failed',
        });
        if (pendRows[0]) {
          await sql`
            UPDATE public.payments SET status = ${refundRes.refunded ? 'refunded' : 'needs_manual_review'}, failure_reason = 'Confirmation failed'
            WHERE provider_order_id = ${gwOrderId}
          `;
        }
        console.error('[Payment Compensation]', confirmErr?.message);
        return jsonResp({ error: 'Confirmation failed; payment queued for refund or review.' }, 409);
      }
    }

    // Razorpay & Stripe Webhooks
    if (method === 'POST' && pathname === '/api/webhooks/razorpay') {
      const raw = await readRawBody(req);
      const rest = await getRestaurant();
      const cfg = await getPaymentConfigPostgres(rest, secrets);
      const sig = req.headers.get('x-razorpay-signature') || '';
      if (!cfg.razorpay.webhookSecret || !sig) return jsonResp({ error: 'Invalid webhook signature.' }, 401);
      const expected = await hmacSha256(cfg.razorpay.webhookSecret, raw, 'hex');
      if (!timingSafeEqualStr(sig, expected)) return jsonResp({ error: 'Invalid webhook signature.' }, 401);

      const event = JSON.parse(raw);
      if (event.event === 'payment.captured') {
        const p = event.payload?.payment?.entity;
        const orderId = p?.notes?.order_id || null;
        const bookingId = p?.notes?.booking_id || null;
        if (orderId || bookingId) {
          await recordVerifiedPayment({
            orderId,
            bookingId,
            provider: 'razorpay',
            amount: round2((p.amount || 0) / 100),
            providerOrderId: p.order_id,
            providerPaymentId: p.id,
            providerSignature: sig,
            payload: { webhookEvent: event.event },
            secrets,
          });
        }
      }
      return jsonResp({ received: true });
    }

    if (method === 'POST' && pathname === '/api/webhooks/stripe') {
      const raw = await readRawBody(req);
      const rest = await getRestaurant();
      const cfg = await getPaymentConfigPostgres(rest, secrets);
      const sigHdr = req.headers.get('stripe-signature') || '';
      if (!cfg.stripe.webhookSecret || !sigHdr) return jsonResp({ error: 'Invalid webhook signature.' }, 401);

      const parts = Object.fromEntries(sigHdr.split(',').map((kv) => kv.split('=')));
      const ts = parts.t;
      const v1 = parts.v1;
      if (!ts || !v1 || Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) {
        return jsonResp({ error: 'Invalid Stripe webhook timestamp.' }, 401);
      }
      const expected = await hmacSha256(cfg.stripe.webhookSecret, `${ts}.${raw}`, 'hex');
      if (!timingSafeEqualStr(v1, expected)) return jsonResp({ error: 'Invalid Stripe webhook signature.' }, 401);

      const event = JSON.parse(raw);
      if (event?.type === 'payment_intent.succeeded') {
        const pi = event.data.object;
        const orderId = pi.metadata?.order_id || null;
        const bookingId = pi.metadata?.booking_id || null;
        if (orderId || bookingId) {
          await recordVerifiedPayment({
            orderId,
            bookingId,
            provider: 'stripe',
            amount: round2((pi.amount_received || 0) / 100),
            providerOrderId: pi.id,
            providerPaymentId: pi.id,
            payload: { webhookEvent: event.type },
            secrets,
          });
        }
      } else if (event?.type === 'checkout.session.completed' && event.data?.object?.payment_status === 'paid') {
        const sess = event.data.object;
        const orderId = sess.metadata?.order_id || null;
        const bookingId = sess.metadata?.booking_id || null;
        if (orderId || bookingId) {
          await recordVerifiedPayment({
            orderId,
            bookingId,
            provider: 'stripe',
            amount: round2((sess.amount_total || 0) / 100),
            providerOrderId: sess.id,
            providerPaymentId: typeof sess.payment_intent === 'string' ? sess.payment_intent : sess.id,
            payload: { webhookEvent: event.type },
            secrets,
          });
        }
      }
      return jsonResp({ received: true });
    }

    // ---- Protected Staff / Admin Routes ----
    const user = await parseAuthUser(req, secrets);
    if (pathname.startsWith('/api/staff/')) {
      if (!user) return jsonResp({ error: 'Authentication required.' }, 401);
    }

    if (method === 'GET' && pathname === '/api/staff/overview') {
      const rest = await getRestaurant();
      const tables = await sql<any[]>`SELECT * FROM public.tables WHERE restaurant_id = ${rest.id} ORDER BY table_code ASC`;
      const categories = await sql<any[]>`SELECT * FROM public.menu_categories WHERE restaurant_id = ${rest.id} ORDER BY sort_order ASC`;
      const menuItemsRaw = await sql<any[]>`SELECT * FROM public.menu_items WHERE restaurant_id = ${rest.id} ORDER BY sort_order ASC, name ASC`;
      const couponsRaw = await sql<any[]>`SELECT * FROM public.discount_coupons WHERE restaurant_id = ${rest.id} ORDER BY created_at DESC`;
      const orders = await getFullOrdersBatch(rest.id, secrets, 120);

      const actShiftRows = await sql<any[]>`
        SELECT bs.*, s.full_name AS staff_name
        FROM public.billing_shifts bs JOIN public.staff s ON s.id = bs.staff_id
        WHERE bs.restaurant_id = ${rest.id} AND bs.status = 'open' ORDER BY bs.opened_at DESC LIMIT 1
      `;
      const recShiftsRaw = await sql<any[]>`
        SELECT bs.*, s.full_name AS staff_name
        FROM public.billing_shifts bs JOIN public.staff s ON s.id = bs.staff_id
        WHERE bs.restaurant_id = ${rest.id} ORDER BY bs.opened_at DESC LIMIT 15
      `;
      const activeShift = actShiftRows[0] ? numFields(actShiftRows[0], ['opening_float', 'total_cash_sales', 'total_online_sales', 'total_expenses', 'expected_cash', 'actual_cash', 'cash_variance']) : null;
      const cashMovementsRaw = activeShift
        ? await sql<any[]>`SELECT * FROM public.cash_movements WHERE shift_id = ${activeShift.id} ORDER BY created_at DESC`
        : [];

      const custRaw = await sql<any[]>`
        SELECT c.id, c.full_name, c.phone, c.phone_enc, c.total_orders, c.total_spent, c.last_visit_at,
               COALESCE(wc.marketing_opt_in, FALSE) AS marketing_opt_in, COALESCE(wc.transactional_opt_in, TRUE) AS transactional_opt_in
        FROM public.customers c LEFT JOIN public.whatsapp_consents wc ON wc.customer_id = c.id
        WHERE c.restaurant_id = ${rest.id} ORDER BY c.last_visit_at DESC NULLS LAST, c.created_at DESC LIMIT 80
      `;
      const canSeePhones = hasRole(user, ['cashier']);
      const customers = await Promise.all(custRaw.map(async (c) => ({
        id: c.id,
        full_name: c.full_name,
        phone: canSeePhones ? ((await decryptPii(c.phone_enc, secrets)) || c.phone) : c.phone,
        total_orders: Number(c.total_orders),
        total_spent: Number(c.total_spent),
        last_visit_at: c.last_visit_at,
        marketing_opt_in: Boolean(c.marketing_opt_in),
        transactional_opt_in: Boolean(c.transactional_opt_in),
      })));

      const automationRuns = await sql<any[]>`SELECT * FROM public.automation_runs ORDER BY created_at DESC LIMIT 30`;
      const waRaw = await sql<any[]>`SELECT id, message_type, template_name, status, recipient_phone, created_at FROM public.whatsapp_message_logs ORDER BY created_at DESC LIMIT 30`;
      const whatsappLogs = await Promise.all(waRaw.map(async (w) => ({
        ...w,
        recipient_phone: maskPhone((await decryptPii(w.recipient_phone, secrets)) || w.recipient_phone),
      })));

      const slotsRaw = await sql<any[]>`SELECT id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date, slot_label, max_slots, booked_count, deposit_amount FROM public.booking_slots WHERE restaurant_id = ${rest.id} ORDER BY slot_date ASC, slot_label ASC`;
      const bkIds = await sql<{ id: string }[]>`SELECT id FROM public.table_bookings WHERE restaurant_id = ${rest.id} ORDER BY created_at DESC LIMIT 40`;
      const bookings = await Promise.all(bkIds.map((b) => getBooking(b.id, secrets)));

      const backups = await sql<any[]>`SELECT id, label, sha256, row_counts, created_at FROM public.db_snapshots WHERE restaurant_id = ${rest.id} ORDER BY created_at DESC LIMIT 10`;
      const topDishesRaw = await sql<any[]>`
        SELECT oi.item_name, oi.dietary_type,
               SUM(oi.quantity)::int AS qty_sold,
               COALESCE(SUM(oi.line_total), 0)::numeric AS revenue
        FROM public.order_items oi
        JOIN public.orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = ${rest.id} AND o.status <> 'Cancelled'
        GROUP BY oi.item_name, oi.dietary_type
        ORDER BY qty_sold DESC, revenue DESC
        LIMIT 5
      `;
      const voidRows = await sql<any[]>`
        SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric AS amount
        FROM public.orders
        WHERE restaurant_id = ${rest.id} AND status = 'Cancelled'
      `;
      const topDishes = topDishesRaw.map((d) => ({ ...d, revenue: round2(d.revenue) }));
      const voidAudit = { count: Number(voidRows[0]?.count || 0), amount: round2(voidRows[0]?.amount || 0) };
      const staffMembers = hasRole(user, ['admin'])
        ? await sql<any[]>`
            SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.last_login_at, s.created_at,
                   r.role_key, r.display_name AS role_name
            FROM public.staff s JOIN public.user_roles r ON r.id = s.role_id
            WHERE s.restaurant_id = ${rest.id} ORDER BY s.created_at ASC
          `
        : [];
      const defaultAdminPinWarning = hasRole(user, ['admin']) ? await isDefaultAdminPinActive() : false;

      return jsonResp({
        restaurant: await sanitizeRestaurant(rest, secrets),
        lanUrl: resolvePublicOrigin(req, rest),
        tables,
        categories,
        menuItems: menuItemsRaw.map((i) => numFields(i, ['price', 'tax_rate'])),
        coupons: couponsRaw.map((c) => numFields(c, ['discount_value', 'min_order_amount', 'max_discount_amount'])),
        orders,
        activeShift,
        recentShifts: recShiftsRaw.map((s) => numFields(s, ['opening_float', 'total_cash_sales', 'total_online_sales', 'total_expenses', 'expected_cash', 'actual_cash', 'cash_variance'])),
        cashMovements: cashMovementsRaw.map((m) => numFields(m, ['amount'])),
        customers,
        automationRuns,
        whatsappLogs,
        slots: slotsRaw.map((s) => numFields(s, ['deposit_amount'])),
        bookings,
        backups,
        topDishes,
        voidAudit,
        staffMembers,
        defaultAdminPinWarning,
      });
    }

    if (method === 'POST' && pathname === '/api/staff/orders') {
      if (!hasRole(user, ['cashier', 'waiter'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const body = await readJsonBody(req);
      const res = await createOrderTransaction({ ...body, source: body.source || 'pos', autoConfirm: body.autoConfirm ?? true }, user, secrets);
      return jsonResp(res, res.duplicatePrevented ? 200 : 201);
    }

    if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/items$/)) {
      if (!hasRole(user, ['cashier', 'waiter'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
      const body = await readJsonBody(req);
      const res = await appendOrderItemsTransaction(orderId, body, user!, secrets);
      return jsonResp(res, 200);
    }

    if (method === 'PATCH' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/status$/)) {
      if (!hasRole(user, ['kitchen', 'cashier', 'waiter'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
      const { status, cancelReason } = await readJsonBody(req);
      const valid = ['Pending', 'Confirmed', 'Preparing', 'Ready', 'Served', 'Cancelled'];
      if (!valid.includes(status)) return jsonResp({ error: 'Invalid order status.' }, 400);

      const oRows = await sql<any[]>`SELECT * FROM public.orders WHERE id = ${orderId} LIMIT 1`;
      const order = oRows[0];
      if (!order) return jsonResp({ error: 'Order not found.' }, 404);

      const cleanReason = cancelReason ? sanitizeText(cancelReason, 200) : null;
      await sql.begin(async (tx) => {
        if (status === 'Confirmed') {
          await tx`UPDATE public.orders SET status = 'Confirmed', confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW() WHERE id = ${orderId}`;
        } else if (status === 'Preparing') {
          await tx`UPDATE public.orders SET status = 'Preparing', preparing_at = COALESCE(preparing_at, NOW()), updated_at = NOW() WHERE id = ${orderId}`;
        } else if (status === 'Ready') {
          await tx`UPDATE public.orders SET status = 'Ready', ready_at = COALESCE(ready_at, NOW()), updated_at = NOW() WHERE id = ${orderId}`;
        } else if (status === 'Served') {
          await tx`UPDATE public.orders SET status = 'Served', served_at = COALESCE(served_at, NOW()), updated_at = NOW() WHERE id = ${orderId}`;
        } else if (status === 'Cancelled') {
          await tx`UPDATE public.orders SET status = 'Cancelled', cancel_reason = COALESCE(${cleanReason}, cancel_reason), cancelled_at = COALESCE(cancelled_at, NOW()), updated_at = NOW() WHERE id = ${orderId}`;
        } else {
          await tx`UPDATE public.orders SET status = 'Pending', updated_at = NOW() WHERE id = ${orderId}`;
        }

        const itemStatus = status === 'Confirmed' ? 'Pending' : status;
        const kotStatus = status === 'Pending' || status === 'Confirmed' ? 'Queued' : status;
        await tx`UPDATE public.order_items SET kitchen_status = ${itemStatus} WHERE order_id = ${orderId}`;
        await tx`UPDATE public.kot_tickets SET status = ${kotStatus}, updated_at = NOW() WHERE order_id = ${orderId}`;

        if ((status === 'Served' || status === 'Cancelled') && order.table_id) {
          const others = await tx<any[]>`SELECT id FROM public.orders WHERE table_id = ${order.table_id} AND id <> ${orderId} AND status NOT IN ('Served', 'Cancelled') LIMIT 1`;
          if (!others[0]) {
            await tx`UPDATE public.tables SET status = 'available', updated_at = NOW() WHERE id = ${order.table_id}`;
          }
        }
      });

      const updated = await getFullOrder(orderId, secrets);
      await logAutomation('rms-kitchen-management', `order.status.${status.toLowerCase()}`, orderId, `Kitchen updated ${updated.order_code} to ${status}`);
      return jsonResp({ order: updated });
    }

    if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/pay$/)) {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Only Cashiers or Admins can record payments.' }, 403);
      const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
      const { provider = 'cash', amount, referenceId = null, idempotencyKey = null } = await readJsonBody(req);
      if (!['cash', 'upi_counter', 'card_counter'].includes(provider)) return jsonResp({ error: 'Unsupported payment provider.' }, 400);

      const oRows = await sql<any[]>`SELECT * FROM public.orders WHERE id = ${orderId} LIMIT 1`;
      if (!oRows[0]) return jsonResp({ error: 'Order not found.' }, 404);
      const bal = round2(Number(oRows[0].total_amount) - Number(oRows[0].paid_amount));
      const payAmt = amount ? validatePositiveNumber(amount, 'Amount', { min: 0.01, max: Math.max(0.01, bal + 0.01) }) : bal;
      const randHex = Array.from(crypto.getRandomValues(new Uint8Array(6))).map((b) => b.toString(16).padStart(2, '0')).join('');

      const res = await recordVerifiedPayment({
        orderId,
        provider,
        amount: payAmt,
        idempotencyKey: idempotencyKey ? sanitizeText(idempotencyKey, 100) : null,
        providerPaymentId: referenceId ? sanitizeText(referenceId, 80) : `${provider}_${randHex}`,
        staffId: user!.staffId,
        payload: { collectedBy: user!.fullName },
        secrets,
      });
      return jsonResp(res);
    }

    if (method === 'POST' && pathname.match(/^\/api\/staff\/orders\/[^/]+\/void$/)) {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Only Cashiers or Admins can void invoices.' }, 403);
      const orderId = sanitizeText(decodeURIComponent(pathname.split('/')[4]), 64);
      const { reason } = await readJsonBody(req);
      const cleanReason = sanitizeText(reason, 200);
      if (cleanReason.length < 3) return jsonResp({ error: 'Void/refund reason is required (min 3 characters).' }, 400);

      await sql.begin(async (tx) => {
        await tx`UPDATE public.orders SET status = 'Cancelled', payment_status = 'refunded', cancel_reason = ${cleanReason}, cancelled_at = NOW(), updated_at = NOW() WHERE id = ${orderId}`;
        await tx`UPDATE public.invoices SET status = 'void' WHERE order_id = ${orderId}`;
        await tx`UPDATE public.payments SET status = 'refunded', updated_at = NOW() WHERE order_id = ${orderId} AND status = 'verified'`;
      });
      return jsonResp({ order: await getFullOrder(orderId, secrets) });
    }

    // Menu Items
    if (method === 'POST' && pathname === '/api/staff/menu/items') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const name = sanitizeText(b.name, 160);
      if (!name) return jsonResp({ error: 'Dish name is required.' }, 400);
      const price = validatePositiveNumber(b.price, 'Price', { min: 0, max: 100000 });
      const taxRate = validatePositiveNumber(b.taxRate ?? 5, 'GST %', { min: 0, max: 40 });
      const prepMinutes = validatePositiveNumber(b.prepMinutes ?? 15, 'Prep minutes', { min: 1, max: 240 });
      const dietaryType = ['veg', 'non_veg', 'egg', 'vegan'].includes(b.dietaryType) ? b.dietaryType : 'veg';
      const id = `item-${crypto.randomUUID().slice(0, 8)}`;
      await sql`
        INSERT INTO public.menu_items (id, restaurant_id, category_id, sku, name, description, price, tax_rate, dietary_type, prep_minutes, is_available)
        VALUES (${id}, ${rest.id}, ${sanitizeText(b.categoryId, 64)}, ${sanitizeText(b.sku || `SKU-${id.slice(-4)}`, 40)}, ${name}, ${sanitizeText(b.description || '', 300)}, ${price}, ${taxRate}, ${dietaryType}, ${prepMinutes}, ${b.isAvailable !== false})
      `;
      const row = await sql<any[]>`SELECT * FROM public.menu_items WHERE id = ${id} LIMIT 1`;
      return jsonResp({ item: numFields(row[0], ['price', 'tax_rate']) }, 201);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/staff/menu/items/')) {
      if (!hasRole(user, ['kitchen', 'admin'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/menu/items/'.length)), 64);
      const b = await readJsonBody(req);
      const rows = await sql<any[]>`SELECT * FROM public.menu_items WHERE id = ${id} LIMIT 1`;
      if (!rows[0]) return jsonResp({ error: 'Menu item not found.' }, 404);
      if (user!.roleKey !== 'admin' && (b.price !== undefined || b.name !== undefined || b.taxRate !== undefined || b.categoryId !== undefined)) {
        return jsonResp({ error: 'Only Admin can modify dish pricing, names, or GST.' }, 403);
      }
      const dietary = b.dietaryType !== undefined && ['veg', 'non_veg', 'egg', 'vegan'].includes(b.dietaryType) ? b.dietaryType : null;
      await sql`
        UPDATE public.menu_items
        SET name = COALESCE(${b.name !== undefined ? sanitizeText(b.name, 160) : null}, name),
            description = COALESCE(${b.description !== undefined ? sanitizeText(b.description, 300) : null}, description),
            category_id = COALESCE(${b.categoryId !== undefined ? sanitizeText(b.categoryId, 64) : null}, category_id),
            dietary_type = COALESCE(${dietary}, dietary_type),
            price = COALESCE(${b.price !== undefined ? validatePositiveNumber(b.price, 'Price', { min: 0, max: 100000 }) : null}, price),
            tax_rate = COALESCE(${b.taxRate !== undefined ? validatePositiveNumber(b.taxRate, 'GST %', { min: 0, max: 40 }) : null}, tax_rate),
            prep_minutes = COALESCE(${b.prepMinutes !== undefined ? validatePositiveNumber(b.prepMinutes, 'Prep minutes', { min: 1, max: 240 }) : null}, prep_minutes),
            is_available = COALESCE(${b.isAvailable !== undefined ? Boolean(b.isAvailable) : null}, is_available),
            updated_at = NOW()
        WHERE id = ${id}
      `;
      const updated = await sql<any[]>`SELECT * FROM public.menu_items WHERE id = ${id} LIMIT 1`;
      return jsonResp({ item: numFields(updated[0], ['price', 'tax_rate']) });
    }

    // Tables & Bookings
    if (method === 'POST' && pathname === '/api/staff/tables') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const code = sanitizeText(b.tableCode, 24).toUpperCase();
      if (!code) return jsonResp({ error: 'Table code is required.' }, 400);
      const qrTok = Array.from(crypto.getRandomValues(new Uint8Array(12))).map((x) => x.toString(16).padStart(2, '0')).join('');
      const ins = await sql<any[]>`
        INSERT INTO public.tables (restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
        VALUES (${rest.id}, ${code}, ${sanitizeText(b.tableName || `Table ${code}`, 80)}, ${sanitizeText(b.zone || 'Main Hall', 60)}, ${validatePositiveNumber(b.capacity || 4, 'Capacity', { min: 1, max: 40 })}, ${qrTok}, 'available')
        RETURNING *
      `;
      return jsonResp({ table: ins[0] }, 201);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/staff/tables/')) {
      if (!hasRole(user, ['cashier', 'waiter'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/tables/'.length)), 64);
      const { status } = await readJsonBody(req);
      if (!['available', 'occupied', 'billing', 'reserved'].includes(status)) return jsonResp({ error: 'Invalid table status.' }, 400);
      const rows = await sql<any[]>`UPDATE public.tables SET status = ${status}, updated_at = NOW() WHERE id = ${id} RETURNING *`;
      return jsonResp({ table: rows[0] });
    }

    if (method === 'POST' && pathname === '/api/staff/booking-slots') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const slotDate = sanitizeText(b.slotDate, 20);
      const slotLabel = sanitizeText(b.slotLabel, 80);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate) || !slotLabel) return jsonResp({ error: 'Valid YYYY-MM-DD slotDate and label required.' }, 400);
      const maxSlots = validatePositiveNumber(b.maxSlots || 4, 'Max capacity', { min: 1, max: 100 });
      const dep = validatePositiveNumber(b.depositAmount ?? 0, 'Deposit', { min: 0, max: 50000 });
      const ins = await sql<any[]>`
        INSERT INTO public.booking_slots (restaurant_id, slot_date, slot_label, max_slots, booked_count, deposit_amount)
        VALUES (${rest.id}, ${slotDate}::date, ${slotLabel}, ${maxSlots}, 0, ${dep}) RETURNING id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date, slot_label, max_slots, booked_count, deposit_amount
      `;
      return jsonResp({ slot: numFields(ins[0], ['deposit_amount']) }, 201);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/staff/bookings/')) {
      if (!hasRole(user, ['cashier', 'waiter'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/bookings/'.length)), 64);
      const { status } = await readJsonBody(req);
      if (!['Pending', 'Confirmed', 'Seated', 'Completed', 'Cancelled'].includes(status)) return jsonResp({ error: 'Invalid booking status.' }, 400);

      await sql.begin(async (tx) => {
        const rows = await tx<any[]>`SELECT * FROM public.table_bookings WHERE id = ${id} FOR UPDATE`;
        const b = rows[0];
        if (!b) throw new HttpError(404, 'Booking not found.');
        if (status === 'Cancelled' && b.status !== 'Cancelled') {
          await tx`UPDATE public.booking_slots SET booked_count = GREATEST(0, booked_count - 1) WHERE id = ${b.slot_id}`;
        }
        await tx`UPDATE public.table_bookings SET status = ${status}, updated_at = NOW() WHERE id = ${id}`;
      });
      return jsonResp({ booking: await getBooking(id, secrets) });
    }

    // Shifts
    if (method === 'POST' && pathname === '/api/staff/shifts/open') {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Cashier or Admin required.' }, 403);
      const rest = await getRestaurant();
      const already = await sql<any[]>`SELECT id FROM public.billing_shifts WHERE restaurant_id = ${rest.id} AND status = 'open' LIMIT 1`;
      if (already[0]) return jsonResp({ error: 'An active shift is already open.' }, 400);
      const { openingFloat = 0 } = await readJsonBody(req);
      const fl = round2(validatePositiveNumber(openingFloat, 'Opening float', { min: 0, max: 500000 }));
      const ins = await sql<any[]>`
        INSERT INTO public.billing_shifts (restaurant_id, staff_id, status, opening_float, expected_cash)
        VALUES (${rest.id}, ${user!.staffId}, 'open', ${fl}, ${fl}) RETURNING *
      `;
      return jsonResp({ shift: numFields(ins[0], ['opening_float', 'expected_cash']) }, 201);
    }

    if (method === 'POST' && pathname === '/api/staff/shifts/cash-movement') {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Cashier or Admin required.' }, 403);
      const rest = await getRestaurant();
      const { movementType, amount, reason } = await readJsonBody(req);
      const amt = round2(validatePositiveNumber(amount, 'Amount', { min: 0.01, max: 500000 }));
      const cleanReason = sanitizeText(reason, 200);
      if (!['cash_in', 'cash_out', 'expense'].includes(movementType) || !cleanReason) {
        return jsonResp({ error: 'Valid movementType, amount, and reason required.' }, 400);
      }
      let updatedShift: any;
      await sql.begin(async (tx) => {
        const sRows = await tx<any[]>`SELECT * FROM public.billing_shifts WHERE restaurant_id = ${rest.id} AND status = 'open' LIMIT 1 FOR UPDATE`;
        if (!sRows[0]) throw new HttpError(400, 'No open shift found.');
        await tx`
          INSERT INTO public.cash_movements (shift_id, staff_id, movement_type, amount, reason)
          VALUES (${sRows[0].id}, ${user!.staffId}, ${movementType}, ${amt}, ${cleanReason})
        `;
        const delta = movementType === 'cash_in' ? amt : -amt;
        const expInc = movementType === 'expense' ? amt : 0;
        const upd = await tx<any[]>`
          UPDATE public.billing_shifts SET expected_cash = expected_cash + ${delta}, total_expenses = total_expenses + ${expInc}
          WHERE id = ${sRows[0].id} RETURNING *
        `;
        updatedShift = upd[0];
      });
      return jsonResp({ shift: numFields(updatedShift, ['opening_float', 'expected_cash', 'total_expenses']) }, 201);
    }

    if (method === 'POST' && pathname === '/api/staff/shifts/close') {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Cashier or Admin required.' }, 403);
      const rest = await getRestaurant();
      const sRows = await sql<any[]>`SELECT * FROM public.billing_shifts WHERE restaurant_id = ${rest.id} AND status = 'open' LIMIT 1`;
      if (!sRows[0]) return jsonResp({ error: 'No open shift to close.' }, 400);
      const { actualCash, notes = '' } = await readJsonBody(req);
      const actual = round2(validatePositiveNumber(actualCash, 'Actual cash', { min: 0, max: 1000000 }));
      const variance = round2(actual - Number(sRows[0].expected_cash));
      const upd = await sql<any[]>`
        UPDATE public.billing_shifts SET status = 'closed', actual_cash = ${actual}, cash_variance = ${variance},
        notes = ${sanitizeText(notes, 300)}, closed_at = NOW() WHERE id = ${sRows[0].id} RETURNING *
      `;
      return jsonResp({ shift: numFields(upd[0], ['opening_float', 'expected_cash', 'actual_cash', 'cash_variance']) });
    }

    // GST CSV Export (Formula Injection Safe)
    if (method === 'GET' && pathname === '/api/staff/reports/gst-csv') {
      if (!hasRole(user, ['cashier'])) return jsonResp({ error: 'Forbidden.' }, 403);
      const rows = await sql<any[]>`
        SELECT i.invoice_number, i.issued_at, o.order_code, o.order_type, o.status AS order_status,
               o.payment_status, o.payment_method, i.customer_name, i.customer_phone, i.customer_gstin,
               i.subtotal, i.discount_amount, i.cgst_amount, i.sgst_amount, i.service_charge_amount,
               i.packaging_charge, i.round_off, i.grand_total
        FROM public.invoices i JOIN public.orders o ON o.id = i.order_id
        ORDER BY i.issued_at DESC
      `;
      const header = [
        'Invoice Number', 'Issued At', 'Order Code', 'Order Type', 'Order Status',
        'Payment Status', 'Payment Method', 'Customer Name', 'Phone', 'Customer GSTIN',
        'Subtotal', 'Discount', 'CGST', 'SGST', 'Service Charge', 'Packaging', 'Round Off', 'Grand Total',
      ];
      const escapeCsv = (v: unknown) => {
        const s = String(v ?? '');
        const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const lines = [header.map(escapeCsv).join(',')];
      for (const r of rows) {
        const phone = (await decryptPii(r.customer_phone, secrets)) || r.customer_phone;
        lines.push([
          r.invoice_number, r.issued_at, r.order_code, r.order_type, r.order_status,
          r.payment_status, r.payment_method, r.customer_name, phone, r.customer_gstin,
          r.subtotal, r.discount_amount, r.cgst_amount, r.sgst_amount, r.service_charge_amount,
          r.packaging_charge, r.round_off, r.grand_total,
        ].map(escapeCsv).join(','));
      }
      return new Response(lines.join('\n'), {
        status: 200,
        headers: securityHeaders({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="gst-sales-report.csv"',
        }),
      });
    }

    // Settings, Coupons, Staff Management, Handover, Backups
    if (method === 'PATCH' && pathname === '/api/staff/settings') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const webhookUrl = b.n8n_webhook_base_url !== undefined ? validateWebhookUrl(b.n8n_webhook_base_url) : null;
      const pubUrl = b.public_base_url !== undefined ? validateOptionalPublicUrl(b.public_base_url) : null;
      const gw = b.payment_gateway && ['razorpay', 'stripe'].includes(b.payment_gateway) ? b.payment_gateway : null;
      const encKey = b.razorpay_key_secret ? await encryptPii(sanitizeText(b.razorpay_key_secret, 160), secrets) : null;
      const encWh = b.razorpay_webhook_secret ? await encryptPii(sanitizeText(b.razorpay_webhook_secret, 160), secrets) : null;

      await sql`
        UPDATE public.restaurants
        SET name = COALESCE(${b.name !== undefined ? sanitizeText(b.name, 160) : null}, name),
            legal_name = COALESCE(${b.legal_name !== undefined ? sanitizeText(b.legal_name, 200) : null}, legal_name),
            gstin = COALESCE(${b.gstin !== undefined ? sanitizeText(b.gstin, 32) : null}, gstin),
            fssai_number = COALESCE(${b.fssai_number !== undefined ? sanitizeText(b.fssai_number, 32) : null}, fssai_number),
            phone = COALESCE(${b.phone !== undefined ? sanitizeText(b.phone, 32) : null}, phone),
            address = COALESCE(${b.address !== undefined ? sanitizeText(b.address, 300) : null}, address),
            default_cgst_rate = COALESCE(${b.default_cgst_rate !== undefined ? validatePositiveNumber(b.default_cgst_rate, 'CGST %', { min: 0, max: 25 }) : null}, default_cgst_rate),
            default_sgst_rate = COALESCE(${b.default_sgst_rate !== undefined ? validatePositiveNumber(b.default_sgst_rate, 'SGST %', { min: 0, max: 25 }) : null}, default_sgst_rate),
            default_service_charge_rate = COALESCE(${b.default_service_charge_rate !== undefined ? validatePositiveNumber(b.default_service_charge_rate, 'Service %', { min: 0, max: 30 }) : null}, default_service_charge_rate),
            receipt_footer = COALESCE(${b.receipt_footer !== undefined ? sanitizeText(b.receipt_footer, 300) : null}, receipt_footer),
            payment_gateway = COALESCE(${gw}, payment_gateway),
            razorpay_key_id = COALESCE(${b.razorpay_key_id !== undefined ? sanitizeText(b.razorpay_key_id, 120) : null}, razorpay_key_id),
            razorpay_key_secret = CASE WHEN ${encKey} IS NOT NULL AND ${encKey} <> '' THEN ${encKey} ELSE razorpay_key_secret END,
            razorpay_webhook_secret = CASE WHEN ${encWh} IS NOT NULL AND ${encWh} <> '' THEN ${encWh} ELSE razorpay_webhook_secret END,
            n8n_webhook_base_url = COALESCE(${webhookUrl}, n8n_webhook_base_url),
            public_base_url = COALESCE(${pubUrl}, public_base_url),
            updated_at = NOW()
        WHERE id = ${rest.id}
      `;
      return jsonResp({ restaurant: await sanitizeRestaurant(await getRestaurant(), secrets) });
    }

    if (method === 'POST' && pathname === '/api/staff/coupons') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const code = sanitizeText(b.code, 40).toUpperCase();
      if (!code) return jsonResp({ error: 'Coupon code is required.' }, 400);
      await sql`
        INSERT INTO public.discount_coupons (restaurant_id, code, description, discount_type, discount_value, min_order_amount, max_discount_amount)
        VALUES (
          ${rest.id}, ${code}, ${sanitizeText(b.description || '', 200)},
          ${b.discountType === 'flat' ? 'flat' : 'percent'},
          ${validatePositiveNumber(b.discountValue || 10, 'Discount value', { min: 0.01, max: 50000 })},
          ${validatePositiveNumber(b.minOrderAmount || 0, 'Min order', { min: 0, max: 100000 })},
          ${b.maxDiscountAmount ? validatePositiveNumber(b.maxDiscountAmount, 'Max discount', { min: 1, max: 50000 }) : null}
        )
      `;
      const coupons = await sql<any[]>`SELECT * FROM public.discount_coupons WHERE restaurant_id = ${rest.id}`;
      return jsonResp({ coupons: coupons.map((c) => numFields(c, ['discount_value', 'min_order_amount'])) }, 201);
    }

    if (method === 'POST' && pathname === '/api/staff/members') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const rest = await getRestaurant();
      const fullName = sanitizeText(b.fullName, 120);
      const email = validateOptionalEmail(b.email);
      const roleKey = sanitizeText(b.roleKey, 32);
      const rawPin = String(b.pin ?? '');
      if (!fullName || !email) return jsonResp({ error: 'Full name and valid email required.' }, 400);
      if (!rawPin || new TextEncoder().encode(rawPin).length > 72) return jsonResp({ error: 'PIN must be 4-72 bytes.' }, 400);
      const cleanPin = sanitizeText(rawPin, 72);
      if (cleanPin.length < 4) return jsonResp({ error: 'PIN must be at least 4 characters.' }, 400);

      const roleRows = await sql<any[]>`SELECT id FROM public.user_roles WHERE role_key = ${roleKey} LIMIT 1`;
      if (!roleRows[0]) return jsonResp({ error: 'Invalid role selected.' }, 400);
      const dup = await sql<any[]>`SELECT id FROM public.staff WHERE lower(email) = ${email} LIMIT 1`;
      if (dup[0]) return jsonResp({ error: 'Staff email already exists.' }, 409);

      const phoneMasked = b.phone ? maskPhone(validatePhone(b.phone)) : '';
      const ins = await sql<any[]>`
        INSERT INTO public.staff (restaurant_id, role_id, full_name, email, phone, pin_hash, is_active)
        VALUES (${rest.id}, ${roleRows[0].id}, ${fullName}, ${email}, ${phoneMasked}, ${hashPin(cleanPin)}, TRUE)
        RETURNING id
      `;
      const created = await sql<any[]>`
        SELECT s.id, s.full_name, s.email, s.phone, s.is_active, s.created_at, r.role_key, r.display_name AS role_name
        FROM public.staff s JOIN public.user_roles r ON r.id = s.role_id WHERE s.id = ${ins[0].id} LIMIT 1
      `;
      return jsonResp({ member: created[0] }, 201);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/staff/members/')) {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const id = sanitizeText(decodeURIComponent(pathname.slice('/api/staff/members/'.length)), 64);
      const b = await readJsonBody(req);
      const rows = await sql<any[]>`SELECT s.*, r.role_key FROM public.staff s JOIN public.user_roles r ON r.id = s.role_id WHERE s.id = ${id} LIMIT 1`;
      const target = rows[0];
      if (!target) return jsonResp({ error: 'Staff member not found.' }, 404);
      if (b.isActive === false && target.id === user!.staffId) return jsonResp({ error: 'Cannot deactivate your own active Admin account.' }, 400);
      if (b.isActive === false && target.role_key === 'admin') {
        const cnt = await sql<{ cnt: string }[]>`SELECT COUNT(*) AS cnt FROM public.staff s JOIN public.user_roles r ON r.id = s.role_id WHERE s.restaurant_id = ${target.restaurant_id} AND r.role_key = 'admin' AND s.is_active = TRUE`;
        if (Number(cnt[0].cnt) <= 1) return jsonResp({ error: 'At least one active Admin must remain.' }, 400);
      }

      let newHash: string | null = null;
      if (b.pin !== undefined && String(b.pin).length > 0) {
        const rawPin = String(b.pin);
        if (new TextEncoder().encode(rawPin).length > 72) return jsonResp({ error: 'PIN exceeds 72 bytes.' }, 400);
        const cleanPin = sanitizeText(rawPin, 72);
        if (cleanPin.length < 4) return jsonResp({ error: 'PIN must be at least 4 characters.' }, 400);
        newHash = hashPin(cleanPin);
      }

      await sql.begin(async (tx) => {
        await tx`
          UPDATE public.staff
          SET full_name = COALESCE(${b.fullName !== undefined ? sanitizeText(b.fullName, 120) : null}, full_name),
              is_active = COALESCE(${b.isActive !== undefined ? Boolean(b.isActive) : null}, is_active),
              pin_hash = COALESCE(${newHash}, pin_hash),
              updated_at = NOW()
          WHERE id = ${id}
        `;
        if (newHash || b.isActive === false) {
          await tx`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE staff_id = ${id} AND revoked_at IS NULL`;
        }
      });
      return jsonResp({ ok: true, defaultAdminPinWarning: await isDefaultAdminPinActive() });
    }

    if (method === 'POST' && pathname === '/api/staff/handover-reset') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const b = await readJsonBody(req);
      const curRaw = String(b.currentPin ?? '');
      if (!curRaw || new TextEncoder().encode(curRaw).length > 72) return jsonResp({ error: 'Confirm your current PIN first.' }, 400);
      const adminRows = await sql<any[]>`SELECT * FROM public.staff WHERE id = ${user!.staffId} AND is_active = TRUE LIMIT 1`;
      const adminRow = adminRows[0];
      if (!adminRow || !verifyPin(curRaw, adminRow.pin_hash)) return jsonResp({ error: 'Current Admin PIN is incorrect.' }, 401);

      const rest = await getRestaurant();
      const nextName = b.restaurantName ? sanitizeText(b.restaurantName, 160) : rest.name;
      const nextOwnerEmail = b.ownerEmail ? validateOptionalEmail(b.ownerEmail) : adminRow.email;
      const nextPubUrl = b.publicBaseUrl !== undefined ? validateOptionalPublicUrl(b.publicBaseUrl) : (rest.public_base_url || '');

      let nextPinHash: string | null = null;
      if (b.newPin && String(b.newPin).length > 0) {
        const rawPin = String(b.newPin);
        if (new TextEncoder().encode(rawPin).length > 72) return jsonResp({ error: 'New PIN exceeds 72 bytes.' }, 400);
        const cleanPin = sanitizeText(rawPin, 72);
        if (cleanPin.length < 4) return jsonResp({ error: 'New PIN must be at least 4 characters.' }, 400);
        nextPinHash = hashPin(cleanPin);
      }

      if (nextOwnerEmail && nextOwnerEmail !== adminRow.email) {
        const dup = await sql<any[]>`SELECT id FROM public.staff WHERE lower(email) = ${nextOwnerEmail} AND id <> ${adminRow.id} LIMIT 1`;
        if (dup[0]) return jsonResp({ error: 'Email already used by another staff member.' }, 409);
      }

      // Record pre-handover snapshot metadata first
      const countsRows = await sql<any[]>`
        SELECT
          (SELECT COUNT(*)::int FROM public.orders WHERE restaurant_id = ${rest.id}) AS orders,
          (SELECT COUNT(*)::int FROM public.invoices WHERE restaurant_id = ${rest.id}) AS invoices,
          (SELECT COUNT(*)::int FROM public.table_bookings WHERE restaurant_id = ${rest.id}) AS bookings
      `;
      const snapHash = await sha256Hex(JSON.stringify({ restId: rest.id, counts: countsRows[0], ts: Date.now() }));
      await sql`
        INSERT INTO public.db_snapshots (restaurant_id, label, sha256, row_counts, created_by_staff_id)
        VALUES (${rest.id}, 'pre-handover', ${snapHash}, ${JSON.stringify(countsRows[0])}::jsonb, ${adminRow.id})
      `;

      await sql.begin(async (tx) => {
        await tx`UPDATE public.restaurants SET name = ${nextName}, public_base_url = ${nextPubUrl}, updated_at = NOW() WHERE id = ${rest.id}`;
        await tx`UPDATE public.staff SET email = ${nextOwnerEmail}, pin_hash = COALESCE(${nextPinHash}, pin_hash), updated_at = NOW() WHERE id = ${adminRow.id}`;

        if (b.clearDemoOrders !== false) {
          await tx`DELETE FROM public.cash_movements WHERE shift_id IN (SELECT id FROM public.billing_shifts WHERE restaurant_id = ${rest.id})`;
          await tx`DELETE FROM public.payments WHERE order_id IN (SELECT id FROM public.orders WHERE restaurant_id = ${rest.id}) OR booking_id IN (SELECT id FROM public.table_bookings WHERE restaurant_id = ${rest.id})`;
          await tx`DELETE FROM public.kot_tickets WHERE order_id IN (SELECT id FROM public.orders WHERE restaurant_id = ${rest.id})`;
          await tx`DELETE FROM public.invoices WHERE restaurant_id = ${rest.id}`;
          await tx`DELETE FROM public.order_items WHERE order_id IN (SELECT id FROM public.orders WHERE restaurant_id = ${rest.id})`;
          await tx`DELETE FROM public.orders WHERE restaurant_id = ${rest.id}`;
          await tx`DELETE FROM public.table_bookings WHERE restaurant_id = ${rest.id}`;
          await tx`UPDATE public.booking_slots SET booked_count = 0 WHERE restaurant_id = ${rest.id}`;
          await tx`DELETE FROM public.billing_shifts WHERE restaurant_id = ${rest.id}`;
          await tx`DELETE FROM public.customers WHERE restaurant_id = ${rest.id}`;
          await tx`DELETE FROM public.automation_runs WHERE workflow_key IS NOT NULL`;
          await tx`DELETE FROM public.whatsapp_message_logs WHERE id IS NOT NULL`;
          await tx`UPDATE public.tables SET status = 'available' WHERE restaurant_id = ${rest.id}`;
          await tx`UPDATE public.counters SET seq_value = 0 WHERE counter_key IN ('order', 'invoice', 'kot')`;
        }
        if (nextPinHash) {
          await tx`UPDATE public.refresh_tokens SET revoked_at = NOW() WHERE staff_id = ${adminRow.id} AND revoked_at IS NULL`;
        }
      });

      return jsonResp({
        ok: true,
        backupCreated: `pre-handover-${snapHash.slice(0, 12)}`,
        restaurant: await sanitizeRestaurant(await getRestaurant(), secrets),
        defaultAdminPinWarning: await isDefaultAdminPinActive(),
      });
    }

    if (method === 'POST' && pathname === '/api/staff/backups/run') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const rest = await getRestaurant();
      const counts = await sql<any[]>`
        SELECT
          (SELECT COUNT(*)::int FROM public.orders WHERE restaurant_id = ${rest.id}) AS orders,
          (SELECT COUNT(*)::int FROM public.invoices WHERE restaurant_id = ${rest.id}) AS invoices,
          (SELECT COUNT(*)::int FROM public.menu_items WHERE restaurant_id = ${rest.id}) AS menu_items,
          (SELECT COUNT(*)::int FROM public.table_bookings WHERE restaurant_id = ${rest.id}) AS bookings
      `;
      const hash = await sha256Hex(JSON.stringify({ restId: rest.id, counts: counts[0], at: Date.now() }));
      const ins = await sql<any[]>`
        INSERT INTO public.db_snapshots (restaurant_id, label, sha256, row_counts, created_by_staff_id)
        VALUES (${rest.id}, 'manual', ${hash}, ${JSON.stringify(counts[0])}::jsonb, ${user!.staffId})
        RETURNING id, label, sha256, created_at
      `;
      return jsonResp({ backup: `snapshot-${ins[0].id.slice(0, 8)}.json`, sha256: ins[0].sha256, createdAt: ins[0].created_at }, 201);
    }

    if (method === 'GET' && pathname === '/api/staff/backups/export') {
      if (!hasRole(user, ['admin'])) return jsonResp({ error: 'Admin role required.' }, 403);
      const rest = await getRestaurant();
      const bundle = {
        exportedAt: new Date().toISOString(),
        restaurant: await sanitizeRestaurant(rest, secrets),
        menuItems: await sql`SELECT * FROM public.menu_items WHERE restaurant_id = ${rest.id}`,
        tables: await sql`SELECT * FROM public.tables WHERE restaurant_id = ${rest.id}`,
        orders: await sql`SELECT * FROM public.orders WHERE restaurant_id = ${rest.id} ORDER BY created_at DESC`,
        invoices: await sql`SELECT * FROM public.invoices WHERE restaurant_id = ${rest.id} ORDER BY issued_at DESC`,
        bookings: await sql`SELECT * FROM public.table_bookings WHERE restaurant_id = ${rest.id} ORDER BY created_at DESC`,
        shifts: await sql`SELECT * FROM public.billing_shifts WHERE restaurant_id = ${rest.id} ORDER BY opened_at DESC`,
      };
      const jsonStr = JSON.stringify(bundle, null, 2);
      const checksum = await sha256Hex(jsonStr);
      return new Response(jsonStr, {
        status: 200,
        headers: securityHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="emberpos-backup-${new Date().toISOString().slice(0, 10)}.json"`,
          'X-Backup-SHA256': checksum,
        }),
      });
    }

    return jsonResp({ error: 'Resource not found.' }, 404);
  } catch (err: any) {
    if (err instanceof HttpError) return jsonResp({ error: err.message }, err.status);
    console.error('[Edge Error]', pathname, err?.message);
    return jsonResp({ error: 'An internal error occurred. Please try again.' }, 500);
  }
});
