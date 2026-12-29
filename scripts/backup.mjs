#!/usr/bin/env node
/**
 * A backup you can restore from, right now: every database, the object storage, and the generated settings and secrets.
 *
 *   npm run backup
 *
 * Writes .state/backups/<stamp>/ with one custom-format dump per database, miniodata.tgz (object storage), dmsstorage.tgz (the document
 * system's local files and upload staging), dccdata.tgz (DCC's uploaded files) and a copy of .state (secrets, env files, the owner key). The platform also dumps every database nightly by itself (the `backup` service); this is the full, on-demand one.
 * Keep a copy somewhere other than this machine: backups in the same place as the data are not a backup.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE, compose, mustHaveDocker, mustHaveState, settings } from './lib/platform.mjs';

mustHaveDocker();
mustHaveState();
const s = settings({ requireAddresses: false });
const project = s.COMPOSE_PROJECT_NAME || 'saas-hosting';
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
const dir = path.join(STATE, 'backups', stamp);
fs.mkdirSync(dir, { recursive: true });

const list = compose(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-Atc', "select datname from pg_database where not datistemplate and datname <> 'postgres'"], { stdio: 'pipe' });
if (list.status !== 0) {
  console.error('Could not list the databases. Is the platform running? (npm run up)');
  process.exit(1);
}
for (const db of list.stdout.split(/\r?\n/).filter(Boolean)) {
  const out = fs.openSync(path.join(dir, `${db}.dump`), 'w');
  // Through compose(), so a second copy of the platform (SAAS_ENV_FILE, SAAS_STATE_DIR) is dumped from itself and not from the first.
  const r = compose(['exec', '-T', 'postgres', 'pg_dump', '-U', 'postgres', '-Fc', db], { stdio: ['ignore', out, 'inherit'] });
  fs.closeSync(out);
  console.log(`${r.status === 0 ? 'ok  ' : 'FAIL'} database ${db} (${fs.statSync(path.join(dir, `${db}.dump`)).size} bytes)`);
  if (r.status !== 0) process.exit(1);
}

let incomplete = false;
for (const [volume, file, what] of [['miniodata', 'miniodata.tgz', 'object storage'], ['dmsstorage', 'dmsstorage.tgz', 'document system local files'], ['dccdata', 'dccdata.tgz', 'DCC uploaded files']]) {
  const tar = spawnSync('docker', ['run', '--rm', '-v', `${project}_${volume}:/data:ro`, '-v', `${dir}:/out`, 'alpine', 'tar', 'czf', `/out/${file}`, '-C', '/data', '.'], { stdio: 'inherit', windowsHide: true });
  console.log(`${tar.status === 0 ? 'ok  ' : 'FAIL'} ${what} (${file})`);
  if (tar.status !== 0) incomplete = true;
}

// Settings and secrets, one entry at a time: Node refuses to copy a folder into a folder inside itself, so the backups folder
// (and the build logs) are left out by name instead of by filter.
const stateCopy = path.join(dir, 'state');
fs.mkdirSync(stateCopy, { recursive: true });
for (const entry of fs.readdirSync(STATE)) {
  if (entry === 'backups' || entry.endsWith('.log')) continue;
  fs.cpSync(path.join(STATE, entry), path.join(stateCopy, entry), { recursive: true });
}
console.log('ok   settings and secrets (state/)');
if (incomplete) {
  console.error(`\nThe backup in ${dir} is INCOMPLETE: see FAIL above.`);
  process.exit(1);
}
console.log(`\nBackup written to ${dir}\nCopy it off this machine.`);
