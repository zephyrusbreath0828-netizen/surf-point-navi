import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

// Built-output smoke check; no Supabase credentials or external API calls.
const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4188', '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
const out = '/tmp/opencode/surf-production';
try {
  await mkdir(out, { recursive: true });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview readiness timed out')), 20000);
    child.on('error', reject);
    child.on('exit', (code) => { if (code) reject(new Error(`Preview exited ${code}`)); });
    child.stdout.on('data', (chunk) => { if (String(chunk).includes('4188')) { clearTimeout(timer); resolve(); } });
  });
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    if (route.request().url().startsWith('http://127.0.0.1:4188')) return route.continue();
    return route.abort();
  });
  await page.goto('http://127.0.0.1:4188', { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'サーフポイントナビ', exact: true }).waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 4);
  const home = `${out}/home.png`;
  await page.screenshot({ path: home, fullPage: true });
  await page.getByRole('button', { name: '設定・友人', exact: true }).click();
  await page.getByRole('heading', { name: 'Supabase未設定' }).waitFor();
  assert.equal(await page.locator('footer').textContent(), 'Version v2.0.5');
  assert.equal(await page.getByText('Version v2.0.5', { exact: true }).count(), 1);
  assert.ok(((await page.locator('section[aria-label="認証デバッグ情報"] pre').textContent()) ?? '').includes('Auth State: not-configured'));
  const settings = `${out}/settings.png`;
  await page.screenshot({ path: settings, fullPage: true });
  await page.getByRole('button', { name: '標準ポイントの条件を管理', exact: true }).click();
  await page.getByRole('heading', { name: 'ポイント管理', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'ポイントを追加', exact: true }).count(), 1);
  const manage = `${out}/standard-manage.png`;
  await page.screenshot({ path: manage, fullPage: true });
  await page.getByRole('button', { name: 'ポイントを追加', exact: true }).click();
  await page.getByRole('heading', { name: 'ポイント登録', exact: true }).waitFor();
  assert(await page.getByRole('button', { name: 'この位置でポイントを登録', exact: true }).isDisabled());
  assert.deepEqual(errors, []);
  const pwaContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await pwaContext.route('**/*', (route) => route.request().url().startsWith('http://localhost:4188') ? route.continue() : route.abort());
  const pwa = await pwaContext.newPage();
  await pwa.goto('http://localhost:4188', { waitUntil: 'load' });
  await pwa.evaluate(async () => { await navigator.serviceWorker.ready; });
  await pwa.reload({ waitUntil: 'load' });
  await pwa.getByRole('heading', { name: 'サーフポイントナビ', exact: true }).waitFor();
  const cacheEvidence = await pwa.evaluate(async () => {
    const cache = await caches.open('ssn-cache-v2.0.5');
    return (await cache.keys()).map((r) => r.url);
  });
  assert(cacheEvidence.some((url) => new URL(url).pathname === '/'));
  assert(cacheEvidence.some((url) => url.includes('/assets/index-')));
  assert(!cacheEvidence.some((url) => new URL(url).origin !== 'http://localhost:4188' || new URL(url).searchParams.has('code')));
  await pwaContext.setOffline(true);
  await pwa.reload({ waitUntil: 'load' });
  await pwa.getByRole('heading', { name: 'サーフポイントナビ', exact: true }).waitFor();
  assert.equal(await pwa.getByRole('checkbox').count(), 4);
  await pwaContext.close();
  console.log(JSON.stringify({ mode: 'production-dist-unconfigured', observed: ['Built JavaScript modules load without runtime errors', 'Four source switches present', 'Settings and footer display Version v2.0.5 once per screen', 'Guest can open standard management', 'Management add opens authenticated registration', 'Guest submit disabled', 'Service worker ssn-cache-v2.0.5 cached same-origin shell/assets only; no auth-code URL or external API response', 'Installed worker reloads built application shell while browser offline'], screenshots: [home, settings, manage], cacheEvidence }, null, 2));
} finally { await browser?.close(); child.kill('SIGTERM'); }
