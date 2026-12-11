import type postgres from 'npm:postgres@3.4.5';
import { HttpError, decryptPii, hmacSha256, timingSafeEqualStr, type SecretBundle } from './security.ts';

export function round2(n: unknown): number {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

export interface OrderCalculationResult {
  resolvedItems: Array<{
    menu_item_id: string;
    item_name: string;
    dietary_type: string;
    unit_price: number;
    tax_rate: number;
    quantity: number;
    line_subtotal: number;
    line_tax: number;
    line_total: number;
    special_instructions: string;
  }>;
  subtotal: number;
  discountCode: string | null;
  discountType: string | null;
  discountValue: number;
  discountAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  taxAmount: number;
  serviceChargeRate: number;
  serviceChargeAmount: number;
  packagingCharge: number;
  roundOff: number;
  totalAmount: number;
}

export function computeOrderBreakdown({
  restaurant,
  resolvedItems,
  coupon = null,
  manualDiscountType = null,
  manualDiscountValue = 0,
  serviceChargeRate = null,
  packagingCharge = 0,
}: {
  restaurant: any;
  resolvedItems: OrderCalculationResult['resolvedItems'];
  coupon?: any | null;
  manualDiscountType?: string | null;
  manualDiscountValue?: number;
  serviceChargeRate?: number | null;
  packagingCharge?: number;
}): OrderCalculationResult {
  let subtotal = 0;
  for (const item of resolvedItems) {
    item.line_subtotal = round2(Number(item.unit_price) * Number(item.quantity));
    subtotal = round2(subtotal + item.line_subtotal);
  }

  let discountCode: string | null = null;
  let discountType: string | null = null;
  let discountValue = 0;
  let discountAmount = 0;

  if (coupon && subtotal >= Number(coupon.min_order_amount || 0)) {
    discountCode = coupon.code;
    discountType = coupon.discount_type;
    discountValue = Number(coupon.discount_value);
    if (discountType === 'percent') {
      discountAmount = round2((subtotal * discountValue) / 100);
      if (coupon.max_discount_amount && discountAmount > Number(coupon.max_discount_amount)) {
        discountAmount = round2(coupon.max_discount_amount);
      }
    } else {
      discountAmount = round2(discountValue);
    }
  } else if (manualDiscountType && Number(manualDiscountValue) > 0) {
    discountType = manualDiscountType === 'percent' ? 'percent' : 'flat';
    discountValue = round2(manualDiscountValue);
    discountAmount = discountType === 'percent'
      ? round2((subtotal * Math.min(100, discountValue)) / 100)
      : round2(discountValue);
  }

  if (discountAmount > subtotal) discountAmount = subtotal;

  const discountRatio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
  let totalTax = 0;

  for (const line of resolvedItems) {
    const taxableLine = round2(line.line_subtotal * discountRatio);
    const lineTax = restaurant.tax_inclusive
      ? round2(taxableLine - taxableLine / (1 + line.tax_rate / 100))
      : round2((taxableLine * line.tax_rate) / 100);
    line.line_tax = lineTax;
    line.line_total = restaurant.tax_inclusive ? taxableLine : round2(taxableLine + lineTax);
    totalTax = round2(totalTax + lineTax);
  }

  const cgstAmount = round2(totalTax / 2);
  const sgstAmount = round2(totalTax - cgstAmount);
  const effectiveSvcRate = serviceChargeRate !== null && serviceChargeRate !== undefined
    ? Number(serviceChargeRate)
    : Number(restaurant.default_service_charge_rate || 0);
  const taxableAfterDiscount = round2(subtotal - discountAmount);
  const serviceChargeAmount = round2((taxableAfterDiscount * Math.max(0, effectiveSvcRate)) / 100);
  const pkg = round2(Math.max(0, Number(packagingCharge || 0)));

  const rawTotal = restaurant.tax_inclusive
    ? round2(taxableAfterDiscount + serviceChargeAmount + pkg)
    : round2(taxableAfterDiscount + totalTax + serviceChargeAmount + pkg);
  const totalAmount = Math.round(rawTotal);
  const roundOff = round2(totalAmount - rawTotal);

  return {
    resolvedItems,
    subtotal,
    discountCode,
    discountType,
    discountValue,
    discountAmount,
    cgstAmount,
    sgstAmount,
    taxAmount: totalTax,
    serviceChargeRate: effectiveSvcRate,
    serviceChargeAmount,
    packagingCharge: pkg,
    roundOff,
    totalAmount,
  };
}

export async function calculateOrderTotalsPostgres({
  tx,
  restaurant,
  items,
  couponCode = null,
  manualDiscountType = null,
  manualDiscountValue = 0,
  serviceChargeRate = null,
  packagingCharge = 0,
}: {
  tx: ReturnType<typeof postgres>;
  restaurant: any;
  items: any[];
  couponCode?: string | null;
  manualDiscountType?: string | null;
  manualDiscountValue?: number;
  serviceChargeRate?: number | null;
  packagingCharge?: number;
}): Promise<OrderCalculationResult> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'At least one menu item is required.');
  }

  let subtotal = 0;
  const resolvedItems: OrderCalculationResult['resolvedItems'] = [];

  for (const entry of items) {
    const qty = Number(entry.quantity || 0);
    if (!Number.isInteger(qty) || qty <= 0 || qty > 100) {
      throw new HttpError(400, 'Invalid item quantity.');
    }
    const rows = await tx<any[]>`
      SELECT id, name, price, tax_rate, dietary_type, is_available
      FROM public.menu_items
      WHERE id = ${String(entry.menuItemId || '')} AND restaurant_id = ${restaurant.id}
      LIMIT 1
    `;
    const dbItem = rows[0];
    if (!dbItem) throw new HttpError(400, `Menu item not found: ${entry.menuItemId}`);
    if (!dbItem.is_available) throw new HttpError(400, `"${dbItem.name}" is currently sold out.`);

    const unitPrice = round2(dbItem.price);
    const lineSub = round2(unitPrice * qty);
    subtotal = round2(subtotal + lineSub);

    resolvedItems.push({
      menu_item_id: dbItem.id,
      item_name: dbItem.name,
      dietary_type: dbItem.dietary_type,
      unit_price: unitPrice,
      tax_rate: Number(dbItem.tax_rate ?? (Number(restaurant.default_cgst_rate) + Number(restaurant.default_sgst_rate))),
      quantity: qty,
      line_subtotal: lineSub,
      line_tax: 0,
      line_total: lineSub,
      special_instructions: String(entry.specialInstructions || '').trim().slice(0, 200),
    });
  }

  let couponRow: any | null = null;
  if (couponCode) {
    const code = String(couponCode).trim().toUpperCase();
    const cRows = await tx<any[]>`
      SELECT * FROM public.discount_coupons
      WHERE code = ${code} AND restaurant_id = ${restaurant.id} AND is_active = TRUE
      LIMIT 1
    `;
    couponRow = cRows[0];
    if (!couponRow) throw new HttpError(400, `Invalid or inactive coupon code: ${code}`);
    if (subtotal < Number(couponRow.min_order_amount)) {
      throw new HttpError(400, `Coupon ${code} requires a minimum subtotal of ${restaurant.currency_symbol}${couponRow.min_order_amount}.`);
    }
  }

  return computeOrderBreakdown({
    restaurant,
    resolvedItems,
    coupon: couponRow,
    manualDiscountType,
    manualDiscountValue,
    serviceChargeRate,
    packagingCharge,
  });
}

export async function nextSequencePostgres(tx: ReturnType<typeof postgres>, key: string): Promise<number> {
  const rows = await tx<{ seq_value: number }[]>`
    INSERT INTO public.counters (counter_key, seq_value) VALUES (${key}, 1)
    ON CONFLICT (counter_key) DO UPDATE SET seq_value = public.counters.seq_value + 1
    RETURNING seq_value
  `;
  return rows[0].seq_value;
}

export function formatOrderCode(seq: number): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `ORD-${d}-${String(seq).padStart(4, '0')}`;
}

export function formatInvoiceNumber(prefix: string, seq: number): string {
  const yr = new Date().getFullYear();
  return `${prefix || 'INV'}-${yr}-${String(seq).padStart(5, '0')}`;
}

export function formatKotNumber(prefix: string, seq: number): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `${prefix || 'KOT'}-${d}-${String(seq).padStart(4, '0')}`;
}

export async function getPaymentConfigPostgres(restaurant: any, secrets: SecretBundle) {
  const activeGateway = (Deno.env.get('PAYMENT_GATEWAY') || restaurant?.payment_gateway || 'razorpay').toLowerCase();
  const rzpId = Deno.env.get('RAZORPAY_KEY_ID') || restaurant?.razorpay_key_id || '';
  const rzpSec = Deno.env.get('RAZORPAY_KEY_SECRET') || (await decryptPii(restaurant?.razorpay_key_secret, secrets)) || '';
  const rzpWh = Deno.env.get('RAZORPAY_WEBHOOK_SECRET') || (await decryptPii(restaurant?.razorpay_webhook_secret, secrets)) || '';
  const strSec = Deno.env.get('STRIPE_SECRET_KEY') || '';
  const strPub = Deno.env.get('STRIPE_PUBLISHABLE_KEY') || '';
  const strWh = Deno.env.get('STRIPE_WEBHOOK_SECRET') || '';

  return {
    activeGateway,
    razorpay: { keyId: rzpId, keySecret: rzpSec, webhookSecret: rzpWh, configured: Boolean(rzpId && rzpSec) },
    stripe: { secretKey: strSec, publishableKey: strPub, webhookSecret: strWh, configured: Boolean(strSec) },
  };
}

export async function createGatewayOrderEdge({
  gateway,
  amount,
  currency = 'INR',
  receipt,
  idempotencyKey,
  notes = {},
  config,
  checkoutMode = 'intent',
  successUrl,
  cancelUrl,
}: {
  gateway: string;
  amount: number;
  currency?: string;
  receipt: string;
  idempotencyKey?: string;
  notes?: Record<string, string>;
  config: any;
  checkoutMode?: string;
  successUrl?: string;
  cancelUrl?: string;
}) {
  const amountMinor = Math.round(Number(amount) * 100);
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw new HttpError(400, 'Payment amount must be greater than zero.');
  }
  const chosen = (gateway || config.activeGateway || 'razorpay').toLowerCase();

  if (chosen === 'stripe') {
    if (!config.stripe.configured) {
      const randHex = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');
      return {
        gateway: 'stripe',
        testMode: true,
        id: `pi_sim_${randHex}`,
        amount: amountMinor,
        currency: currency.toLowerCase(),
        receipt,
        publishableKey: 'pk_test_sandbox',
      };
    }

    const params = new URLSearchParams();
    if (checkoutMode === 'hosted' && successUrl && cancelUrl) {
      params.set('mode', 'payment');
      params.set('line_items[0][price_data][currency]', currency.toLowerCase());
      params.set('line_items[0][price_data][product_data][name]', `Order ${receipt}`);
      params.set('line_items[0][price_data][unit_amount]', String(amountMinor));
      params.set('line_items[0][quantity]', '1');
      params.set('success_url', successUrl);
      params.set('cancel_url', cancelUrl);
      params.set('metadata[receipt]', receipt);
      for (const [k, v] of Object.entries(notes)) {
        params.set(`metadata[${k}]`, v);
        params.set(`payment_intent_data[metadata][${k}]`, v);
      }
      const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.stripe.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: params,
      });
      const sess = await res.json();
      if (!res.ok) throw new HttpError(502, sess?.error?.message || 'Stripe Checkout creation failed.');
      return {
        gateway: 'stripe',
        testMode: false,
        id: sess.id,
        checkoutUrl: sess.url,
        amount: amountMinor,
        currency: currency.toLowerCase(),
        receipt,
        publishableKey: config.stripe.publishableKey,
      };
    }

    params.set('amount', String(amountMinor));
    params.set('currency', currency.toLowerCase());
    params.set('automatic_payment_methods[enabled]', 'true');
    params.set('metadata[receipt]', receipt);
    for (const [k, v] of Object.entries(notes)) params.set(`metadata[${k}]`, v);
    const res = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.stripe.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: params,
    });
    const intent = await res.json();
    if (!res.ok) throw new HttpError(502, intent?.error?.message || 'Stripe PaymentIntent failed.');
    return {
      gateway: 'stripe',
      testMode: false,
      id: intent.id,
      clientSecret: intent.client_secret,
      amount: intent.amount,
      currency: intent.currency,
      receipt,
      publishableKey: config.stripe.publishableKey,
    };
  }

  // Razorpay
  if (!config.razorpay.configured) {
    const randHex = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');
    return {
      gateway: 'razorpay',
      testMode: true,
      id: `order_sim_${randHex}`,
      amount: amountMinor,
      currency,
      receipt,
      keyId: 'rzp_test_sandbox',
    };
  }

  const basicAuth = btoa(`${config.razorpay.keyId}:${config.razorpay.keySecret}`);
  const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ amount: amountMinor, currency, receipt, notes }),
  });
  const order = await rzpRes.json();
  if (!rzpRes.ok) throw new HttpError(502, order?.error?.description || 'Razorpay order creation failed.');
  return {
    gateway: 'razorpay',
    testMode: false,
    id: order.id,
    amount: order.amount,
    currency: order.currency,
    receipt: order.receipt,
    keyId: config.razorpay.keyId,
  };
}

export async function verifyRazorpayPaymentEdge({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  config,
  secrets,
}: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  config: any;
  secrets: SecretBundle;
}) {
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return { valid: false, reason: 'Missing Razorpay verification fields.' };
  }
  const secret = config.razorpay.configured ? config.razorpay.keySecret : secrets.ephemeralSimSecret;
  const expected = await hmacSha256(secret, `${razorpayOrderId}|${razorpayPaymentId}`, 'hex');
  const valid = timingSafeEqualStr(String(razorpaySignature), expected);
  return { valid, reason: valid ? null : 'Razorpay signature verification failed.' };
}

export async function verifyStripePaymentEdge({
  paymentIntentId,
  sessionId,
  expectedAmountMinor,
  signature,
  config,
  secrets,
}: {
  paymentIntentId?: string;
  sessionId?: string;
  expectedAmountMinor: number;
  signature?: string;
  config: any;
  secrets: SecretBundle;
}) {
  if (!paymentIntentId && !sessionId) return { valid: false, reason: 'Missing Stripe payment reference.' };
  if (!config.stripe.configured) {
    const expected = await hmacSha256(secrets.ephemeralSimSecret, String(paymentIntentId || sessionId), 'hex');
    const valid = timingSafeEqualStr(String(signature || ''), expected);
    return { valid, reason: valid ? null : 'Invalid Stripe sandbox signature.', amountMinor: expectedAmountMinor, paymentIntentId };
  }
  if (sessionId) {
    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${config.stripe.secretKey}` },
    });
    const sess = await res.json();
    if (!res.ok || sess.payment_status !== 'paid') {
      return { valid: false, reason: `Stripe Checkout status: ${sess?.payment_status || res.status}` };
    }
    return {
      valid: true,
      amountMinor: sess.amount_total,
      paymentIntentId: typeof sess.payment_intent === 'string' ? sess.payment_intent : sess.id,
    };
  }
  const res = await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId!)}`, {
    headers: { Authorization: `Bearer ${config.stripe.secretKey}` },
  });
  const pi = await res.json();
  if (!res.ok || pi.status !== 'succeeded') {
    return { valid: false, reason: `Stripe PaymentIntent status: ${pi?.status || res.status}` };
  }
  if (expectedAmountMinor && pi.amount_received < expectedAmountMinor) {
    return { valid: false, reason: 'Stripe amount mismatch.' };
  }
  return { valid: true, amountMinor: pi.amount_received, paymentIntentId: pi.id };
}

export async function attemptGatewayRefundEdge({
  gateway,
  paymentId,
  amountMinor,
  config,
  reason = 'Booking confirmation failed',
}: {
  gateway: string;
  paymentId: string;
  amountMinor: number;
  config: any;
  reason?: string;
}) {
  try {
    if (gateway === 'stripe' && config.stripe.configured && paymentId) {
      const body = new URLSearchParams({ payment_intent: paymentId, amount: String(amountMinor), reason: 'requested_by_customer' });
      const res = await fetch('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.stripe.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const r = await res.json();
      if (res.ok) return { refunded: true, refundId: r.id };
    }
    if (gateway === 'razorpay' && config.razorpay.configured && paymentId) {
      const basicAuth = btoa(`${config.razorpay.keyId}:${config.razorpay.keySecret}`);
      const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
        method: 'POST',
        headers: { Authorization: `Basic ${basicAuth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: amountMinor, notes: { reason } }),
      });
      const r = await res.json();
      if (res.ok) return { refunded: true, refundId: r.id };
    }
    return { refunded: false, manualReviewRequired: true };
  } catch (err: any) {
    return { refunded: false, manualReviewRequired: true, error: err?.message };
  }
}
