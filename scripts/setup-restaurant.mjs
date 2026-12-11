import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, hashPin } from '../src/db.mjs';
import { runBackup } from './backup.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '--prod') args.prod = true;
    else if (cur === '--force-env') args.forceEnv = true;
    else if (cur === '--clean-demo') args.cleanDemo = true;
    else if (cur.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[cur.slice(2)] = argv[++i];
    }
  }
  return args;
}

const opts = parseArgs(process.argv.slice(2));

if (!fs.existsSync(ENV_PATH) || opts.forceEnv) {
  const base = fs.existsSync(EXAMPLE_PATH)
    ? fs.readFileSync(EXAMPLE_PATH, 'utf8')
    : 'PORT=3456\nNODE_ENV=production\n';
  const sessionSecret = crypto.randomBytes(32).toString('hex');
  const encKey = crypto.randomBytes(32).toString('hex');
  const autoSecret = crypto.randomBytes(24).toString('hex');
  const gw = opts.gateway === 'stripe' ? 'stripe' : 'razorpay';

  let out = base
    .replace(/^RMS_SESSION_SECRET=.*$/m, `RMS_SESSION_SECRET=${sessionSecret}`)
    .replace(/^RMS_DATA_ENCRYPTION_KEY=.*$/m, `RMS_DATA_ENCRYPTION_KEY=${encKey}`)
    .replace(/^AUTOMATION_SHARED_SECRET=.*$/m, `AUTOMATION_SHARED_SECRET=${autoSecret}`)
    .replace(/^PAYMENT_GATEWAY=.*$/m, `PAYMENT_GATEWAY=${gw}`)
    .replace(/^PUBLIC_BASE_URL=.*$/m, `PUBLIC_BASE_URL=${opts.url ? String(opts.url).trim() : ''}`);

  if (opts.prod) {
    out = out
      .replace(/^NODE_ENV=.*$/m, 'NODE_ENV=production')
      .replace(/^FORCE_HTTPS_COOKIE=.*$/m, 'FORCE_HTTPS_COOKIE=true');
  }

  fs.writeFileSync(ENV_PATH, out, { encoding: 'utf8', mode: 0o600 });
  console.log('Generated .env with fresh 256-bit secrets.');
} else {
  console.log('.env already exists; preserved existing secrets.');
}

const dbPath = path.join(ROOT_DIR, 'data', 'rms.sqlite');
const db = initDatabase(dbPath);
const restRow = db.prepare('SELECT id FROM restaurants LIMIT 1').get();
if (opts.cleanDemo && fs.existsSync(dbPath)) {
  runBackup({ dbPath, label: 'pre-clean-demo' });
}
try {
  if (opts.name) {
    db.prepare(`UPDATE restaurants SET name = ?, updated_at = datetime('now') WHERE id = ?`).run(String(opts.name).trim().slice(0, 160), restRow.id);
    console.log('Updated restaurant name.');
  }
  if (opts.url !== undefined) {
    db.prepare(`UPDATE restaurants SET public_base_url = ?, updated_at = datetime('now') WHERE id = ?`).run(String(opts.url).trim().replace(/\/+$/, ''), restRow.id);
    console.log('Updated public QR URL.');
  }
  if (opts.gateway && ['razorpay', 'stripe'].includes(opts.gateway)) {
    db.prepare(`UPDATE restaurants SET payment_gateway = ?, updated_at = datetime('now') WHERE id = ?`).run(opts.gateway, restRow.id);
    console.log(`Set payment gateway to ${opts.gateway}.`);
  }
  if (opts.email) {
    const cleanEmail = String(opts.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Invalid --email format.');
    db.prepare(`UPDATE staff SET email = ?, updated_at = datetime('now') WHERE lower(email) = 'admin@rms.local'`).run(cleanEmail);
    console.log('Updated primary Owner login email.');
  }
  if (opts.pin) {
    const rawPin = String(opts.pin).trim();
    if (rawPin.length < 4 || Buffer.byteLength(rawPin, 'utf8') > 72) {
      throw new Error('Admin PIN must be between 4 and 72 bytes.');
    }
    db.prepare(`
      UPDATE staff SET pin_hash = ?, updated_at = datetime('now')
      WHERE id = (SELECT s.id FROM staff s JOIN user_roles r ON r.id = s.role_id WHERE r.role_key = 'admin' ORDER BY s.created_at ASC LIMIT 1)
    `).run(hashPin(rawPin));
    console.log('Updated Owner PIN cleanly.');
  }
  if (opts.cleanDemo) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`DELETE FROM cash_movements WHERE shift_id IN (SELECT id FROM billing_shifts WHERE restaurant_id = ?)`).run(restRow.id);
      db.prepare(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?) OR booking_id IN (SELECT id FROM table_bookings WHERE restaurant_id = ?)`).run(restRow.id, restRow.id);
      db.prepare(`DELETE FROM kot_tickets WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?)`).run(restRow.id);
      db.prepare(`DELETE FROM invoices WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = ?)`).run(restRow.id);
      db.prepare(`DELETE FROM orders WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`DELETE FROM table_bookings WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`UPDATE booking_slots SET booked_count = 0 WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`DELETE FROM billing_shifts WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`DELETE FROM customers WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`UPDATE tables SET status = 'available' WHERE restaurant_id = ?`).run(restRow.id);
      db.prepare(`UPDATE counters SET seq_value = 0 WHERE counter_key IN ('order', 'invoice', 'kot')`).run();
      db.exec('COMMIT;');
      console.log('Cleared demo transactions cleanly (menu & tables preserved).');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
} finally {
  db.close();
}

const snap = runBackup({ dbPath, label: 'handover-ready' });
console.log(`Verified initial backup snapshot created: ${snap.fileName}`);
console.log('Setup complete. Run "npm start" to launch EmberPOS.');
