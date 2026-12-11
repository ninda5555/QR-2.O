import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function runBackup({
  dbPath = path.join(ROOT_DIR, 'data', 'rms.sqlite'),
  backupDir = path.join(ROOT_DIR, 'backups'),
  label = 'manual',
} = {}) {
  if (!fs.existsSync(dbPath)) {
    throw new Error('Database file does not exist yet.');
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `rms-${label}-${stamp}.sqlite`;
  const destPath = path.join(backupDir, fileName);

  const db = new DatabaseSync(dbPath);
  try {
    // VACUUM INTO creates an atomic, transactionally consistent snapshot even under WAL mode
    const escapedDest = destPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedDest}';`);
  } finally {
    db.close();
  }

  const hash = crypto.createHash('sha256').update(fs.readFileSync(destPath)).digest('hex');
  fs.writeFileSync(`${destPath}.sha256`, `${hash}  ${fileName}\n`, 'utf8');

  // Retain latest 30 backups safely
  const files = fs.readdirSync(backupDir)
    .filter(f => f.endsWith('.sqlite'))
    .sort()
    .reverse();
  for (const old of files.slice(30)) {
    fs.unlinkSync(path.join(backupDir, old));
    const shaFile = path.join(backupDir, `${old}.sha256`);
    if (fs.existsSync(shaFile)) fs.unlinkSync(shaFile);
  }

  return { fileName, destPath, sha256: hash, createdAt: new Date().toISOString() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const label = process.argv[2] && /^[a-zA-Z0-9_-]{1,24}$/.test(process.argv[2]) ? process.argv[2] : 'cli';
  const result = runBackup({ label });
  console.log(JSON.stringify(result, null, 2));
}
