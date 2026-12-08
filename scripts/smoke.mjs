#!/usr/bin/env node
/**
 * Proves the platform works the way a visitor uses it, and judges by what the PAGE says, never by the address alone.
 *
 *   npm run smoke:local   no browser: asks the entry for each service's health (seconds)
 *   npm run smoke         a real browser: signs in at the public portal as the sandbox administrator and opens every app
 *
 * The browser run needs Chromium once: npx playwright install chromium. It signs in with DEMO_EMAIL / DEMO_PASSWORD from .env
 * (the public sandbox login), opens each tile of the launcher and checks that the page you land on is the app, signed in:
 * not the sign-in form, not an error page, not an address that still says authorize, error or login.
 * Exit code 1 if anything fails.
 */
import { platform, settings } from './lib/platform.mjs';

const s = settings({ requireAddresses: false });
const local = process.argv.includes('--local');
const entry = `http://127.0.0.1:${s.ENTRY_PORT || '15080'}`;
const results = [];
const record = (ok, what, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`);
};

if (local) {
  const origin = s.PUBLIC_ORIGIN.replace(/\/+$/, '');
  const checks = [
    ['entry', '/healthz'],
    ['identity provider', '/sso-backend/health'],
    ['guest system', '/api/v1/health'],
    // DCC's own readiness route (it asks its database), reached the way a browser reaches it: through the web part's /dcc/api.
    [`${platform.dcc.label} (web part and API)`, `${platform.dcc.basePath}/api/health/ready`],
  ];
  for (const [label, p] of checks) {
    try {
      const res = await fetch(`${entry}${p}`, { signal: AbortSignal.timeout(10000) });
      record(res.ok, label, `${res.status} ${p}`);
    } catch (e) {
      record(false, label, e.cause?.code ?? e.message);
    }
  }
  // An app's health route is not public (only /api/v1 is routed), so ask what a sign-in click would ask: the app's sign-in settings.
  // They are 200 and enabled only when the app can reach the identity provider, and the addresses a browser will follow must be public.
  for (const key of Object.keys(platform.apps)) {
    const p = `/app-api/${key}/api/v1/auth/oidc/config`;
    try {
      const res = await fetch(`${entry}${p}`, { signal: AbortSignal.timeout(10000) });
      const body = res.ok ? await res.json() : {};
      const publicUrl = (u) => typeof u === 'string' && u.startsWith(`${origin}/`);
      record(res.ok && body.enabled === true && publicUrl(body.authorizationEndpoint) && (!body.endSessionEndpoint || publicUrl(body.endSessionEndpoint)), `${key} sign-in settings`, `${res.status} ${body.authorizationEndpoint ?? ''}`);
    } catch (e) {
      record(false, `${key} sign-in settings`, e.cause?.code ?? e.message);
    }
  }
  try {
    const doc = await (await fetch(`${entry}/sso-backend/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10000) })).json();
    record(doc.issuer === `${origin}/sso`, 'sign-in document issuer', doc.issuer);
    record(String(doc.authorization_endpoint).startsWith(`${origin}/sso/`), 'sign-in document addresses are public https', doc.authorization_endpoint);
  } catch (e) {
    record(false, 'sign-in document', e.message);
  }
} else {
  let chromium;
  try {
    ({ chromium } = await import('@playwright/test'));
  } catch {
    console.error('Playwright is not installed. Run: npm install');
    process.exit(2);
  }
  const origin = s.PUBLIC_ORIGIN.replace(/\/+$/, '');
  const email = s.DEMO_EMAIL || 'demo.admin@examplecorp.com';
  const password = s.DEMO_PASSWORD;
  if (!password) {
    console.error('Set DEMO_PASSWORD in .env (the public sandbox password) to run the browser check.');
    process.exit(2);
  }
  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    console.error('Chromium is not installed for Playwright. Run once: npx playwright install chromium');
    process.exit(2);
  }
  const web = s.APP_WEB_ORIGINS ? JSON.parse(s.APP_WEB_ORIGINS) : {};
  const BAD_TEXT = /LICENSE_REQUIRED|not licensed|Internal Server Error|Bad Gateway|Service Unavailable|Application error|ERR_/i;
  // What the landing page of each tile must show once signed in (a phrase that is on the app's own home page).
  const tiles = [
    { name: 'Document Management', host: new URL(origin).host, path: /^\/dms\/dashboard/, text: /Enterprise DMS/ },
    { name: 'Guest Management', host: new URL(origin).host, path: /^\/gms\/admin/, text: /Admin Control/ },
    { name: 'Retail OS', host: web['retail-os'] && new URL(web['retail-os']).host, path: /^\/(?!login)/, text: /Retail OS/, drawn: 'Daily sales for the last 30 days' },
    { name: 'JobPilot', host: web.jobpilot && new URL(web.jobpilot).host, path: /^\/(?!login)/, text: /JobPilot/ },
    { name: 'Martronics', host: web.martronics && new URL(web.martronics).host, path: /^\/(?!login)/, text: /Sign out/ },
    { name: 'Library', host: web.library && new URL(web.library).host, path: /^\/(?!login)/, text: /Library/ },
    // DCC is served under the portal's own address, like DMS and GMS. Landing on a screen is not enough: its own "who am I" route must also answer.
    { name: platform.dcc.tile, host: new URL(origin).host, path: new RegExp(`^${platform.dcc.basePath}/`), text: /Digital Communications/, whoAmI: `${platform.dcc.basePath}/api/me` },
  ];
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(90000);
  try {
    await page.goto(`${origin}/sso/portal`, { waitUntil: 'load' });
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(`${origin}/sso/portal**`);
    await page.waitForTimeout(2500);
    const portal = await page.locator('body').innerText();
    record(portal.includes('Welcome,') && !BAD_TEXT.test(portal), 'sign in at the portal', email);
    for (const tile of tiles) {
      await page.goto(`${origin}/sso/portal`, { waitUntil: 'load' });
      const link = page.getByText(tile.name, { exact: false }).first();
      // The launcher fills in after a call over the tunnel, which can be slow: wait for the tile instead of guessing how long.
      await link.waitFor({ state: 'visible', timeout: 30000 }).catch(() => {});
      if (!(await link.count())) {
        record(false, tile.name, 'no such tile on the launcher');
        continue;
      }
      await link.click();
      await page.waitForURL((u) => !/\/sso\/(authorize|interaction)/.test(u.pathname), { timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(3500);
      const url = new URL(page.url());
      const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      const stuck = /authorize|interaction/.test(url.pathname) || /error=/.test(url.search);
      const hostOk = !tile.host || url.host === tile.host;
      const ok = hostOk && !stuck && tile.path.test(url.pathname) && tile.text.test(body) && !BAD_TEXT.test(body);
      record(ok, tile.name, `${url.host}${url.pathname}${url.search ? ' (' + url.search.slice(0, 40) + ')' : ''} | ${body.slice(0, 70)}`);
      if (tile.whoAmI && ok) {
        const me = await page.evaluate(async (p) => { const r = await fetch(p); return { status: r.status, body: await r.text() }; }, tile.whoAmI);
        record(me.status === 200 && /"email"/.test(me.body), `${tile.name}: ${tile.whoAmI} knows who is signed in`, String(me.status));
      }
      if (tile.drawn && ok) {
        // A chart is judged by what it draws: a box that exists but has no bars passes every text check (the Retail OS dashboard once did).
        const marks = await page.evaluate((label) => {
          const el = [...document.querySelectorAll('[role=img]')].find((e) => e.getAttribute('aria-label') === label);
          return el ? [...el.querySelectorAll('rect, path, circle')].filter((m) => { const b = m.getBoundingClientRect(); return b.width > 0 && b.height > 0; }).length : -1;
        }, tile.drawn);
        record(marks > 0, `${tile.name}: "${tile.drawn}" is drawn`, marks < 0 ? 'chart not found' : `${marks} marks`);
      }
    }
  } finally {
    await browser.close();
  }
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
