import type { Order, RestaurantInfo } from './types';

export function makeIdempotencyKey(prefix = 'idem'): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let refreshInFlight: Promise<boolean> | null = null;

async function attemptRefresh(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = fetch('/api/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmberPOS-Client',
    },
    body: JSON.stringify({}),
  })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {}
): Promise<T> {
  const { skipAuthRefresh, headers, ...rest } = options;
  const reqHeaders = new Headers(headers || {});
  if (!reqHeaders.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    reqHeaders.set('Content-Type', 'application/json');
  }
  reqHeaders.set('X-Requested-With', 'EmberPOS-Client');

  let res = await fetch(url, {
    credentials: 'include',
    ...rest,
    headers: reqHeaders,
  });

  if (
    res.status === 401 &&
    !skipAuthRefresh &&
    !url.startsWith('/api/auth/login') &&
    !url.startsWith('/api/auth/refresh') &&
    !url.startsWith('/api/public/')
  ) {
    const refreshed = await attemptRefresh();
    if (refreshed) {
      res = await fetch(url, {
        credentials: 'include',
        ...rest,
        headers: reqHeaders,
      });
    }
  }

  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `Request failed (${res.status}).`);
  }
  return data as T;
}

export interface GatewayOrderResponse {
  gateway: 'razorpay' | 'stripe';
  testMode: boolean;
  id: string;
  amount: number;
  currency: string;
  orderId?: string | null;
  bookingId?: string | null;
  orderCode: string;
  displayAmountInr: number;
  restaurantName: string;
  keyId?: string;
  publishableKey?: string;
  checkoutUrl?: string;
  simulatorHint?: { samplePaymentId?: string } | null;
}

export function loadExternalScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

export function buildWhatsAppBillUrl(order: Order, restaurant: RestaurantInfo | null): string {
  const sym = restaurant?.currency_symbol || '₹';
  const lines = [
    `*${restaurant?.name || 'Laurel & Ember'}*`,
    `Invoice: ${order.invoice_number || order.order_code}`,
    `Table / Type: ${order.table_code || order.order_type.toUpperCase()}`,
    `Status: ${order.status} | Payment: ${order.payment_status.toUpperCase()}`,
    '------------------------',
    ...(order.items || []).map(
      (i) => `${i.quantity}x ${i.item_name} — ${sym}${Number(i.line_subtotal).toFixed(2)}`
    ),
    '------------------------',
    `Subtotal: ${sym}${Number(order.subtotal).toFixed(2)}`,
    ...(Number(order.discount_amount) > 0
      ? [`Discount: -${sym}${Number(order.discount_amount).toFixed(2)}`]
      : []),
    `GST (CGST+SGST): ${sym}${Number(order.tax_amount).toFixed(2)}`,
    ...(Number(order.service_charge_amount) > 0
      ? [`Service Charge: ${sym}${Number(order.service_charge_amount).toFixed(2)}`]
      : []),
    `*Total Payable: ${sym}${Number(order.total_amount).toFixed(2)}*`,
    `Paid: ${sym}${Number(order.paid_amount).toFixed(2)}`,
    restaurant?.receipt_footer || 'Thank you for dining with us.',
  ];
  const digits = String(order.customer_phone || '').replace(/[^\d]/g, '');
  const phonePrefix = digits.length >= 10 && !digits.includes('*') ? digits : '';
  return `https://wa.me/${phonePrefix}?text=${encodeURIComponent(lines.join('\n'))}`;
}
