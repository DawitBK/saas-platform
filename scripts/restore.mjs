#!/usr/bin/env node
/**
 * Restores one database from a dump made by `npm run backup` or by the nightly backup service.
 *
 *   npm run restore -- <path to a .dump file> [database]
 *
 * The database name defaults to the dump's file name without the date prefix and extension. The database is dropped and recreated
 * from the dump, so everything written since the backup is lost: stop the services that use it first
 * (npm run compose -- stop sso gms dms dms-worker) and start them again afterwards (npm run up).
 */
import fs from 'node:fs';
import path from 'node:path';
import { compose, mustHaveDocker, mustHaveState } from './lib/platform.mjs';
import { restoreDatabase } from './lib/restore.mjs';

mustHaveDocker();
mustHaveState();
const [file, nameArg] = process.argv.slice(2);
if (!file || !fs.existsSync(file)) {
  console.error('Usage: npm run restore -- <path to a .dump file> [database]');
  process.exit(2);
}
const base = path.basename(file, '.dump');
const db = nameArg ?? base.replace(/^\d{8}-\d{6}-/, '');
if (!/^[a-z0-9_]+$/.test(db)) {
  console.error(`"${db}" is not a plain database name.`);
  process.exit(2);
}

const r = restoreDatabase({
  db,
  open: () => fs.openSync(file, 'r'),
  close: (fd) => fs.closeSync(fd),
  run: (args, { input }) => {
    // Only the reading of the dump's header is captured; everything else prints as it goes.
    const capture = args.includes('--create');
    const stdio = [input ?? 'ignore', capture ? 'pipe' : 'inherit', 'inherit'];
    const res = compose(['exec', '-T', 'postgres', ...args], { stdio });
    return { status: res.status, stdout: res.stdout?.toString() ?? '' };
  },
});
console.log(r.status === 0 ? `\nRestored ${db} from ${file}.` : `\nThe restore reported problems at "${r.step}" (exit ${r.status}); check the output above.`);
process.exit(r.status);
