#!/usr/bin/env node
/**
 * Keeps the public DMS demo from going quiet. The reports panel looks at the last 30 days, "My Files" lists what the
 * sandbox administrator owns and the dashboard's letter volume counts correspondence, so a demo seeded once decays to zeros.
 * This files the sample documents and registers the sample incoming letters (scripts/lib/demo-dms-docs.mjs) the way a
 * visitor would, in a real browser, through the upload and correspondence forms, so the real pipeline runs: type checks, text extraction, retention class, reference numbers, audit entries. Nothing is
 * written to the database directly. (Antivirus scanning is off in this stack, CLAMAV_ENABLED=false: uploads are recorded as clean
 * without being scanned, and the dashboard's Antivirus dot says so.)
 *
 *   npm run demo:dms               files what My Files and the incoming letters do not list yet
 *   npm run demo:dms -- --dry-run  only says what it would file
 *
 * Safe to run again at any time: a title or subject that is already listed is skipped. Run it about once a month (the monthly
 * items carry the month). It signs in with DEMO_EMAIL / DEMO_PASSWORD from .env, at PUBLIC_ORIGIN, like `npm run smoke`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settings } from './lib/platform.mjs';
import { addDays, sampleDocs, sampleLetters, todayAddis } from './lib/demo-dms-docs.mjs';

const dryRun = process.argv.includes('--dry-run');
const s = settings({ requireAddresses: false });
const origin = s.PUBLIC_ORIGIN.replace(/\/+$/, '');
const email = s.DEMO_EMAIL || 'demo.admin@examplecorp.com';
const password = s.DEMO_PASSWORD;
if (!password) {
  console.error('Set DEMO_PASSWORD in .env (the public sandbox password).');
  process.exit(2);
}
let chromium;
try {
  ({ chromium } = await import('@playwright/test'));
} catch {
  console.error('Playwright is not installed. Run: npm install');
  process.exit(2);
}
const browser = await chromium.launch().catch(() => {
  console.error('Chromium is not installed for Playwright. Run once: npx playwright install chromium');
  process.exit(2);
});
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-dms-'));
const now = new Date();
const today = todayAddis(now);
let failed = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);

  /** A real PDF rendered from the sample text, so the checks on an upload (file type, text extraction) see a real file. */
  const renderPdf = async (title, body) => {
    const pdfPage = await ctx.newPage();
    await pdfPage.setContent(`<html><body style="font-family:Arial;padding:48px;line-height:1.5"><h1>${title}</h1><p>${body}</p><p style="color:#666;margin-top:40px">Synthetic sample document for the public demo.</p></body></html>`);
    const file = path.join(work, `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf`);
    fs.writeFileSync(file, await pdfPage.pdf({ format: 'A4' }));
    await pdfPage.close();
    return file;
  };
  /** Choose the option whose text starts with `prefix` (the form's option values are ids, its labels are what a person reads). */
  const pick = async (select, prefix) => {
    const value = await select.evaluate((el, p) => [...el.options].find((o) => o.textContent.trim().startsWith(p))?.value, prefix);
    if (value === undefined) throw new Error(`no option starting "${prefix}"`);
    await select.selectOption(value);
  };

  await page.goto(`${origin}/sso/portal`, { waitUntil: 'load' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`${origin}/sso/portal**`);
  await page.waitForTimeout(2500);
  await page.getByText('Document Management', { exact: false }).first().click();
  await page.waitForURL((u) => u.pathname.startsWith('/dms'), { timeout: 90000 });
  await page.waitForTimeout(3000);

  const filesListed = async () => {
    await page.goto(`${origin}/dms/dashboard/files`, { waitUntil: 'load' });
    await page.waitForTimeout(4000);
    return page.locator('main').innerText();
  };
  const lettersListed = async () => {
    await page.goto(`${origin}/dms/dashboard/letters`, { waitUntil: 'load' });
    await page.waitForTimeout(3000);
    await page.getByText('Incoming', { exact: true }).first().click();
    await page.waitForTimeout(3500);
    return page.locator('main').innerText();
  };

  // ---- documents, through the upload form
  const filesBefore = await filesListed();
  const docs = sampleDocs(now).filter((d) => !filesBefore.includes(d.title));
  console.log(`${docs.length} of ${sampleDocs(now).length} sample documents to file for ${email}`);
  for (const d of docs) {
    if (dryRun) {
      console.log(`  would file: ${d.title}  (${d.dept}, ${d.type}, ${d.folder})`);
      continue;
    }
    const file = await renderPdf(d.title, d.body);
    await page.goto(`${origin}/dms/dashboard/upload`, { waitUntil: 'load' });
    await page.waitForTimeout(2500);
    await page.locator('input[type=file]').first().setInputFiles(file);
    await page.getByRole('button', { name: /Next Step/ }).click();
    await page.waitForTimeout(2000);
    await page.fill('input[name=title]', d.title);
    await page.selectOption('select[name=departmentId]', { label: d.dept });
    await page.waitForTimeout(1500); // the types and folders on offer follow the department
    await page.selectOption('select[name=documentTypeCode]', d.type);
    await page.selectOption('select[name=securityClassification]', d.classification);
    await page.fill('textarea[name=description]', d.description);
    await page.fill('input[name=keywords]', d.keywords);
    await page.fill('input[name=documentDate]', today);
    const folders = await page.$$eval('select[name=folderPath]', (sel) => [...sel[0].options].map((o) => o.value).filter(Boolean));
    const matches = folders.filter((f) => f.endsWith(d.folder) && !f.startsWith('/hq/'));
    if (matches.length !== 1) throw new Error(`"${d.title}": ${matches.length} folders end in ${d.folder} (${JSON.stringify(folders)}); refusing to file it somewhere close`);
    await page.selectOption('select[name=folderPath]', matches[0]);
    await page.getByRole('button', { name: /Next Step|Review|Continue/ }).first().click();
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: /Submit/ }).last().click();
    await page.waitForURL((u) => !u.pathname.endsWith('/upload'), { timeout: 60000 });
    console.log(`  filed: ${d.title}  -> ${matches[0]}`);
  }

  // ---- incoming letters, through the correspondence register
  const lettersBefore = await lettersListed();
  const letters = sampleLetters(now).filter((l) => !lettersBefore.includes(l.subject));
  console.log(`${letters.length} of ${sampleLetters(now).length} sample incoming letters to register`);
  for (const l of letters) {
    if (dryRun) {
      console.log(`  would register: ${l.subject}  (from ${l.org}, to ${l.dept})`);
      continue;
    }
    const file = await renderPdf(l.subject, `${l.body}<br><br>${l.person}<br>${l.org}`);
    await page.goto(`${origin}/dms/dashboard/letters/register`, { waitUntil: 'load' });
    await page.waitForTimeout(3000);
    const select = page.locator('select');
    await pick(select.nth(0), 'HQ'); // the head office offers every department
    await page.waitForTimeout(1500);
    await pick(select.nth(1), `${l.dept} `);
    await select.nth(2).selectOption({ label: l.priority });
    await select.nth(3).selectOption({ label: l.confidentiality });
    const text = page.locator('input:not([type=file]):not([type=date]):not([type=email])');
    await text.nth(0).fill(l.person);
    await text.nth(1).fill(l.org);
    await text.nth(2).fill(l.location);
    await text.nth(3).fill(l.subject);
    await page.locator('input[type=email]').fill(l.email);
    await page.locator('input[type=date]').nth(0).fill(today);
    if (l.dueInDays) await page.locator('input[type=date]').nth(1).fill(addDays(today, l.dueInDays));
    await page.locator('input[type=file]').setInputFiles(file);
    await page.getByRole('button', { name: /Register letter/ }).click();
    await page.waitForURL((u) => !u.pathname.endsWith('/register'), { timeout: 60000 });
    console.log(`  registered: ${l.subject}  (from ${l.org})`);
  }

  if (!dryRun && (docs.length || letters.length)) {
    const filesAfter = await filesListed();
    const lettersAfter = await lettersListed();
    const missing = [...docs.filter((d) => !filesAfter.includes(d.title)).map((d) => d.title), ...letters.filter((l) => !lettersAfter.includes(l.subject)).map((l) => l.subject)];
    for (const m of missing) console.error(`  NOT LISTED after filing: ${m}`);
    failed = missing.length > 0;
  }
} catch (e) {
  console.error(e.message);
  failed = true;
} finally {
  await browser.close();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
