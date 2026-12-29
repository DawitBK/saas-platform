// The nightly dump and the restore, against a real PostgreSQL in a throwaway container of this test's own (no published port,
// no volume kept). Without Docker the tests are skipped and say so; in CI they must run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { ROOT } from '../scripts/lib/platform.mjs';
import { databaseStatements, restoreDatabase } from '../scripts/lib/restore.mjs';

const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 240_000, ...options });
const available = docker(['info']).status === 0;
const skip = available || process.env.CI ? false : 'docker is not available';
const name = `platform-backup-test-${process.pid}`;
const script = fs.readFileSync(path.join(ROOT, 'scripts', 'container', 'nightly-backup.sh'), 'utf8').replaceAll('\r\n', '\n');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restore-'));

const sh = (command, input) => docker(['exec', '-i', name, 'sh', '-c', command], input === undefined ? {} : { input });
const query = (db, text) => {
  const r = docker(['exec', name, 'psql', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-Atc', text]);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const nightly = (path_ = '') => sh(`${path_} sh -s -- --once`, script);
const restore = (file, db) =>
  restoreDatabase({
    db,
    open: () => fs.openSync(file, 'r'),
    close: (fd) => fs.closeSync(fd),
    run: (args, { input }) => {
      const r = docker(['exec', '-i', name, ...args], { stdio: [input ?? 'ignore', 'pipe', 'pipe'] });
      return { status: r.status, stdout: r.stdout };
    },
  });
const describe = (db) => ({
  database: query('postgres', `select pg_get_userbyid(datdba) || ' ' || coalesce(datacl::text, '') from pg_database where datname = '${db}'`),
  table: query(db, "select tableowner from pg_tables where tablename = 'orders'"),
  rows: query(db, 'select count(*) from orders'),
});

before(() => {
  if (skip) return;
  const r = docker(['run', '-d', '--rm', '--name', name, '--add-host', 'postgres:127.0.0.1', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:18']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(sh('for i in $(seq 1 90); do pg_isready -q -h 127.0.0.1 && exit 0; sleep 1; done; exit 1').status, 0, 'PostgreSQL did not start');
  for (const text of [
    'create role shop login',
    'create role shop_app login',
    'create database shop owner shop',
    'revoke all on database shop from public',
    'grant connect on database shop to shop_app',
  ])
    query('postgres', text);
  query('shop', 'set role shop; create table orders (id int); insert into orders values (1), (2); grant select on orders to shop_app');
  sh('mkdir -p /backups');
});
after(() => {
  if (!skip) docker(['rm', '-f', name]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a restored database keeps its owner, its grants and the owners of its tables, also under another name', { skip }, () => {
  const run = nightly();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const dump = sh('ls /backups/*-shop.dump').stdout.trim();
  const file = path.join(tmp, 'shop.dump');
  assert.equal(docker(['cp', `${name}:${dump}`, file]).status, 0);
  const original = describe('shop');

  assert.deepEqual(restore(file, 'shop_rehearsal'), { status: 0, step: 'restore the contents' });
  assert.deepEqual(describe('shop_rehearsal'), original);

  query('shop', 'delete from orders');
  assert.equal(restore(file, 'shop').status, 0);
  assert.deepEqual(describe('shop'), original);
});

test('a file that is not a dump leaves the database it was meant to replace', { skip }, () => {
  const file = path.join(tmp, 'broken.dump');
  fs.writeFileSync(file, 'not a dump');
  assert.equal(restore(file, 'shop').step, 'read the dump');
  assert.equal(query('shop', 'select count(*) from orders'), '2');
});

test('a failed night leaves no half-written dump and removes no old one', { skip }, () => {
  sh('rm -f /backups/*; touch -d "30 days ago" /backups/old.dump; mkdir -p /tmp/bin');
  sh('cat > /tmp/bin/pg_dump; chmod +x /tmp/bin/pg_dump', '#!/bin/sh\necho partial\nexit 1\n');
  const failed = nightly('PATH=/tmp/bin:$PATH');
  assert.equal(failed.status, 1, failed.stdout);
  assert.equal(sh('ls /backups').stdout.trim(), 'old.dump');

  const complete = nightly();
  assert.equal(complete.status, 0, complete.stdout + complete.stderr);
  assert.doesNotMatch(sh('ls /backups').stdout, /old\.dump|partial/);
});

test('only statements about the database itself are taken from a dump header, renamed to the target', () => {
  const sql = [
    'CREATE DATABASE a WITH TEMPLATE = template0;',
    'ALTER DATABASE a OWNER TO shop;',
    'REVOKE CONNECT,TEMPORARY ON DATABASE a FROM PUBLIC;',
    'GRANT CONNECT ON DATABASE a TO shop_app;',
    'ALTER TABLE public.orders OWNER TO shop;',
  ].join('\n');
  assert.deepEqual(databaseStatements(sql, 'b'), [
    'ALTER DATABASE b OWNER TO shop;',
    'REVOKE CONNECT,TEMPORARY ON DATABASE b FROM PUBLIC;',
    'GRANT CONNECT ON DATABASE b TO shop_app;',
  ]);
});
