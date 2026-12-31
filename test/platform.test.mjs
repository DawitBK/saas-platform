// Guards the promises this repository makes: it is self-contained, nothing names a machine or the employer's system,
// and compose.yml, platform.json and the nginx entry agree about the services.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ROOT, platform } from '../scripts/lib/platform.mjs';

const SKIP_DIRS = new Set(['node_modules', '.state', '.git', 'sso-saas', 'dms-saas', 'gms-saas', 'dcc-saas', 'apps']);
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue; // a folder in a clone, a file in a worktree
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.endsWith('.old-history')) walk(path.join(dir, entry.name), out);
    } else if (!/\.(png|jpg|webp|tgz)$/i.test(entry.name) && entry.name !== 'package-lock.json' && !entry.name.startsWith('.env') || entry.name === '.env.example') {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}
// This file lists the forbidden words, so it cannot be scanned for them.
const files = walk(ROOT).filter((f) => !f.endsWith(`${path.sep}.env`) && f !== fileURLToPath(import.meta.url));

// The employer's name as a hash: written out, this check would be the one file that publishes it.
const EMPLOYER = 'adaed0bbdec281f55bc3332b7dc426f443a6ddd6ef9a050e5240ca60082d53c7';
const sha256 = (word) => createHash('sha256').update(word).digest('hex');

test('no file names a machine, a user, a drive or the employer system', () => {
  const forbidden = [/C:[\\/]Users/i, /\\Users\\[a-z]/i, /\/Users\/[a-z]/i, /DAWIT-WORKSPACE/i, /\bB:\\/];
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const re of forbidden) if (re.test(text)) hits.push(`${path.relative(ROOT, f)} matches ${re}`);
    if (new Set(text.toLowerCase().match(/[a-z]{4,}/g)).values().some((w) => sha256(w) === EMPLOYER)) hits.push(`${path.relative(ROOT, f)} names the employer`);
  }
  assert.deepEqual(hits, []);
});

test('every app in platform.json has a nginx route with its own port', () => {
  const conf = fs.readFileSync(path.join(ROOT, 'docker', 'entry', 'default.conf.template'), 'utf8');
  for (const [key, app] of Object.entries(platform.apps)) {
    assert.match(conf, new RegExp(`/app-api/${key}/api/v1/`), `${key} has no location`);
    assert.match(conf, new RegExp(`http://${app.service}:${app.port}`), `${key} upstream is not ${app.service}:${app.port}`);
  }
});

function composeConfig() {
  // `docker compose config` refuses to run when an env_file does not exist, and a fresh clone (or CI) has no .state/ yet. The content of those
  // files does not matter to `config`, so every env file compose.yml names is created empty in a throwaway state folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-platform-test-'));
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(path.join(stateDir, 'env'), { recursive: true });
  const composeText = fs.readFileSync(path.join(ROOT, 'compose.yml'), 'utf8');
  for (const m of composeText.matchAll(/\/env\/([a-z0-9-]+\.env)/g)) fs.writeFileSync(path.join(stateDir, 'env', m[1]), '');
  const env = path.join(dir, 'test.env');
  fs.writeFileSync(env, ['POSTGRES_PASSWORD=x', 'EDAMS_APP_DB_PASSWORD=x', 'VALKEY_PASSWORD=x', 'MINIO_ROOT_PASSWORD=x', 'MEILI_MASTER_KEY=meili-test-key-0123456789', 'PUBLIC_HOST=portal.test'].join('\n'));
  const r = spawnSync('docker', ['compose', '--env-file', env, 'config', '--format', 'json'], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, env: { ...process.env, STATE_DIR: stateDir },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return r.status === 0 ? JSON.parse(r.stdout) : null;
}
const cfg = composeConfig();

// On a developer machine without Docker the compose checks are skipped and say so. In CI they must run: a skipped check there is a silent hole.
test('the compose checks run in CI (they may only be skipped on a machine without Docker)', () => {
  if (process.env.CI) assert.ok(cfg, 'docker compose config failed in CI, so the five compose checks below would have been skipped');
});

test('compose.yml is valid and defines the three systems, the apps and the entry', { skip: cfg ? false : 'docker is not available' }, () => {
  const names = Object.keys(cfg.services);
  for (const s of ['postgres', 'valkey', 'minio', 'backup', 'sso', 'gms', 'dms', 'dms-worker', 'entry', ...Object.values(platform.apps).map((a) => a.service)]) {
    assert.ok(names.includes(s), `missing service ${s}`);
  }
});

test('only the entry and the data-plane tool ports are published, and only on loopback', { skip: cfg ? false : 'docker is not available' }, () => {
  const published = [];
  for (const [name, svc] of Object.entries(cfg.services)) {
    for (const p of svc.ports ?? []) published.push({ name, host_ip: p.host_ip });
  }
  assert.ok(published.length > 0);
  for (const p of published) assert.equal(p.host_ip, '127.0.0.1', `${p.name} publishes on ${p.host_ip}`);
  const allowed = new Set(['postgres', 'valkey', 'minio', 'entry']);
  for (const p of published) assert.ok(allowed.has(p.name), `${p.name} must not publish a port`);
});

test('internal ports in platform.json match the services', { skip: cfg ? false : 'docker is not available' }, () => {
  const exposed = (name) => (cfg.services[name].expose ?? []).map(String);
  assert.ok(exposed('sso').includes(String(platform.ports.sso)));
  assert.ok(exposed('sso').includes(String(platform.ports.gateway)));
  assert.ok(exposed('gms').includes(String(platform.ports.gms)));
  assert.ok(exposed('dms').includes(String(platform.ports.dms)));
});

test('every long-running service restarts by itself', { skip: cfg ? false : 'docker is not available' }, () => {
  for (const [name, svc] of Object.entries(cfg.services)) {
    if (/^(migrate|provision)-/.test(name) || name === 'sso-tools' || name === 'embeddings-model') continue;
    assert.equal(svc.restart, 'unless-stopped', `${name} has no restart policy`);
  }
});

test('fixed addresses lie outside the range other containers are given addresses from', { skip: cfg ? false : 'docker is not available' }, () => {
  const ipam = cfg.networks.default.ipam.config[0];
  assert.ok(ipam.ip_range, 'the network has no ip_range: a container without a fixed address can take one that is reserved');
  const start = Number(ipam.ip_range.split('/')[0].split('.')[3]);
  const bits = Number(ipam.ip_range.split('/')[1]);
  const end = start + 2 ** (32 - bits) - 1;
  for (const [name, svc] of Object.entries(cfg.services)) {
    const ip = svc.networks?.default?.ipv4_address;
    if (!ip) continue;
    const last = Number(ip.split('.')[3]);
    assert.ok(last < start || last > end, `${name} (${ip}) is inside the dynamic range ${ipam.ip_range}`);
  }
});

test('a location that sets its own proxy headers repeats the common ones (nginx drops the inherited set otherwise)', () => {
  const conf = fs.readFileSync(path.join(ROOT, 'docker', 'entry', 'default.conf.template'), 'utf8');
  const blocks = conf.split(/\n\s*location\s/).slice(1);
  const need = ['Host', 'X-Forwarded-For', 'X-Real-IP', 'X-Forwarded-Proto'];
  const bad = [];
  for (const block of blocks) {
    const head = block.split('{')[0].trim();
    const body = block.slice(block.indexOf('{'), block.indexOf('\n  }'));
    if (!/proxy_set_header/.test(body)) continue;
    for (const h of need) if (!new RegExp(`proxy_set_header\\s+${h}\\s`).test(body)) bad.push(`location ${head} lacks ${h}`);
  }
  assert.deepEqual(bad, []);
});

test('every app lists the roles the identity provider offers for it, and how to read its existing accounts', () => {
  const roleName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
  for (const [key, app] of Object.entries(platform.apps)) {
    assert.ok(Array.isArray(app.roles) && app.roles.length > 0, `${key} has no roles`);
    const names = app.roles.map((r) => r.name);
    assert.equal(new Set(names).size, names.length, `${key} lists a role twice`);
    for (const r of app.roles) {
      assert.match(r.name, roleName, `${key}: "${r.name}" is not a valid role name`);
      assert.ok(typeof r.label === 'string' && r.label.trim() !== '' && r.label.length <= 80, `${key}/${r.name} needs a label of 1 to 80 characters`);
    }
    if (app.owner) assert.ok(names.includes(app.owner), `${key}: the owner role "${app.owner}" is not in its roles`);
    assert.match(app.grantsFrom ?? '', /^select email, /i, `${key} needs a grantsFrom query that selects email and role`);
  }
});

test('MOS roles are valid and its administrator role only lets a person in (MOS grants the real one itself)', () => {
  const mos = platform.externalClients?.mos;
  assert.ok(mos?.roles?.length > 0);
  const names = mos.roles.map((r) => r.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('admin'));
  const admin = mos.roles.find((r) => r.name === 'admin');
  assert.match(admin.label, /granted inside MOS/i, 'the administrator role must say that it only gives access');
});

test('DCC is routed under its base path, to its own web port, and the portal forwards the same path', () => {
  const dcc = platform.dcc;
  assert.match(dcc.basePath, /^\/[a-z0-9-]+$/);
  const conf = fs.readFileSync(path.join(ROOT, 'docker', 'entry', 'default.conf.template'), 'utf8');
  assert.match(conf, new RegExp(String.raw`set \$dcc_web\s+http://${dcc.service}:${platform.ports.dccWeb};`), 'the upstream is not the DCC web port');
  assert.ok(conf.includes(`location ~ ^${dcc.basePath}(/|$) {`), 'no location for the base path');
  assert.match(conf, /proxy_set_header Host \$\{PUBLIC_HOST\};[^}]*proxy_pass \$dcc_web;/, 'the host is not pinned to the public address for DCC');
  const deploy = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy-vercel.mjs'), 'utf8');
  assert.ok(deploy.includes(`source: '${dcc.basePath}/:path+'`), 'the portal does not forward DCC');
  // DCC answers "<base>/" with a redirect to "<base>"; a rule that sends the bare path on WITH a slash loops forever, and no rule for "<base>/" is the platform's own 404
  // (both found live 2026-12-13). Both bare forms must go to the slash-less path.
  assert.ok(deploy.includes(`source: '${dcc.basePath}', destination: \`\${backend}${dcc.basePath}\``), 'the bare DCC path must be forwarded without a trailing slash');
  assert.ok(deploy.includes(`source: '${dcc.basePath}/', destination: \`\${backend}${dcc.basePath}\``), 'the bare DCC path with a trailing slash must be forwarded without one');
  assert.ok(!deploy.includes(`source: '${dcc.basePath}/:path*'`), 'a ":path*" rule sends the bare DCC path on as "<base>/", which loops');
});

test('DCC has a role the identity provider offers, an edition that is fetched, and a database of its own', () => {
  const dcc = platform.dcc;
  assert.ok(platform.editions.some((e) => e.name === 'dcc-saas'), 'dcc-saas is not listed as an edition');
  assert.ok(dcc.roles.some((r) => r.name === dcc.owner), 'the owner role is not in its roles');
  for (const r of dcc.roles) assert.ok(typeof r.label === 'string' && r.label.length > 0 && r.label.length <= 80, `${r.name} needs a label of 1 to 80 characters`);
  const taken = [...Object.values(platform.databases)];
  assert.equal(new Set(taken).size, taken.length, 'two systems share a database');
  assert.ok(platform.ports.dcc !== platform.ports.dccWeb);
});

test('DCC runs as provision, migrate, then one container that exposes only its web port', { skip: cfg ? false : 'docker is not available' }, () => {
  const { 'provision-dcc': provision, 'migrate-dcc': migrate, dcc } = cfg.services;
  assert.ok(provision && migrate && dcc, 'a DCC service is missing');
  assert.equal(provision.restart, 'no');
  assert.equal(migrate.restart, 'no');
  assert.equal(migrate.depends_on['provision-dcc'].condition, 'service_completed_successfully');
  assert.equal(dcc.depends_on['migrate-dcc'].condition, 'service_completed_successfully');
  assert.deepEqual((dcc.expose ?? []).map(String), [String(platform.ports.dccWeb)], 'only the web port may be exposed: the API is loopback-only inside the container');
  assert.equal(dcc.build.args.DCC_WEB_BASE_PATH, platform.dcc.basePath, 'the image is built for another base path than the one nginx serves');
});

test('the Retail OS demo is carried forward by a service of its own, which the watchdog cannot mistake for a sick one', { skip: cfg ? false : 'docker is not available' }, () => {
  const fresh = cfg.services['retail-demo-fresh'];
  assert.ok(fresh, 'retail-demo-fresh is missing: the demo data would go stale (every "last 30 days" panel empty) a month after it was seeded');
  assert.equal(fresh.image, cfg.services.retail.image, 'it must run the API image, which holds the seed command');
  assert.deepEqual(fresh.command, ['node', 'dist/seed-demo.js', '--allow-production', '--top-up']);
  assert.deepEqual(fresh.entrypoint, ['sh', '/platform/demo-fresh.sh']);
  // The image's own health check asks the API on its port; this container serves nothing, so left on it would turn "unhealthy" and be restarted for ever.
  assert.equal(fresh.healthcheck?.disable, true, 'the inherited API health check must be turned off');
  assert.ok(!(fresh.ports ?? []).length && !(fresh.expose ?? []).length, 'it serves nothing, so it publishes and exposes nothing');
  assert.equal(fresh.depends_on['migrate-retail'].condition, 'service_completed_successfully');
  assert.equal(fresh.restart, 'unless-stopped');
});

test('DMS has the antivirus scanner and the search engine it was built for, as services of the stack and wired by the same names', { skip: cfg ? false : 'docker is not available' }, () => {
  const { clamav, meilisearch, dms } = cfg.services;
  assert.ok(clamav && meilisearch, 'clamav and meilisearch must be services: without them the dashboard paints the antivirus and search indicators red');
  for (const [name, svc] of [['clamav', clamav], ['meilisearch', meilisearch]]) {
    assert.ok(!(svc.ports ?? []).length, `${name} must not publish a port: only the platform's own network may reach it`);
    assert.ok(svc.healthcheck && !svc.healthcheck.disable, `${name} needs a health check`);
    assert.ok(svc.volumes.some((v) => v.type === 'volume'), `${name} keeps its data in a volume (signatures / the index survive a restart)`);
    assert.ok(svc.mem_limit, `${name} needs a memory cap`);
  }
  assert.equal(dms.depends_on.meilisearch.condition, 'service_healthy', 'DMS checks Meilisearch at boot, so it must wait for it');
  assert.equal(dms.depends_on.clamav.condition, 'service_started', 'DMS must not wait for clamd: its first start downloads the signatures and takes minutes; uploads are accepted meanwhile');
  const cfgSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'configure.mjs'), 'utf8');
  assert.match(cfgSrc, /SEARCH_ENGINE: 'meilisearch'/);
  assert.ok(cfgSrc.includes("MEILISEARCH_HOST: 'http://meilisearch:7700'"), 'the host name must be the compose service name');
  assert.ok(cfgSrc.includes('MEILISEARCH_MASTER_KEY: infra.MEILI_MASTER_KEY'), 'DMS and the Meilisearch container must hold the same key');
  assert.match(cfgSrc, /CLAMAV_ENABLED: 'true'/);
  assert.match(cfgSrc, /CLAMAV_HOST: 'clamav'/);
  assert.equal(meilisearch.environment.MEILI_ENV, 'production');
  assert.match(String(meilisearch.environment.MEILI_MASTER_KEY), /\S{16,}/, 'a production Meilisearch refuses a master key shorter than 16 bytes');
});

test('DMS has a search-by-meaning model as a private service of the stack, and the answering key is optional and reaches only the DMS services', { skip: cfg ? false : 'docker is not available' }, () => {
  const { embeddings, dms } = cfg.services;
  const loader = cfg.services['embeddings-model'];
  assert.ok(embeddings && loader, 'the embeddings service and the one-shot that downloads its model must exist');
  assert.ok(!(embeddings.ports ?? []).length, 'the embeddings service must not publish a port: the text of documents is sent to it');
  assert.match(embeddings.image, /^ollama\/ollama:\d+\.\d+\.\d+$/, 'pin an exact version, never latest');
  assert.ok(embeddings.mem_limit && embeddings.healthcheck && !embeddings.healthcheck.disable, 'a memory cap and a health check');
  assert.ok(embeddings.volumes.some((v) => v.type === 'volume'), 'the model lives in a volume, so a restart does not download it again');
  assert.equal(loader.restart, 'no');
  assert.deepEqual(loader.entrypoint.slice(-1), ['bge-m3']);
  assert.equal(loader.depends_on.embeddings.condition, 'service_healthy');
  assert.ok(!dms.depends_on['embeddings-model'], 'DMS must not wait for the model download: words search works without it');
  const cfgSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'configure.mjs'), 'utf8');
  assert.ok(cfgSrc.includes("EMBEDDINGS_URL: 'http://embeddings:11434/v1'"), 'DMS must reach the service by its compose name (a single-label host counts as private)');
  assert.match(cfgSrc, /EMBEDDINGS_MODEL: 'bge-m3'/);
  // The key: read from .env, optional, written to the DMS services' file only.
  assert.match(cfgSrc, /const dmsAiValues = s\.DMS_GROQ_API_KEY \?/, 'the key comes from .env and is optional');
  assert.ok(cfgSrc.includes("{ ...dmsValues, ...dmsAiValues }, path.join(ENV_DIR, 'dms.env')"), 'the key goes into dms.env');
  assert.ok(!/dmsAiValues[^\n]*dms-migrate/.test(cfgSrc), 'the migration job never gets the key');
  assert.equal(cfgSrc.split('dmsAiValues').length - 1, 2, 'the key value is used in exactly one place besides its definition');
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(example, /^DMS_GROQ_API_KEY=$/m, '.env.example documents the setting and ships it empty');
});

test('the GMS demo is carried forward by a service of its own, in the office time zone, on the GMS image', { skip: cfg ? false : 'docker is not available' }, () => {
  const fresh = cfg.services['gms-demo-fresh'];
  assert.ok(fresh, 'gms-demo-fresh is missing: "Active guests", "Pending approvals" and "Entries today" read zero once the seeded days are over');
  assert.equal(fresh.image, cfg.services.gms.image, 'it must run the GMS image, which holds the simulation engine');
  assert.deepEqual(fresh.entrypoint, ['sh', '/platform/demo-fresh.sh']);
  assert.deepEqual(fresh.command, ['node', '/platform/gms-demo-fresh.cjs']);
  assert.equal(fresh.healthcheck?.disable, true, 'the inherited API health check must be turned off');
  assert.ok(!(fresh.ports ?? []).length && !(fresh.expose ?? []).length, 'it serves nothing, so it publishes and exposes nothing');
  assert.equal(fresh.depends_on['migrate-gms'].condition, 'service_completed_successfully');
  assert.equal(fresh.restart, 'unless-stopped');
  assert.ok(/^Etc\/GMT-3$|^Africa\//.test(fresh.environment.TZ), `TZ must be the business zone, not ${fresh.environment.TZ}: "today" is the office day`);
  // The engine reads its settings from the same file as the API, mounted where the API reads it.
  assert.ok(fresh.volumes.some((v) => v.target === '/app/.env.production' && v.read_only), 'gms.env must be mounted read-only at /app/.env.production');
});

test('the GMS demo job plans only the days that are missing, never one that already holds visits', async () => {
  const { createRequire } = await import('node:module');
  const { planGap } = createRequire(import.meta.url)(path.join(ROOT, 'scripts', 'container', 'gms-demo-fresh.cjs'));
  const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0);
  assert.equal(planGap(null, at(2026, 12, 12)), null, 'no simulated visit at all: there is nothing to keep current');
  assert.equal(planGap(at(2026, 12, 12, 9), at(2026, 12, 12, 17)), null, 'a visit dated today: nothing to add');
  assert.equal(planGap(at(2026, 12, 13, 9), at(2026, 12, 12)), null, 'a visit dated later than today: nothing to add');
  assert.equal(planGap(at(2026, 12, 11, 17), at(2026, 12, 12, 0)), 0, 'last visit yesterday: today only');
  assert.equal(planGap(at(2026, 12, 11, 0), at(2026, 12, 12, 23)), 0, 'the hour of day never changes the answer');
  assert.equal(planGap(at(2026, 10, 29, 13), at(2026, 12, 12, 9)), 43, 'Oct 29 to Dec 12: Oct 30 .. Dec 12 is 44 days, today included');
  assert.equal(planGap(at(2020, 1, 1), at(2026, 12, 12)), 90, 'a very old demo is filled for 90 days at most (the engine would otherwise make years of visits)');
});

test('the GMS demo job keeps its promises: closes old visits, repairs the repeated availability of the engine, and can only dry-run', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'container', 'gms-demo-fresh.cjs'), 'utf8');
  assert.match(src, /GMS_DEMO_DRY_RUN/);
  assert.match(src, /'CHECKED_IN','IN_PROGRESS','ESCALATED'/, 'open visits of earlier days must be closed');
  assert.ok(src.includes("status = 'APPROVED' AND scheduled_start <= :now AND scheduled_end > :now"), 'the approved visits of today must follow the clock');
  assert.ok(src.includes('scheduled_start >= :today'), 'following the clock must never reach a visit of an earlier day');
  assert.ok(src.includes('created_at > NOW()'), 'rows the engine dates in the future must be moved back: the console takes the newest creation time as "now"');
  assert.match(src, /time_slots/);
  assert.match(src, /is_booked = FALSE/, 'a booked slot must never be removed');
  assert.match(src, /NOT EXISTS \(SELECT 1 FROM visits v WHERE v\.time_slot_id/, 'a slot a visit points at must never be removed');
  assert.match(src, /LIKE '%@simguest\.et'/, 'only the simulated guests of the engine may be touched');
  assert.ok(!/DELETE FROM (visits|users)/i.test(src), 'it must never delete visits or users');
});

// The loop itself, run with a stand-in command. `sh` is on every Linux and macOS machine and on Windows with Git; a machine without it skips.
const SH = spawnSync('sh', ['-c', 'exit 0'], { windowsHide: true }).status === 0;
function runLoop(commandArgs, env, ms) {
  return spawnSync('sh', [path.join(ROOT, 'scripts', 'container', 'demo-fresh.sh'), ...commandArgs], {
    env: { ...process.env, ...env }, encoding: 'utf8', timeout: ms, windowsHide: true,
  });
}

test('demo-fresh.sh runs its command again and again, and says what exit code 3 and a failure mean', { skip: SH ? false : 'sh is not available' }, () => {
  // Exit 3 ("no demo data here"), then a failure (exit 1): both are reported, neither stops the loop. The command counts its runs in a file.
  const counter = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'demo-fresh-')), 'runs');
  const shPath = counter.split(path.sep).join('/');
  const script = 'echo x >> "' + shPath + '"; n=$(wc -l < "' + shPath + '"); [ "$n" -eq 1 ] && exit 3; [ "$n" -eq 2 ] && exit 1; exit 0';
  const r = runLoop(['sh', '-c', script], { DEMO_FRESH_INTERVAL_SECONDS: '1' }, 4500);
  const runs = fs.readFileSync(counter, 'utf8').trim().split('\n').length;
  assert.ok(runs >= 3, `the command should have run at least three times in 4.5 s at a 1 s interval, ran ${runs} times`);
  assert.match(r.stdout, /there is no demo data in this database; nothing to keep current/);
  assert.match(r.stderr, /the run failed \(exit code 1\); trying again in 1 seconds/);
});

test('demo-fresh.sh refuses a nonsense interval and a missing command instead of looping on them', { skip: SH ? false : 'sh is not available' }, () => {
  const bad = runLoop(['true'], { DEMO_FRESH_INTERVAL_SECONDS: 'soon' }, 3000);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /must be a whole number of seconds/);
  const none = runLoop([], { DEMO_FRESH_INTERVAL_SECONDS: '1' }, 3000);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /no command given/);
});

test('the hosted GMS frontend does not offer a live demo its production backend refuses', () => {
  // gms-saas mounts /simulation only when it is not in production, and the hosted backend is in production, so the
  // button would answer 404 on every click. Turn it on only together with a backend that mounts the route.
  const source = fs.readFileSync(path.join(ROOT, 'scripts', 'configure.mjs'), 'utf8');
  const setting = source.match(/NEXT_PUBLIC_ENABLE_LIVE_DEMO:\s*'([^']*)'/);
  assert.ok(setting, 'configure.mjs no longer sets NEXT_PUBLIC_ENABLE_LIVE_DEMO for the GMS frontend');
  assert.equal(setting[1], 'false', 'the hosted GMS frontend shows a Run Live Demo button that the production backend answers with 404');
  const gate = path.join(ROOT, 'gms-saas', 'backend', 'src', 'api', 'v1', 'index.ts');
  if (fs.existsSync(gate)) {
    assert.match(fs.readFileSync(gate, 'utf8'), /if \(!appConfig\.isProduction\) \{\s*router\.use\('\/simulation'/, 'the simulation routes are no longer gated off in production: revisit the setting above');
  }
});

test('the DMS demo documents are well formed, unique, and follow the month', async () => {
  const { sampleDocs, monthLabel } = await import('../scripts/lib/demo-dms-docs.mjs');
  const december = sampleDocs(new Date('2026-12-12T09:00:00Z'));
  const january = sampleDocs(new Date('2027-01-20T09:00:00Z'));
  assert.equal(december.length, 6);
  assert.equal(new Set(december.map((d) => d.title)).size, december.length, 'two documents share a title, and the title is what makes a run repeatable');
  for (const d of december) {
    for (const field of ['title', 'dept', 'type', 'classification', 'folder', 'description', 'keywords', 'body']) assert.ok(typeof d[field] === 'string' && d[field].length > 0, `${d.title}: ${field} is empty`);
    assert.ok(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'].includes(d.classification), `${d.title}: unknown classification`);
    assert.ok(d.folder.startsWith('/') && !d.folder.endsWith('/'), `${d.title}: the folder must be a path ending, like /Legal/Contracts`);
    assert.ok(d.description.length <= 500, `${d.title}: the description is long for the form`);
  }
  assert.equal(monthLabel(new Date('2026-12-12T09:00:00Z')), 'December 2026');
  // A month's documents are the ones whose title is new in that month (the order number or the month's name changes it).
  const titles = (list) => new Set(list.map((d) => d.title));
  assert.equal(december.filter((d) => !titles(january).has(d.title)).length, 4, 'four documents should be new every month');
  assert.equal(january.filter((d) => !titles(december).has(d.title)).length, 4);
  assert.equal(december.filter((d) => d.title.includes('December 2026')).length, 3, 'the finance report, the board minutes and the incident report name the month');
  const standing = december.filter((d) => january.some((j) => j.title === d.title));
  assert.equal(standing.length, 2, 'exactly the two standing documents keep their title from month to month');
});

test('the DMS demo letters are well formed, unique, and follow the month', async () => {
  const { sampleLetters, addDays } = await import('../scripts/lib/demo-dms-docs.mjs');
  const december = sampleLetters(new Date('2026-12-12T09:00:00Z'));
  const january = sampleLetters(new Date('2027-01-20T09:00:00Z'));
  assert.equal(december.length, 4);
  assert.equal(new Set(december.map((l) => l.subject)).size, december.length, 'two letters share a subject, and the subject is what makes a run repeatable');
  for (const l of december) {
    for (const field of ['subject', 'dept', 'priority', 'confidentiality', 'person', 'org', 'location', 'email', 'body']) assert.ok(typeof l[field] === 'string' && l[field].length > 0, `${l.subject}: ${field} is empty`);
    assert.ok(['Normal', 'High', 'Urgent'].includes(l.priority), `${l.subject}: unknown priority`);
    assert.ok(['Public', 'Internal', 'Confidential', 'Restricted'].includes(l.confidentiality), `${l.subject}: unknown confidentiality`);
    assert.match(l.email, /^[^@\s]+@[^@\s]+\.test$/, `${l.subject}: a seeded address must be a reserved .test one, never a deliverable one`);
    assert.ok(Number.isInteger(l.dueInDays) && l.dueInDays >= 0, `${l.subject}: dueInDays`);
  }
  const subjects = (list) => new Set(list.map((l) => l.subject));
  assert.equal(december.filter((l) => !subjects(january).has(l.subject)).length, 2, 'two letters should be new every month');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
});

test('no file holds an unresolved merge conflict', () => {
  // A conflict resolved in one file and staged with the rest ("git add -A") once put markers into the README on main.
  const hits = [];
  for (const f of files) {
    if (f === fileURLToPath(import.meta.url)) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (/^(<<<<<<< |>>>>>>> )/m.test(text) || (/^<<<<<<< /m.test(text) && /^=======$/m.test(text))) hits.push(path.relative(ROOT, f));
  }
  assert.deepEqual(hits, [], `unresolved conflict markers in: ${hits.join(', ')}`);
});

test('the DCC image carries every script its compiled code loads from outside portal/', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'docker', 'dcc.Dockerfile'), 'utf8');
  const src = path.join(ROOT, 'dcc-saas', 'portal', 'backend', 'src');
  if (!fs.existsSync(src)) return; // the dcc-saas edition is not checked out here
  const wanted = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) {
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/resolve\(root,\s*'scripts',\s*'([^']+)',\s*'([^']+)'\)/g)) wanted.add(`scripts/${m[1]}/${m[2]}`);
      }
    }
  };
  walk(src);
  const ignore = fs.readFileSync(path.join(ROOT, 'docker', 'dcc.Dockerfile.dockerignore'), 'utf8');
  for (const file of wanted) assert.ok(ignore.includes(`!${file}`), `docker/dcc.Dockerfile.dockerignore ignores scripts, so it must let ${file} through with a line starting with an exclamation mark`);
  for (const file of wanted) assert.ok(dockerfile.includes(`COPY ${file} `), `docker/dcc.Dockerfile must COPY ${file}: the seed and the tools load it when they run (it was missing on 2026-12-30 and the migration job crashed)`);
});
