#!/usr/bin/env node
/**
 * Keeps the public DMS demo from going quiet. The reports panel looks at the last 30 days and "My Files" lists what the
 * sandbox administrator owns, so a demo seeded once decays to zeros. This files the sample documents (scripts/lib/demo-dms-docs.mjs)
 * the way a visitor would, in a real browser, through the upload form, so the whole real pipeline runs: antivirus, text
 * extraction, retention class, audit entry. Nothing is written to the database directly.
 *
 *   npm run demo:dms               files the documents My Files does not list yet
 *   npm run demo:dms -- --dry-run  only says which ones it would file
 *
 * Safe to run again at any time: a title that is already listed is skipped. Run it about once a month (the monthly documents
 * carry the month in their title). It signs in with DEMO_EMAIL / DEMO_PASSWORD from .env, at PUBLIC_ORIGIN, like `npm run smoke`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settings } from './lib/platform.mjs';
import { sampleDocs, todayAddis } from './lib/demo-dms-docs.mjs';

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
let failed = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(`${origin}/sso/portal`, { waitUntil: 'load' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`${origin}/sso/portal**`);
  await page.waitForTimeout(2500);
  await page.getByText('Document Management', { exact: false }).first().click();
  await page.waitForURL((u) => u.pathname.startsWith('/dms'), { timeout: 90000 });
  await page.waitForTimeout(3000);

  const listed = async () => {
    await page.goto(`${origin}/dms/dashboard/files`, { waitUntil: 'load' });
    await page.waitForTimeout(4000);
    return page.locator('main').innerText();
  };
  const before = await listed();
  const todo = sampleDocs(now).filter((d) => !before.includes(d.title));
  console.log(`${todo.length} of ${sampleDocs(now).length} sample documents to file for ${email}`);

  for (const d of todo) {
    if (dryRun) {
      console.log(`  would file: ${d.title}  (${d.dept}, ${d.type}, ${d.folder})`);
      continue;
    }
    // A real PDF, rendered from the sample text, so the upload checks (type, antivirus, text extraction) see a real file.
    const pdfPage = await ctx.newPage();
    await pdfPage.setContent(`<html><body style="font-family:Arial;padding:48px;line-height:1.5"><h1>${d.title}</h1><p>${d.body}</p><p style="color:#666;margin-top:40px">Synthetic sample document for the public demo.</p></body></html>`);
    const file = path.join(work, `${d.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf`);
    fs.writeFileSync(file, await pdfPage.pdf({ format: 'A4' }));
    await pdfPage.close();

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
    await page.fill('input[name=documentDate]', todayAddis(now));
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
  if (!dryRun && todo.length) {
    const after = await listed();
    const missing = todo.filter((d) => !after.includes(d.title));
    for (const d of missing) console.error(`  NOT LISTED after upload: ${d.title}`);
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
