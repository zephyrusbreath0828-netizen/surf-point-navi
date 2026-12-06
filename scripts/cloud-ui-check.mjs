#!/usr/bin/env node
// Mocked browser integration only: no live Supabase, Google, weather, or map network.
// Run: node scripts/cloud-ui-check.mjs
// Owned outputs: this script and screenshots under /tmp/opencode (or test-results).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://127.0.0.1:4178';
const API = 'https://surf-test.supabase.co';
const KEY = 'sb_publishable_local_test_placeholder';
const OUT = resolve(process.env.CLOUD_UI_SCREENSHOT_DIR || `/tmp/opencode/cloud-ui-check-${Date.now()}`);
assert(['/tmp/opencode', resolve(ROOT, 'test-results')].some((p) => OUT === p || OUT.startsWith(p + sep)), 'Screenshot directory must be /tmp/opencode or workspace test-results');
const expect = baseExpect.configure({ timeout: 8000 });
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const IDS = {
  publicOther: '10000000-0000-4000-8000-000000000001',
  friendsOther: '10000000-0000-4000-8000-000000000002',
  ownPrivate: '10000000-0000-4000-8000-000000000003',
  ownFriends: '10000000-0000-4000-8000-000000000004',
  ownPublic: '10000000-0000-4000-8000-000000000005',
};
const NAMES = ['public-other', 'friends-other', 'own-private', 'own-friends', 'own-public'];
const LABELS = { standard: '標準ポイント', public: '公開ポイント', friends: '友人公開ポイント', private: '自分の非公開ポイント' };
const AT = '2026-01-01T00:00:00.000Z';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
const LEGACY = { id: 'legacy-device-point', name: '旧端末のテスト海岸', prefecture: '高知県', region: 'japan-shikoku', lat: 33.45, lon: 133.65, goodWind: ['N'], badWind: ['S'], goodSwell: ['S'], waveMin: 0.5, waveMax: 2, tidePreference: 'all', tideComment: '', level: 'beginner', bottom: 'sand' };
const results = [];
const screenshots = [];
let browser;
let server;
let serverLog = '';
let activeContext;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function user(uid = A) {
  return { id: uid, aud: 'authenticated', role: 'authenticated', email: `mock-${uid[0]}@example.invalid`, email_confirmed_at: AT, app_metadata: { provider: 'google', providers: ['google'] }, user_metadata: { name: `Mock ${uid[0]}` }, identities: [], created_at: AT, updated_at: AT, is_anonymous: false };
}
function session(uid = A, expired = false) {
  const now = Math.floor(Date.now() / 1000);
  const exp = expired ? now - 3600 : now + 365 * 86400;
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const token = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub: uid, role: 'authenticated', aud: 'authenticated', iss: `${API}/auth/v1`, iat: now - 7200, exp })}.${Buffer.from('not-a-real-signature').toString('base64url')}`;
  return { access_token: token, refresh_token: `fake-refresh-${uid}`, token_type: 'bearer', expires_in: exp - now, expires_at: exp, user: user(uid) };
}
function requestUid(request) {
  try {
    return JSON.parse(Buffer.from((request.headers().authorization || '').replace(/^Bearer /i, '').split('.')[1], 'base64url').toString()).sub || null;
  } catch { return null; }
}
function point(id, name, created_by, visibility, index) {
  return { id, name, created_by, visibility, prefecture: '高知県', region: 'japan-shikoku', lat: 33.4 + index * 0.04, lon: 133.4 + index * 0.06, comment: `mock-comment-${name}`, created_at: AT, updated_at: AT };
}
function nextUpdatedAt(m) {
  m.timestampSequence = (m.timestampSequence || 0) + 1;
  return new Date(Date.parse(AT) + m.timestampSequence * 1000).toISOString();
}
function model(options = {}) {
  return {
    points: [point(IDS.publicOther, NAMES[0], B, 'public', 0), point(IDS.friendsOther, NAMES[1], D, 'friends', 1), point(IDS.ownPrivate, NAMES[2], A, 'private', 2), point(IDS.ownFriends, NAMES[3], A, 'friends', 3), point(IDS.ownPublic, NAMES[4], A, 'public', 4)],
    friendships: [
      { id: '20000000-0000-4000-8000-000000000001', user_id: A, friend_id: B, status: 'pending', created_at: AT },
      { id: '20000000-0000-4000-8000-000000000002', user_id: C, friend_id: A, status: 'pending', created_at: AT },
      { id: '20000000-0000-4000-8000-000000000003', user_id: D, friend_id: A, status: 'accepted', created_at: AT },
    ],
    profiles: [A, B, C, D, E].map((id, i) => ({ id, display_name: ['テスト利用者A', '申請先B', '受信利用者C', '友人D', '検索利用者E'][i] })),
    requests: [], unexpected: [], uploads: [], pageErrors: [], forecastCalls: 0, marineCalls: 0, tiles: 0, oauth: [], failInsert: false, insertDelay: 0, tokenGate: null, revgeoCalls: [], revgeoFail: false, revgeoPrefecture: null, ...options,
  };
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}
function assertKeys(body, keys) {
  assert(body && typeof body === 'object' && !Array.isArray(body), 'Mutation body must be a JSON object');
  assert.deepEqual(Object.keys(body).sort(), [...keys].sort());
}
function mutation(m, method, resource) {
  return m.requests.filter((r) => r.method === method && r.path === `/rest/v1/${resource}`);
}
function onlyMutation(m, method, resource) {
  const found = mutation(m, method, resource);
  assert.equal(found.length, 1, `Expected exactly one ${method} ${resource}, saw ${found.length}`);
  return found[0];
}
function filtersMatch(row, url) {
  return [...url.searchParams].every(([key, val]) => !val.startsWith('eq.') || String(row[key]) === val.slice(3));
}
function allowedPoint(m, p, uid) {
  return p.visibility === 'public' || (uid && (p.created_by === uid || (p.visibility === 'friends' && m.friendships.some((f) => f.status === 'accepted' && ((f.user_id === uid && f.friend_id === p.created_by) || (f.friend_id === uid && f.user_id === p.created_by))))));
}
function weather(url, marine) {
  // Same current Tokyo date on every response; all numerical samples deterministic.
  const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const start = Date.parse(`${day}T00:00:00Z`);
  const times = Array.from({ length: 72 }, (_, i) => new Date(start + i * 3600000).toISOString().slice(0, 16));
  const values = (fn) => times.map((_, i) => fn(i));
  const latitudes = (url.searchParams.get('latitude') || '33.6').split(',');
  const longitudes = (url.searchParams.get('longitude') || '133.55').split(',');
  const entries = latitudes.map((lat, i) => ({ latitude: Number(lat), longitude: Number(longitudes[i]), timezone: 'Asia/Tokyo', utc_offset_seconds: 32400, elevation: 0, hourly: marine ? {
    time: times, wave_height: values(() => 1.2), wave_direction: values(() => 180), wave_period: values(() => 9), sea_level_height_msl: values((h) => 0.6 * Math.sin(h * Math.PI / 6)),
  } : { time: times, temperature_2m: values(() => 22), wind_speed_10m: values(() => 2), wind_direction_10m: values(() => 0) } }));
  return entries.length === 1 ? entries[0] : entries;
}
async function installRoutes(context, m) {
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN) return route.continue();
    const json = (body, status = 200, extra = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Content-Range', ...extra }, body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'access-control-allow-headers': '*' } });
    if (['api.open-meteo.com', 'marine-api.open-meteo.com'].includes(url.hostname)) {
      const marine = url.hostname.startsWith('marine-');
      marine ? m.marineCalls++ : m.forecastCalls++;
      return json(weather(url, marine));
    }
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
      // Deliberate local-font fallback; do not fetch Google-hosted fonts.
      return route.fulfill({ status: 200, contentType: 'text/css', body: '/* external fonts disabled in offline regression */' });
    }
    // v2.1.1: Nominatim逆ジオコーディングのモック（既定は徳島県を返す）
    if (url.hostname === 'nominatim.openstreetmap.org' && url.pathname === '/reverse') {
      m.revgeoCalls.push(`${url.searchParams.get('lat')},${url.searchParams.get('lon')}`);
      if (m.revgeoFail) return json({ message: 'Nominatim unavailable' }, 500);
      const prefecture = m.revgeoPrefecture ?? '徳島県';
      return json({ place_id: 1, lat: url.searchParams.get('lat'), lon: url.searchParams.get('lon'), address: { state: prefecture, country: '日本', country_code: 'jp' } });
    }
    if (url.hostname === 'tile.openstreetmap.org' || url.hostname.endsWith('.tile.openstreetmap.org')) {
      m.tiles++;
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"></svg>' });
    }
    if (url.origin !== API) {
      m.unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    let body = null;
    try { body = request.postDataJSON(); } catch { body = request.postData(); }
    const rec = { method: request.method(), path: url.pathname, query: Object.fromEntries(url.searchParams), body, uid: requestUid(request) };
    m.requests.push(rec);
    if (url.pathname.startsWith('/storage/')) {
      m.uploads.push(rec);
      return json({ message: 'Storage forbidden in this test' }, 403);
    }
    if (url.pathname === '/auth/v1/authorize') {
      m.oauth.push(rec);
      // Stop before following the Supabase -> Google redirect.
      return route.abort('blockedbyclient');
    }
    if (url.pathname === '/auth/v1/token') {
      if (m.tokenGate) await m.tokenGate.promise;
      const uid = String(body?.refresh_token || '').includes(B) ? B : A;
      return json(session(uid));
    }
    if (url.pathname === '/auth/v1/user') return json(user(rec.uid || A));
    if (url.pathname === '/auth/v1/logout') {
      if (m.logoutGate) await m.logoutGate.promise;
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
      m.logoutResponses = (m.logoutResponses || 0) + 1;
      return;
    }
    if (url.pathname === '/rest/v1/rpc/visible_profiles') {
      assertKeys(body, ['profile_ids']);
      return json(m.profiles.filter((p) => body.profile_ids.includes(p.id)));
    }
    if (url.pathname === '/rest/v1/rpc/search_profiles') {
      assertKeys(body, ['search_term']);
      // Deliberately includes self + duplicate to exercise defensive UI filtering.
      return json([m.profiles[0], m.profiles[4], m.profiles[4], m.profiles[1]]);
    }
    if (url.pathname === '/rest/v1/user_surf_points') {
      if (rec.method === 'GET') {
        if (m.readGate) await m.readGate.promise;
        if (m.failReads) return json({ code: '42501', message: 'Mock cloud revalidation denied', details: null, hint: null }, 403);
        const rows = m.points.filter((p) => allowedPoint(m, p, rec.uid) && filtersMatch(p, url));
        if ((request.headers().accept || '').includes('vnd.pgrst.object')) return json(rows[0] || null);
        return json(rows, 200, { 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' });
      }
      if (rec.method === 'POST') {
        if (m.insertDelay) await sleep(m.insertDelay);
        if (m.failInsert) return json({ code: '42501', message: 'Mock RLS denied registration', details: null, hint: null }, 403);
        if (!rec.uid || body?.created_by !== rec.uid) return json({ code: '42501', message: 'Mock owner mismatch' }, 403);
        const row = { ...body, id: body.id || `30000000-0000-4000-8000-${String(m.points.length + 1).padStart(12, '0')}`, created_at: AT, updated_at: AT };
        m.points.push(row);
        return json(row, 201, { 'content-range': '0-0/1', location: `/rest/v1/user_surf_points?id=eq.${row.id}` });
      }
      const rows = m.points.filter((p) => p.created_by === rec.uid && filtersMatch(p, url));
      if (rec.method === 'PATCH') {
        // filtersMatch includes updated_at: a stale editor must mutate zero rows.
        rows.forEach((p) => Object.assign(p, body, { updated_at: nextUpdatedAt(m) }));
        // PATCH maybeSingle requests array JSON; the actual SDK maps [] to null.
        const objectAccept = (request.headers().accept || '').includes('vnd.pgrst.object');
        if (!rows.length) return objectAccept
          ? json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: 'The result contains 0 rows', hint: null }, 406)
          : json([], 200, { 'content-range': '*/0' });
        return json(objectAccept ? rows[0] : rows, 200, { 'content-range': '0-0/1' });
      }
      if (rec.method === 'DELETE') {
        m.points = m.points.filter((p) => !rows.includes(p));
        return json(rows.map(({ id }) => ({ id })), 200, { 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' });
      }
    }
    if (url.pathname === '/rest/v1/friendships') {
      const rows = m.friendships.filter((f) => rec.uid && (f.user_id === rec.uid || f.friend_id === rec.uid) && filtersMatch(f, url));
      if (rec.method === 'GET') return json(rows, 200, { 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' });
      if (rec.method === 'POST') {
        if (body?.user_id !== rec.uid) return json({ message: 'Mock owner mismatch' }, 403);
        m.friendships.push({ ...body, id: `40000000-0000-4000-8000-${String(m.friendships.length + 1).padStart(12, '0')}`, created_at: AT });
        return route.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/1' } });
      }
      if (rec.method === 'PATCH') {
        const incoming = rows.filter((f) => f.friend_id === rec.uid && f.status === 'pending');
        incoming.forEach((f) => Object.assign(f, body));
        return json(incoming.map(({ id }) => ({ id })), 200, { 'content-range': incoming.length ? `0-${incoming.length - 1}/${incoming.length}` : '*/0' });
      }
      if (rec.method === 'DELETE') {
        m.friendships = m.friendships.filter((f) => !rows.includes(f));
        return json(rows.map(({ id }) => ({ id })));
      }
    }
    if (url.pathname === '/rest/v1/profiles' && rec.method === 'PATCH') {
      const row = m.profiles.find((p) => p.id === rec.uid && filtersMatch(p, url));
      if (row) Object.assign(row, body);
      return row ? json({ id: row.id }) : json({ message: 'No owned profile' }, 403);
    }
    m.unexpected.push(`${rec.method} ${url.pathname}`);
    return json({ message: 'Unimplemented mock endpoint' }, 501);
  });
  await context.routeWebSocket('**', (ws) => {
    const url = new URL(ws.url());
    if (url.hostname === '127.0.0.1' && url.port === '4178') ws.connectToServer();
    else { m.unexpected.push(`WebSocket ${url.origin}${url.pathname}`); ws.close(); }
  });
}
async function fixture({ uid = A, expired = false, legacy = false, ...options } = {}) {
  const m = model(options);
  const context = await browser.newContext({ viewport: { width: 430, height: 932 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block', reducedMotion: 'reduce' });
  activeContext = context;
  const initialSession = uid ? session(uid, expired) : null;
  await context.addInitScript(({ initialSession, legacyPoint, at, origin }) => {
    if (location.origin !== origin) return; // about:blank / aborted OAuth documents have no storage access.
    if (sessionStorage.getItem('cloud-ui-seeded')) return;
    sessionStorage.setItem('cloud-ui-seeded', '1');
    if (initialSession) localStorage.setItem('sb-surf-test-auth-token', JSON.stringify(initialSession));
    if (legacyPoint) {
      localStorage.setItem('ssn.points.v2', JSON.stringify([legacyPoint]));
      localStorage.setItem('ssn.usermeta.v1', JSON.stringify({ [legacyPoint.id]: { createdAt: Date.parse(at), comment: '旧端末のコメント' } }));
    }
  }, { initialSession, legacyPoint: legacy ? LEGACY : null, at: AT, origin: ORIGIN });
  context.on('page', (p) => {
    p.on('pageerror', (error) => m.pageErrors.push(error.message));
    p.on('framenavigated', (frame) => {
      if (frame === p.mainFrame()) { m.navigations ??= []; m.navigations.push(frame.url()); }
    });
    p.on('dialog', (dialog) => {
      m.dialogs ??= [];
      m.dialogs.push(dialog.message());
      const accept = m.acceptDialogs !== false;
      void (accept ? dialog.accept() : dialog.dismiss());
    });
  });
  await installRoutes(context, m);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'サーフポイントナビ', exact: true })).toBeVisible();
  return { context, page, m };
}
async function ready(f, guest = false) {
  await expect(f.page.getByRole('status').filter({ hasText: guest ? 'ゲスト：' : 'ログイン中：' })).toBeVisible();
  await expect.poll(() => f.m.forecastCalls).toBeGreaterThan(0);
  await expect.poll(() => f.m.marineCalls).toBeGreaterThan(0);
  await expect(f.page.getByText('予報を取得できませんでした', { exact: true })).toHaveCount(0);
}
async function tab(page, name) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
}
const homeSearch = (page) => page.getByPlaceholder('ポイント名・都道府県で検索(例: 生見 / 徳島)');
async function resultCount(page, count) {
  await expect(page.locator('main p').filter({ hasText: /^検索結果\s*\d+件/ })).toContainText(new RegExp(`検索結果\\s*${count}件`));
}
async function cloudOnly(f) {
  await ready(f);
  await f.page.getByRole('checkbox', { name: LABELS.standard, exact: true }).uncheck();
  await resultCount(f.page, 5);
}
async function settings(f) {
  await ready(f);
  await tab(f.page, '設定・友人');
  await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('テスト利用者A');
  await expect(f.page.getByRole('button', { name: '最新の情報に更新', exact: true })).toBeEnabled();
}
async function mypoints(f) {
  await ready(f);
  await tab(f.page, 'マイポイント');
  await expect(f.page.getByRole('heading', { name: 'マイポイント', exact: true })).toBeVisible();
  await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('3件');
}
async function capture(page, name) {
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  const viewportPath = resolve(OUT, `${name}-viewport.png`);
  await page.screenshot({ path: viewportPath, fullPage: false, animations: 'disabled' });
  console.log(`VIEWPORT_SCREENSHOT ${name}: ${viewportPath}`);
  screenshots.push(path, viewportPath);
  console.log(`SCREENSHOT ${name}: ${path}`);
  return path;
}
async function mapNames(page, expected) {
  const chips = page.locator('button').filter({ hasText: /^(public-other|friends-other|own-private|own-friends|own-public)$/ });
  await expect(chips).toHaveCount(expected.length);
  assert.deepEqual((await chips.allTextContents()).map((s) => s.trim()).sort(), [...expected].sort());
  await expect(page.locator('.leaflet-marker-pane .leaflet-marker-icon')).toHaveCount(expected.length);
}
async function friendSearch(f) {
  await settings(f);
  await f.page.getByLabel('ニックネームで検索', { exact: true }).fill('  検索  ');
  await f.page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(f.page.getByRole('status').filter({ hasText: '2件の検索結果' })).toBeVisible();
}
async function fillRegister(f, { name = 'browser-map-point', photo = false } = {}) {
  await ready(f);
  await tab(f.page, '登録');
  await expect(f.page.getByRole('radio', { name: '自分のみ', exact: true })).toBeChecked();
  if (photo) {
    await f.page.getByRole('radio', { name: /写真から登録/ }).check();
    await f.page.locator('input[type=file]').setInputFiles({ name: 'local-only.png', mimeType: 'image/png', buffer: PNG });
    await expect(f.page.getByText('GPS情報を取得できませんでした', { exact: false })).toBeVisible();
    await expect(f.page.getByAltText('選択した写真')).toBeVisible();
  }
  const map = f.page.locator('.leaflet-container');
  await expect(map).toBeVisible();
  await map.click({ position: { x: 175, y: 90 } });
  await expect(f.page.getByText('地図で選択した位置:', { exact: false })).toBeVisible();
  await f.page.getByLabel('ポイント名(必須)', { exact: true }).fill(name);
  await f.page.getByRole('combobox', { name: /^地方区分/ }).selectOption('japan-shikoku');
  await f.page.getByRole('combobox', { name: /^都道府県/ }).selectOption('高知県');
  await f.page.getByRole('textbox', { name: /^コメント\(任意\)/ }).fill('  browser-only-comment  ');
  await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeEnabled();
  return { name, comment: 'browser-only-comment' };
}
async function switchAccount(f, uid = B) {
  // Exercise the real SDK setSession + cross-tab BroadcastChannel, not app internals.
  const control = await f.context.newPage();
  await control.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
  await control.evaluate(async (s) => {
    const { supabase } = await import('/src/lib/supabase.ts');
    const { error } = await supabase.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
    if (error) throw new Error(error.message);
  }, session(uid));
  return control;
}
function assertSafeTraffic(m) {
  assert.deepEqual(m.unexpected, [], 'Unexpected network was blocked');
  assert.deepEqual(m.uploads, [], 'No storage request is allowed');
  assert.deepEqual(m.pageErrors, [], 'Browser runtime errors');
  const inspect = (v) => {
    if (!v || typeof v !== 'object') return;
    for (const [key, val] of Object.entries(v)) {
      assert(!/(photo|image|base64|file_data|data_url|bucket)/i.test(key), `Image-related mutation field: ${key}`);
      if (typeof val === 'string') assert(!/^data:image\//i.test(val), 'Image data in mutation');
      inspect(val);
    }
  };
  for (const r of m.requests.filter((r) => ['POST', 'PATCH', 'DELETE'].includes(r.method) && r.path.startsWith('/rest/'))) inspect(r.body);
}
async function check(name, fn, options = {}) {
  const start = Date.now();
  let f;
  try {
    f = await fixture(options);
    const evidence = await fn(f);
    assertSafeTraffic(f.m);
    results.push({ name, status: 'passed', ms: Date.now() - start, evidence });
    console.log(`PASS ${String(results.length).padStart(2, '0')} ${name} — ${evidence}`);
  } catch (error) {
    results.push({ name, status: 'failed', ms: Date.now() - start, error: error.stack || String(error) });
    console.error(`FAIL ${String(results.length).padStart(2, '0')} ${name}\n${error.stack || error}`);
    if (f) {
      console.error(`DIAGNOSTIC ${JSON.stringify({ unexpected: f.m.unexpected, pageErrors: f.m.pageErrors, navigations: f.m.navigations, body: (await f.page.locator('body').innerText().catch(() => '')).slice(0, 3500), lastRequests: f.m.requests.slice(-8) })}`);
      await capture(f.page, `failure-${String(results.length).padStart(2, '0')}`).catch((e) => console.error(`Screenshot unavailable: ${e.message}`));
    }
  } finally {
    f?.m.tokenGate?.resolve();
    f?.m.readGate?.resolve();
    f?.m.logoutGate?.resolve();
    await activeContext?.close().catch(() => {});
    activeContext = null;
  }
}
async function portInUse() {
  return new Promise((resolve) => {
    const c = createConnection({ host: '127.0.0.1', port: 4178 });
    c.once('connect', () => { c.destroy(); resolve(true); });
    c.once('error', () => resolve(false));
  });
}
async function startServer(configured = true) {
  assert(!(await portInUse()), 'Port 4178 already in use; refusing to reuse or kill an unowned server');
  serverLog = '';
  server = spawn('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '4178', '--strictPort'], {
    cwd: ROOT,
    env: { ...process.env, VITE_SUPABASE_URL: configured ? API : '', VITE_SUPABASE_PUBLISHABLE_KEY: configured ? KEY : '', VITE_SUPABASE_ANON_KEY: '', BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own a process group so npm AND its Vite child are cleaned up together.
    detached: process.platform !== 'win32',
  });
  let spawnError;
  server.on('error', (error) => { spawnError = error; });
  const collect = (chunk) => { serverLog = (serverLog + chunk.toString()).slice(-20000); };
  server.stdout.on('data', collect);
  server.stderr.on('data', collect);
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (spawnError) throw spawnError;
    if (server.exitCode !== null) throw new Error(`Vite exited ${server.exitCode}: ${serverLog}`);
    if (serverLog.includes('http://127.0.0.1:4178')) {
      try {
        const response = await fetch(ORIGIN);
        if (response.ok) { console.log(`SERVER ready ${ORIGIN}; cloud=${configured ? 'fake configured' : 'unconfigured'}; pid=${server.pid}`); return; }
      } catch { /* wait for listener */ }
    }
    await sleep(100);
  }
  throw new Error(`Vite readiness timed out: ${serverLog}`);
}
async function stopServer() {
  if (!server) return;
  const proc = server;
  server = null;
  const kill = (signal) => {
    try { process.platform === 'win32' ? proc.kill(signal) : process.kill(-proc.pid, signal); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  };
  kill('SIGTERM');
  for (let i = 0; i < 40; i++) {
    if (!(await portInUse())) return;
    await sleep(50);
  }
  kill('SIGKILL');
  for (let i = 0; i < 20 && await portInUse(); i++) await sleep(50);
  assert(!(await portInUse()), 'Owned Vite did not release port 4178');
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await browser?.close().catch(() => {});
  await stopServer();
  process.exit(130);
});

async function main() {
  await mkdir(OUT, { recursive: true });
  console.log('MODE mocked-browser-integration; NOT live Supabase/Google/RLS verification; all nonlocal requests intercepted.');
  console.log(`ARTIFACT_DIR ${OUT}`);
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  // Restart the same owned Vite child for a real env-unconfigured fallback; no source rewriting.
  await startServer(false);
  await check('unconfigured guest retains exactly 420 standard points', async ({ page, m }) => {
    await expect(page.getByRole('status').filter({ hasText: 'クラウド未設定：' })).toBeVisible();
    await resultCount(page, 420);
    await tab(page, '設定・友人');
    await expect(page.getByRole('heading', { name: 'Supabase未設定', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Googleでログイン', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '標準ポイントの条件を管理', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ポイント管理', exact: true })).toBeVisible();
    assert.equal(m.requests.length, 0);
    return 'real empty Vite env: 420 results, Supabase未設定, guest standard management accessible, zero Supabase requests';
  }, { uid: null });
  await stopServer();
  await startServer(true);

  await check('auth loading is visible before delayed session refresh resolves', async (f) => {
    await expect.poll(() => f.m.requests.filter((r) => r.path === '/auth/v1/token').length).toBeGreaterThan(0);
    await tab(f.page, '設定・友人');
    await expect(f.page.getByRole('status').filter({ hasText: 'ログイン状態を確認中…' })).toBeVisible();
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveCount(0);
    f.m.tokenGate.resolve();
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('テスト利用者A');
    return 'expired fake JWT held at /auth/v1/token: loading -> account A';
  }, { expired: true, tokenGate: deferred() });

  await check('photo EXIF GPS plots marker at photo coordinates (debug panels hidden for users)', async (f) => {
    await ready(f);
    await tab(f.page, '登録');
    await f.page.getByRole('radio', { name: /写真から登録/ }).check();
    const logs = [];
    f.page.on('console', (msg) => logs.push(msg.text()));
    await f.page.setInputFiles('#photo-input', resolve('scripts/fixtures/gps-photo.jpg'));
    await expect(f.page.locator('.ssn-marker')).toHaveCount(1);
    await expect(f.page.getByText('写真のEXIFから位置を取得しました')).toBeVisible();
    await expect(f.page.getByText('GPS取得成功 都道府県 徳島県 地方区分 四国 を自動設定しました。')).toBeVisible();
    // v2.1.3: 通常表示では調査用パネル・詳細解析を表示しない（内部処理は維持）
    await expect(f.page.getByLabel('EXIF診断表示')).toHaveCount(0);
    await expect(f.page.getByLabel('Reverse Geocode診断表示')).toHaveCount(0);
    assert(logs.some((t) => t.includes('[EXIF-GPS]') && t.includes('33.525')), `console log must carry full EXIF dump: ${logs.join(' | ')}`);
    // GPS無しJPEG: 簡潔な失敗表示のみ＋マーカー無し
    await f.page.setInputFiles('#photo-input', resolve('scripts/fixtures/no-gps-photo.jpg'));
    await expect(f.page.getByText('GPS情報を取得できませんでした')).toBeVisible();
    await expect(f.page.getByText('ファイル形式:', { exact: false })).toHaveCount(0);
    await expect(f.page.locator('.ssn-marker')).toHaveCount(0);
    // HEIC: 同様に簡潔表示
    await f.page.setInputFiles('#photo-input', resolve('scripts/fixtures/gps-photo.heic'));
    await expect(f.page.getByText('GPS情報を取得できませんでした')).toBeVisible();
    await expect(f.page.locator('.ssn-marker')).toHaveCount(0);
    return 'GPS JPEG -> marker + auto-filled 徳島県/四国; no-GPS/HEIC -> concise failure only; EXIF/Reverse Geocode debug panels hidden';
  });

  await check('current-location method fetches geolocation and plots marker (default method)', async (f) => {
    await f.context.grantPermissions(['geolocation'], { origin: ORIGIN });
    await f.context.setGeolocation({ latitude: 33.525123, longitude: 134.288456, accuracy: 10 });
    await ready(f);
    await tab(f.page, '登録');
    // v2.1.0: 現在地から登録がデフォルト選択
    await expect(f.page.getByRole('radio', { name: /現在地から登録/ })).toBeChecked();
    await f.page.getByRole('button', { name: '📍 現在地を取得', exact: true }).click();
    await expect(f.page.getByText('現在地のGPSから位置を取得しました')).toBeVisible();
    await expect(f.page.locator('.ssn-marker')).toHaveCount(1);
    await expect(f.page.getByText('Latitude: 33.525123  Longitude: 134.288456')).toBeVisible();
    // v2.1.1: 逆ジオコーディングで都道府県・地方区分が自動入力される
    await expect.poll(() => f.m.revgeoCalls.length).toBe(1);
    await expect(f.page.getByText('GPS取得成功 都道府県 徳島県 地方区分 四国 を自動設定しました。')).toBeVisible();
    await expect(f.page.getByRole('combobox', { name: /^地方区分/ })).toHaveValue('japan-shikoku');
    await expect(f.page.getByRole('combobox', { name: /^都道府県/ })).toHaveValue('徳島県');
    return 'geolocation mock 33.525123/134.288456 -> success notice + marker + reverse-geocoded 徳島県/四国 auto-filled; method radio defaults to current-location';
  });

  await check('reverse geocoding falls back to prefecture boundary lookup when Nominatim fails (photo flow)', async (f) => {
    await ready(f);
    await tab(f.page, '登録');
    await f.page.getByRole('radio', { name: /写真から登録/ }).check();
    // Nominatimを500で落とす → 都道府県境界判定フォールバック（EXIF座標 33.525/134.288 は海域→最寄り海岸線の高知県へスナップ）
    await f.page.setInputFiles('#photo-input', resolve('scripts/fixtures/gps-photo.jpg'));
    await expect(f.page.getByText('GPS取得成功 都道府県 高知県 地方区分 四国 を自動設定しました。')).toBeVisible();
    await expect(f.page.getByRole('combobox', { name: /^地方区分/ })).toHaveValue('japan-shikoku');
    await expect(f.page.getByRole('combobox', { name: /^都道府県/ })).toHaveValue('高知県');
    // v2.1.3: 詳細診断は通常表示では出ない
    await expect(f.page.getByLabel('Reverse Geocode診断表示')).toHaveCount(0);
    // 県・地方は自動入力済み。ポイント名のみ入力すれば登録可能
    await f.page.getByLabel('ポイント名(必須)', { exact: true }).fill('fallback-auto-point');
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeEnabled();
    return 'Nominatim 500 -> boundary fallback auto-filled 高知県/四国 from EXIF coords; debug panel hidden; submit enabled';
  }, { revgeoFail: true });

  await check('reverse geocoding failure shows concise message and manual entry works (overseas coords)', async (f) => {
    await f.context.grantPermissions(['geolocation'], { origin: ORIGIN });
    await f.context.setGeolocation({ latitude: 21.3069, longitude: -157.8583, accuracy: 10 }); // ホノルル
    await ready(f);
    await tab(f.page, '登録');
    // Nominatimを500で落とす → 境界判定でも日本国外 → 簡潔な失敗表示（詳細は非表示）
    await f.page.getByRole('button', { name: '📍 現在地を取得', exact: true }).click();
    await expect(f.page.getByText('都道府県を自動判定できませんでした。手動で選択してください。')).toBeVisible();
    await expect(f.page.getByText('逆ジオコーディング失敗')).toHaveCount(0);
    await expect(f.page.getByLabel('Reverse Geocode診断表示')).toHaveCount(0);
    // ユーザーは手入力で修正・登録可能
    await f.page.getByLabel('ポイント名(必須)', { exact: true }).fill('manual-overseas');
    await f.page.getByRole('combobox', { name: /^地方区分/ }).selectOption('japan-shikoku');
    await f.page.getByRole('combobox', { name: /^都道府県/ }).selectOption('徳島県');
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeEnabled();
    return 'overseas coords + Nominatim 500 -> concise failure notice + manual entry enables submit (detailed debug hidden)';
  }, { revgeoFail: true });

  await check('?debug restores the retained diagnostic panels for troubleshooting', async (f) => {
    await f.page.goto(`${ORIGIN}/?debug`, { waitUntil: 'domcontentloaded' });
    await ready(f);
    await tab(f.page, '登録');
    await f.page.getByRole('radio', { name: /写真から登録/ }).check();
    await f.page.setInputFiles('#photo-input', resolve('scripts/fixtures/gps-photo.jpg'));
    // Nominatim 500 → フォールバック成功。DEBUG_MODEでは診断パネルが復帰する
    await expect(f.page.getByText('GPS取得成功 都道府県 高知県 地方区分 四国 を自動設定しました。')).toBeVisible();
    await expect(f.page.getByText('判定方法: 都道府県境界判定フォールバック', { exact: false })).toBeVisible();
    const exifDbg = f.page.getByLabel('EXIF診断表示');
    await expect(exifDbg).toContainText('Detection: SUCCESS');
    await expect(exifDbg).toContainText('Map Center: 33.52512');
    const dbg = f.page.getByLabel('Reverse Geocode診断表示');
    await expect(dbg).toContainText('Reverse Geocode URL: https://nominatim.openstreetmap.org/reverse');
    await expect(dbg).toContainText('HTTP Status: 500');
    await expect(dbg).toContainText('Response JSON: {"message":"Nominatim unavailable"}');
    await expect(dbg).toContainText('Prefecture Result: 高知県');
    await expect(dbg).toContainText('Region Result: 四国');
    await expect(dbg).toContainText('Source: 境界判定フォールバック');
    return '?debug query -> EXIF Debug + Reverse Geocode Debug panels visible again (fallback success, HTTP 500 recorded)';
  }, { revgeoFail: true });

  await check('map tap reverse-geocodes the tapped point (method 3)', async (f) => {
    await ready(f);
    await tab(f.page, '登録');
    await f.page.getByRole('radio', { name: /地図から登録/ }).check();
    const map = f.page.locator('.leaflet-container');
    await expect(map).toBeVisible();
    await map.click({ position: { x: 175, y: 90 } });
    await expect(f.page.locator('.ssn-marker')).toHaveCount(1);
    await expect(f.page.getByText('GPS取得成功 都道府県 徳島県 地方区分 四国 を自動設定しました。')).toBeVisible();
    await expect(f.page.getByRole('combobox', { name: /^都道府県/ })).toHaveValue('徳島県');
    return 'map tap -> marker + reverse-geocoded 徳島県/四国 auto-filled (method: 地図から登録)';
  });

  await check('current-location failure shows permission guidance message', async (f) => {
    await ready(f);
    await tab(f.page, '登録');
    // 権限を拒否した状態（未許可）では Chromium は PERMISSION_DENIED を返す
    await f.page.getByRole('button', { name: '📍 現在地を取得', exact: true }).click();
    await expect(f.page.getByText('位置情報の取得に失敗しました')).toBeVisible();
    await expect(f.page.getByText('位置情報取得に失敗しました。ブラウザの位置情報利用を許可してください。')).toHaveCount(0);
    await expect(f.page.locator('.ssn-marker')).toHaveCount(0);
    return 'denied geolocation -> concise "位置情報の取得に失敗しました" + no marker (debug detail hidden)';
  });

  await check('configured anonymous LoginNotice gates mypoints and registration', async (f) => {
    await ready(f, true);
    await resultCount(f.page, 422);
    await tab(f.page, '設定・友人');
    await f.page.getByRole('button', { name: '標準ポイントの条件を管理', exact: true }).click();
    await expect(f.page.getByRole('heading', { name: 'ポイント管理', exact: true })).toBeVisible();
    await tab(f.page, 'マイポイント');
    await expect(f.page.getByRole('heading', { name: '見るだけなら、ログイン不要', exact: true })).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'own-privateを編集', exact: true })).toHaveCount(0);
    await tab(f.page, '登録');
    await expect(f.page.getByRole('button', { name: 'Googleでログイン', exact: true })).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeDisabled();
    await expect(f.page.getByRole('radio', { name: '自分のみ', exact: true })).toBeDisabled();
    return '422 standard/public results; login notice; guest registration disabled';
  }, { uid: null });

  await check('Google OAuth initiation is intercepted before redirect', async (f) => {
    await ready(f, true);
    await tab(f.page, '設定・友人');
    await f.page.getByRole('button', { name: 'Googleでログイン', exact: true }).click();
    await expect.poll(() => f.m.oauth.length).toBe(1);
    assert.equal(f.m.oauth[0].query.provider, 'google');
    assert.equal(new URL(f.m.oauth[0].query.redirect_to).origin, ORIGIN);
    assert.equal(f.m.oauth[0].query.prompt, 'select_account');
    return '/auth/v1/authorize provider=google, local redirect, blocked before Google';
  }, { uid: null });

  await check('authenticated home loads five cloud fixtures and real batch-shaped weather', async (f) => {
    await ready(f);
    await resultCount(f.page, 425);
    await cloudOnly(f);
    for (const name of NAMES) await expect(f.page.getByRole('button').filter({ hasText: name }).first()).toBeVisible();
    await expect.poll(async () => f.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('ssn.cache.v1') || '{"data":{}}').data).length)).toBe(420);
    await capture(f.page, 'home');
    return `425 total -> 5 cloud; 420 standard forecasts cached; forecast=${f.m.forecastCalls}, marine=${f.m.marineCalls}`;
  });

  for (const source of ['private', 'friends', 'public']) {
    await check(`${source} source toggles affect both home results and map markers`, async (f) => {
      await cloudOnly(f);
      await tab(f.page, '地図');
      await mapNames(f.page, NAMES);
      await tab(f.page, 'ホーム');
      await f.page.getByRole('checkbox', { name: LABELS[source], exact: true }).uncheck();
      const removed = source === 'private' ? ['own-private'] : source === 'friends' ? ['friends-other', 'own-friends'] : ['public-other', 'own-public'];
      const kept = NAMES.filter((n) => !removed.includes(n));
      await resultCount(f.page, kept.length);
      for (const name of removed) await expect(f.page.getByRole('button').filter({ hasText: name })).toHaveCount(0);
      await tab(f.page, '地図');
      await mapNames(f.page, kept);
      await tab(f.page, 'ホーム');
      await f.page.getByRole('checkbox', { name: LABELS[source], exact: true }).check();
      await resultCount(f.page, 5);
      return `home/map 5 -> ${kept.length} -> home 5; removed ${removed.join(', ')}`;
    });
  }

  await check('nonowner detail shows author and visibility but no edit control', async (f) => {
    await cloudOnly(f);
    await homeSearch(f.page).fill('public-other');
    await f.page.getByRole('button').filter({ hasText: 'public-other' }).last().click();
    await expect(f.page.getByRole('heading', { name: 'public-other', exact: true })).toBeVisible();
    await expect(f.page.getByText('申請先Bさん', { exact: false })).toBeVisible();
    await expect(f.page.getByText('mock-comment-public-other', { exact: true })).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'マイポイントを編集', exact: true })).toHaveCount(0);
    assert.equal(mutation(f.m, 'PATCH', 'user_surf_points').length, 0);
    return 'public-other by B; comment visible; no edit and zero PATCH';
  });

  await check('mypoints contains only the three owned rows', async (f) => {
    await mypoints(f);
    for (const name of ['own-private', 'own-friends', 'own-public']) await expect(f.page.getByRole('heading', { name, exact: true })).toBeVisible();
    for (const name of ['public-other', 'friends-other']) await expect(f.page.getByRole('heading', { name, exact: true })).toHaveCount(0);
    await capture(f.page, 'mypoints');
    return '3 owned rows, 0 nonowned rows in mypoints';
  });

  await check('own detail edit link opens the correct cloud form', async (f) => {
    await mypoints(f);
    await f.page.getByRole('button', { name: 'own-privateの詳細を開く', exact: true }).click();
    await expect(f.page.getByRole('heading', { name: 'own-private', exact: true })).toBeVisible();
    await f.page.getByRole('button', { name: 'マイポイントを編集', exact: true }).click();
    const form = f.page.getByRole('form', { name: 'ポイントを編集', exact: true });
    await expect(form.getByRole('textbox', { name: /ポイント名/ })).toHaveValue('own-private');
    await expect(form.getByRole('radio', { name: '自分のみ', exact: true })).toBeChecked();
    return 'own-private detail -> prefilled mypoints editor, private checked';
  });

  await check('owned name comment visibility edit persists with exact safe PATCH', async (f) => {
    await mypoints(f);
    await f.page.getByRole('button', { name: 'own-privateを編集', exact: true }).click();
    const form = f.page.getByRole('form', { name: 'ポイントを編集', exact: true });
    await form.getByRole('textbox', { name: /ポイント名/ }).fill('  edited-own-point  ');
    await form.getByRole('textbox', { name: 'コメント', exact: true }).fill('  edited-safe-comment  ');
    await form.getByRole('radio', { name: '友人のみ', exact: true }).check();
    await form.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(f.page.getByRole('heading', { name: 'edited-own-point', exact: true })).toBeVisible();
    const req = onlyMutation(f.m, 'PATCH', 'user_surf_points');
    assert.deepEqual(req.body, { name: 'edited-own-point', comment: 'edited-safe-comment', visibility: 'friends' });
    assert.equal(req.query.id, `eq.${IDS.ownPrivate}`);
    assert.equal(req.query.created_by, `eq.${A}`);
    assert.equal(req.query.updated_at, `eq.${AT}`, 'Optimistic update must include the original row version');
    assert.notEqual(f.m.points.find((p) => p.id === IDS.ownPrivate).updated_at, AT, 'Mock server must advance updated_at on successful PATCH');
    await f.page.reload({ waitUntil: 'domcontentloaded' });
    await ready(f);
    await tab(f.page, 'マイポイント');
    await f.page.getByRole('button', { name: 'edited-own-pointを編集', exact: true }).click();
    await expect(form.getByRole('textbox', { name: 'コメント', exact: true })).toHaveValue('edited-safe-comment');
    await expect(form.getByRole('radio', { name: '友人のみ', exact: true })).toBeChecked();
    return 'exact 3-field PATCH filtered by id + created_by; reload preserved edited values';
  });

  await check('friend search trims RPC input and excludes self and duplicate profiles', async (f) => {
    await friendSearch(f);
    const req = onlyMutation(f.m, 'POST', 'rpc/search_profiles');
    assert.deepEqual(req.body, { search_term: '検索' });
    await expect(f.page.getByRole('button', { name: '検索利用者Eに友人申請', exact: true })).toHaveCount(1);
    await expect(f.page.getByText('申請済み', { exact: true })).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'テスト利用者Aに友人申請', exact: true })).toHaveCount(0);
    // v2.0.5: the debug panel intentionally shows the user's OWN email; exclude it
    // from the leak check (the invariant: no OTHER user's email may render).
    const debugText = await f.page.locator('section[aria-label="認証デバッグ情報"] pre').last().textContent().catch(() => '');
    const bodyText = (await f.page.locator('body').innerText()).replace(debugText ?? '', '');
    assert(!bodyText.includes('@example.invalid'));
    return 'RPC {search_term:検索}; 4 mock rows -> 2 results, no self/duplicate/email';
  });

  await check('friend request sends exact pending relationship and updates UI', async (f) => {
    await friendSearch(f);
    await f.page.getByRole('button', { name: '検索利用者Eに友人申請', exact: true }).click();
    await expect(f.page.getByRole('button', { name: '検索利用者Eに友人申請', exact: true })).toHaveCount(0);
    await expect(f.page.getByRole('button', { name: '検索利用者Eとの申請を取り消す', exact: true })).toBeEnabled();
    const req = onlyMutation(f.m, 'POST', 'friendships');
    assert.deepEqual(req.body, { user_id: A, friend_id: E, status: 'pending' });
    assert.equal(f.m.friendships.filter((r) => r.user_id === A && r.friend_id === E).length, 1);
    return 'one POST {user_id:A, friend_id:E, status:pending}; cancel-pending control visible';
  });

  for (const [status, verb] of [['accepted', '承認'], ['rejected', '拒否']]) {
    await check(`incoming friend request ${status} uses recipient-scoped PATCH`, async (f) => {
      await settings(f);
      await f.page.getByRole('button', { name: `受信利用者Cの友人申請を${verb}`, exact: true }).click();
      await expect(f.page.getByRole('button', { name: `受信利用者Cの友人申請を${verb}`, exact: true })).toHaveCount(0);
      const req = onlyMutation(f.m, 'PATCH', 'friendships');
      assert.deepEqual(req.body, { status });
      assert.equal(req.query.id, 'eq.20000000-0000-4000-8000-000000000002');
      assert.equal(req.query.friend_id, `eq.${A}`);
      assert.equal(req.query.status, 'eq.pending');
      const list = f.page.locator('section').filter({ has: f.page.getByRole('heading', { name: status === 'accepted' ? /承認済みの友人/ : /拒否済みの申請/ }) });
      await expect(list.getByText('受信利用者C', { exact: true })).toBeVisible();
      return `PATCH {status:${status}}, id + friend_id:A + status:pending; moved to matching list`;
    });
  }

  await check('own deletion requires confirmation and owner-filtered DELETE', async (f) => {
    await mypoints(f);
    await f.page.getByRole('button', { name: 'own-publicを削除', exact: true }).click();
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('2件');
    await expect(f.page.getByRole('heading', { name: 'own-public', exact: true })).toHaveCount(0);
    const req = onlyMutation(f.m, 'DELETE', 'user_surf_points');
    assert.equal(req.query.id, `eq.${IDS.ownPublic}`);
    assert.equal(req.query.created_by, `eq.${A}`);
    assert.equal(req.body, null);
    assert(f.m.dialogs.some((s) => s.includes('own-public') && s.includes('取り消せません')));
    await tab(f.page, 'ホーム');
    await homeSearch(f.page).fill('own-public');
    await resultCount(f.page, 0);
    return 'confirmation observed, DELETE id + created_by:A, mypoints 3 -> 2, home 0 matches';
  });

  await check('registration defaults private and cannot submit before coordinates', async (f) => {
    await ready(f);
    await tab(f.page, '登録');
    await expect(f.page.getByRole('radio', { name: '自分のみ', exact: true })).toBeChecked();
    await expect(f.page.getByRole('radio', { name: '友人のみ', exact: true })).not.toBeChecked();
    await expect(f.page.getByRole('radio', { name: '全体公開', exact: true })).not.toBeChecked();
    await f.page.getByLabel('ポイント名(必須)', { exact: true }).fill('no-coordinates');
    await f.page.getByRole('combobox', { name: /^地方区分/ }).selectOption('japan-shikoku');
    await f.page.getByRole('combobox', { name: /^都道府県/ }).selectOption('高知県');
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeDisabled();
    assert.equal(mutation(f.m, 'POST', 'user_surf_points').length, 0);
    return 'private only selected; filled metadata without coordinates still disabled, zero inserts';
  });

  await check('map registration posts only metadata and discards local photo after success', async (f) => {
    const input = await fillRegister(f, { photo: true });
    const coords = (await f.page.getByText('地図で選択した位置:', { exact: false }).innerText()).match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
    assert(coords, 'Displayed map coordinates must be readable');
    await f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true }).click();
    await expect(f.page.getByText('Supabaseへの保存が完了しました。ホーム・地図・ランキングは同期後に反映されます。', { exact: true })).toBeVisible();
    const req = onlyMutation(f.m, 'POST', 'user_surf_points');
    assertKeys(req.body, ['created_by', 'name', 'prefecture', 'region', 'lat', 'lon', 'comment', 'visibility']);
    assert.deepEqual({ ...req.body, lat: 0, lon: 0 }, { created_by: A, name: input.name, prefecture: '高知県', region: 'japan-shikoku', lat: 0, lon: 0, comment: input.comment, visibility: 'private' });
    assert(Math.abs(req.body.lat - Number(coords[1])) < 0.00001);
    assert(Math.abs(req.body.lon - Number(coords[2])) < 0.00001);
    await expect(f.page.getByAltText('選択した写真')).toHaveCount(0);
    await expect(f.page.getByLabel('ポイント名(必須)', { exact: true })).toHaveValue('');
    await tab(f.page, 'マイポイント');
    await expect(f.page.getByRole('heading', { name: input.name, exact: true })).toBeVisible();
    return 'real map click; exact 8 metadata fields + matching coordinates; no upload; photo cleared; owned row visible';
  });

  await check('async registration failure keeps form input and never shows success', async (f) => {
    await fillRegister(f, { name: 'failed-registration' });
    await f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true }).click();
    await expect(f.page.getByRole('button', { name: 'Supabaseへ保存中…', exact: true })).toBeDisabled();
    await expect(f.page.getByText('Supabaseへの保存が完了しました。ホーム・地図・ランキングは同期後に反映されます。', { exact: true })).toHaveCount(0);
    await expect(f.page.getByRole('alert')).toHaveText('Mock RLS denied registration');
    await expect(f.page.getByLabel('ポイント名(必須)', { exact: true })).toHaveValue('failed-registration');
    await expect(f.page.getByRole('textbox', { name: /^コメント\(任意\)/ })).toHaveValue('  browser-only-comment  ');
    await expect(f.page.getByRole('radio', { name: '自分のみ', exact: true })).toBeChecked();
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeEnabled();
    assert.equal(mutation(f.m, 'POST', 'user_surf_points').length, 1);
    assert.equal(f.m.points.length, 5);
    await capture(f.page, 'register');
    return 'delayed mock 403 -> visible error, name/comment/coordinates retained, zero success, 5 fixture rows unchanged';
  }, { failInsert: true, insertDelay: 800 });

  await check('cloud cache privacy and failed reload revoke stale detail without false success', async (f) => {
    await cloudOnly(f);
    await expect.poll(async () => f.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('ssn.cache.v1') || '{"data":{}}').data).length)).toBe(420);
    await expect.poll(() => f.m.forecastCalls).toBeGreaterThan(11);
    await f.page.getByRole('button').filter({ hasText: 'own-private' }).last().click();
    await expect(f.page.getByRole('heading', { name: 'own-private', exact: true })).toBeVisible();
    const storage = await f.page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
    delete storage['sb-surf-test-auth-token']; // Fake session is intentionally persistent, never point data.
    const serialized = JSON.stringify(storage);
    for (const [key, id] of Object.entries(IDS)) assert(!serialized.includes(id), `Cloud id leaked to localStorage: ${key}`);
    for (const name of NAMES) assert(!serialized.includes(name), `Cloud name leaked to localStorage: ${name}`);
    assert(!serialized.includes('mock-comment-'));
    assert.equal(f.m.uploads.length, 0);
    const control = await f.context.newPage();
    await control.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
    await tab(control, '設定・友人');
    const reload = control.getByRole('button', { name: '最新の情報に更新', exact: true });
    await expect(reload).toBeEnabled();
    f.m.failReads = true;
    await reload.click();
    await expect(control.getByRole('alert')).toHaveText(/^(Mock cloud revalidation denied|クラウドを再取得できませんでした。通信環境を確認してください。)$/);
    await expect(control.getByText('最新の情報に更新しました。', { exact: true })).toHaveCount(0);
    await expect(reload).toBeEnabled();
    // Revalidate the original detail through the real focus listener; do not invoke hook internals.
    await f.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(f.page.getByRole('heading', { name: 'ポイントを表示できません', exact: true })).toBeVisible();
    await expect(f.page.getByText('mock-comment-own-private', { exact: true })).toHaveCount(0);
    await tab(f.page, 'ホーム');
    await resultCount(f.page, 0);
    await expect(f.page.getByRole('alert')).toHaveText('Mock cloud revalidation denied');
    return '420 cache rows, no cloud IDs/names/comments or uploads; mock reload 403 shows error/no success and revokes private detail/home rows';
  });

  await check('logout revokes stale private detail and removes friend rows across tabs', async (f) => {
    await cloudOnly(f);
    await homeSearch(f.page).fill('own-private');
    await f.page.getByRole('button').filter({ hasText: 'own-private' }).last().click();
    await expect(f.page.getByRole('heading', { name: 'own-private', exact: true })).toBeVisible();
    const control = await f.context.newPage();
    await control.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
    await tab(control, '設定・友人');
    await expect(control.getByRole('button', { name: 'ログアウト', exact: true })).toBeEnabled();
    await control.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(control.getByRole('button', { name: 'Googleでログイン', exact: true })).toBeVisible();
    await expect(f.page.getByRole('heading', { name: 'ポイントを表示できません', exact: true })).toBeVisible();
    await expect(f.page.getByText('mock-comment-own-private', { exact: true })).toHaveCount(0);
    await tab(f.page, 'ホーム');
    await homeSearch(f.page).fill('');
    await expect(f.page.getByRole('status').filter({ hasText: 'ゲスト：' })).toBeVisible();
    await resultCount(f.page, 2);
    await tab(f.page, '地図');
    await mapNames(f.page, ['public-other', 'own-public']);
    assert(f.m.requests.some((r) => r.path === '/auth/v1/logout'));
    assert.equal(await f.page.evaluate(() => localStorage.getItem('sb-surf-test-auth-token')), null);
    return 'UI logout in second tab -> unavailable private detail; home/map only 2 public rows; auth key removed';
  });

  await check('account switch clears an in-progress owned edit form', async (f) => {
    await mypoints(f);
    await f.page.getByRole('button', { name: 'own-privateを編集', exact: true }).click();
    const form = f.page.getByRole('form', { name: 'ポイントを編集', exact: true });
    await form.getByRole('textbox', { name: /ポイント名/ }).fill('secret-unsaved-A-name');
    await switchAccount(f, B);
    await expect(form).toHaveCount(0);
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('1件');
    await expect(f.page.getByRole('heading', { name: 'public-other', exact: true })).toBeVisible();
    await expect(f.page.getByRole('heading', { name: 'own-private', exact: true })).toHaveCount(0);
    assert(!(await f.page.locator('body').innerText()).includes('secret-unsaved-A-name'));
    assert.equal(mutation(f.m, 'PATCH', 'user_surf_points').length, 0);
    return 'real SDK B session broadcast -> A editor unmounted, B has 1 own row, no PATCH';
  });

  await check('account switch clears registration and account search state', async (f) => {
    await fillRegister(f, { name: 'secret-unsaved-A-register' });
    await f.page.getByRole('radio', { name: '全体公開', exact: true }).check();
    const control = await switchAccount(f, B);
    await expect(f.page.getByLabel('ポイント名(必須)', { exact: true })).toHaveValue('');
    await expect(f.page.getByRole('textbox', { name: /^コメント\(任意\)/ })).toHaveValue('');
    await expect(f.page.getByRole('radio', { name: '自分のみ', exact: true })).toBeChecked();
    await expect(f.page.getByRole('button', { name: 'この位置でポイントを登録', exact: true })).toBeDisabled();
    await tab(f.page, '設定・友人');
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('申請先B');
    await f.page.getByLabel('ニックネームで検索', { exact: true }).fill('B-search-draft');
    await control.evaluate(async (s) => {
      const { supabase } = await import('/src/lib/supabase.ts');
      const { error } = await supabase.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
      if (error) throw new Error(error.message);
    }, session(A));
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('テスト利用者A');
    await expect(f.page.getByLabel('ニックネームで検索', { exact: true })).toHaveValue('');
    assert.equal(mutation(f.m, 'POST', 'user_surf_points').length, 0);
    return 'A -> B resets registration text/visibility/coordinates; B -> A clears account search draft';
  });

  await check('legacy import is explicit, confirmed, private, and preserves local backup', async (f) => {
    await mypoints(f);
    const button = f.page.getByRole('button', { name: `${LEGACY.name}を自分のみで取り込む`, exact: true });
    await expect(button).toBeVisible();
    assert.equal(mutation(f.m, 'POST', 'user_surf_points').length, 0, 'Legacy point must not auto-import');
    f.m.acceptDialogs = false;
    await button.click();
    assert.equal(mutation(f.m, 'POST', 'user_surf_points').length, 0, 'Cancelled import must not insert');
    f.m.acceptDialogs = true;
    await button.click();
    await expect(button).toHaveCount(0);
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('4件');
    const req = onlyMutation(f.m, 'POST', 'user_surf_points');
    assertKeys(req.body, ['id', 'created_by', 'name', 'prefecture', 'region', 'lat', 'lon', 'comment', 'visibility']);
    assert.deepEqual({ ...req.body, id: '<uuid>' }, { id: '<uuid>', created_by: A, name: LEGACY.name, prefecture: LEGACY.prefecture, region: LEGACY.region, lat: LEGACY.lat, lon: LEGACY.lon, comment: '旧端末のコメント', visibility: 'private' });
    assert.match(req.body.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const saved = await f.page.evaluate((uid) => ({ backup: JSON.parse(localStorage.getItem('ssn.points.v2')), ledger: JSON.parse(localStorage.getItem(`ssn.imported.v2.${uid}`)) }), A);
    assert.deepEqual(saved.backup, [LEGACY]);
    assert.deepEqual(saved.ledger, [LEGACY.id]);
    await tab(f.page, '設定・友人');
    await expect(f.page.getByRole('heading', { name: '設定・友人', exact: true })).toBeVisible();
    await expect(f.page.locator('footer')).toHaveText('Version v2.1.3');
    await expect(f.page.getByText('Version v2.1.3', { exact: true })).toHaveCount(1);
    await capture(f.page, 'settings');
    return '0 automatic/cancelled inserts; confirmed exact private insert + UUID; backup intact; ID-only ledger; settings/footer v2.0.5';
  }, { legacy: true });

  await check('offline event clears all cloud rows while preserving 420 standard points', async (f) => {
    await ready(f);
    await resultCount(f.page, 425);
    await f.page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      window.dispatchEvent(new Event('offline'));
    });
    assert.equal(await f.page.evaluate(() => navigator.onLine), false);
    await expect(f.page.getByRole('alert')).toHaveText('オフラインです。共有ポイントは表示しません。標準ポイントは利用できます。');
    await resultCount(f.page, 420);
    for (const name of NAMES) await expect(f.page.getByRole('button').filter({ hasText: name })).toHaveCount(0);
    await homeSearch(f.page).fill('内妻海岸');
    await resultCount(f.page, 1);
    await expect(f.page.getByRole('button').filter({ hasText: '内妻海岸' }).last()).toBeVisible();
    await homeSearch(f.page).fill('');
    await resultCount(f.page, 420);
    await capture(f.page, 'offline-home');
    await tab(f.page, '地図');
    await expect(f.page.locator('.leaflet-marker-pane .leaflet-marker-icon')).toHaveCount(420);
    await expect(f.page.locator('button').filter({ hasText: /^(public-other|friends-other|own-private|own-friends|own-public)$/ })).toHaveCount(0);
    await tab(f.page, 'マイポイント');
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('0件');
    return 'navigator offline event: home 425 -> 420, all 5 cloud names absent, standard 内妻海岸 searchable and visible, map 420 markers, mypoints 0';
  });

  await check('failed revalidation hides sensitive rows but retains standard points and surfaces an error', async (f) => {
    await ready(f);
    await resultCount(f.page, 425);
    await tab(f.page, '設定・友人');
    const reload = f.page.getByRole('button', { name: '最新の情報に更新', exact: true });
    await expect(reload).toBeEnabled();
    const readsBefore = f.m.requests.filter((r) => r.method === 'GET' && r.path === '/rest/v1/user_surf_points').length;
    f.m.failReads = true;
    await reload.click();
    await expect(f.page.getByRole('alert')).toHaveText(/^(Mock cloud revalidation denied|クラウドを再取得できませんでした。通信環境を確認してください。)$/);
    const observedError = await f.page.getByRole('alert').innerText();
    await expect(reload).toBeEnabled();
    assert(f.m.requests.filter((r) => r.method === 'GET' && r.path === '/rest/v1/user_surf_points').length > readsBefore, 'Reload must issue a real intercepted REST read');
    await expect(f.page.getByRole('status').filter({ hasText: /更新しました|取得しました|同期しました|完了しました|成功/ })).toHaveCount(0);
    await capture(f.page, 'revalidation-error-settings');
    await tab(f.page, 'ホーム');
    await resultCount(f.page, 420);
    await expect(f.page.getByRole('alert')).toHaveText('Mock cloud revalidation denied');
    for (const name of NAMES) await expect(f.page.getByRole('button').filter({ hasText: name })).toHaveCount(0);
    await homeSearch(f.page).fill('内妻海岸');
    await resultCount(f.page, 1);
    await expect(f.page.getByRole('button').filter({ hasText: '内妻海岸' }).last()).toBeVisible();
    await homeSearch(f.page).fill('');
    await resultCount(f.page, 420);
    await capture(f.page, 'revalidation-error-home');
    await tab(f.page, 'マイポイント');
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('0件');
    return `intercepted GET 403: visible error "${observedError}", no success status, home 425 -> 420, cloud names absent, mypoints 0`;
  });

  await check('unsaved nickname survives the real periodic reload during and after profile hydration', async (f) => {
    await settings(f);
    // Install before remounting so the app's own 60s setInterval is controlled.
    await f.page.clock.install({ time: new Date() });
    await f.page.reload({ waitUntil: 'domcontentloaded' });
    await settings(f);
    const nickname = f.page.getByLabel('ニックネーム', { exact: true });
    const draft = '未保存のニックネーム';
    await nickname.fill(draft);
    await expect(f.page.getByRole('button', { name: '名前を保存', exact: true })).toBeEnabled();
    const reads = () => f.m.requests.filter((r) => r.method === 'GET' && r.path === '/rest/v1/user_surf_points').length;
    const profiles = () => f.m.requests.filter((r) => r.path === '/rest/v1/rpc/visible_profiles').length;
    const readsBefore = reads();
    const profilesBefore = profiles();
    f.m.readGate = deferred();
    await f.page.clock.fastForward(60_100);
    await expect.poll(reads).toBeGreaterThan(readsBefore);
    await expect(nickname).toBeDisabled();
    await expect(nickname).toHaveValue(draft);
    f.m.readGate.resolve();
    await expect.poll(profiles).toBeGreaterThan(profilesBefore);
    await expect(nickname).toBeEnabled();
    await expect(nickname).toHaveValue(draft);
    await expect(f.page.getByRole('button', { name: '名前を保存', exact: true })).toBeEnabled();
    assert.equal(f.m.profiles.find((p) => p.id === A).display_name, 'テスト利用者A');
    assert.equal(mutation(f.m, 'PATCH', 'profiles').length, 0, 'Draft must not autosave');
    await capture(f.page, 'nickname-draft-after-periodic-reload');
    return 'clock advanced 60.1s -> additional cloud/profile reads; draft unchanged while disabled and after hydration; zero profile PATCH';
  });

  await check('stale public editor cannot republish a newer private version from another tab', async (f) => {
    await mypoints(f);
    await f.page.getByRole('button', { name: 'own-publicを編集', exact: true }).click();
    const form = f.page.getByRole('form', { name: 'ポイントを編集', exact: true });
    await expect(form.getByRole('radio', { name: '全体公開', exact: true })).toBeChecked();
    await form.getByRole('textbox', { name: /ポイント名/ }).fill('stale-public-draft');
    const other = await f.context.newPage();
    await other.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
    await tab(other, 'マイポイント');
    await expect(other.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('3件');
    await other.getByRole('button', { name: 'own-publicを編集', exact: true }).click();
    const otherForm = other.getByRole('form', { name: 'ポイントを編集', exact: true });
    await otherForm.getByRole('radio', { name: '自分のみ', exact: true }).check();
    await otherForm.getByRole('textbox', { name: 'コメント', exact: true }).fill('newer-private-comment');
    await otherForm.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(otherForm).toHaveCount(0);
    const serverRow = f.m.points.find((p) => p.id === IDS.ownPublic);
    const newerVersion = serverRow.updated_at;
    assert.notEqual(newerVersion, AT);
    assert.equal(serverRow.visibility, 'private');
    assert.equal(serverRow.comment, 'newer-private-comment');
    // A permission refresh may hydrate the newer row, but must not replace the editor's captured version.
    await f.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(f.page.getByRole('button', { name: '最新の情報に更新', exact: true })).toBeEnabled();
    await expect(form.getByRole('textbox', { name: /ポイント名/ })).toHaveValue('stale-public-draft');
    await expect(form.getByRole('radio', { name: '全体公開', exact: true })).toBeChecked();
    await form.getByRole('button', { name: '変更を保存', exact: true }).click();
    const conflict = '別の画面で更新されたか、ポイントが削除されています。再取得して編集し直してください。公開範囲は上書きしていません。';
    await expect(f.page.getByRole('alert')).toHaveText(conflict);
    await expect(form).toBeVisible();
    await expect(form.getByRole('textbox', { name: /ポイント名/ })).toHaveValue('stale-public-draft');
    await expect(f.page.getByRole('status').filter({ hasText: 'ポイントを保存しました。' })).toHaveCount(0);
    const patches = mutation(f.m, 'PATCH', 'user_surf_points');
    assert.equal(patches.length, 2);
    assert.equal(patches[0].query.updated_at, `eq.${AT}`);
    assert.deepEqual(patches[1].body, { name: 'stale-public-draft', comment: 'mock-comment-own-public', visibility: 'public' });
    assert.equal(patches[1].query.id, `eq.${IDS.ownPublic}`);
    assert.equal(patches[1].query.created_by, `eq.${A}`);
    assert.equal(patches[1].query.updated_at, `eq.${AT}`, 'Stale editor must use captured version, never freshly hydrated version');
    assert.deepEqual({ name: serverRow.name, comment: serverRow.comment, visibility: serverRow.visibility, updated_at: serverRow.updated_at }, { name: 'own-public', comment: 'newer-private-comment', visibility: 'private', updated_at: newerVersion });
    await capture(f.page, 'stale-editor-conflict');
    return 'second tab saved private + advanced timestamp; stale public PATCH matched zero rows; Japanese conflict shown; draft retained and server stays private';
  });

  await check('delayed account A logout response cannot erase newer account B login', async (f) => {
    await settings(f);
    f.m.logoutGate = deferred();
    await f.page.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect.poll(() => f.m.requests.filter((r) => r.path === '/auth/v1/logout').length).toBe(1);
    await expect(f.page.getByRole('button', { name: 'Googleでログイン', exact: true })).toBeVisible();
    assert.equal(f.m.logoutResponses || 0, 0, 'A logout response must still be pending');
    const control = await switchAccount(f, B);
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('申請先B');
    const response = f.page.waitForResponse((r) => new URL(r.url()).pathname === '/auth/v1/logout' && r.status() === 204);
    f.m.logoutGate.resolve();
    await response;
    await expect.poll(() => f.m.logoutResponses).toBe(1);
    // Complete the promise chain, then revalidate through the hook to expose any stale uidRef reset.
    await f.page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    const readsBefore = f.m.requests.filter((r) => r.path === '/rest/v1/friendships' && r.method === 'GET' && r.uid === B).length;
    await f.page.getByRole('button', { name: '最新の情報に更新', exact: true }).click();
    await expect(f.page.getByRole('button', { name: '最新の情報に更新', exact: true })).toBeEnabled();
    await expect.poll(() => f.m.requests.filter((r) => r.path === '/rest/v1/friendships' && r.method === 'GET' && r.uid === B).length).toBeGreaterThan(readsBefore);
    await expect(f.page.getByLabel('ニックネーム', { exact: true })).toHaveValue('申請先B');
    assert.equal(await f.page.evaluate(() => JSON.parse(localStorage.getItem('sb-surf-test-auth-token')).user.id), B);
    await tab(f.page, 'マイポイント');
    await expect(f.page.getByRole('heading', { name: /クラウドに保存済み/ })).toContainText('1件');
    await expect(f.page.getByRole('heading', { name: 'public-other', exact: true })).toBeVisible();
    await expect(f.page.getByRole('heading', { name: 'own-private', exact: true })).toHaveCount(0);
    await expect(control.getByRole('status').filter({ hasText: 'ログイン中：' })).toBeVisible();
    await capture(f.page, 'delayed-logout-account-b');
    return 'A logout held at REST; SDK B login broadcast; A 204 released; B session, nickname, recipient reads, and 1 owned row remain';
  });
}

try {
  await main();
} catch (error) {
  console.error(`HARNESS ERROR ${error.stack || error}\nVITE LOG\n${serverLog}`);
  results.push({ name: 'harness startup/execution', status: 'failed', error: error.stack || String(error) });
} finally {
  await activeContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await stopServer().catch((error) => {
    console.error(`CLEANUP ERROR ${error.stack || error}`);
    results.push({ name: 'server cleanup', status: 'failed', error: error.message });
  });
}
const passed = results.filter((r) => r.status === 'passed').length;
const failed = results.filter((r) => r.status === 'failed').length;
console.log(`SUMMARY ${JSON.stringify({ mode: 'mocked-browser-integration-not-live', checks: results.length, passed, failed, screenshots, failures: results.filter((r) => r.status === 'failed').map((r) => ({ name: r.name, error: r.error })) }, null, 2)}`);
process.exitCode = failed || results.length !== 30 ? 1 : 0;
