import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBackup } from './backup.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function restoreBackup({
  backupFile,
  dbPath = path.join(ROOT_DIR, 'data', 'rms.sqlite'),
} = {}) {
  if (!backupFile || !fs.existsSync(backupFile)) {
    throw new Error('Backup file not found.');
  }

  // Verify SHA-256 checksum if sidecar exists
  const shaPath = `${backupFile}.sha256`;
  if (fs.existsSync(shaPath)) {
    const expected = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    const actual = crypto.createHash('sha256').update(fs.readFileSync(backupFile)).digest('hex');
    if (expected !== actual) {
      throw new Error('Backup checksum verification failed. Aborting restore.');
    }
  }

  // Safety: always create a pre-restore snapshot before replacing active DB
  if (fs.existsSync(dbPath)) {
    runBackup({ dbPath, label: 'pre-restore' });
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.copyFileSync(backupFile, dbPath);
  for (const suffix of ['-wal', '-shm']) {
    const side = `${dbPath}${suffix}`;
    if (fs.existsSync(side)) fs.unlinkSync(side);
  }
  return { restoredFrom: backupFile, dbPath, restoredAt: new Date().toISOString() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/restore.mjs <path-to-backup.sqlite>');
    process.exit(1);
  }
  console.log(JSON.stringify(restoreBackup({ backupFile: path.resolve(target) }), null, 2));
}
