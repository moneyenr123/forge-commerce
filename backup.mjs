import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Run while the server is idle. The uploads directory is copied separately.
const dataDir = path.resolve(process.env.MERIDIAN_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
const destination = path.resolve(process.argv[2] || path.join(dataDir, 'backups'));
const source = path.join(dataDir, 'store.json');
if (!fs.existsSync(source)) throw Error('No store database at ' + source);
fs.mkdirSync(destination, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const target = path.join(destination, `forge-${stamp}`);
fs.mkdirSync(target);
fs.copyFileSync(source, path.join(target, 'store.json'));
const uploads = path.join(dataDir, 'uploads');
if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(target, 'uploads'), { recursive: true });
console.log('Backup saved to ' + target);
