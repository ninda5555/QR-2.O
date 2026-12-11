import { initReactBits, applyReactBitsEffects } from './reactbits.js';

const state = {
  view: new URLSearchParams(location.search).get('view') || 'staff',
  tableCode: new URLSearchParams(location.search).get('table') || 'T1',
  tab: 'pos',
  user: null,
  demoMode: false,
  overview: null,
  publicMenu: null,
  cart: [],
  cartIdemKey: null,
  isSubmitting: false,
  posOrderType: 'dine_in',
  posTableId: '',
  posCustomerName: '',
  posCustomerPhone: '',
  posCustomerGstin: '',
  posCouponCode: '',
  posDiscountType: '',
  posDiscountValue: 0,
  posServiceRate: 0,
  posPackaging: 0,
  posSplitCount: 1,
  posNotes: '',
  showPosExtras: false,
  loginEmail: '',
  loginPin: '',
  menuSearch: '',
  menuCategory: 'all',
  vegOnly: false,
  customerName: '',
  customerPhone: '',
  customerNotes: '',
  customerMarketingOptIn: false,
  bookingSlotId: '',
  bookingGuests: 2,
  bookingName: '',
  bookingPhone: '',
  activeCustomerOrder: null,
  activeBooking: null,
  modal: null,
  toast: null,
  sseConnected: false,
};

function getCartIdemKey(prefix = 'ord') {
  if (!state.cartIdemKey) {
    const rand = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    state.cartIdemKey = `${prefix}-${rand}`;
  }
  return state.cartIdemKey;
}

function resetCartIdemKey() {
  state.cartIdemKey = null;
}

const appEl = document.getElementById('app');

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(n, sym = '₹') {
  return `${sym}${Number(n || 0).toFixed(2)}`;
}

function showToast(msg) {
  state.toast = msg;
  render();
  setTimeout(() => {
    if (state.toast === msg) {
      state.toast = null;
      render();
    }
  }, 3400);
}

async function api(url, opts = {}, retryRefresh = true) {
  // Tokens live strictly in HttpOnly SameSite=Lax cookies (never localStorage)
  const res = await fetch(url, {
    ...opts,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmberPOS',
      ...(opts.headers || {}),
    },
  });

  if (res.status === 401 && retryRefresh && !url.startsWith('/api/auth/')) {
    const ref = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'EmberPOS' },
      body: '{}',
    });
    if (ref.ok) {
      return api(url, opts, false);
    }
    state.user = null;
    state.overview = null;
    render();
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function findOrderById(id) {
  if (state.activeCustomerOrder && state.activeCustomerOrder.id === id) return state.activeCustomerOrder;
  return state.overview?.orders?.find(o => o.id === id) || null;
}

function connectSSE() {
  if (state._sse) return;
  const es = new EventSource('/api/events');
  state._sse = es;
  es.addEventListener('connected', () => {
    state.sseConnected = true;
  });
  const refresh = async () => {
    if (state.view === 'customer' && state.activeCustomerOrder) {
      try {
        const d = await api(`/api/public/orders/${encodeURIComponent(state.activeCustomerOrder.order_code)}`);
        state.activeCustomerOrder = d.order;
        render();
      } catch {}
    } else if (state.user) {
      await loadOverview();
    }
  };
  es.addEventListener('order.created', refresh);
  es.addEventListener('order.updated', refresh);
  es.addEventListener('payment.verified', refresh);
  es.addEventListener('menu.updated', async () => {
    if (state.view === 'customer') await loadPublicMenu();
    if (state.user) await loadOverview();
  });
  es.addEventListener('table.updated', refresh);
}

async function bootstrap() {
  initReactBits();
  bindDelegatedEvents();
  connectSSE();

  if (state.view === 'customer') {
    await loadPublicMenu();
    const qs = new URLSearchParams(location.search);
    const stripeSessionId = qs.get('session_id');
    const stripeOrderId = qs.get('stripe_order');
    if (stripeSessionId && stripeOrderId) {
      try {
        const verified = await api('/api/payments/verify', {
          method: 'POST',
          body: JSON.stringify({ gateway: 'stripe', orderId: stripeOrderId, sessionId: stripeSessionId }),
        });
        state.activeCustomerOrder = verified.order;
        localStorage.setItem('rms_last_customer_order', verified.order.order_code);
        showToast('Stripe payment verified and confirmed!');
      } catch (err) {
        showToast(err.message);
      }
      history.replaceState({}, '', `/?view=customer&table=${encodeURIComponent(state.tableCode)}`);
    } else {
      const savedCode = localStorage.getItem('rms_last_customer_order');
      if (savedCode) {
        try {
          const d = await api(`/api/public/orders/${encodeURIComponent(savedCode)}`);
          state.activeCustomerOrder = d.order;
        } catch {}
      }
    }
    const savedBk = localStorage.getItem('rms_last_customer_booking');
    if (savedBk) {
      try {
        const b = await api(`/api/public/bookings/${encodeURIComponent(savedBk)}`);
        state.activeBooking = b.booking;
      } catch {}
    }
    render();
    return;
  }

  let me = await api('/api/auth/me');
  state.demoMode = Boolean(me.demoMode);
  if (!me.user) {
    // Try rotating refresh cookie silently if 15m access token expired
    try {
      const ref = await api('/api/auth/refresh', { method: 'POST', body: '{}' }, false);
      me = { ...me, user: ref.user };
    } catch {}
  }
  state.user = me.user;
  if (state.user) {
    if (state.user.roleKey === 'kitchen') state.tab = 'kds';
    await loadOverview();
  }
  render();
}

async function loadPublicMenu() {
  state.publicMenu = await api(`/api/public/menu?table=${encodeURIComponent(state.tableCode)}`);
  if (!state.bookingSlotId && state.publicMenu.slots?.length) {
    const firstAvail = state.publicMenu.slots.find(s => s.remaining > 0);
    if (firstAvail) state.bookingSlotId = firstAvail.id;
  }
}

async function loadOverview() {
  state.overview = await api('/api/staff/overview');
  if (!state.posTableId && state.overview.tables.length) {
    state.posTableId = state.overview.tables[0].id;
  }
  render();
}

function computePreviewTotals() {
  const rest = state.overview?.restaurant || state.publicMenu?.restaurant || { default_cgst_rate: 2.5, default_sgst_rate: 2.5, tax_inclusive: false };
  const items = state.view === 'customer' ? state.publicMenu?.items || [] : state.overview?.menuItems || [];
  const coupons = state.view === 'customer' ? state.publicMenu?.coupons || [] : state.overview?.coupons || [];

  let subtotal = 0;
  const lines = [];
  for (const c of state.cart) {
    const item = items.find(i => i.id === c.menuItemId);
    if (!item) continue;
    const lineSub = item.price * c.quantity;
    subtotal += lineSub;
    lines.push({ ...c, item, lineSub });
  }

  let discountAmount = 0;
  if (state.posCouponCode) {
    const cpn = coupons.find(x => x.code === state.posCouponCode.toUpperCase());
    if (cpn && subtotal >= cpn.min_order_amount) {
      discountAmount = cpn.discount_type === 'percent' ? (subtotal * cpn.discount_value) / 100 : cpn.discount_value;
      if (cpn.max_discount_amount && discountAmount > cpn.max_discount_amount) discountAmount = cpn.max_discount_amount;
    }
  } else if (state.posDiscountType && Number(state.posDiscountValue) > 0) {
    discountAmount = state.posDiscountType === 'percent'
      ? (subtotal * Math.min(100, Number(state.posDiscountValue))) / 100
      : Number(state.posDiscountValue);
  }
  discountAmount = Math.min(subtotal, Math.round(discountAmount * 100) / 100);

  const ratio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
  let totalTax = 0;
  for (const l of lines) {
    const taxable = l.lineSub * ratio;
    const rate = Number(l.item.tax_rate ?? 5);
    totalTax += rest.tax_inclusive ? (taxable - taxable / (1 + rate / 100)) : (taxable * rate) / 100;
  }
  totalTax = Math.round(totalTax * 100) / 100;
  const cgst = Math.round((totalTax / 2) * 100) / 100;
  const sgst = Math.round((totalTax - cgst) * 100) / 100;
  const svc = Math.round((((subtotal - discountAmount) * Number(state.posServiceRate || 0)) / 100) * 100) / 100;
  const pkg = Math.max(0, Number(state.posPackaging || 0));
  const raw = rest.tax_inclusive ? (subtotal - discountAmount + svc + pkg) : (subtotal - discountAmount + totalTax + svc + pkg);
  const grandTotal = Math.round(raw);
  const roundOff = Math.round((grandTotal - raw) * 100) / 100;

  return { subtotal, discountAmount, cgst, sgst, totalTax, svc, pkg, roundOff, grandTotal };
}

function addToCart(menuItemId) {
  const existing = state.cart.find(c => c.menuItemId === menuItemId);
  if (existing) existing.quantity += 1;
  else state.cart.push({ menuItemId, quantity: 1, specialInstructions: '' });
  resetCartIdemKey();
  render();
}

function updateCartQty(menuItemId, delta) {
  const existing = state.cart.find(c => c.menuItemId === menuItemId);
  if (!existing) return;
  existing.quantity += delta;
  if (existing.quantity <= 0) {
    state.cart = state.cart.filter(c => c.menuItemId !== menuItemId);
  }
  resetCartIdemKey();
  render();
}

function printThermalBill(order, mode = 'bill') {
  if (!order) return;
  const rest = state.overview?.restaurant || state.publicMenu?.restaurant;
  const printEl = document.getElementById('print-area');
  const linesHtml = order.items.map(i => `
    <tr>
      <td>${esc(i.item_name)} x${Number(i.quantity)}${i.special_instructions ? `<br/><small>* ${esc(i.special_instructions)}</small>` : ''}</td>
      <td style="text-align:right">${mode === 'kot' ? `x${Number(i.quantity)}` : money(i.line_subtotal)}</td>
    </tr>
  `).join('');

  if (mode === 'kot') {
    const kotNum = order.kots?.[0]?.kot_number || order.order_code;
    printEl.innerHTML = `
      <div style="max-width:300px;margin:0 auto;font-size:13px;">
        <h3 style="text-align:center;margin:0;">KITCHEN ORDER TICKET</h3>
        <div style="text-align:center;">${esc(rest?.name || '')}</div>
        <hr/>
        <div><b>KOT:</b> ${esc(kotNum)}</div>
        <div><b>Order:</b> ${esc(order.order_code)} (${esc(String(order.order_type).toUpperCase())})</div>
        <div><b>Table:</b> ${esc(order.table_code || 'Takeaway / Quick')}</div>
        <div><b>Time:</b> ${esc(new Date(order.created_at).toLocaleString())}</div>
        <hr/>
        <table style="width:100%;border-collapse:collapse;">${linesHtml}</table>
        ${order.notes ? `<hr/><div><b>Notes:</b> ${esc(order.notes)}</div>` : ''}
      </div>`;
  } else {
    printEl.innerHTML = `
      <div style="max-width:320px;margin:0 auto;font-size:12px;">
        <h3 style="text-align:center;margin:0;">${esc(rest?.name || 'Restaurant')}</h3>
        <div style="text-align:center;">${esc(rest?.address || '')}</div>
        <div style="text-align:center;">GSTIN: ${esc(rest?.gstin || 'N/A')} | FSSAI: ${esc(rest?.fssai_number || 'N/A')}</div>
        <hr/>
        <div><b>Invoice:</b> ${esc(order.invoice_number || order.order_code)}</div>
        <div><b>Order:</b> ${esc(order.order_code)} | <b>Table:</b> ${esc(order.table_code || order.order_type)}</div>
        <div><b>Customer:</b> ${esc(order.customer_name || 'Walk-in')} ${order.customer_phone ? `(${esc(order.customer_phone)})` : ''}</div>
        <div><b>Date:</b> ${esc(new Date(order.created_at).toLocaleString())}</div>
        <hr/>
        <table style="width:100%;border-collapse:collapse;">${linesHtml}</table>
        <hr/>
        <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>${money(order.subtotal)}</span></div>
        ${order.discount_amount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Discount</span><span>-${money(order.discount_amount)}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;"><span>CGST</span><span>${money(order.cgst_amount)}</span></div>
        <div style="display:flex;justify-content:space-between;"><span>SGST</span><span>${money(order.sgst_amount)}</span></div>
        ${order.service_charge_amount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Service Charge</span><span>${money(order.service_charge_amount)}</span></div>` : ''}
        ${order.packaging_charge > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Packaging</span><span>${money(order.packaging_charge)}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;"><span>Round Off</span><span>${money(order.round_off)}</span></div>
        <div style="display:flex;justify-content:space-between;font-weight:bold;font-size:15px;border-top:1px dashed #000;padding-top:4px;margin-top:4px;">
          <span>GRAND TOTAL</span><span>${money(order.total_amount)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;"><span>Paid (${esc(order.payment_method)})</span><span>${money(order.paid_amount)}</span></div>
        <hr/>
        <div style="text-align:center;">${esc(rest?.receipt_footer || '')}</div>
      </div>`;
  }
  window.print();
}

function shareFreeWhatsApp(order) {
  if (!order) return;
  const rest = state.overview?.restaurant || state.publicMenu?.restaurant;
  const phone = String(order.customer_phone || '').replace(/[^\d]/g, '');
  const lines = order.items.map(i => `• ${i.item_name} x${i.quantity} = ₹${i.line_subtotal}`).join('\n');
  const text = `*${rest?.name || 'Restaurant'} — Tax Invoice*\nInvoice: ${order.invoice_number || order.order_code}\nOrder: ${order.order_code}\n\n${lines}\n\nSubtotal: ₹${order.subtotal}\nGST (CGST+SGST): ₹${order.tax_amount}\n*Total: ₹${order.total_amount}*\nStatus: ${order.payment_status.toUpperCase()}\n\nThank you for dining with us!`;
  const url = phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener');
}

async function openRazorpayFlow(order, gatewayOverride = null) {
  if (!order) return;
  try {
    const gw = gatewayOverride || state.overview?.restaurant?.payment_gateway || state.publicMenu?.restaurant?.payment_gateway || 'razorpay';
    const rzp = await api('/api/payments/create-order', {
      method: 'POST',
      body: JSON.stringify({
        orderId: order.id,
        gateway: gw,
        checkoutMode: gw === 'stripe' ? 'hosted' : 'intent',
        tableCode: state.tableCode,
        idempotencyKey: `pay-${order.id}-${gw}-${order.total_amount}`,
      }),
    });

    if (!rzp.testMode && rzp.gateway === 'razorpay') {
      await new Promise((resolve, reject) => {
        if (window.Razorpay) return resolve();
        const s = document.createElement('script');
        s.src = 'https://checkout.razorpay.com/v1/checkout.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Failed to load Razorpay Checkout script.'));
        document.head.appendChild(s);
      });
      const instance = new window.Razorpay({
        key: rzp.keyId,
        amount: rzp.amount,
        currency: rzp.currency,
        name: rzp.restaurantName,
        description: `Order ${rzp.orderCode}`,
        order_id: rzp.id,
        handler: async (resp) => {
          const verified = await api('/api/payments/verify', {
            method: 'POST',
            body: JSON.stringify({
              gateway: 'razorpay',
              orderId: order.id,
              razorpayOrderId: resp.razorpay_order_id,
              razorpayPaymentId: resp.razorpay_payment_id,
              razorpaySignature: resp.razorpay_signature,
            }),
          });
          if (state.view === 'customer') state.activeCustomerOrder = verified.order;
          else await loadOverview();
          showToast('Razorpay payment verified and invoice marked PAID.');
        },
      });
      instance.open();
      return;
    }

    if (!rzp.testMode && rzp.gateway === 'stripe') {
      if (rzp.checkoutUrl) {
        window.location.href = rzp.checkoutUrl;
        return;
      }
      showToast(`Stripe PaymentIntent ${rzp.id} created. Complete confirmation via Stripe Webhook.`);
      return;
    }

    state.modal = { type: 'razorpay_sim', rzp, order };
    render();
  } catch (err) {
    showToast(`Payment Error: ${err.message}`);
  }
}

// ======================== RENDERERS ========================

function render() {
  if (state.view === 'customer') {
    appEl.innerHTML = renderCustomerView() + renderModal() + renderToast();
    applyReactBitsEffects(appEl);
    return;
  }

  if (!state.user) {
    appEl.innerHTML = renderLoginScreen() + renderToast();
    applyReactBitsEffects(appEl);
    return;
  }

  const activeKdsCount = (state.overview?.orders || []).filter(o => ['Pending', 'Confirmed', 'Preparing', 'Ready'].includes(o.status)).length;
  const rest = state.overview?.restaurant;
  const pageTitles = {
    pos: 'Billing Terminal',
    tables: 'Floor & Table QR',
    kds: 'Kitchen Queue',
    orders: 'Bills & Tax Invoices',
    shifts: 'Cash Register & Z-Report',
    menu: 'Menu, GST & Offers',
    customers: 'Guests & WhatsApp',
    analytics: 'Sales & Reports',
    settings: 'Restaurant & Razorpay Setup',
  };

  appEl.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">E</div>
          <div>
            <div class="brand-title">${esc(rest?.name || 'EmberPOS')}</div>
            <div class="brand-sub">Luxury Restaurant OS</div>
          </div>
        </div>

        <div class="nav-group">
          <div class="nav-label">Daily Service</div>
          <button type="button" class="nav-btn ${state.tab === 'pos' ? 'active' : ''}" data-action="set-tab" data-arg="pos"><span>⚡ Billing POS</span></button>
          <button type="button" class="nav-btn ${state.tab === 'tables' ? 'active' : ''}" data-action="set-tab" data-arg="tables"><span>🪑 Tables &amp; QR</span></button>
          <button type="button" class="nav-btn ${state.tab === 'kds' ? 'active' : ''}" data-action="set-tab" data-arg="kds">
            <span>🍳 Kitchen</span>
            ${activeKdsCount ? `<span class="pill amber num">${activeKdsCount}</span>` : ''}
          </button>
          <button type="button" class="nav-btn ${state.tab === 'orders' ? 'active' : ''}" data-action="set-tab" data-arg="orders"><span>🧾 Bills &amp; History</span></button>
        </div>

        <div class="nav-group">
          <div class="nav-label">Management</div>
          <button type="button" class="nav-btn ${state.tab === 'shifts' ? 'active' : ''}" data-action="set-tab" data-arg="shifts"><span>💵 Cash Register</span></button>
          <button type="button" class="nav-btn ${state.tab === 'menu' ? 'active' : ''}" data-action="set-tab" data-arg="menu"><span>🍽️ Menu &amp; GST</span></button>
          <button type="button" class="nav-btn ${state.tab === 'customers' ? 'active' : ''}" data-action="set-tab" data-arg="customers"><span>💬 Customers</span></button>
          <button type="button" class="nav-btn ${state.tab === 'analytics' ? 'active' : ''}" data-action="set-tab" data-arg="analytics"><span>📊 Reports</span></button>
          <button type="button" class="nav-btn ${state.tab === 'settings' ? 'active' : ''}" data-action="set-tab" data-arg="settings"><span>⚙️ Settings</span></button>
        </div>

        <div style="margin-top:auto; padding-top:14px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:10px;">
          <div>
            <div style="font-weight:800; font-size:13.5px;">${esc(state.user.fullName)}</div>
            <div style="color:var(--gold); font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.08em;">${esc(state.user.roleKey)}</div>
          </div>
          <div class="flex-between" style="gap:6px;">
            <a class="btn sm" href="/?view=customer&table=T1" target="_blank" rel="noopener">📱 QR</a>
            <button type="button" class="btn sm" data-action="open-modal" data-modal="change_pin">🔑 PIN</button>
            <button type="button" class="btn sm danger" data-action="logout">Sign Out</button>
          </div>
        </div>
      </aside>

      <main class="main">
        <header class="topbar">
          <div style="display:flex;align-items:center;gap:12px;">
            <div class="page-title" data-rb-blur="page-${esc(state.tab)}">${esc(pageTitles[state.tab] || 'EmberPOS')}</div>
            <span class="pill green">● Live</span>
            <span class="pill ${rest?.razorpay_configured || rest?.stripe_configured ? 'gold' : 'green'}">
              ${rest?.payment_gateway === 'stripe'
                ? (rest?.stripe_configured ? 'Stripe Online' : 'Counter Cash & UPI')
                : (rest?.razorpay_configured ? 'Razorpay Online' : 'Counter Cash & UPI')}
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <button type="button" class="btn sm" data-action="export-csv">⬇ GST CSV</button>
            <button type="button" class="btn sm primary" data-action="set-tab" data-arg="pos">+ New Bill</button>
          </div>
        </header>

        <div class="content">
          ${state.overview?.defaultAdminPinWarning ? `
            <div class="card" style="margin-bottom:14px; border-color:var(--amber); background:rgba(245,158,11,0.08); display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
              <div>
                <div style="font-weight:800; color:var(--amber);">First-Time Security Setup Required</div>
                <div style="font-size:12.5px; color:var(--text-soft);">Default setup PINs are still active. Change all staff PINs before handing over to restaurant staff.</div>
              </div>
              <button type="button" class="btn sm primary" data-action="set-tab" data-arg="settings">Change PINs in Settings →</button>
            </div>
          ` : ''}
          ${renderActiveTab()}
        </div>
      </main>
    </div>
    ${renderModal()}
    ${renderToast()}
  `;
  applyReactBitsEffects(appEl);
}

function renderLoginScreen() {
  const presets = [
    { label: 'Owner / Admin', email: 'admin@rms.local' },
    { label: 'Cashier POS', email: 'cashier@rms.local' },
    { label: 'Kitchen Chef', email: 'chef@rms.local' },
    { label: 'Floor Waiter', email: 'waiter@rms.local' },
  ];
  const roleCards = state.demoMode
    ? `
      <div style="font-size:11.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.08em; color:var(--text-soft); margin-bottom:8px;">
        Quick Role Select
      </div>
      <div class="role-grid" style="margin-bottom:14px;">
        ${presets.map(p => `
          <button type="button" class="role-card ${state.loginEmail === p.email ? 'active' : ''}"
            data-action="fill-role" data-email="${esc(p.email)}">
            <div style="font-weight:800; font-size:13.5px; color:var(--text);">${esc(p.label)}</div>
            <div style="font-size:11px; font-weight:700; color:var(--gold); margin-top:2px;">${esc(p.email)}</div>
          </button>
        `).join('')}
      </div>
    `
    : '';

  return `
    <div style="min-height:100vh; display:grid; place-items:center; padding:24px;">
      <div class="card" style="width:min(460px, 100%); padding:28px; border-color:var(--border-strong);">
        <div class="brand" style="padding:0 0 14px; margin-bottom:18px;">
          <div class="brand-mark">E</div>
          <div>
            <div class="brand-title rb-shiny" style="font-size:26px;" data-rb-blur="login-brand">EmberPOS</div>
            <div class="brand-sub">Luxury Hospitality &amp; Secure Billing</div>
          </div>
        </div>

        ${roleCards}

        <form data-form="login" style="display:flex; flex-direction:column; gap:12px;">
          <div>
            <label style="font-size:12px; font-weight:700; color:var(--text-soft);">Staff Email</label>
            <input id="login-email" class="input" type="email" value="${esc(state.loginEmail)}" data-bind="loginEmail" placeholder="staff@restaurant.com" required style="margin-top:4px;" />
          </div>
          <div>
            <label style="font-size:12px; font-weight:700; color:var(--text-soft);">Staff PIN</label>
            <input id="login-pin" class="input num" type="password" value="${esc(state.loginPin)}" data-bind="loginPin" placeholder="••••" required maxlength="72"
              style="margin-top:4px; text-align:center; font-size:22px; letter-spacing:0.35em; font-weight:800;" />
          </div>
          <div class="keypad">
            ${[1,2,3,4,5,6,7,8,9,'Clear',0,'⌫'].map(k => `
              <button type="button" data-action="pin-key" data-arg="${esc(k)}">${esc(k)}</button>
            `).join('')}
          </div>
          <button class="btn primary lg" type="submit" style="margin-top:4px;">Unlock Terminal →</button>
        </form>

        <div style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border); text-align:center;">
          <a href="/?view=customer&table=T1" class="btn sm" style="width:100%;">📱 Preview Guest QR Menu (Table T1)</a>
        </div>
      </div>
    </div>
  `;
}

function renderActiveTab() {
  if (!state.overview) return '<div class="card">Loading restaurant data...</div>';
  switch (state.tab) {
    case 'pos': return renderPosTab();
    case 'tables': return renderTablesTab();
    case 'kds': return renderKdsTab();
    case 'orders': return renderOrdersTab();
    case 'shifts': return renderShiftsTab();
    case 'menu': return renderMenuTab();
    case 'customers': return renderCustomersTab();
    case 'analytics': return renderAnalyticsTab();
    case 'settings': return renderSettingsTab();
    default: return renderPosTab();
  }
}

function renderPosTab() {
  const { categories, menuItems, tables, coupons } = state.overview;
  const filtered = menuItems.filter(i => {
    if (state.menuCategory !== 'all' && i.category_id !== state.menuCategory) return false;
    if (state.vegOnly && i.dietary_type !== 'veg') return false;
    if (state.menuSearch && !i.name.toLowerCase().includes(state.menuSearch.toLowerCase())) return false;
    return true;
  });

  const totals = computePreviewTotals();
  const splitEach = state.posSplitCount > 1 ? (totals.grandTotal / state.posSplitCount) : totals.grandTotal;

  return `
    <div class="pos-layout">
      <div class="card">
        <div class="card-header">
          <div class="card-title">Super Billing Menu Terminal</div>
          <div style="display:flex; gap:8px; align-items:center;">
            <label style="font-size:12px; display:flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" ${state.vegOnly ? 'checked' : ''} data-bind-check="vegOnly" /> Veg Only
            </label>
            <input class="input" style="width:200px;" placeholder="Search dishes..." value="${esc(state.menuSearch)}" data-bind="menuSearch" data-rerender="1" />
          </div>
        </div>

        <div class="tabs" style="margin-bottom:14px;">
          <button type="button" class="tab ${state.menuCategory === 'all' ? 'active' : ''}" data-action="set-cat" data-arg="all">All Dishes</button>
          ${categories.map(c => `
            <button type="button" class="tab ${state.menuCategory === c.id ? 'active' : ''}" data-action="set-cat" data-arg="${esc(c.id)}">${esc(c.name)}</button>
          `).join('')}
        </div>

        <div class="menu-grid" data-rb-stagger="menu-${esc(state.menuCategory)}-${state.vegOnly}">
          ${filtered.map(item => `
            <div class="dish-card ${item.is_available ? '' : 'unavailable'}" ${item.is_available ? `data-action="add-cart" data-id="${esc(item.id)}"` : ''}>
              <div>
                <div class="flex-between">
                  <span class="veg-dot ${esc(item.dietary_type)}"></span>
                  <span class="pill num">${Number(item.tax_rate)}% GST</span>
                </div>
                <div class="dish-name" style="margin-top:10px;">${esc(item.name)}</div>
                <div class="dish-desc" style="margin-top:4px;">${esc(item.description || '')}</div>
              </div>
              <div class="flex-between" style="margin-top:8px;">
                <span class="dish-price">${money(item.price)}</span>
                <span class="pill gold">${item.is_available ? '+ Add' : 'Sold Out'}</span>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="card bill-panel">
        <div class="card-header" style="margin-bottom:2px;">
          <div class="card-title">Current Bill</div>
          <button type="button" class="btn sm" data-action="clear-cart">Clear</button>
        </div>

        <div class="tabs">
          ${['dine_in', 'takeaway', 'delivery', 'quick_bill'].map(t => `
            <button type="button" class="tab ${state.posOrderType === t ? 'active' : ''}" data-action="set-order-type" data-arg="${t}">${t.replace('_', ' ').toUpperCase()}</button>
          `).join('')}
        </div>

        ${state.posOrderType === 'dine_in' ? `
          <select data-bind="posTableId" data-rerender="1">
            ${tables.map(t => `<option value="${esc(t.id)}" ${state.posTableId === t.id ? 'selected' : ''}>Table ${esc(t.table_code)} · ${esc(t.zone)} (${esc(t.status)})</option>`).join('')}
          </select>
        ` : ''}

        <div class="row-2">
          <input class="input" placeholder="Guest Name (optional)" value="${esc(state.posCustomerName)}" data-bind="posCustomerName" />
          <input class="input" placeholder="WhatsApp Phone" value="${esc(state.posCustomerPhone)}" data-bind="posCustomerPhone" />
        </div>

        <div style="max-height:220px; overflow-y:auto;">
          ${state.cart.length === 0 ? `<div style="color:var(--text-muted); padding:22px 0; text-align:center; font-weight:600;">Tap any dish to start billing</div>` : state.cart.map(c => {
            const item = state.overview.menuItems.find(i => i.id === c.menuItemId);
            if (!item) return '';
            return `
              <div class="cart-row">
                <div>
                  <div style="font-weight:700; font-size:13.5px;">${esc(item.name)}</div>
                  <div style="font-size:11.5px; color:var(--text-soft);" class="num">${money(item.price)} × ${Number(c.quantity)}</div>
                </div>
                <div class="qty-box">
                  <button type="button" data-action="qty" data-id="${esc(item.id)}" data-delta="-1">−</button>
                  <span class="num" style="font-weight:800;">${Number(c.quantity)}</span>
                  <button type="button" data-action="qty" data-id="${esc(item.id)}" data-delta="1">+</button>
                </div>
                <div class="num" style="font-weight:800; color:var(--gold);">${money(item.price * c.quantity)}</div>
              </div>
            `;
          }).join('')}
        </div>

        <button type="button" class="btn sm" data-action="toggle-extras" style="justify-content:space-between;">
          <span>✨ Discount, Split Bill &amp; GSTIN Options</span>
          <span>${state.showPosExtras ? '▲' : '▼'}</span>
        </button>

        ${state.showPosExtras ? `
          <div style="display:flex; flex-direction:column; gap:8px; padding:10px; border:1px solid var(--border); border-radius:12px; background:#090b0d;">
            <div class="row-3">
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Coupon</label>
                <select data-bind="posCouponCode" data-rerender="1">
                  <option value="">None</option>
                  ${coupons.map(c => `<option value="${esc(c.code)}" ${state.posCouponCode === c.code ? 'selected' : ''}>${esc(c.code)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Manual Disc</label>
                <select data-bind="posDiscountType" data-rerender="1">
                  <option value="">None</option>
                  <option value="percent" ${state.posDiscountType === 'percent' ? 'selected' : ''}>% Off</option>
                  <option value="flat" ${state.posDiscountType === 'flat' ? 'selected' : ''}>₹ Flat</option>
                </select>
              </div>
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Value</label>
                <input class="input num" type="number" min="0" value="${Number(state.posDiscountValue)}" data-bind-num="posDiscountValue" data-rerender="1" />
              </div>
            </div>
            <div class="row-3">
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Split Guests</label>
                <input class="input num" type="number" min="1" max="20" value="${Number(state.posSplitCount)}" data-bind-num="posSplitCount" data-rerender="1" />
              </div>
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Service %</label>
                <input class="input num" type="number" min="0" max="20" step="0.5" value="${Number(state.posServiceRate)}" data-bind-num="posServiceRate" data-rerender="1" />
              </div>
              <div>
                <label style="font-size:11px;color:var(--text-soft);">Packaging ₹</label>
                <input class="input num" type="number" min="0" value="${Number(state.posPackaging)}" data-bind-num="posPackaging" data-rerender="1" />
              </div>
            </div>
            <input class="input" placeholder="B2B Customer GSTIN (optional)" value="${esc(state.posCustomerGstin)}" data-bind="posCustomerGstin" />
          </div>
        ` : ''}

        <div class="totals-box num">
          <div class="total-line"><span>Subtotal</span><span>${money(totals.subtotal)}</span></div>
          ${totals.discountAmount > 0 ? `<div class="total-line" style="color:var(--amber);"><span>Discount</span><span>-${money(totals.discountAmount)}</span></div>` : ''}
          <div class="total-line"><span>CGST + SGST</span><span>${money(totals.cgst)} + ${money(totals.sgst)}</span></div>
          ${totals.svc > 0 ? `<div class="total-line"><span>Service Charge</span><span>${money(totals.svc)}</span></div>` : ''}
          ${totals.pkg > 0 ? `<div class="total-line"><span>Packaging</span><span>${money(totals.pkg)}</span></div>` : ''}
          <div class="total-line"><span>Round Off</span><span>${money(totals.roundOff)}</span></div>
          <div class="total-line grand"><span>Total Payable</span><span class="rb-shiny" data-rb-count="pos-total" data-rb-val="${totals.grandTotal}" data-rb-prefix="₹" data-rb-decimals="2">${money(totals.grandTotal)}</span></div>
          ${state.posSplitCount > 1 ? `<div class="total-line" style="color:var(--emerald);"><span>Per Guest (${Number(state.posSplitCount)}x Split)</span><span>${money(splitEach)}</span></div>` : ''}
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:9px;">
          <button type="button" class="btn primary lg" data-action="pos-submit" data-method="cash" data-settle="1" ${state.isSubmitting ? 'disabled' : ''}>💵 Cash Paid</button>
          <button type="button" class="btn emerald lg" data-action="pos-submit" data-method="upi_counter" data-settle="1" ${state.isSubmitting ? 'disabled' : ''}>📲 UPI Paid</button>
          <button type="button" class="btn" data-action="pos-submit" data-method="${esc(state.overview?.restaurant?.payment_gateway || 'razorpay')}" data-settle="0" data-gw="1" ${state.isSubmitting ? 'disabled' : ''}>💳 Gateway Online</button>
          <button type="button" class="btn amber" data-action="pos-submit" data-method="cash" data-settle="0" ${state.isSubmitting ? 'disabled' : ''}>🍳 Send to Kitchen</button>
        </div>
      </div>
    </div>
  `;
}

function renderTablesTab() {
  const { tables, slots = [], bookings = [] } = state.overview;
  const mobileOrigin = state.overview?.lanUrl || location.origin;
  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Floor Tables &amp; Free QR Code Generator</div>
          <div style="font-size:12px;color:var(--text-soft);">Phone QR Menu URL (same Wi-Fi): <code class="num" style="color:var(--gold);">${esc(mobileOrigin)}/?view=customer&amp;table=T1</code></div>
        </div>
        ${state.user.roleKey === 'admin' ? `<button type="button" class="btn primary sm" data-action="open-modal" data-modal="add_table">+ Add Table</button>` : ''}
      </div>

      <div class="table-grid">
        ${tables.map(t => {
          const pillClass = t.status === 'available' ? 'green' : t.status === 'occupied' ? 'amber' : 'blue';
          return `
            <div class="table-card">
              <div class="flex-between">
                <div>
                  <div style="font-size:18px; font-weight:800;">${esc(t.table_code)}</div>
                  <div style="font-size:12px; color:var(--text-soft);">${esc(t.table_name)} · ${esc(t.zone)} (${Number(t.capacity)} seats)</div>
                </div>
                <span class="pill ${pillClass}">${esc(t.status)}</span>
              </div>
              <div class="flex-between" style="gap:6px;">
                <button type="button" class="btn sm" style="flex:1;" data-action="show-qr" data-arg="${esc(t.table_code)}">📷 Show QR</button>
                <a class="btn sm primary" style="flex:1;" href="/?view=customer&table=${encodeURIComponent(t.table_code)}" target="_blank" rel="noopener">Open Menu</a>
              </div>
              <select data-action="table-status" data-id="${esc(t.id)}">
                ${['available', 'occupied', 'billing', 'reserved'].map(st => `<option value="${st}" ${t.status === st ? 'selected' : ''}>Set: ${st}</option>`).join('')}
              </select>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Table Reservations &amp; Time Slots</div>
          <div style="font-size:12px; color:var(--text-soft);">Atomic slot locking prevents double-booking even under simultaneous requests.</div>
        </div>
        ${state.user.roleKey === 'admin' ? `<button type="button" class="btn sm primary" data-action="open-modal" data-modal="add_slot">+ Add Booking Slot</button>` : ''}
      </div>
      <div class="row-2">
        <div>
          <div style="font-size:12px; color:var(--text-soft); margin-bottom:6px; font-weight:700;">Active Time Slots</div>
          ${slots.length === 0 ? `<div style="color:var(--text-muted);">No slots configured yet.</div>` : `
            <table class="data-table">
              <thead><tr><th>Date</th><th>Slot</th><th class="num">Booked / Max</th></tr></thead>
              <tbody>
                ${slots.map(s => `
                  <tr>
                    <td class="num">${esc(s.slot_date)}</td>
                    <td>${esc(s.slot_label)}</td>
                    <td class="num"><span class="pill ${s.booked_count >= s.max_slots ? 'red' : 'green'}">${Number(s.booked_count)} / ${Number(s.max_slots)}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `}
        </div>
        <div>
          <div style="font-size:12px; color:var(--text-soft); margin-bottom:6px; font-weight:700;">Recent Reservations</div>
          ${bookings.length === 0 ? `<div style="color:var(--text-muted);">No table bookings yet.</div>` : `
            <table class="data-table">
              <thead><tr><th>Code</th><th>Guest</th><th>Slot</th><th>Status</th><th>Update</th></tr></thead>
              <tbody>
                ${bookings.slice(0, 12).map(b => `
                  <tr>
                    <td class="num"><b>${esc(b.booking_code)}</b></td>
                    <td>${esc(b.customer_name || 'Guest')}<div style="font-size:11px;color:var(--text-soft);">${Number(b.guest_count)} guests</div></td>
                    <td style="font-size:11.5px;">${esc(b.slot_date)} · ${esc(b.slot_label)}</td>
                    <td><span class="pill ${b.status === 'Cancelled' ? 'red' : b.status === 'Seated' || b.status === 'Confirmed' ? 'green' : 'amber'}">${esc(b.status)}</span></td>
                    <td>
                      <select data-action="booking-status" data-id="${esc(b.id)}">
                        ${['Pending', 'Confirmed', 'Seated', 'Completed', 'Cancelled'].map(st => `<option value="${st}" ${b.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                      </select>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderKdsTab() {
  const active = state.overview.orders.filter(o => ['Pending', 'Confirmed', 'Preparing', 'Ready'].includes(o.status));
  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Kitchen Display System (KDS) — Live Queue</div>
          <div style="font-size:12px; color:var(--text-soft);">Auto-updates in real time. Advance orders as chefs prepare them.</div>
        </div>
        <span class="pill amber num">${active.length} Active Tickets</span>
      </div>

      ${active.length === 0 ? `<div style="padding:30px; text-align:center; color:var(--text-muted);">Kitchen queue is clear!</div>` : `
        <div class="kds-grid">
          ${active.map(o => {
            const mins = Math.max(1, Math.floor((Date.now() - new Date(o.created_at + 'Z').getTime()) / 60000));
            const timerClass = mins > 20 ? 'red' : mins > 10 ? 'amber' : 'green';
            return `
              <div class="kds-card">
                <div class="flex-between">
                  <div>
                    <div style="font-weight:800; font-size:15px;">${esc(o.table_code || String(o.order_type).toUpperCase())} · <span class="num">${esc(o.order_code)}</span></div>
                    <div style="font-size:11.5px; color:var(--text-soft);">KOT: ${esc(o.kots?.[0]?.kot_number || '-')} · ${esc(o.source)}</div>
                  </div>
                  <span class="pill ${timerClass} num">${mins}m</span>
                </div>
                <div class="totals-box" style="gap:6px;">
                  ${o.items.map(i => `
                    <div class="flex-between">
                      <div><span class="veg-dot ${esc(i.dietary_type)}"></span> <b>${Number(i.quantity)}×</b> ${esc(i.item_name)}</div>
                      ${i.special_instructions ? `<span class="pill amber">${esc(i.special_instructions)}</span>` : ''}
                    </div>
                  `).join('')}
                </div>
                ${o.notes ? `<div style="font-size:12px; color:var(--amber);">Note: ${esc(o.notes)}</div>` : ''}
                <div class="flex-between" style="gap:6px; flex-wrap:wrap;">
                  <span class="pill blue">${esc(o.status)}</span>
                  <div style="display:flex; gap:6px;">
                    ${o.status === 'Pending' ? `<button type="button" class="btn sm primary" data-action="order-status" data-id="${esc(o.id)}" data-arg="Confirmed">Confirm</button>` : ''}
                    ${['Pending', 'Confirmed'].includes(o.status) ? `<button type="button" class="btn sm amber" data-action="order-status" data-id="${esc(o.id)}" data-arg="Preparing">Start Prep</button>` : ''}
                    ${o.status === 'Preparing' ? `<button type="button" class="btn sm primary" data-action="order-status" data-id="${esc(o.id)}" data-arg="Ready">Mark Ready</button>` : ''}
                    ${o.status === 'Ready' ? `<button type="button" class="btn sm primary" data-action="order-status" data-id="${esc(o.id)}" data-arg="Served">Served</button>` : ''}
                    <button type="button" class="btn sm" data-action="print-kot" data-id="${esc(o.id)}">🖨 KOT</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

function renderOrdersTab() {
  const { orders } = state.overview;
  return `
    <div class="card">
      <div class="card-header">
        <div class="card-title">Super Billing Ledger &amp; GST Invoices</div>
        <button type="button" class="btn sm" data-action="export-csv">⬇ Download GST CSV</button>
      </div>
      <div style="overflow-x:auto;">
        <table class="data-table">
          <thead>
            <tr>
              <th>Invoice / Order</th>
              <th>Type / Table</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Payment</th>
              <th class="num">Total / Paid</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${orders.map(o => `
              <tr>
                <td>
                  <div style="font-weight:700;" class="num">${esc(o.invoice_number || '-')}</div>
                  <div style="font-size:11px; color:var(--text-soft);" class="num">${esc(o.order_code)}</div>
                </td>
                <td>${esc(o.table_code || o.order_type)}</td>
                <td>
                  <div>${esc(o.customer_name || 'Walk-in')}</div>
                  <div style="font-size:11px; color:var(--text-soft);">${esc(o.customer_phone || '')}</div>
                </td>
                <td><span class="pill ${o.status === 'Served' ? 'green' : o.status === 'Cancelled' ? 'red' : 'amber'}">${esc(o.status)}</span></td>
                <td><span class="pill ${o.payment_status === 'paid' ? 'green' : o.payment_status === 'refunded' ? 'red' : 'amber'}">${esc(o.payment_status)} (${esc(o.payment_method)})</span></td>
                <td class="num">
                  <div style="font-weight:700;">${money(o.total_amount)}</div>
                  <div style="font-size:11px; color:var(--emerald);">Paid: ${money(o.paid_amount)}</div>
                </td>
                <td>
                  <div style="display:flex; gap:5px; flex-wrap:wrap;">
                    <button type="button" class="btn sm" data-action="print-bill" data-id="${esc(o.id)}">🖨 Bill</button>
                    <button type="button" class="btn sm" data-action="share-wa" data-id="${esc(o.id)}">💬 WA</button>
                    ${o.paid_amount < o.total_amount && o.status !== 'Cancelled' ? `<button type="button" class="btn sm primary" data-action="open-settle" data-id="${esc(o.id)}">Collect</button>` : ''}
                    ${o.status !== 'Cancelled' ? `<button type="button" class="btn sm danger" data-action="void-order" data-id="${esc(o.id)}">Void</button>` : ''}
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderShiftsTab() {
  const { activeShift, recentShifts, cashMovements } = state.overview;
  return `
    <div class="row-2">
      <div class="card">
        <div class="card-header">
          <div class="card-title">Cashier Register Shift &amp; Z-Report</div>
          ${activeShift
            ? `<button type="button" class="btn sm danger" data-action="close-shift">Close Shift / Z-Report</button>`
            : `<button type="button" class="btn sm primary" data-action="open-shift">Open New Shift</button>`}
        </div>
        ${activeShift ? `
          <div class="totals-box num">
            <div class="total-line"><span>Cashier</span><span>${esc(activeShift.staff_name)}</span></div>
            <div class="total-line"><span>Opening Float</span><span>${money(activeShift.opening_float)}</span></div>
            <div class="total-line"><span>Cash Sales</span><span>${money(activeShift.total_cash_sales)}</span></div>
            <div class="total-line"><span>Online Sales</span><span>${money(activeShift.total_online_sales)}</span></div>
            <div class="total-line" style="color:var(--amber);"><span>Petty Cash Expenses</span><span>-${money(activeShift.total_expenses)}</span></div>
            <div class="total-line grand"><span>Expected Cash in Drawer</span><span>${money(activeShift.expected_cash)}</span></div>
          </div>
          <form data-form="cash-movement" style="margin-top:14px; display:flex; flex-direction:column; gap:8px;">
            <div style="font-weight:700; font-size:13px;">Record Cash In / Petty Expense</div>
            <div class="row-2">
              <select id="cm-type">
                <option value="expense">Petty Cash Expense</option>
                <option value="cash_out">Cash Drop / Payout</option>
                <option value="cash_in">Cash In</option>
              </select>
              <input id="cm-amt" class="input num" type="number" min="1" placeholder="Amount ₹" required />
            </div>
            <input id="cm-reason" class="input" placeholder="Reason (e.g. Ice delivery, Change float)" required />
            <button class="btn sm primary" type="submit">Log Drawer Movement</button>
          </form>
        ` : `<div style="color:var(--text-soft);">No shift currently open. Open a shift to track cash drawer balance.</div>`}
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">Recent Cash Movements &amp; Closed Shifts</div></div>
        <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">Current Shift Drawer Log:</div>
        ${cashMovements.length === 0 ? `<div style="color:var(--text-muted); margin-bottom:14px;">No movements recorded yet.</div>` : `
          <table class="data-table" style="margin-bottom:14px;">
            <thead><tr><th>Type</th><th>Reason</th><th class="num">Amount</th></tr></thead>
            <tbody>${cashMovements.map(m => `<tr><td>${esc(m.movement_type)}</td><td>${esc(m.reason)}</td><td class="num">${money(m.amount)}</td></tr>`).join('')}</tbody>
          </table>
        `}
        <div style="font-size:12px; color:var(--text-soft); margin-bottom:6px;">Shift History:</div>
        <table class="data-table">
          <thead><tr><th>Staff</th><th>Status</th><th class="num">Expected</th><th class="num">Actual / Var</th></tr></thead>
          <tbody>
            ${recentShifts.map(s => `
              <tr>
                <td>${esc(s.staff_name)}</td>
                <td><span class="pill ${s.status === 'open' ? 'green' : ''}">${esc(s.status)}</span></td>
                <td class="num">${money(s.expected_cash)}</td>
                <td class="num">${s.actual_cash !== null ? `${money(s.actual_cash)} (${money(s.cash_variance)})` : '-'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMenuTab() {
  const { menuItems, categories, coupons } = state.overview;
  return `
    <div class="card">
      <div class="card-header">
        <div class="card-title">Menu Items &amp; GST Configuration</div>
        ${state.user.roleKey === 'admin' ? `<button type="button" class="btn sm primary" data-action="open-modal" data-modal="add_dish">+ Add Dish</button>` : ''}
      </div>
      <table class="data-table">
        <thead><tr><th>Dish</th><th>Category</th><th>Type</th><th class="num">Price</th><th class="num">GST %</th><th>Availability</th></tr></thead>
        <tbody>
          ${menuItems.map(i => {
            const cat = categories.find(c => c.id === i.category_id);
            return `
              <tr>
                <td><b>${esc(i.name)}</b><div style="font-size:11px;color:var(--text-soft);">${esc(i.sku || '')}</div></td>
                <td>${esc(cat?.name || '')}</td>
                <td><span class="veg-dot ${esc(i.dietary_type)}"></span> ${esc(i.dietary_type)}</td>
                <td class="num">${money(i.price)}</td>
                <td class="num">${Number(i.tax_rate)}%</td>
                <td>
                  <div style="display:flex; gap:6px; align-items:center;">
                    <button type="button" class="btn sm ${i.is_available ? 'primary' : 'danger'}" data-action="toggle-dish" data-id="${esc(i.id)}" data-arg="${i.is_available ? '0' : '1'}">
                      ${i.is_available ? 'In Stock' : 'Out of Stock'}
                    </button>
                    ${state.user.roleKey === 'admin' ? `<button type="button" class="btn sm" data-action="open-edit-dish" data-id="${esc(i.id)}">Edit</button>` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>

    <div class="card">
      <div class="card-header">
        <div class="card-title">Discount Coupons</div>
        ${state.user.roleKey === 'admin' ? `<button type="button" class="btn sm primary" data-action="open-modal" data-modal="add_coupon">+ Add Coupon</button>` : ''}
      </div>
      <table class="data-table">
        <thead><tr><th>Code</th><th>Description</th><th>Type</th><th class="num">Value</th><th class="num">Min Order</th></tr></thead>
        <tbody>
          ${coupons.map(c => `<tr><td><b>${esc(c.code)}</b></td><td>${esc(c.description)}</td><td>${esc(c.discount_type)}</td><td class="num">${Number(c.discount_value)}</td><td class="num">${money(c.min_order_amount)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderCustomersTab() {
  const { customers, whatsappLogs = [] } = state.overview;
  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Customers &amp; WhatsApp Opt-In Registry</div>
          <div style="font-size:12px; color:var(--text-soft);">Marketing campaigns only target opted-in customers per WhatsApp Business rules.</div>
        </div>
        ${state.user.roleKey === 'admin' ? `<button type="button" class="btn sm primary" data-action="run-promo">📣 Run Opted-In Campaign</button>` : ''}
      </div>
      <table class="data-table">
        <thead><tr><th>Name</th><th>Phone</th><th class="num">Orders</th><th class="num">Total Spent</th><th>Marketing Opt-In</th></tr></thead>
        <tbody>
          ${customers.map(c => `
            <tr>
              <td><b>${esc(c.full_name)}</b></td>
              <td class="num">${esc(c.phone)}</td>
              <td class="num">${Number(c.total_orders)}</td>
              <td class="num">${money(c.total_spent)}</td>
              <td><span class="pill ${c.marketing_opt_in ? 'green' : ''}">${c.marketing_opt_in ? 'Opted In' : 'Transactional Only'}</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-header"><div class="card-title">WhatsApp Notification Queue &amp; Audit Log</div></div>
      ${whatsappLogs.length === 0 ? `<div style="color:var(--text-muted);">No queued messages yet.</div>` : `
        <table class="data-table">
          <thead><tr><th>Phone</th><th>Type</th><th>Template</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>
            ${whatsappLogs.slice(0, 15).map(w => `<tr><td class="num">${esc(w.recipient_phone)}</td><td>${esc(w.message_type)}</td><td><code>${esc(w.template_name || '')}</code></td><td><span class="pill green">${esc(w.status)}</span></td><td>${esc(w.created_at)}</td></tr>`).join('')}
          </tbody>
        </table>
      `}
    </div>
  `;
}

function renderAnalyticsTab() {
  const orders = state.overview.orders.filter(o => o.status !== 'Cancelled');
  const totalRev = orders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  const totalGst = orders.reduce((s, o) => s + Number(o.tax_amount || 0), 0);
  const paidRev = orders.reduce((s, o) => s + Number(o.paid_amount || 0), 0);
  const rzpRev = orders.filter(o => o.payment_method === 'razorpay' || o.payment_method === 'stripe').reduce((s, o) => s + Number(o.paid_amount || 0), 0);
  const runs = state.overview.automationRuns || [];

  const avgOrder = orders.length ? totalRev / orders.length : 0;
  const dineInCount = orders.filter(o => o.order_type === 'dine_in').length;
  const workflowLabel = (key) => ({
    'rms-order-management': 'Order Validation',
    'rms-kitchen-management': 'Kitchen Dispatch',
    'rms-payment-management': 'Payment Verification',
    'rms-whatsapp-notifications': 'Receipt Notifications',
    'rms-sales-ledger-sync': 'Sales Ledger Sync',
    'rms-whatsapp-marketing': 'Guest Promotions',
    'activepieces-webhook-bridge': 'Webhook Automation',
  }[key] || key);

  return `
    <div class="kpi-grid" data-rb-stagger="analytics-kpis">
      <div class="kpi">
        <div class="kpi-label">Total Billed Revenue</div>
        <div class="kpi-value num" data-rb-count="kpi-total-rev" data-rb-val="${totalRev}" data-rb-prefix="₹" data-rb-decimals="2">${money(totalRev)}</div>
        <div class="kpi-sub">${orders.length} active/completed orders</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Collected Revenue</div>
        <div class="kpi-value num" style="color:var(--emerald);" data-rb-count="kpi-paid-rev" data-rb-val="${paidRev}" data-rb-prefix="₹" data-rb-decimals="2">${money(paidRev)}</div>
        <div class="kpi-sub">Online Gateway: ${money(rzpRev)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">GST Collected (CGST+SGST)</div>
        <div class="kpi-value num" data-rb-count="kpi-gst" data-rb-val="${totalGst}" data-rb-prefix="₹" data-rb-decimals="2">${money(totalGst)}</div>
        <div class="kpi-sub">Ready for CSV GST filing</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Average Order Value</div>
        <div class="kpi-value num" data-rb-count="kpi-aov" data-rb-val="${avgOrder}" data-rb-prefix="₹" data-rb-decimals="2">${money(avgOrder)}</div>
        <div class="kpi-sub">${dineInCount} dine-in · ${Math.max(0, orders.length - dineInCount)} takeaway/delivery</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><div class="card-title">Kitchen, Receipt &amp; Sales Activity Log</div></div>
      ${runs.length === 0 ? `<div style="color:var(--text-muted);">No automated activity logged yet.</div>` : `
        <table class="data-table">
          <thead><tr><th>Module</th><th>Event</th><th>Status</th><th>Summary</th><th>Time</th></tr></thead>
          <tbody>
            ${runs.slice(0, 15).map(r => `<tr><td><b>${esc(workflowLabel(r.workflow_key))}</b></td><td><code>${esc(r.event_name)}</code></td><td><span class="pill ${r.status === 'success' ? 'green' : 'red'}">${esc(r.status)}</span></td><td>${esc(r.summary)}</td><td>${esc(r.created_at)}</td></tr>`).join('')}
          </tbody>
        </table>
      `}
    </div>
  `;
}

function renderSettingsTab() {
  const r = state.overview.restaurant;
  const backups = state.overview.backups || [];
  const staffMembers = state.overview.staffMembers || [];
  const isAdmin = state.user.roleKey === 'admin';
  return `
    ${isAdmin ? `
      <div class="card" style="max-width:860px; border-color:var(--border-strong);">
        <div class="card-header">
          <div>
            <div class="card-title">Client Launch &amp; Clean Handover Setup</div>
            <div style="font-size:12px; color:var(--text-soft);">Rebrand this terminal for the restaurant, set the real Owner Email &amp; PIN, and optionally clear sample orders (creates a backup automatically first).</div>
          </div>
          <span class="pill gold">Go-Live Ready</span>
        </div>
        <form data-form="handover-reset" style="display:flex; flex-direction:column; gap:10px;">
          <div class="row-2">
            <div><label style="font-size:12px;">Restaurant Name</label><input id="ho-name" class="input" value="${esc(r.name)}" placeholder="e.g. Royal Spice Kitchen" required /></div>
            <div><label style="font-size:12px;">Owner Login Email</label><input id="ho-email" class="input" type="email" placeholder="owner@restaurant.com" required /></div>
          </div>
          <div class="row-3">
            <div><label style="font-size:12px;">Current PIN (Confirm)</label><input id="ho-cur-pin" class="input" type="password" placeholder="Current PIN" required /></div>
            <div><label style="font-size:12px;">New Owner PIN</label><input id="ho-new-pin" class="input" type="password" placeholder="Min 4 chars" minlength="4" maxlength="72" required /></div>
            <div><label style="font-size:12px;">Public Website URL</label><input id="ho-url" class="input" value="${esc(r.public_base_url || '')}" placeholder="https://menu.domain.com" /></div>
          </div>
          <label style="font-size:12.5px; display:flex; align-items:center; gap:8px;">
            <input id="ho-clear" type="checkbox" checked />
            Clear sample demo orders &amp; reset invoice counter to INV-00001 (keeps all menu items &amp; tables)
          </label>
          <button type="submit" class="btn primary">Complete Client Setup &amp; Lock Terminal</button>
        </form>
      </div>
    ` : ''}

    <div class="card" style="max-width:860px;">
      <div class="card-header">
        <div>
          <div class="card-title">Restaurant, GST &amp; Payment Gateway Settings</div>
          <div style="font-size:12px; color:var(--text-soft);">Configure restaurant profile, GSTIN, public QR domain URL, and Razorpay / Stripe keys.</div>
        </div>
        <span class="pill green">Active Terminal</span>
      </div>
      <form data-form="settings" style="display:flex; flex-direction:column; gap:12px;">
        <div class="row-2">
          <div><label style="font-size:12px;">Restaurant Name</label><input id="set-name" class="input" value="${esc(r.name)}" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Legal Business Name</label><input id="set-legal" class="input" value="${esc(r.legal_name)}" ${isAdmin ? '' : 'disabled'} /></div>
        </div>
        <div class="row-3">
          <div><label style="font-size:12px;">GSTIN</label><input id="set-gstin" class="input" value="${esc(r.gstin)}" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">FSSAI License</label><input id="set-fssai" class="input" value="${esc(r.fssai_number)}" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Phone</label><input id="set-phone" class="input" value="${esc(r.phone)}" ${isAdmin ? '' : 'disabled'} /></div>
        </div>
        <div><label style="font-size:12px;">Address</label><input id="set-addr" class="input" value="${esc(r.address)}" ${isAdmin ? '' : 'disabled'} /></div>
        <div class="row-3">
          <div><label style="font-size:12px;">Default CGST %</label><input id="set-cgst" class="input num" type="number" step="0.1" value="${Number(r.default_cgst_rate)}" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Default SGST %</label><input id="set-sgst" class="input num" type="number" step="0.1" value="${Number(r.default_sgst_rate)}" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Service Charge %</label><input id="set-svc" class="input num" type="number" step="0.5" value="${Number(r.default_service_charge_rate)}" ${isAdmin ? '' : 'disabled'} /></div>
        </div>
        <hr style="border:none; border-top:1px solid var(--border);" />
        <div style="font-weight:700; color:var(--gold);">Payment Gateway (Official Razorpay / Stripe SDKs — Owner Pays Only Per Online Transaction)</div>
        <div class="row-3">
          <div>
            <label style="font-size:12px;">Active Gateway</label>
            <select id="set-gw" ${isAdmin ? '' : 'disabled'}>
              <option value="razorpay" ${r.payment_gateway === 'razorpay' ? 'selected' : ''}>Razorpay</option>
              <option value="stripe" ${r.payment_gateway === 'stripe' ? 'selected' : ''}>Stripe</option>
            </select>
          </div>
          <div><label style="font-size:12px;">Razorpay Key ID</label><input id="set-rzp-id" class="input" value="${esc(r.razorpay_key_id || '')}" placeholder="rzp_live_... (or .env)" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Razorpay Key Secret (AES-256 encrypted)</label><input id="set-rzp-sec" class="input" type="password" placeholder="••••••••" ${isAdmin ? '' : 'disabled'} /></div>
        </div>
        <div class="row-2">
          <div><label style="font-size:12px;">Razorpay Webhook Secret</label><input id="set-rzp-wh" class="input" type="password" placeholder="Optional webhook secret" ${isAdmin ? '' : 'disabled'} /></div>
          <div><label style="font-size:12px;">Public QR Website URL (Domain for 4G/5G Mobile Ordering)</label><input id="set-pub-url" class="input" value="${esc(r.public_base_url || '')}" placeholder="https://menu.yourrestaurant.com (blank = local Wi-Fi IP)" ${isAdmin ? '' : 'disabled'} /></div>
        </div>
        <div><label style="font-size:12px;">Automation Webhook URL (Optional HTTPS)</label><input id="set-n8n" class="input" value="${esc(r.n8n_webhook_base_url || '')}" placeholder="https://..." ${isAdmin ? '' : 'disabled'} /></div>
        <div style="font-size:11.5px; color:var(--text-soft);">For Stripe live checkout, set <code>STRIPE_PUBLISHABLE_KEY</code>, <code>STRIPE_SECRET_KEY</code>, and <code>STRIPE_WEBHOOK_SECRET</code> in your <code>.env</code> file.</div>
        ${isAdmin ? `<button class="btn primary" type="submit">Save Configuration</button>` : `<div class="pill amber">Admin login required to change settings.</div>`}
      </form>
    </div>

    ${isAdmin ? `
      ${isAdmin ? `
      <div class="card" style="max-width:860px; border-color:var(--border-strong);">
        <div class="card-header">
          <div>
            <div class="card-title">Client Launch &amp; Clean Handover Setup</div>
            <div style="font-size:12px; color:var(--text-soft);">Rebrand this terminal for the restaurant, set the real Owner Email &amp; PIN, and optionally clear sample orders (creates a backup automatically first).</div>
          </div>
          <span class="pill gold">Go-Live Ready</span>
        </div>
        <form data-form="handover-reset" style="display:flex; flex-direction:column; gap:10px;">
          <div class="row-2">
            <div><label style="font-size:12px;">Restaurant Name</label><input id="ho-name" class="input" value="${esc(r.name)}" placeholder="e.g. Royal Spice Kitchen" required /></div>
            <div><label style="font-size:12px;">Owner Login Email</label><input id="ho-email" class="input" type="email" placeholder="owner@restaurant.com" required /></div>
          </div>
          <div class="row-3">
            <div><label style="font-size:12px;">Current PIN (Confirm)</label><input id="ho-cur-pin" class="input" type="password" placeholder="Current PIN" required /></div>
            <div><label style="font-size:12px;">New Owner PIN</label><input id="ho-new-pin" class="input" type="password" placeholder="Min 4 chars" minlength="4" maxlength="72" required /></div>
            <div><label style="font-size:12px;">Public Website URL</label><input id="ho-url" class="input" value="${esc(r.public_base_url || '')}" placeholder="https://menu.domain.com" /></div>
          </div>
          <label style="font-size:12.5px; display:flex; align-items:center; gap:8px;">
            <input id="ho-clear" type="checkbox" checked />
            Clear sample demo orders &amp; reset invoice counter to INV-00001 (keeps all menu items &amp; tables)
          </label>
          <button type="submit" class="btn primary">Complete Client Setup &amp; Lock Terminal</button>
        </form>
      </div>
    ` : ''}

    <div class="card" style="max-width:860px;">
        <div class="card-header">
          <div>
            <div class="card-title">Staff Accounts &amp; PIN Access Control</div>
            <div style="font-size:12px; color:var(--text-soft);">All PINs are bcrypt-hashed. Resetting a PIN or deactivating a user revokes active sessions immediately.</div>
          </div>
          <button type="button" class="btn sm primary" data-action="open-modal" data-modal="add_staff">+ Add Staff</button>
        </div>
        <table class="data-table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${staffMembers.map(m => `
              <tr>
                <td><b>${esc(m.full_name)}</b></td>
                <td>${esc(m.email)}</td>
                <td><span class="pill gold">${esc(m.role_key)}</span></td>
                <td><span class="pill ${m.is_active ? 'green' : 'red'}">${m.is_active ? 'Active' : 'Disabled'}</span></td>
                <td>
                  <div style="display:flex; gap:6px;">
                    <button type="button" class="btn sm" data-action="open-reset-pin" data-id="${esc(m.id)}">Reset PIN</button>
                    ${m.id !== state.user.staffId ? `
                      <button type="button" class="btn sm ${m.is_active ? 'danger' : 'primary'}" data-action="toggle-staff-active" data-id="${esc(m.id)}" data-arg="${m.is_active ? '0' : '1'}">
                        ${m.is_active ? 'Disable' : 'Enable'}
                      </button>
                    ` : ''}
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : ''}

    ${isAdmin ? `
      <div class="card" style="max-width:860px; border-color:var(--border-strong);">
        <div class="card-header">
          <div>
            <div class="card-title">Client Launch &amp; Clean Handover Setup</div>
            <div style="font-size:12px; color:var(--text-soft);">Rebrand this terminal for the restaurant, set the real Owner Email &amp; PIN, and optionally clear sample orders (creates a backup automatically first).</div>
          </div>
          <span class="pill gold">Go-Live Ready</span>
        </div>
        <form data-form="handover-reset" style="display:flex; flex-direction:column; gap:10px;">
          <div class="row-2">
            <div><label style="font-size:12px;">Restaurant Name</label><input id="ho-name" class="input" value="${esc(r.name)}" placeholder="e.g. Royal Spice Kitchen" required /></div>
            <div><label style="font-size:12px;">Owner Login Email</label><input id="ho-email" class="input" type="email" placeholder="owner@restaurant.com" required /></div>
          </div>
          <div class="row-3">
            <div><label style="font-size:12px;">Current PIN (Confirm)</label><input id="ho-cur-pin" class="input" type="password" placeholder="Current PIN" required /></div>
            <div><label style="font-size:12px;">New Owner PIN</label><input id="ho-new-pin" class="input" type="password" placeholder="Min 4 chars" minlength="4" maxlength="72" required /></div>
            <div><label style="font-size:12px;">Public Website URL</label><input id="ho-url" class="input" value="${esc(r.public_base_url || '')}" placeholder="https://menu.domain.com" /></div>
          </div>
          <label style="font-size:12.5px; display:flex; align-items:center; gap:8px;">
            <input id="ho-clear" type="checkbox" checked />
            Clear sample demo orders &amp; reset invoice counter to INV-00001 (keeps all menu items &amp; tables)
          </label>
          <button type="submit" class="btn primary">Complete Client Setup &amp; Lock Terminal</button>
        </form>
      </div>
    ` : ''}

    <div class="card" style="max-width:860px;">
      <div class="card-header">
        <div>
          <div class="card-title">Database Backups &amp; Recovery</div>
          <div style="font-size:12px; color:var(--text-soft);">Automatic daily atomic snapshots + SHA-256 verification. Download copies to a USB drive or cloud drive regularly.</div>
        </div>
        ${isAdmin ? `<button type="button" class="btn sm primary" data-action="manual-backup">💾 Backup Now</button>` : ''}
      </div>
      ${backups.length === 0 ? `<div style="color:var(--text-muted);">No snapshots yet.</div>` : `
        <div class="totals-box num" style="font-size:12px; gap:8px;">
          ${backups.map(b => `
            <div class="flex-between">
              <span>✓ ${esc(b)}</span>
              ${isAdmin ? `<a class="btn sm" href="/api/staff/backups/${encodeURIComponent(b)}">⬇ Download .sqlite</a>` : ''}
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;
}

// ======================== CUSTOMER QR ORDERING VIEW ========================

function renderCustomerView() {
  if (!state.publicMenu) return `<div class="customer-shell"><div class="card">Loading menu...</div></div>`;
  const { restaurant, table, categories, items } = state.publicMenu;
  const filtered = items.filter(i => {
    if (!i.is_available) return false;
    if (state.menuCategory !== 'all' && i.category_id !== state.menuCategory) return false;
    if (state.vegOnly && i.dietary_type !== 'veg') return false;
    return true;
  });
  const totals = computePreviewTotals();
  const totalCount = state.cart.reduce((s, c) => s + c.quantity, 0);

  return `
    <div class="customer-shell">
      <div class="card rb-spotlight rb-border-glow" style="margin-bottom:16px; border-color:var(--border-strong); padding:22px;">
        <div class="flex-between">
          <div>
            <div class="rb-shiny" style="font-size:11px; font-weight:800; text-transform:uppercase; letter-spacing:0.12em;">Digital Dining Menu</div>
            <div class="serif" style="font-size:30px; font-weight:700; margin-top:2px;" data-rb-blur="cust-rest">${esc(restaurant.name)}</div>
            <div style="font-size:12.5px; color:var(--text-soft);">${esc(restaurant.address)}</div>
          </div>
          <span class="pill gold">${table ? `Table ${esc(table.table_code)}` : 'Takeaway'}</span>
        </div>
      </div>

      ${state.activeCustomerOrder ? renderCustomerTracker(state.activeCustomerOrder) : ''}
      ${state.activeBooking ? `
        <div class="card" style="margin-bottom:14px; border-color:var(--gold);">
          <div class="flex-between">
            <div>
              <div style="font-size:11px; color:var(--gold); font-weight:800;">TABLE RESERVATION</div>
              <div style="font-weight:800;" class="num">${esc(state.activeBooking.booking_code)} · ${esc(state.activeBooking.slot_date)} (${esc(state.activeBooking.slot_label)})</div>
            </div>
            <span class="pill green">${esc(state.activeBooking.status)} · ${Number(state.activeBooking.guest_count)} guests</span>
          </div>
        </div>
      ` : ''}

      <div class="flex-between" style="margin-bottom:14px; flex-wrap:wrap; gap:8px;">
        <div class="tabs">
          <button type="button" class="tab ${state.menuCategory === 'all' ? 'active' : ''}" data-action="set-cat" data-arg="all">All</button>
          ${categories.map(c => `<button type="button" class="tab ${state.menuCategory === c.id ? 'active' : ''}" data-action="set-cat" data-arg="${esc(c.id)}">${esc(c.name)}</button>`).join('')}
        </div>
        <label style="font-size:12.5px; font-weight:700; display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" ${state.vegOnly ? 'checked' : ''} data-bind-check="vegOnly" /> Veg Only
        </label>
      </div>

      <div style="display:flex; flex-direction:column; gap:11px;">
        ${filtered.map(item => {
          const inCart = state.cart.find(c => c.menuItemId === item.id);
          return `
            <div class="card" style="padding:16px;">
              <div class="flex-between">
                <div style="flex:1;">
                  <div style="display:flex; align-items:center; gap:8px;">
                    <span class="veg-dot ${esc(item.dietary_type)}"></span>
                    <span class="dish-name">${esc(item.name)}</span>
                  </div>
                  <div class="dish-desc" style="margin-top:4px;">${esc(item.description)}</div>
                  <div class="dish-price" style="margin-top:8px;">${money(item.price)} <span style="font-size:11px;color:var(--text-muted);font-weight:500;">+ ${Number(item.tax_rate)}% GST</span></div>
                </div>
                <div>
                  ${inCart ? `
                    <div class="qty-box">
                      <button type="button" data-action="qty" data-id="${esc(item.id)}" data-delta="-1">−</button>
                      <span class="num" style="font-weight:800;">${Number(inCart.quantity)}</span>
                      <button type="button" data-action="qty" data-id="${esc(item.id)}" data-delta="1">+</button>
                    </div>
                  ` : `<button type="button" class="btn sm primary" data-action="add-cart" data-id="${esc(item.id)}">+ Add</button>`}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      ${state.cart.length > 0 ? `
        <div id="cust-checkout" class="card" style="margin-top:18px; border-color:var(--border-strong);">
          <div class="card-title" style="margin-bottom:12px;">Complete Your Order</div>
          <div class="row-2" style="margin-bottom:8px;">
            <input class="input" placeholder="Your Name *" value="${esc(state.customerName)}" data-bind="customerName" />
            <input class="input" placeholder="WhatsApp Number *" value="${esc(state.customerPhone)}" data-bind="customerPhone" />
          </div>
          <input class="input" style="margin-bottom:8px;" placeholder="Cooking preferences (less spicy, no onion, etc.)" value="${esc(state.customerNotes)}" data-bind="customerNotes" />
          <label style="font-size:12px; color:var(--text-soft); display:flex; align-items:center; gap:6px; margin-bottom:12px;">
            <input type="checkbox" ${state.customerMarketingOptIn ? 'checked' : ''} data-bind-check="customerMarketingOptIn" data-no-rerender="1" />
            Receive monthly special offers on WhatsApp (optional)
          </label>
          <div class="totals-box num" style="margin-bottom:12px;">
            <div class="total-line"><span>Subtotal</span><span>${money(totals.subtotal)}</span></div>
            <div class="total-line"><span>CGST + SGST</span><span>${money(totals.cgst)} + ${money(totals.sgst)}</span></div>
            <div class="total-line grand"><span>Payable Total</span><span>${money(totals.grandTotal)}</span></div>
          </div>
          <div class="row-2">
            <button type="button" class="btn primary lg" data-action="cust-place" data-arg="${esc(restaurant.payment_gateway || 'razorpay')}" ${state.isSubmitting ? 'disabled' : ''}>💳 Pay Online</button>
            <button type="button" class="btn lg" data-action="cust-place" data-arg="cash" ${state.isSubmitting ? 'disabled' : ''}>💵 Pay at Counter</button>
          </div>
        </div>
        <div class="sticky-cart-bar">
          <div>
            <div style="font-size:11px; color:var(--gold); font-weight:800; text-transform:uppercase;">${totalCount} Item${totalCount > 1 ? 's' : ''} Selected</div>
            <div class="num" style="font-size:18px; font-weight:800;">${money(totals.grandTotal)}</div>
          </div>
          <button type="button" class="btn primary sm" data-action="scroll-checkout">Review &amp; Order ↓</button>
        </div>
      ` : ''}

      ${state.publicMenu.slots?.length ? `
        <div class="card" style="margin-top:18px;">
          <div class="card-header">
            <div>
              <div class="card-title">Reserve a Dining Table</div>
              <div style="font-size:12px; color:var(--text-soft);">Instant confirmation with strict slot availability protection.</div>
            </div>
          </div>
          <form data-form="cust-book" style="display:flex; flex-direction:column; gap:10px;">
            <select id="cb-slot">
              ${state.publicMenu.slots.map(s => `
                <option value="${esc(s.id)}" ${state.bookingSlotId === s.id ? 'selected' : ''} ${s.remaining <= 0 ? 'disabled' : ''}>
                  ${esc(s.slot_date)} · ${esc(s.slot_label)} (${s.remaining > 0 ? `${Number(s.remaining)} slots left` : 'SLOT FULL'})
                </option>
              `).join('')}
            </select>
            <div class="row-3">
              <input id="cb-name" class="input" placeholder="Your Name *" value="${esc(state.bookingName)}" required />
              <input id="cb-phone" class="input" placeholder="WhatsApp Number *" value="${esc(state.bookingPhone)}" required />
              <input id="cb-guests" class="input num" type="number" min="1" max="20" value="${Number(state.bookingGuests)}" placeholder="Guests" required />
            </div>
            <button type="submit" class="btn primary" ${state.isSubmitting ? 'disabled' : ''}>Confirm Table Slot</button>
          </form>
        </div>
      ` : ''}
    </div>
  `;
}

function renderCustomerTracker(order) {
  const steps = ['Pending', 'Confirmed', 'Preparing', 'Ready', 'Served'];
  const idx = steps.indexOf(order.status);
  return `
    <div class="card" style="margin-bottom:14px; border-color:var(--emerald);">
      <div class="flex-between">
        <div>
          <div style="font-size:12px; color:var(--emerald); font-weight:700;">LIVE ORDER TRACKER</div>
          <div style="font-size:17px; font-weight:800;" class="num">${esc(order.order_code)}</div>
        </div>
        <span class="pill ${order.payment_status === 'paid' ? 'green' : 'amber'}">${esc(String(order.payment_status).toUpperCase())}</span>
      </div>
      <div style="display:grid; grid-template-columns:repeat(5,1fr); gap:6px; margin:12px 0;">
        ${steps.map((s, i) => `
          <div style="text-align:center; padding:6px 4px; border-radius:8px; font-size:11px; font-weight:700; background:${i <= idx ? 'var(--emerald-dim)' : 'rgba(255,255,255,0.03)'}; color:${i <= idx ? 'var(--emerald)' : 'var(--text-muted)'}; border:1px solid ${i <= idx ? 'var(--emerald)' : 'transparent'};">
            ${esc(s)}
          </div>
        `).join('')}
      </div>
      <div class="flex-between">
        <span class="num">Total: <b>${money(order.total_amount)}</b></span>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${order.payment_status !== 'paid' && order.status !== 'Cancelled' ? `<button type="button" class="btn sm primary" data-action="pay-online" data-id="${esc(order.id)}">Pay Now</button>` : ''}
          <button type="button" class="btn sm" data-action="print-bill" data-id="${esc(order.id)}">🖨 Receipt</button>
          <button type="button" class="btn sm" data-action="share-wa" data-id="${esc(order.id)}">💬 WhatsApp</button>
        </div>
      </div>
    </div>
  `;
}

// ======================== MODALS ========================

function renderModal() {
  if (!state.modal) return '';
  const m = state.modal;

  if (m.type === 'qr') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal" style="text-align:center;">
          <h3>Table ${esc(m.tableCode)} — Scan to Order</h3>
          <div style="background:#fff; display:inline-block; padding:14px; border-radius:14px; margin:12px 0;">${m.svg}</div>
          <div style="font-size:12px; color:var(--gold); word-break:break-all; margin-bottom:8px; font-weight:700;">
            <a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.url)}</a>
          </div>
          <div style="font-size:11.5px; color:var(--text-soft); margin-bottom:14px;">
            ${m.usesPublicBaseUrl
              ? 'Public domain URL active — works over mobile data &amp; Wi-Fi.'
              : 'Connect your phone to the same Wi-Fi as this PC to scan &amp; open directly. (For mobile 4G/5G data, set PUBLIC_BASE_URL in .env)'}
          </div>
          <div class="flex-between">
            <button type="button" class="btn" data-action="print-window">🖨 Print QR Standee</button>
            <button type="button" class="btn primary" data-action="close-modal">Close</button>
          </div>
        </div>
      </div>
    `;
  }

  if (m.type === 'razorpay_sim') {
    return `
      <div class="modal-backdrop">
        <div class="modal">
          <div class="flex-between">
            <h3>${esc(m.rzp.gateway === 'stripe' ? 'Stripe' : 'Razorpay')} Sandbox Checkout</h3>
            <span class="pill gold">Sandbox Mode</span>
          </div>
          <p style="color:var(--text-soft); font-size:13px;">
            Online keys are currently in sandbox verification mode. Connect live ${esc(m.rzp.gateway === 'stripe' ? 'Stripe' : 'Razorpay')} merchant keys in <i>Settings</i> when ready to accept live online payments.
          </p>
          <div class="totals-box num" style="margin:12px 0;">
            <div class="total-line"><span>Order Code</span><span>${esc(m.rzp.orderCode)}</span></div>
            <div class="total-line"><span>Gateway Ref</span><span>${esc(m.rzp.id)}</span></div>
            <div class="total-line grand"><span>Amount</span><span>${money(m.rzp.displayAmountInr)}</span></div>
          </div>
          <div class="flex-between">
            <button type="button" class="btn danger" data-action="close-modal">Simulate Cancel / Fail</button>
            <button type="button" class="btn primary" data-action="complete-sim-pay">✓ Simulate Authorized &amp; Verify</button>
          </div>
        </div>
      </div>
    `;
  }

  if (m.type === 'settle') {
    const o = findOrderById(m.orderId);
    if (!o) return '';
    const remaining = Math.max(0, Number(o.total_amount) - Number(o.paid_amount));
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Collect Payment — ${esc(o.invoice_number || o.order_code)}</h3>
          <div class="totals-box num" style="margin:10px 0;">
            <div class="total-line"><span>Total Bill</span><span>${money(o.total_amount)}</span></div>
            <div class="total-line"><span>Already Paid</span><span>${money(o.paid_amount)}</span></div>
            <div class="total-line grand"><span>Balance Due</span><span>${money(remaining)}</span></div>
          </div>
          <form data-form="counter-pay" data-id="${esc(o.id)}" style="display:flex; flex-direction:column; gap:10px;">
            <div class="row-2">
              <div>
                <label style="font-size:12px;">Payment Method</label>
                <select id="pay-method">
                  <option value="cash">Cash at Counter</option>
                  <option value="upi_counter">UPI QR at Counter</option>
                  <option value="card_counter">Card Terminal</option>
                </select>
              </div>
              <div>
                <label style="font-size:12px;">Amount (supports partial/split)</label>
                <input id="pay-amt" class="input num" type="number" step="0.01" min="1" max="${remaining}" value="${remaining}" />
              </div>
            </div>
            <div class="flex-between" style="margin-top:6px;">
              <button type="button" class="btn" data-action="pay-online-close" data-id="${esc(o.id)}">Pay Online</button>
              <button type="submit" class="btn primary">✓ Confirm Payment</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'add_dish') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Add Menu Dish</h3>
          <form data-form="add-dish" style="display:flex; flex-direction:column; gap:10px;">
            <input id="d-name" class="input" placeholder="Dish Name" required />
            <input id="d-desc" class="input" placeholder="Description" />
            <div class="row-3">
              <select id="d-cat">${state.overview.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>
              <select id="d-type"><option value="veg">Veg</option><option value="non_veg">Non-Veg</option><option value="egg">Egg</option></select>
              <input id="d-price" class="input num" type="number" placeholder="Price ₹" required />
            </div>
            <div class="row-2">
              <input id="d-gst" class="input num" type="number" value="5" placeholder="GST %" />
              <input id="d-prep" class="input num" type="number" value="15" placeholder="Prep Mins" />
            </div>
            <button class="btn primary" type="submit">Save Dish</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'add_table') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Add Dining Table</h3>
          <form data-form="add-table" style="display:flex; flex-direction:column; gap:10px;">
            <input id="t-code" class="input" placeholder="Table Code (e.g. T7)" required />
            <input id="t-name" class="input" placeholder="Table Name (e.g. Table 07)" required />
            <div class="row-2">
              <input id="t-zone" class="input" value="Main Hall" placeholder="Zone" />
              <input id="t-cap" class="input num" type="number" value="4" placeholder="Seats" />
            </div>
            <button class="btn primary" type="submit">Create Table &amp; QR</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'add_coupon') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Add Discount Coupon</h3>
          <form data-form="add-coupon" style="display:flex; flex-direction:column; gap:10px;">
            <input id="c-code" class="input" placeholder="Code (e.g. DIWALI15)" required />
            <input id="c-desc" class="input" placeholder="Description" />
            <div class="row-3">
              <select id="c-type"><option value="percent">Percent %</option><option value="flat">Flat ₹</option></select>
              <input id="c-val" class="input num" type="number" value="15" required />
              <input id="c-min" class="input num" type="number" value="300" placeholder="Min Order ₹" />
            </div>
            <button class="btn primary" type="submit">Save Coupon</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'edit_dish' && m.item) {
    const it = m.item;
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Edit Menu Dish</h3>
          <form data-form="edit-dish" data-id="${esc(it.id)}" style="display:flex; flex-direction:column; gap:10px;">
            <input id="ed-name" class="input" value="${esc(it.name)}" placeholder="Dish Name" required />
            <input id="ed-desc" class="input" value="${esc(it.description || '')}" placeholder="Description" />
            <div class="row-3">
              <select id="ed-cat">${state.overview.categories.map(c => `<option value="${esc(c.id)}" ${it.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
              <select id="ed-type">
                <option value="veg" ${it.dietary_type === 'veg' ? 'selected' : ''}>Veg</option>
                <option value="non_veg" ${it.dietary_type === 'non_veg' ? 'selected' : ''}>Non-Veg</option>
                <option value="egg" ${it.dietary_type === 'egg' ? 'selected' : ''}>Egg</option>
                <option value="vegan" ${it.dietary_type === 'vegan' ? 'selected' : ''}>Vegan</option>
              </select>
              <input id="ed-price" class="input num" type="number" step="0.01" value="${Number(it.price)}" placeholder="Price ₹" required />
            </div>
            <div class="row-2">
              <input id="ed-gst" class="input num" type="number" step="0.1" value="${Number(it.tax_rate)}" placeholder="GST %" />
              <input id="ed-prep" class="input num" type="number" value="${Number(it.prep_minutes || 15)}" placeholder="Prep Mins" />
            </div>
            <button class="btn primary" type="submit">Update Dish</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'add_slot') {
    const today = new Date().toISOString().slice(0, 10);
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Add Table Booking Slot</h3>
          <form data-form="add-slot" style="display:flex; flex-direction:column; gap:10px;">
            <div class="row-2">
              <input id="sl-date" class="input" type="date" value="${esc(today)}" required />
              <input id="sl-max" class="input num" type="number" min="1" max="100" value="4" placeholder="Max Tables" required />
            </div>
            <input id="sl-label" class="input" placeholder="Slot Label (e.g. 19:00 - 20:30 Dinner Prime)" required />
            <input id="sl-dep" class="input num" type="number" min="0" value="0" placeholder="Deposit ₹ (0 for free booking)" />
            <button class="btn primary" type="submit">Create Booking Slot</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'change_pin') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Change My Staff PIN</h3>
          <form data-form="change-pin" style="display:flex; flex-direction:column; gap:10px;">
            <input id="cp-old" class="input" type="password" placeholder="Current PIN" maxlength="72" required />
            <input id="cp-new" class="input" type="password" placeholder="New PIN (min 4 characters)" minlength="4" maxlength="72" required />
            <button class="btn primary" type="submit">Update PIN</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'add_staff') {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Add Staff Member</h3>
          <form data-form="add-staff" style="display:flex; flex-direction:column; gap:10px;">
            <input id="st-name" class="input" placeholder="Full Name" required />
            <input id="st-email" class="input" type="email" placeholder="Staff Email" required />
            <div class="row-2">
              <select id="st-role">
                <option value="cashier">Cashier / POS</option>
                <option value="kitchen">Kitchen / KDS</option>
                <option value="waiter">Floor Waiter</option>
                <option value="admin">Owner / Admin</option>
              </select>
              <input id="st-pin" class="input" type="password" placeholder="Initial PIN (min 4)" minlength="4" maxlength="72" required />
            </div>
            <input id="st-phone" class="input" placeholder="Phone (optional)" />
            <button class="btn primary" type="submit">Create Staff Account</button>
          </form>
        </div>
      </div>
    `;
  }

  if (m.type === 'reset_pin' && m.member) {
    return `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal">
          <h3>Reset PIN — ${esc(m.member.full_name)}</h3>
          <form data-form="reset-pin" data-id="${esc(m.member.id)}" style="display:flex; flex-direction:column; gap:10px;">
            <input id="rp-pin" class="input" type="password" placeholder="New PIN (min 4 characters)" minlength="4" maxlength="72" required />
            <button class="btn primary" type="submit">Set New PIN &amp; Sign Out User</button>
          </form>
        </div>
      </div>
    `;
  }

  return '';
}

function renderToast() {
  return state.toast ? `<div class="toast">${esc(state.toast)}</div>` : '';
}

// ======================== CSP-SAFE DELEGATED EVENT DISPATCHER ========================

let eventsBound = false;
function bindDelegatedEvents() {
  if (eventsBound) return;
  eventsBound = true;

  appEl.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'backdrop-close' && e.target !== el) return;

    try {
      switch (action) {
        case 'set-tab': state.tab = el.dataset.arg; render(); break;
        case 'set-cat': state.menuCategory = el.dataset.arg; render(); break;
        case 'set-order-type': state.posOrderType = el.dataset.arg; render(); break;
        case 'add-cart': addToCart(el.dataset.id); break;
        case 'clear-cart': state.cart = []; resetCartIdemKey(); render(); break;
        case 'toggle-extras': state.showPosExtras = !state.showPosExtras; render(); break;
        case 'qty': updateCartQty(el.dataset.id, Number(el.dataset.delta)); break;
        case 'close-modal':
        case 'backdrop-close': state.modal = null; render(); break;
        case 'open-modal': state.modal = { type: el.dataset.modal }; render(); break;
        case 'print-window': window.print(); break;
        case 'export-csv': window.open('/api/staff/reports/gst-csv', '_blank', 'noopener'); break;
        case 'scroll-checkout': document.getElementById('cust-checkout')?.scrollIntoView({ behavior: 'smooth' }); break;
        case 'fill-role':
          state.loginEmail = el.dataset.email;
          render();
          break;
        case 'open-edit-dish': {
          const item = state.overview?.menuItems?.find(i => i.id === el.dataset.id);
          if (item) {
            state.modal = { type: 'edit_dish', item };
            render();
          }
          break;
        }
        case 'open-reset-pin': {
          const member = state.overview?.staffMembers?.find(m => m.id === el.dataset.id);
          if (member) {
            state.modal = { type: 'reset_pin', member };
            render();
          }
          break;
        }
        case 'toggle-staff-active':
          await api(`/api/staff/members/${encodeURIComponent(el.dataset.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ isActive: el.dataset.arg === '1' }),
          });
          await loadOverview();
          showToast('Staff access updated.');
          break;
        case 'pin-key': {
          const key = el.dataset.arg;
          if (key === 'Clear') state.loginPin = '';
          else if (key === '⌫') state.loginPin = state.loginPin.slice(0, -1);
          else if (state.loginPin.length < 16) state.loginPin += String(key);
          render();
          break;
        }
        case 'logout':
          await api('/api/auth/logout', { method: 'POST', body: '{}' });
          state.user = null;
          state.overview = null;
          render();
          break;
        case 'pos-submit':
          await submitPosOrder(el.dataset.method, el.dataset.settle === '1', el.dataset.gw === '1');
          break;
        case 'cust-place':
          await placeCustomerOrder(el.dataset.arg);
          break;
        case 'show-qr': {
          const d = await api(`/api/public/qr/${encodeURIComponent(el.dataset.arg)}`);
          state.modal = { type: 'qr', ...d };
          render();
          break;
        }
        case 'order-status':
          await api(`/api/staff/orders/${encodeURIComponent(el.dataset.id)}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: el.dataset.arg }),
          });
          await loadOverview();
          showToast(`Order updated to ${el.dataset.arg}`);
          break;
        case 'print-kot': printThermalBill(findOrderById(el.dataset.id), 'kot'); break;
        case 'print-bill': printThermalBill(findOrderById(el.dataset.id), 'bill'); break;
        case 'share-wa': shareFreeWhatsApp(findOrderById(el.dataset.id)); break;
        case 'open-settle': state.modal = { type: 'settle', orderId: el.dataset.id }; render(); break;
        case 'pay-online': await openRazorpayFlow(findOrderById(el.dataset.id)); break;
        case 'pay-online-close': {
          const ord = findOrderById(el.dataset.id);
          state.modal = null;
          await openRazorpayFlow(ord);
          break;
        }
        case 'complete-sim-pay': await completeSimulatedPay(); break;
        case 'void-order': {
          const reason = prompt('Enter reason for voiding/refunding this invoice:');
          if (!reason) return;
          await api(`/api/staff/orders/${encodeURIComponent(el.dataset.id)}/void`, {
            method: 'POST',
            body: JSON.stringify({ reason }),
          });
          await loadOverview();
          showToast('Invoice voided.');
          break;
        }
        case 'open-shift': {
          const f = prompt('Opening Cash Float (₹):', '2000');
          if (f === null) return;
          await api('/api/staff/shifts/open', { method: 'POST', body: JSON.stringify({ openingFloat: Number(f) }) });
          await loadOverview();
          showToast('Cashier shift opened.');
          break;
        }
        case 'close-shift': {
          const expected = state.overview.activeShift?.expected_cash || 0;
          const actual = prompt(`Expected Cash in Drawer is ₹${expected}. Enter counted actual cash (₹):`, String(expected));
          if (actual === null) return;
          await api('/api/staff/shifts/close', { method: 'POST', body: JSON.stringify({ actualCash: Number(actual) }) });
          await loadOverview();
          showToast('Shift closed & Z-Report saved.');
          break;
        }
        case 'toggle-dish':
          await api(`/api/staff/menu/items/${encodeURIComponent(el.dataset.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ isAvailable: el.dataset.arg === '1' }),
          });
          await loadOverview();
          break;
        case 'run-promo': {
          const name = prompt('Campaign Name:', 'Weekend Chef Special');
          if (!name) return;
          const res = await api('/api/staff/marketing/run', {
            method: 'POST',
            body: JSON.stringify({ campaignName: name, templateName: 'rms_monthly_promo', messagePreview: '15% off on weekend dining!' }),
          });
          await loadOverview();
          showToast(`Campaign queued for ${res.recipientCount} opted-in customer(s).`);
          break;
        }
        case 'manual-backup': {
          const res = await api('/api/staff/backups/run', { method: 'POST', body: '{}' });
          await loadOverview();
          showToast(`Backup created: ${res.backup}`);
          break;
        }
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  appEl.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.bind) {
      state[el.dataset.bind] = el.value;
      if (el.dataset.rerender) render();
    } else if (el.dataset.bindNum) {
      state[el.dataset.bindNum] = Math.max(0, Number(el.value || 0));
      if (el.dataset.rerender) render();
    }
  });

  appEl.addEventListener('change', async (e) => {
    const el = e.target;
    try {
      if (el.dataset.bindCheck) {
        state[el.dataset.bindCheck] = el.checked;
        if (!el.dataset.noRerender) render();
        return;
      }
      if (el.dataset.bind) {
        state[el.dataset.bind] = el.value;
        if (el.dataset.rerender) render();
        return;
      }
      if (el.dataset.action === 'table-status') {
        await api(`/api/staff/tables/${encodeURIComponent(el.dataset.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: el.value }),
        });
        await loadOverview();
      } else if (el.dataset.action === 'booking-status') {
        await api(`/api/staff/bookings/${encodeURIComponent(el.dataset.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: el.value }),
        });
        await loadOverview();
        showToast('Reservation updated.');
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  appEl.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    try {
      switch (form.dataset.form) {
        case 'login': {
          const email = document.getElementById('login-email').value;
          const pin = document.getElementById('login-pin').value;
          const d = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, pin }) });
          state.user = d.user;
          state.tab = state.user.roleKey === 'kitchen' ? 'kds' : 'pos';
          await loadOverview();
          showToast(`Welcome, ${state.user.fullName}`);
          break;
        }
        case 'counter-pay': {
          const orderId = form.dataset.id;
          const provider = document.getElementById('pay-method').value;
          const amount = Number(document.getElementById('pay-amt').value);
          await api(`/api/staff/orders/${encodeURIComponent(orderId)}/pay`, {
            method: 'POST',
            body: JSON.stringify({
              provider,
              amount,
              idempotencyKey: `cnt-${orderId}-${provider}-${amount}-${Date.now()}`,
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Payment recorded.');
          break;
        }
        case 'cash-movement':
          await api('/api/staff/shifts/cash-movement', {
            method: 'POST',
            body: JSON.stringify({
              movementType: document.getElementById('cm-type').value,
              amount: Number(document.getElementById('cm-amt').value),
              reason: document.getElementById('cm-reason').value,
            }),
          });
          await loadOverview();
          showToast('Drawer movement recorded.');
          break;
        case 'add-dish':
          await api('/api/staff/menu/items', {
            method: 'POST',
            body: JSON.stringify({
              name: document.getElementById('d-name').value,
              description: document.getElementById('d-desc').value,
              categoryId: document.getElementById('d-cat').value,
              dietaryType: document.getElementById('d-type').value,
              price: Number(document.getElementById('d-price').value),
              taxRate: Number(document.getElementById('d-gst').value),
              prepMinutes: Number(document.getElementById('d-prep').value),
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Dish added to menu.');
          break;
        case 'add-table':
          await api('/api/staff/tables', {
            method: 'POST',
            body: JSON.stringify({
              tableCode: document.getElementById('t-code').value,
              tableName: document.getElementById('t-name').value,
              zone: document.getElementById('t-zone').value,
              capacity: Number(document.getElementById('t-cap').value),
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Table & QR code created.');
          break;
        case 'add-coupon':
          await api('/api/staff/coupons', {
            method: 'POST',
            body: JSON.stringify({
              code: document.getElementById('c-code').value,
              description: document.getElementById('c-desc').value,
              discountType: document.getElementById('c-type').value,
              discountValue: Number(document.getElementById('c-val').value),
              minOrderAmount: Number(document.getElementById('c-min').value),
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Coupon created.');
          break;
        case 'settings':
          await api('/api/staff/settings', {
            method: 'PATCH',
            body: JSON.stringify({
              name: document.getElementById('set-name').value,
              legal_name: document.getElementById('set-legal').value,
              gstin: document.getElementById('set-gstin').value,
              fssai_number: document.getElementById('set-fssai').value,
              phone: document.getElementById('set-phone').value,
              address: document.getElementById('set-addr').value,
              default_cgst_rate: Number(document.getElementById('set-cgst').value),
              default_sgst_rate: Number(document.getElementById('set-sgst').value),
              default_service_charge_rate: Number(document.getElementById('set-svc').value),
              payment_gateway: document.getElementById('set-gw').value,
              razorpay_key_id: document.getElementById('set-rzp-id').value,
              razorpay_key_secret: document.getElementById('set-rzp-sec').value,
              razorpay_webhook_secret: document.getElementById('set-rzp-wh').value,
              public_base_url: document.getElementById('set-pub-url').value,
              n8n_webhook_base_url: document.getElementById('set-n8n').value,
            }),
          });
          await loadOverview();
          showToast('Settings saved.');
          break;
        case 'handover-reset': {
          const hoRes = await api('/api/staff/handover-reset', {
            method: 'POST',
            body: JSON.stringify({
              restaurantName: document.getElementById('ho-name').value,
              ownerEmail: document.getElementById('ho-email').value,
              currentPin: document.getElementById('ho-cur-pin').value,
              newPin: document.getElementById('ho-new-pin').value,
              publicBaseUrl: document.getElementById('ho-url').value,
              clearDemoOrders: document.getElementById('ho-clear').checked,
            }),
          });
          await loadOverview();
          showToast(`Client handover complete! Backup saved: ${hoRes.backupCreated || 'done'}`);
          break;
        }
        case 'edit-dish':
          await api(`/api/staff/menu/items/${encodeURIComponent(form.dataset.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name: document.getElementById('ed-name').value,
              description: document.getElementById('ed-desc').value,
              categoryId: document.getElementById('ed-cat').value,
              dietaryType: document.getElementById('ed-type').value,
              price: Number(document.getElementById('ed-price').value),
              taxRate: Number(document.getElementById('ed-gst').value),
              prepMinutes: Number(document.getElementById('ed-prep').value),
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Dish updated.');
          break;
        case 'add-slot':
          await api('/api/staff/booking-slots', {
            method: 'POST',
            body: JSON.stringify({
              slotDate: document.getElementById('sl-date').value,
              slotLabel: document.getElementById('sl-label').value,
              maxSlots: Number(document.getElementById('sl-max').value),
              depositAmount: Number(document.getElementById('sl-dep').value || 0),
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Booking slot created.');
          break;
        case 'change-pin':
          await api('/api/auth/change-pin', {
            method: 'POST',
            body: JSON.stringify({
              currentPin: document.getElementById('cp-old').value,
              newPin: document.getElementById('cp-new').value,
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Your PIN has been updated securely.');
          break;
        case 'add-staff':
          await api('/api/staff/members', {
            method: 'POST',
            body: JSON.stringify({
              fullName: document.getElementById('st-name').value,
              email: document.getElementById('st-email').value,
              roleKey: document.getElementById('st-role').value,
              pin: document.getElementById('st-pin').value,
              phone: document.getElementById('st-phone').value,
            }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Staff account created.');
          break;
        case 'reset-pin':
          await api(`/api/staff/members/${encodeURIComponent(form.dataset.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ pin: document.getElementById('rp-pin').value }),
          });
          state.modal = null;
          await loadOverview();
          showToast('Staff PIN updated & old sessions signed out.');
          break;
        case 'cust-book': {
          if (state.isSubmitting) return;
          state.isSubmitting = true;
          render();
          try {
            const slotId = document.getElementById('cb-slot').value;
            const customerName = document.getElementById('cb-name').value;
            const customerPhone = document.getElementById('cb-phone').value;
            const guestCount = Number(document.getElementById('cb-guests').value || 2);
            const res = await api('/api/public/bookings', {
              method: 'POST',
              body: JSON.stringify({
                slotId,
                idempotencyKey: `bk-${slotId}-${customerPhone}-${Date.now()}`,
                customerName,
                customerPhone,
                guestCount,
              }),
            });
            state.activeBooking = res.booking;
            localStorage.setItem('rms_last_customer_booking', res.booking.booking_code);
            await loadPublicMenu();
            showToast(`Table slot reserved! Code: ${res.booking.booking_code}`);
          } finally {
            state.isSubmitting = false;
            render();
          }
          break;
        }
      }
    } catch (err) {
      showToast(err.message);
    }
  });
}

async function submitPosOrder(paymentMethod, settleNow, triggerGateway = false) {
  if (!state.cart.length) return showToast('Add at least one dish to the bill.');
  if (state.isSubmitting) return;
  state.isSubmitting = true;
  render();
  try {
    const res = await api('/api/staff/orders', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: getCartIdemKey('pos'),
        orderType: state.posOrderType,
        tableId: state.posOrderType === 'dine_in' ? state.posTableId : null,
        customerName: state.posCustomerName || 'Walk-in Guest',
        customerPhone: state.posCustomerPhone || null,
        customerGstin: state.posCustomerGstin || null,
        couponCode: state.posCouponCode || null,
        manualDiscountType: state.posDiscountType || null,
        manualDiscountValue: state.posDiscountValue || 0,
        serviceChargeRate: state.posServiceRate || 0,
        packagingCharge: state.posPackaging || 0,
        splitCount: state.posSplitCount || 1,
        paymentMethod,
        items: state.cart,
        autoConfirm: true,
      }),
    });

    let order = res.order;
    if (settleNow && order.paid_amount < order.total_amount) {
      const paid = await api(`/api/staff/orders/${encodeURIComponent(order.id)}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          provider: paymentMethod,
          amount: order.total_amount - order.paid_amount,
          idempotencyKey: `settle-${order.id}-${paymentMethod}`,
        }),
      });
      order = paid.order;
    }

    state.cart = [];
    resetCartIdemKey();
    state.posCouponCode = '';
    state.posDiscountValue = 0;
    await loadOverview();

    if (triggerGateway) {
      await openRazorpayFlow(order);
    } else {
      showToast(`Invoice ${order.invoice_number} created (${order.payment_status.toUpperCase()}).`);
    }
  } finally {
    state.isSubmitting = false;
    render();
  }
}

async function placeCustomerOrder(paymentMethod) {
  if (!state.customerName.trim() || !state.customerPhone.trim()) {
    return showToast('Please enter your Name and WhatsApp number.');
  }
  if (state.isSubmitting) return;
  state.isSubmitting = true;
  render();
  try {
    const res = await api('/api/public/orders', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey: getCartIdemKey('qr'),
        tableCode: state.tableCode,
        orderType: 'dine_in',
        customerName: state.customerName,
        customerPhone: state.customerPhone,
        notes: state.customerNotes,
        marketingOptIn: state.customerMarketingOptIn,
        paymentMethod,
        items: state.cart,
      }),
    });
    state.cart = [];
    resetCartIdemKey();
    state.activeCustomerOrder = res.order;
    localStorage.setItem('rms_last_customer_order', res.order.order_code);
    render();
    if (paymentMethod === 'razorpay' || paymentMethod === 'stripe') {
      await openRazorpayFlow(res.order, paymentMethod);
    } else {
      showToast(`Order ${res.order.order_code} sent to kitchen!`);
    }
  } finally {
    state.isSubmitting = false;
    render();
  }
}

async function completeSimulatedPay() {
  const { rzp, order } = state.modal;
  const isStripe = rzp.gateway === 'stripe';
  const paymentId = rzp.simulatorHint?.samplePaymentId || (isStripe ? rzp.id : `pay_sim_${Date.now()}`);
  const sigRes = await api('/api/payments/razorpay/simulate-sign', {
    method: 'POST',
    body: JSON.stringify(
      isStripe
        ? { gateway: 'stripe', paymentIntentId: rzp.id }
        : { gateway: 'razorpay', razorpayOrderId: rzp.id, razorpayPaymentId: paymentId }
    ),
  });
  const verified = await api('/api/payments/verify', {
    method: 'POST',
    body: JSON.stringify(
      isStripe
        ? { gateway: 'stripe', orderId: order.id, paymentIntentId: rzp.id, stripeSignature: sigRes.stripeSignature }
        : { gateway: 'razorpay', orderId: order.id, razorpayOrderId: rzp.id, razorpayPaymentId: paymentId, razorpaySignature: sigRes.razorpaySignature }
    ),
  });
  state.modal = null;
  if (state.view === 'customer') {
    state.activeCustomerOrder = verified.order;
    render();
  } else {
    await loadOverview();
  }
  showToast(`Payment verified for ${verified.order.order_code}!`);
}

bootstrap().catch(err => {
  appEl.innerHTML = `<div class="card" style="margin:30px;">Error loading app: ${esc(err.message)}</div>`;
});
