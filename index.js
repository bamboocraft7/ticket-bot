/**
 * Start-Datei für Hosting-Panels (bot-hosting.net, Pterodactyl, …), die einfach "node index.js" ausführen.
 * 1. legt die Datenbank-Tabellen an bzw. aktualisiert sie (prisma migrate deploy)
 * 2. startet den Bot direkt aus dem TypeScript-Quellcode (über tsx, kein Build nötig)
 */
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL fehlt. Trage die PostgreSQL-Adresse in die .env-Datei ein (z. B. von neon.tech).');
  process.exit(1);
}

const prismaCli = require.resolve('prisma/build/index.js');
const run = (args, label) => {
  console.log(`▶ ${label} …`);
  const r = spawnSync(process.execPath, [prismaCli, ...args], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`❌ ${label} fehlgeschlagen. Prüfe DATABASE_URL in der .env-Datei.`);
    process.exit(1);
  }
};

// Prisma-Client erzeugen, falls "npm install" das nicht getan hat
if (!existsSync(new URL('./node_modules/.prisma/client/index.js', import.meta.url))) run(['generate'], 'Datenbank-Client erzeugen');
run(['migrate', 'deploy'], 'Datenbank-Tabellen prüfen');

const { register } = await import('tsx/esm/api');
register();
await import('./src/index.ts');
