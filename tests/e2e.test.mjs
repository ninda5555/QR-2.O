import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRmsServer } from '../server.mjs';
import { runBackup } from '../scripts/backup.mjs';
import { restoreBackup } from '../scripts/restore.mjs';

const TEST_ADMIN_PIN = process.env.SEED_ADMIN_PIN || crypto.randomBytes(6).toString('hex');
const TEST_KITCHEN_PIN = process.env.SEED_KITCHEN_PIN || crypto.randomBytes(6).toString('hex');
process.env.SEED_ADMIN_PIN = TEST_ADMIN_PIN;
process.env.SEED_CASHIER_PIN = process.env.SEED_CASHIER_PIN || crypto.randomBytes(6).toString('hex');
process.env.SEED_KITCHEN_PIN = TEST_KITCHEN_PIN;
process.env.SEED_WAITER_PIN = process.env.SEED_WAITER_PIN || crypto.randomBytes(6).toString('hex');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-sec-test-'));
const testDbPath = path.join(tmpDir, 'test.sqlite');
const testBackupDir = path.join(tmpDir, 'backups');

const { server, db } = createRmsServer({
  dbPath: testDbPath,
  backupDir: testBackupDir,
  port: 0,
  enableAutoBackup: false,
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

async function req(p, opts = {}) {
  const res = await fetch(`${BASE}${p}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmberPOS',
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

try {
  // 0. Unauthenticated /api/auth/me must NEVER leak staff roster or internal IDs
  const anonMe = await req('/api/auth/me');
  assert.equal(anonMe.status, 200);
  assert.equal(anonMe.json.user, null);
  assert.equal(anonMe.json.staffRoster, undefined);

  // 1. Public Menu, Slots, and QR SVG
  const pubMenu = await req('/api/public/menu?table=T1');
  assert.equal(pubMenu.status, 200);
  assert.equal(pubMenu.json.table.table_code, 'T1');
  assert.ok(pubMenu.json.slots.length >= 1);

  const qr = await req('/api/public/qr/T1');
  assert.equal(qr.status, 200);
  assert.ok(qr.json.svg.includes('<svg'));
  assert.ok(qr.json.url.includes('view=customer&table=T1'));
  if (pubMenu.status === 200) {
    const health = await req('/api/health');
    if (health.json.lanUrl && !health.json.lanUrl.includes('127.0.0.1') && !health.json.lanUrl.includes('localhost')) {
      assert.equal(qr.json.url.includes('localhost'), false);
    }
  }

  // 2. TEST CASE 1 & 3: Order Creation + Idempotency Requirement + Server-Side Totals + Razorpay Official Verify
  const missingOrderIdem = await req('/api/public/orders', {
    method: 'POST',
    body: JSON.stringify({
      tableCode: 'T1',
      customerName: 'No Idem',
      customerPhone: '+919800001122',
      items: [{ menuItemId: 'item-1', quantity: 1 }],
    }),
  });
  assert.equal(missingOrderIdem.status, 400);
  assert.ok(missingOrderIdem.json.error.includes('Idempotency key'));

  const itemA = pubMenu.json.items.find(i => i.id === 'item-1'); // 280
  const itemB = pubMenu.json.items.find(i => i.id === 'item-12'); // 85
  const idemKey = 'test-idem-qr-001';
  const orderRes = await req('/api/public/orders', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: idemKey,
      tableCode: 'T1',
      customerName: 'Guest Alpha',
      customerPhone: '+919800001122',
      marketingOptIn: true,
      items: [
        { menuItemId: itemA.id, quantity: 2, unitPrice: 1 }, // tampered unitPrice ignored
        { menuItemId: itemB.id, quantity: 1 },
      ],
    }),
  });
  assert.equal(orderRes.status, 201);
  assert.equal(orderRes.json.duplicatePrevented, false);
  const custOrder = orderRes.json.order;
  const guestAToken = orderRes.json.guestAccessToken;
  assert.ok(guestAToken && guestAToken.length >= 20);
  assert.equal(custOrder.subtotal, 645);
  assert.equal(custOrder.total_amount, 677);

  // Verify PII is encrypted at rest in DB (never plaintext phone)
  const rawCust = db.prepare('SELECT phone, phone_enc FROM customers WHERE id = ?').get(custOrder.customer_id);
  assert.ok(rawCust.phone.startsWith('*'));
  assert.ok(rawCust.phone_enc.startsWith('enc:v1:'));

  // Refresh / Double Click with same idempotencyKey -> returns existing order without duplicating
  const dupRes = await req('/api/public/orders', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: idemKey,
      tableCode: 'T1',
      customerName: 'Guest Alpha',
      customerPhone: '+919800001122',
      items: [{ menuItemId: itemA.id, quantity: 2 }],
    }),
  });
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.json.duplicatePrevented, true);
  assert.equal(dupRes.json.order.id, custOrder.id);

  // 3. TEST CASE 4 (PRIVACY): Another user without Guest Alpha's token gets 403 Access Denied!
  const unauthGet = await req(`/api/public/orders/${custOrder.order_code}`);
  assert.equal(unauthGet.status, 403);
  const wrongTokGet = await req(`/api/public/orders/${custOrder.order_code}`, {
    headers: { 'x-order-token': 'wrong-token-from-user-b' },
  });
  assert.equal(wrongTokGet.status, 403);

  // Guest Alpha with valid token CAN read GET confirmation repeatedly (refresh safe)
  const validGet = await req(`/api/public/orders/${custOrder.order_code}`, {
    headers: { 'x-order-token': guestAToken },
  });
  assert.equal(validGet.status, 200);
  assert.equal(validGet.json.order.id, custOrder.id);

  // 4. Razorpay Payment Verification (idempotency required, tampered signature rejected, valid signature verified = 1 paid order)
  const missingPayIdem = await req('/api/payments/create-order', {
    method: 'POST',
    headers: { 'x-order-token': guestAToken },
    body: JSON.stringify({ orderId: custOrder.id, gateway: 'razorpay' }),
  });
  assert.equal(missingPayIdem.status, 400);
  assert.ok(missingPayIdem.json.error.includes('Idempotency key'));

  const rzpCreate = await req('/api/payments/create-order', {
    method: 'POST',
    headers: { 'x-order-token': guestAToken },
    body: JSON.stringify({ orderId: custOrder.id, gateway: 'razorpay', idempotencyKey: 'pay-rzp-001' }),
  });
  assert.equal(rzpCreate.status, 200);

  const badVerify = await req('/api/payments/verify', {
    method: 'POST',
    headers: { 'x-order-token': guestAToken },
    body: JSON.stringify({
      gateway: 'razorpay',
      orderId: custOrder.id,
      razorpayOrderId: rzpCreate.json.id,
      razorpayPaymentId: 'pay_tampered',
      razorpaySignature: 'bad_sig',
    }),
  });
  assert.equal(badVerify.status, 400);

  const payId = rzpCreate.json.simulatorHint.samplePaymentId;
  const sig = await req('/api/payments/razorpay/simulate-sign', {
    method: 'POST',
    body: JSON.stringify({ gateway: 'razorpay', razorpayOrderId: rzpCreate.json.id, razorpayPaymentId: payId }),
  });
  const goodVerify = await req('/api/payments/verify', {
    method: 'POST',
    headers: { 'x-order-token': guestAToken },
    body: JSON.stringify({
      gateway: 'razorpay',
      orderId: custOrder.id,
      razorpayOrderId: rzpCreate.json.id,
      razorpayPaymentId: payId,
      razorpaySignature: sig.json.razorpaySignature,
    }),
  });
  assert.equal(goodVerify.status, 200);
  assert.equal(goodVerify.json.order.payment_status, 'paid');

  // 5. Stripe Gateway Flow (selectable via gateway param / .env)
  const stripeOrder = await req('/api/public/orders', {
    method: 'POST',
    body: JSON.stringify({
      idempotencyKey: 'test-idem-stripe-001',
      tableCode: 'T2',
      customerName: 'Stripe Diner',
      customerPhone: '+919800003344',
      items: [{ menuItemId: itemA.id, quantity: 1 }],
    }),
  });
  assert.equal(stripeOrder.status, 201);
  const sTok = stripeOrder.json.guestAccessToken;
  const sCreate = await req('/api/payments/create-order', {
    method: 'POST',
    headers: { 'x-order-token': sTok },
    body: JSON.stringify({ orderId: stripeOrder.json.order.id, gateway: 'stripe', idempotencyKey: 'pay-str-001' }),
  });
  assert.equal(sCreate.status, 200);
  assert.equal(sCreate.json.gateway, 'stripe');
  const sSig = await req('/api/payments/razorpay/simulate-sign', {
    method: 'POST',
    body: JSON.stringify({ gateway: 'stripe', paymentIntentId: sCreate.json.id }),
  });
  const sVerify = await req('/api/payments/verify', {
    method: 'POST',
    headers: { 'x-order-token': sTok },
    body: JSON.stringify({
      gateway: 'stripe',
      orderId: stripeOrder.json.order.id,
      paymentIntentId: sCreate.json.id,
      stripeSignature: sSig.json.stripeSignature,
    }),
  });
  assert.equal(sVerify.status, 200);
  assert.equal(sVerify.json.order.payment_status, 'paid');

  // 6. TEST CASE 2 (ANTI-OVERBOOKING): 2 slots available, 8 concurrent people try to book -> ONLY 2 succeed, 6 get 409 Slot full
  const primeSlot = pubMenu.json.slots.find(s => s.max_slots === 2);
  assert.ok(primeSlot);
  const bookingAttempts = await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
      req('/api/public/bookings', {
        method: 'POST',
        body: JSON.stringify({
          slotId: primeSlot.id,
          idempotencyKey: `bk-race-${idx}`,
          customerName: `Booker ${idx}`,
          customerPhone: `+91981111000${idx}`,
          guestCount: 2,
        }),
      })
    )
  );
  const succeededBookings = bookingAttempts.filter(r => r.status === 201);
  const rejectedBookings = bookingAttempts.filter(r => r.status === 409);
  assert.equal(succeededBookings.length, 2);
  assert.equal(rejectedBookings.length, 6);
  assert.ok(rejectedBookings.every(r => r.json.error.includes('Slot full')));

  // Privacy check on booking link: User A cannot view User B booking
  const b0 = succeededBookings[0].json;
  const b0Deny = await req(`/api/public/bookings/${b0.booking.booking_code}`);
  assert.equal(b0Deny.status, 403);
  const b0Allow = await req(`/api/public/bookings/${b0.booking.booking_code}`, {
    headers: { 'x-order-token': b0.guestAccessToken },
  });
  assert.equal(b0Allow.status, 200);

  // 7. Staff bcrypt Login + 72-byte DoS Block + 15m TTL + Refresh Token Rotation + RBAC + SSRF Block + CSRF Block + Batch Overview
  const staffRows = db.prepare('SELECT pin_hash FROM staff').all();
  assert.ok(staffRows.every(s => s.pin_hash.startsWith('$2'))); // bcrypt hashed!

  // Long-password DoS check (>72 bytes rejected immediately without hashing)
  const longPinStart = Date.now();
  const longPinRes = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@rms.local', pin: 'a'.repeat(10000) }),
  });
  assert.equal(longPinRes.status, 400);
  assert.ok(longPinRes.json.error.includes('72 bytes'));
  assert.ok(Date.now() - longPinStart < 500);

  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@rms.local', pin: TEST_ADMIN_PIN }),
  });
  assert.equal(adminLogin.status, 200);
  assert.ok(adminLogin.json.refreshToken);
  const tokenPayload = JSON.parse(Buffer.from(adminLogin.json.token.split('.')[0], 'base64url').toString('utf8'));
  const ttlMs = tokenPayload.exp - Date.now();
  assert.ok(ttlMs > 0 && ttlMs <= 15 * 60 * 1000); // <= 15 minute access token lifetime
  const adminHdr = { Authorization: `Bearer ${adminLogin.json.token}` };

  const kitchenLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'chef@rms.local', pin: TEST_KITCHEN_PIN }),
  });
  assert.equal(kitchenLogin.status, 200);
  assert.ok(kitchenLogin.json.refreshToken);
  const kitchenHdr = { Authorization: `Bearer ${kitchenLogin.json.token}` };

  // Refresh token rotation + reuse-detection revocation
  const rotated1 = await req('/api/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: kitchenLogin.json.refreshToken }),
  });
  assert.equal(rotated1.status, 200);
  assert.ok(rotated1.json.token && rotated1.json.refreshToken);
  assert.notEqual(rotated1.json.refreshToken, kitchenLogin.json.refreshToken);

  // Replaying the old (already rotated) refresh token must fail AND revoke the replacement token
  const replayOld = await req('/api/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: kitchenLogin.json.refreshToken }),
  });
  assert.equal(replayOld.status, 401);

  const revokedReplacement = await req('/api/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: rotated1.json.refreshToken }),
  });
  assert.equal(revokedReplacement.status, 401);

  // Batch Staff Overview (no N+1, includes items/payments/kots, no pin_hash exposed)
  const overviewRes = await req('/api/staff/overview', { headers: adminHdr });
  assert.equal(overviewRes.status, 200);
  const overviewOrder = overviewRes.json.orders.find(o => o.id === custOrder.id);
  assert.ok(overviewOrder);
  assert.equal(overviewOrder.items.length, 2);
  assert.ok(overviewOrder.payments.length >= 1);
  assert.ok(overviewOrder.kots.length >= 1);
  assert.ok(overviewRes.json.staffMembers.length >= 4);
  assert.ok(overviewRes.json.staffMembers.every(m => m.pin_hash === undefined));
  assert.equal(overviewRes.json.defaultAdminPinWarning, true);

  // Staff Member Creation, RBAC & PIN Change -> Disables Default Admin PIN Warning
  const newStaffForbidden = await req('/api/staff/members', {
    method: 'POST',
    headers: kitchenHdr,
    body: JSON.stringify({ fullName: 'Rogue', email: 'rogue@rms.local', roleKey: 'admin', pin: '9999' }),
  });
  assert.equal(newStaffForbidden.status, 403);

  const createdStaff = await req('/api/staff/members', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({ fullName: 'Maya Cashier', email: 'maya@rms.local', roleKey: 'cashier', pin: '7890' }),
  });
  assert.equal(createdStaff.status, 201);
  assert.equal(createdStaff.json.member.pin_hash, undefined);

  const changeAdminPin = await req('/api/auth/change-pin', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({ currentPin: TEST_ADMIN_PIN, newPin: 'AdminStrong#2026' }),
  });
  assert.equal(changeAdminPin.status, 200);
  assert.equal(changeAdminPin.json.defaultAdminPinWarning, false);

  // Dish Edit + Booking Slots + Booking Cancel Frees Slot + Counter Overpayment Lock
  const editDishForbidden = await req(`/api/staff/menu/items/${itemA.id}`, {
    method: 'PATCH',
    headers: kitchenHdr,
    body: JSON.stringify({ price: 999 }),
  });
  assert.equal(editDishForbidden.status, 403);

  const posOrd = await req('/api/staff/orders', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({
      idempotencyKey: 'pos-lock-test-001',
      orderType: 'takeaway',
      items: [{ menuItemId: itemA.id, quantity: 1 }],
    }),
  });
  assert.equal(posOrd.status, 201);
  const round1Total = posOrd.json.order.total_amount;

  // Running Table Tab: Append Round 2 dish & fire new KOT without splitting invoice
  const appendRoundRes = await req(`/api/staff/orders/${posOrd.json.order.id}/items`, {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({
      items: [{ menuItemId: itemB.id, quantity: 1, specialInstructions: 'Less spicy' }],
    }),
  });
  assert.equal(appendRoundRes.status, 200);
  assert.equal(appendRoundRes.json.order.items.length, 2);
  assert.equal(appendRoundRes.json.order.kots.length, 2);
  assert.ok(appendRoundRes.json.kotNumber);
  assert.ok(appendRoundRes.json.order.total_amount > round1Total);

  const postAppendOverview = await req('/api/staff/overview', { headers: adminHdr });
  assert.equal(postAppendOverview.status, 200);
  assert.ok(Array.isArray(postAppendOverview.json.topDishes));
  assert.ok(postAppendOverview.json.voidAudit && typeof postAppendOverview.json.voidAudit.count === 'number');

  const payFull = await req(`/api/staff/orders/${posOrd.json.order.id}/pay`, {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({ provider: 'cash', amount: appendRoundRes.json.order.total_amount, idempotencyKey: 'pay-full-1' }),
  });
  assert.equal(payFull.status, 200);
  const overPay = await req(`/api/staff/orders/${posOrd.json.order.id}/pay`, {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({ provider: 'cash', amount: 10, idempotencyKey: 'pay-over-2' }),
  });
  assert.equal(overPay.status, 400);

  const newSlot = await req('/api/staff/booking-slots', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({ slotDate: '2026-12-10', slotLabel: '20:00 - 21:30 Lounge', maxSlots: 3, depositAmount: 0 }),
  });
  assert.equal(newSlot.status, 201);

  const cancelBooking = await req(`/api/staff/bookings/${b0.booking.id}`, {
    method: 'PATCH',
    headers: adminHdr,
    body: JSON.stringify({ status: 'Cancelled' }),
  });
  assert.equal(cancelBooking.status, 200);
  const freedSlot = db.prepare('SELECT booked_count FROM booking_slots WHERE id = ?').get(primeSlot.id);
  assert.equal(freedSlot.booked_count, 1);

  // RBAC: Kitchen cannot change settings
  const forbidden = await req('/api/staff/settings', {
    method: 'PATCH',
    headers: kitchenHdr,
    body: JSON.stringify({ name: 'Hacked' }),
  });
  assert.equal(forbidden.status, 403);

  // SSRF: Admin cannot save private AWS metadata IP as webhook URL
  const ssrfAttempt = await req('/api/staff/settings', {
    method: 'PATCH',
    headers: adminHdr,
    body: JSON.stringify({ n8n_webhook_base_url: 'https://169.254.169.254/latest/meta-data/' }),
  });
  assert.equal(ssrfAttempt.status, 400);

  // CSRF: Cross-origin POST rejected
  const csrfRes = await fetch(`${BASE}/api/staff/backups/run`, {
    method: 'POST',
    headers: { ...adminHdr, Origin: 'https://evil-attacker.example' },
    body: '{}',
  });
  assert.equal(csrfRes.status, 403);

  // 8. TEST CASE 5 (BACKUP & RESTORE): Snapshot preserves all orders & bookings with SHA-256 verification
  const backupMeta = runBackup({ dbPath: testDbPath, backupDir: testBackupDir, label: 'deploy-v2.4.0' });
  assert.ok(fs.existsSync(backupMeta.destPath));
  assert.ok(fs.existsSync(`${backupMeta.destPath}.sha256`));

  // Manual backup endpoint & Admin-only backup download check
  const apiBackup = await req('/api/staff/backups/run', { method: 'POST', headers: adminHdr, body: '{}' });
  assert.equal(apiBackup.status, 201);

  const dlForbidden = await fetch(`${BASE}/api/staff/backups/${encodeURIComponent(apiBackup.json.backup)}`, { headers: kitchenHdr });
  assert.equal(dlForbidden.status, 403);
  const dlAdmin = await fetch(`${BASE}/api/staff/backups/${encodeURIComponent(apiBackup.json.backup)}`, { headers: adminHdr });
  assert.equal(dlAdmin.status, 200);
  assert.ok((await dlAdmin.arrayBuffer()).byteLength > 1024);

  // Restore check on a copy verifies data integrity
  const restoreTarget = path.join(tmpDir, 'restored.sqlite');
  const restored = restoreBackup({ backupFile: backupMeta.destPath, dbPath: restoreTarget });
  assert.equal(restored.restoredFrom, backupMeta.destPath);
  assert.ok(fs.existsSync(restoreTarget));

  // 9. Strict CSP (zero unsafe-inline in script-src & style-src) & Zero inline DOM handlers / hardcoded PINs in client bundle
  const htmlRes = await fetch(`${BASE}/`);
  assert.equal(htmlRes.status, 200);
  const cspHeader = htmlRes.headers.get('content-security-policy') || '';
  const scriptSrcMatch = cspHeader.match(/script-src[^;]*/i);
  const styleSrcMatch = cspHeader.match(/style-src[^;]*/i);
  assert.ok(scriptSrcMatch && !scriptSrcMatch[0].includes('unsafe-inline'));
  assert.ok(styleSrcMatch && !styleSrcMatch[0].includes('unsafe-inline'));

  const clientFiles = fs.readdirSync(new URL('../client', import.meta.url), { recursive: true })
    .filter(f => /\.(ts|tsx)$/.test(String(f)));
  const clientBundleText = clientFiles
    .map(f => fs.readFileSync(new URL(`../client/${String(f).replace(/\\/g, '/')}`, import.meta.url), 'utf8'))
    .join('\n');
  assert.equal(clientBundleText.includes('rms_guest_token'), false);
  assert.equal(clientBundleText.includes('<style>'), false);
  assert.equal(/pin:\s*['"][0-9]{4,}['"]/.test(clientBundleText), false);
  assert.equal(clientBundleText.includes('Commercial Resale License'), false);
  assert.equal(clientBundleText.includes('HANDOVER.md'), false);

  // 9b. Custom Public QR URL override & Client Handover Reset (Admin PIN protected + automatic backup)
  const setPubUrl = await req('/api/staff/settings', {
    method: 'PATCH',
    headers: adminHdr,
    body: JSON.stringify({ public_base_url: 'https://menu.example-hotel.in' }),
  });
  assert.equal(setPubUrl.status, 200);
  const customQr = await req('/api/public/qr/T1');
  assert.equal(customQr.status, 200);
  assert.equal(customQr.json.url, 'https://menu.example-hotel.in/?view=customer&table=T1');
  assert.equal(customQr.json.usesPublicBaseUrl, true);

  const badHandover = await req('/api/staff/handover-reset', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({
      currentPin: 'wrong-pin',
      restaurantName: 'Royal Heritage Kitchen',
      ownerEmail: 'owner@royalheritage.in',
      newPin: 'Royal#2026',
      clearDemoOrders: true,
    }),
  });
  assert.equal(badHandover.status, 401);

  const goodHandover = await req('/api/staff/handover-reset', {
    method: 'POST',
    headers: adminHdr,
    body: JSON.stringify({
      currentPin: 'AdminStrong#2026',
      restaurantName: 'Royal Heritage Kitchen',
      ownerEmail: 'owner@royalheritage.in',
      newPin: 'Royal#2026',
      publicBaseUrl: 'https://menu.royalheritage.in',
      clearDemoOrders: true,
    }),
  });
  assert.equal(goodHandover.status, 200);
  assert.equal(goodHandover.json.restaurant.name, 'Royal Heritage Kitchen');
  assert.ok(goodHandover.json.backupCreated);
  const remainingOrders = db.prepare('SELECT COUNT(*) AS cnt FROM orders').get().cnt;
  assert.equal(remainingOrders, 0);

  // 10. Rate limiting on Login (429) & Public Read Menu (429)
  let gotLogin429 = false;
  for (let i = 0; i < 16; i++) {
    const r = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@rms.local', pin: '0000' }),
    });
    if (r.status === 429) {
      gotLogin429 = true;
      break;
    }
  }
  assert.equal(gotLogin429, true);

  let gotMenu429 = false;
  for (let i = 0; i < 95; i++) {
    const r = await req('/api/public/menu?table=T1');
    if (r.status === 429) {
      gotMenu429 = true;
      break;
    }
  }
  assert.equal(gotMenu429, true);

  console.log('ALL SECURITY, ANTI-OVERBOOKING, PRIVACY, STRIPE/RAZORPAY, REFRESH ROTATION, CSP, ENCRYPTION & BACKUP TESTS PASSED!');
} finally {
  server.close();
  try { db.close(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
