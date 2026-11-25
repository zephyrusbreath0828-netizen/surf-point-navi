#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

// A new in-memory PostgreSQL instance on every run; no network or production DB.
const root = new URL('../', import.meta.url);
const db = new PGlite();
const tests = [];
let passed = 0;
let failed = 0;
let savepoint = 0;
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pid = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fid = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const users = { alice: uid(1), bob: uid(2), carol: uid(3), dave: uid(4), eve: uid(5), frank: uid(6) };
const allUsers = Object.values(users);
const test = (name, run) => tests.push({ name, run });
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => {
  const result = await rows(sql, params);
  assert.equal(result.length, 1, `Expected one row: ${sql}`);
  return result[0];
};
const scalar = async (sql, params = []) => Object.values(await one(sql, params))[0];
const as = async (actor, run) => {
  await db.exec('RESET ROLE');
  const role = actor === 'anon' ? 'anon' : 'authenticated';
  const subject = actor === 'anon' || actor === 'no-jwt' ? '' : users[actor] ?? actor;
  assert.ok(subject === '' || /^[0-9a-f-]{36}$/.test(subject), 'Invalid test subject');
  await db.query("SELECT pg_catalog.set_config('request.jwt.claim.sub', $1, true)", [subject]);
  await db.exec(`SET LOCAL ROLE ${role}`);
  try {
    assert.equal(await scalar('SELECT current_user'), role);
    return await run();
  } finally {
    await db.exec('RESET ROLE');
    await db.query("SELECT pg_catalog.set_config('request.jwt.claim.sub', '', true)");
  }
};
// PostgreSQL aborts a transaction after an error. A SAVEPOINT makes a negative
// assertion prove the SQLSTATE without accidentally poisoning later assertions.
const denied = async (sql, params = [], codes = ['42501']) => {
  const name = `negative_${++savepoint}`;
  await db.exec(`SAVEPOINT ${name}`);
  let caught;
  try { await db.query(sql, params); } catch (error) { caught = error; }
  await db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
  await db.exec(`RELEASE SAVEPOINT ${name}`);
  assert.ok(caught, `Statement unexpectedly succeeded: ${sql}`);
  assert.ok(codes.includes(caught.code), `Expected ${codes.join('/')} but got ${caught.code}: ${caught.message}`);
};
const pointIds = async () => (await rows('SELECT id FROM public.user_surf_points ORDER BY id')).map(row => row.id);
const profileIds = async () => (await rows('SELECT id FROM public.profiles ORDER BY id')).map(row => row.id);
const visibleIds = async ids => (await rows('SELECT * FROM public.visible_profiles($1::uuid[])', [ids])).map(row => row.id);
const updatePoint = async (id, name) => rows('UPDATE public.user_surf_points SET name = $2 WHERE id = $1 RETURNING id', [id, name]);
const respond = async (id, status) => rows('UPDATE public.friendships SET status = $2 WHERE id = $1 RETURNING id, status', [id, status]);
const removeFriend = async id => rows('DELETE FROM public.friendships WHERE id = $1 RETURNING id', [id]);
const request = async (from, to, status = 'pending') => rows(
  'INSERT INTO public.friendships (user_id, friend_id, status) VALUES ($1, $2, $3) RETURNING *', [from, to, status]);
const insertPointSql = `INSERT INTO public.user_surf_points (name, prefecture, region, lat, lon)
  VALUES ('New Point', 'Chiba', 'Kanto', 35.1, 140.1) RETURNING *`;

try {
  for (const path of [
    'supabase/tests/cloud-auth-bootstrap.sql',
    'supabase/migrations/202611250001_cloud_sharing.sql',
    'supabase/tests/cloud-seed.sql',
  ]) await db.exec(await readFile(new URL(path, root), 'utf8'));

  // Establish an accepted A->B, rejected E->A and accepted F->A using the real
  // recipient permissions and trigger. C remains pending, D is a true stranger.
  await db.exec('BEGIN');
  await as('bob', async () => assert.equal((await respond(fid(1), 'accepted')).length, 1));
  await as('alice', async () => {
    assert.equal((await respond(fid(3), 'rejected')).length, 1);
    assert.equal((await respond(fid(4), 'accepted')).length, 1);
  });
  await db.exec('COMMIT');

  test('migration error before COMMIT rolls back tables, auth trigger, functions and grants', async () => {
    const isolated = new PGlite();
    try {
      await isolated.exec(await readFile(new URL('supabase/tests/cloud-auth-bootstrap.sql', root), 'utf8'));
      const migration = await readFile(new URL('supabase/migrations/202611250001_cloud_sharing.sql', root), 'utf8');
      assert.match(migration, /^BEGIN;[\s\S]*COMMIT;\s*$/);
      let caught;
      try {
        await isolated.exec(migration.replace(/COMMIT;\s*$/, () => "DO $$ BEGIN RAISE EXCEPTION 'test atomic rollback'; END $$; COMMIT;"));
      } catch (error) { caught = error; }
      assert.equal(caught?.code, 'P0001');
      await isolated.exec('ROLLBACK');
      assert.equal((await isolated.query("SELECT to_regclass('public.profiles') AS value")).rows[0].value, null);
      assert.equal((await isolated.query("SELECT to_regclass('public.user_surf_points') AS value")).rows[0].value, null);
      assert.equal((await isolated.query("SELECT to_regclass('public.friendships') AS value")).rows[0].value, null);
      assert.equal((await isolated.query("SELECT count(*)::int AS value FROM pg_trigger WHERE tgname = 'on_auth_user_created_cloud_profile'")).rows[0].value, 0);
      assert.equal((await isolated.query("SELECT count(*)::int AS value FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'")).rows[0].value, 0);
      assert.equal((await isolated.query("SELECT has_schema_privilege('anon', 'public', 'CREATE') AS value")).rows[0].value, true);
      assert.equal((await isolated.query('SELECT count(*)::int AS value FROM auth.users')).rows[0].value, 6);
    } finally { await isolated.close(); }
  });
  test('bootstrap roles really are non-superuser/non-bypass RLS', async () => {
    const roles = await rows("SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY rolname");
    assert.equal(roles.length, 2);
    for (const role of roles) { assert.equal(role.rolsuper, false); assert.equal(role.rolbypassrls, false); }
  });
  test('migration enables RLS on all three tables; creates no views', async () => {
    const tables = await rows("SELECT relname, relrowsecurity FROM pg_class WHERE oid IN ('public.profiles'::regclass, 'public.user_surf_points'::regclass, 'public.friendships'::regclass)");
    assert.equal(tables.length, 3);
    for (const table of tables) assert.equal(table.relrowsecurity, true, table.relname);
    assert.equal(await scalar("SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')"), 0);
  });
  test('all migration functions pin empty search_path; only three require definer access', async () => {
    const functions = await rows("SELECT p.proname, p.prosecdef, p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' ORDER BY p.proname");
    assert.equal(functions.length, 5);
    for (const fn of functions) assert.deepEqual(fn.proconfig, ['search_path=""'], fn.proname);
    assert.deepEqual(functions.filter(fn => fn.prosecdef).map(fn => fn.proname), ['handle_new_auth_user', 'search_profiles', 'visible_profiles']);
  });
  test('profiles contains only id and display_name, no email or avatar fields', async () => {
    assert.deepEqual((await rows("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' ORDER BY ordinal_position")).map(row => row.column_name), ['id', 'display_name']);
  });
  test('backfill covers every existing auth user with metadata precedence and fallback', async () => {
    assert.equal(await scalar('SELECT count(*)::int FROM public.profiles'), 36);
    assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(1)]), 'Alice Owner');
    assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(2)]), 'Bob Friend');
    assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(3)]), 'Carol Stranger');
    assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(4)]), 'user');
  });
  for (const [n, expected] of [[7, 'Grace Trigger'], [8, 'Henry Trigger'], [9, 'user'], [10, 'Jane Trimmed'], [11, 'user']]) {
    test(`auth insert trigger creates profile ${n}: ${expected}`, async () => assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(n)]), expected));
  }
  test('future auth insert creates profile immediately, without exposing its email', async () => {
    await db.query('INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)', [uid(12), 'new-secret@example.invalid', { full_name: 'New Google User' }]);
    await as(uid(12), async () => assert.deepEqual(await rows('SELECT * FROM public.profiles ORDER BY id'), [
      { id: uid(1), display_name: 'Alice Owner' },
      { id: uid(12), display_name: 'New Google User' },
    ]));
  });

  const pointReadCases = [
    ['anon', [3]], ['alice', [1, 2, 3, 4, 7]], ['bob', [2, 3, 4, 5]],
    ['carol', [3]], ['dave', [3]], ['eve', [3, 6]], ['frank', [2, 3, 7]], ['no-jwt', [3]],
  ];
  for (const [actor, expected] of pointReadCases) {
    test(`${actor}: exact point visibility including private/public/friends and both orientations`, async () => {
      await as(actor, async () => assert.deepEqual(await pointIds(), expected.map(pid)));
    });
  }
  test('anonymous can load public point author directly and through visible_profiles', async () => {
    await as('anon', async () => {
      assert.deepEqual(await profileIds(), [uid(1)]);
      assert.deepEqual(await rows('SELECT * FROM public.visible_profiles($1::uuid[])', [allUsers]), [{ id: uid(1), display_name: 'Alice Owner' }]);
    });
  });
  for (const [actor, expected] of [['alice', [1, 2, 6]], ['bob', [1, 2]], ['carol', [1, 3]], ['dave', [1, 4]], ['eve', [1, 5]], ['frank', [1, 6]]]) {
    test(`${actor}: direct profile SELECT exposes own profile and only readable authors`, async () => {
      await as(actor, async () => assert.deepEqual(await profileIds(), expected.map(uid)));
    });
  }
  for (const actor of ['anon', 'alice', 'bob', 'carol', 'dave', 'eve', 'frank', 'no-jwt']) {
    test(`${actor}: visible_profiles equals own + actual RLS-readable authors + participants`, async () => {
      await as(actor, async () => {
        const expected = new Set((await rows('SELECT DISTINCT created_by AS id FROM public.user_surf_points')).map(row => row.id));
        if (actor !== 'anon' && actor !== 'no-jwt') {
          const caller = users[actor];
          expected.add(caller);
          for (const friendship of await rows('SELECT user_id, friend_id FROM public.friendships')) {
            expected.add(friendship.user_id); expected.add(friendship.friend_id);
          }
        }
        assert.deepEqual(await visibleIds(allUsers), [...expected].sort());
      });
    });
  }
  test('friendship participant names available via RPC even when direct profile row is hidden', async () => {
    await as('alice', async () => {
      assert.deepEqual(await rows('SELECT * FROM public.profiles WHERE id IN ($1, $2)', [uid(3), uid(5)]), []);
      assert.deepEqual(await visibleIds(allUsers), [1, 2, 3, 5, 6].map(uid));
    });
  });
  test('visible_profiles honors requested IDs and does not duplicate repeated inputs', async () => {
    await as('bob', async () => assert.deepEqual(await visibleIds([uid(1), uid(1), uid(4), uid(99)]), [uid(1)]));
  });
  test('visible_profiles null/empty input returns no rows', async () => {
    await as('alice', async () => {
      assert.deepEqual(await visibleIds([]), []);
      assert.deepEqual(await visibleIds(null), []);
    });
  });
  test('visible_profiles includes caller without points or friendships, not unrelated users', async () => {
    await as('dave', async () => assert.deepEqual(await visibleIds(allUsers), [uid(1), uid(4)]));
  });
  test('visible_profiles follows actual point visibility after owner removes last public exposure', async () => {
    await as('alice', async () => { await db.query("UPDATE public.user_surf_points SET visibility = 'private' WHERE id = $1", [pid(3)]); });
    await as('anon', async () => { assert.deepEqual(await profileIds(), []); assert.deepEqual(await visibleIds(allUsers), []); });
    await as('dave', async () => assert.deepEqual(await visibleIds(allUsers), [uid(4)]));
  });

  test('owner INSERT defaults creator, visibility, UUID, comment and server timestamps', async () => {
    await as('dave', async () => {
      const point = await one(insertPointSql);
      assert.equal(point.created_by, uid(4)); assert.equal(point.visibility, 'private'); assert.equal(point.comment, '');
      assert.match(point.id, /^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
      assert.ok(Number.isFinite(Date.parse(point.created_at))); assert.deepEqual(point.created_at, point.updated_at);
      assert.ok(Math.abs(Date.parse(point.created_at) - Date.now()) < 60_000);
      assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [point.id]), 1);
    });
  });
  test('new private point remains unreadable to other authenticated and anonymous users', async () => {
    let id;
    await as('dave', async () => { id = (await one(insertPointSql)).id; });
    for (const actor of ['anon', 'alice', 'bob']) await as(actor, async () => assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [id]), 0));
  });
  for (const visibility of ['private', 'friends', 'public']) {
    test(`owner may explicitly insert ${visibility} visibility`, async () => {
      await as('dave', async () => {
        const point = await one(`INSERT INTO public.user_surf_points (created_by, name, prefecture, region, lat, lon, visibility)
          VALUES ($1, 'Explicit', 'Chiba', 'Kanto', 35, 140, $2) RETURNING *`, [uid(4), visibility]);
        assert.equal(point.created_by, uid(4)); assert.equal(point.visibility, visibility);
      });
    });
  }
  test('owner spoofing on point INSERT is rejected by RLS', async () => {
    await as('dave', async () => denied(`INSERT INTO public.user_surf_points (created_by, name, prefecture, region, lat, lon)
      VALUES ($1, 'Spoofed', 'Chiba', 'Kanto', 35, 140)`, [uid(1)]));
  });
  test('null creator INSERT is rejected instead of becoming an ownerless point', async () => {
    await as('dave', async () => denied(`INSERT INTO public.user_surf_points (created_by, name, prefecture, region, lat, lon)
      VALUES (NULL, 'Null', 'Chiba', 'Kanto', 35, 140)`, [], ['42501', '23502']));
  });
  for (const column of ['created_at', 'updated_at']) {
    test(`client cannot forge ${column} on point INSERT`, async () => {
      await as('alice', async () => denied(`INSERT INTO public.user_surf_points (name, prefecture, region, lat, lon, ${column}) VALUES ('Forged', 'Chiba', 'Kanto', 35, 140, '2000-01-01Z')`));
    });
  }
  for (const [field, value] of [['visibility', "'world'"], ['lat', '91'], ['lat', "'NaN'::float8"], ['lon', '-181'], ['name', "'  '"]]) {
    test(`point constraint rejects ${field}=${value}`, async () => {
      const values = { name: "'Invalid'", prefecture: "'Chiba'", region: "'Kanto'", lat: '35', lon: '140', visibility: "'private'", [field]: value };
      await as('dave', async () => denied(`INSERT INTO public.user_surf_points (${Object.keys(values).join(',')}) VALUES (${Object.values(values).join(',')})`, [], ['23514']));
    });
  }
  test('owner can update only mutable point fields and server advances updated_at', async () => {
    await as('alice', async () => {
      const before = await one('SELECT * FROM public.user_surf_points WHERE id = $1', [pid(1)]);
      const after = await one("UPDATE public.user_surf_points SET name = 'Renamed', comment = 'Edited', visibility = 'friends' WHERE id = $1 RETURNING *", [pid(1)]);
      assert.equal(after.name, 'Renamed'); assert.equal(after.comment, 'Edited'); assert.equal(after.visibility, 'friends');
      assert.ok(Date.parse(after.updated_at) > Date.parse(before.updated_at));
      for (const field of ['id', 'created_by', 'prefecture', 'region', 'lat', 'lon', 'created_at']) assert.deepEqual(after[field], before[field], field);
    });
  });
  test('successive point updates advance actual clock_timestamp, even within one transaction', async () => {
    await as('alice', async () => {
      const first = await one("UPDATE public.user_surf_points SET comment = 'one' WHERE id = $1 RETURNING updated_at::text", [pid(1)]);
      const second = await one("UPDATE public.user_surf_points SET comment = 'two' WHERE id = $1 RETURNING updated_at::text", [pid(1)]);
      assert.equal(await scalar('SELECT $2::timestamptz > $1::timestamptz', [first.updated_at, second.updated_at]), true);
      assert.equal(await scalar('SELECT updated_at > created_at FROM public.user_surf_points WHERE id = $1', [pid(1)]), true);
    });
  });
  test('owner optimistic UPDATE succeeds once, rejects stale visibility write, and accepts current timestamp', async () => {
    await as('alice', async () => {
      // Preserve PostgreSQL microseconds: JS Date would round the concurrency token.
      const before = await one('SELECT id, created_by, visibility, updated_at::text FROM public.user_surf_points WHERE id = $1', [pid(3)]);
      assert.equal(before.visibility, 'public');
      const conditionalUpdate = `UPDATE public.user_surf_points SET visibility = $4
        WHERE id = $1 AND created_by = $2 AND updated_at = $3::timestamptz
        RETURNING id`;
      assert.deepEqual(await rows(conditionalUpdate, [before.id, before.created_by, before.updated_at, 'private']), [{ id: before.id }]);
      const current = await one('SELECT visibility, updated_at::text FROM public.user_surf_points WHERE id = $1', [before.id]);
      assert.equal(current.visibility, 'private');
      assert.equal(await scalar('SELECT $2::timestamptz > $1::timestamptz', [before.updated_at, current.updated_at]), true);

      // A delayed public write with the old token must neither match nor fire the trigger.
      assert.deepEqual(await rows(conditionalUpdate, [before.id, before.created_by, before.updated_at, 'public']), []);
      assert.deepEqual(await one('SELECT visibility, updated_at::text FROM public.user_surf_points WHERE id = $1', [before.id]), current);

      // The current token still permits an intentional subsequent owner update.
      assert.deepEqual(await rows(conditionalUpdate, [before.id, before.created_by, current.updated_at, 'friends']), [{ id: before.id }]);
      const after = await one('SELECT visibility, updated_at::text FROM public.user_surf_points WHERE id = $1', [before.id]);
      assert.equal(after.visibility, 'friends');
      assert.equal(await scalar('SELECT $2::timestamptz > $1::timestamptz', [current.updated_at, after.updated_at]), true);
    });
  });
  const immutablePoint = {
    id: `'${pid(99)}'`, created_by: `'${uid(4)}'`, prefecture: "'Changed'", region: "'Changed'",
    lat: '34', lon: '141', created_at: "'2001-01-01Z'", updated_at: "'2001-01-01Z'",
  };
  for (const [field, value] of Object.entries(immutablePoint)) {
    test(`point column grant denies owner UPDATE of ${field}`, async () => {
      await as('alice', async () => denied(`UPDATE public.user_surf_points SET ${field} = ${value} WHERE id = $1`, [pid(1)]));
    });
    test(`point trigger independently rejects mutation of ${field} under elevated SQL`, async () => {
      await denied(`UPDATE public.user_surf_points SET ${field} = ${value} WHERE id = $1`, [pid(1)]);
    });
  }
  test('mixing allowed and forbidden point columns is rejected atomically', async () => {
    await as('alice', async () => {
      await denied('UPDATE public.user_surf_points SET name = $1, lat = 1 WHERE id = $2', ['Should not stick', pid(1)]);
      assert.equal(await scalar('SELECT name FROM public.user_surf_points WHERE id = $1', [pid(1)]), 'Alice private');
    });
  });
  test('invalid visibility UPDATE fails constraint without changing row', async () => {
    await as('alice', async () => {
      await denied("UPDATE public.user_surf_points SET visibility = 'world' WHERE id = $1", [pid(1)], ['23514']);
      assert.equal(await scalar('SELECT visibility FROM public.user_surf_points WHERE id = $1', [pid(1)]), 'private');
    });
  });
  for (const actor of ['bob', 'carol', 'dave', 'no-jwt']) {
    test(`${actor} cannot UPDATE or DELETE another user's public/private points`, async () => {
      await as(actor, async () => {
        for (const n of [1, 2, 3]) {
          assert.deepEqual(await updatePoint(pid(n), 'Attack'), []);
          assert.deepEqual(await rows('DELETE FROM public.user_surf_points WHERE id = $1 RETURNING id', [pid(n)]), []);
        }
      });
      assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE created_by = $1', [uid(1)]), 3);
    });
  }
  test('owner may DELETE own private, friends and public points', async () => {
    await as('alice', async () => {
      for (const n of [1, 2, 3]) assert.deepEqual(await rows('DELETE FROM public.user_surf_points WHERE id = $1 RETURNING id', [pid(n)]), [{ id: pid(n) }]);
    });
  });
  test('visibility lifecycle revokes public/friend reads immediately and restores them', async () => {
    await as('alice', async () => { await db.query("UPDATE public.user_surf_points SET visibility = 'private' WHERE id = $1", [pid(3)]); });
    await as('anon', async () => assert.deepEqual(await pointIds(), []));
    await as('bob', async () => assert.deepEqual(await pointIds(), [2, 4, 5].map(pid)));
    await as('alice', async () => { await db.query("UPDATE public.user_surf_points SET visibility = 'friends' WHERE id = $1", [pid(3)]); });
    await as('bob', async () => assert.deepEqual(await pointIds(), [2, 3, 4, 5].map(pid)));
    await as('carol', async () => assert.deepEqual(await pointIds(), []));
    await as('alice', async () => { await db.query("UPDATE public.user_surf_points SET visibility = 'public' WHERE id = $1", [pid(3)]); });
    await as('anon', async () => assert.deepEqual(await pointIds(), [pid(3)]));
  });

  for (const [actor, expected] of [['alice', [1, 2, 3, 4]], ['bob', [1]], ['carol', [2]], ['dave', []], ['eve', [3]], ['frank', [4]], ['no-jwt', []]]) {
    test(`${actor}: friendship SELECT returns participants only`, async () => {
      await as(actor, async () => assert.deepEqual((await rows('SELECT id FROM public.friendships ORDER BY id')).map(row => row.id), expected.map(fid)));
    });
  }
  test('requester INSERT defaults requester, pending status, UUID and created_at', async () => {
    await as('dave', async () => {
      const friendship = await one('INSERT INTO public.friendships (friend_id) VALUES ($1) RETURNING *', [uid(2)]);
      assert.equal(friendship.user_id, uid(4)); assert.equal(friendship.friend_id, uid(2)); assert.equal(friendship.status, 'pending');
      assert.match(friendship.id, /^[0-9a-f-]{36}$/); assert.ok(Number.isFinite(Date.parse(friendship.created_at)));
    });
  });
  test('requester can create an explicit self-owned pending request', async () => {
    await as('dave', async () => assert.equal((await request(uid(4), uid(2)))[0].status, 'pending'));
  });
  for (const status of ['accepted', 'rejected']) {
    test(`requester cannot INSERT pre-${status} friendship`, async () => {
      await as('dave', async () => denied('INSERT INTO public.friendships (user_id, friend_id, status) VALUES ($1, $2, $3)', [uid(4), uid(2), status]));
    });
  }
  test('stranger cannot forge another requester', async () => {
    await as('dave', async () => denied('INSERT INTO public.friendships (user_id, friend_id) VALUES ($1, $2)', [uid(2), uid(3)]));
  });
  test('self-friendship INSERT is rejected by RLS', async () => {
    await as('dave', async () => denied('INSERT INTO public.friendships (friend_id) VALUES ($1)', [uid(4)]));
  });
  test('self-friendship is independently rejected by table constraint', async () => {
    await denied('INSERT INTO public.friendships (user_id, friend_id) VALUES ($1, $1)', [uid(4)], ['23514']);
  });
  test('friendship status outside enum is rejected', async () => {
    await denied("INSERT INTO public.friendships (user_id, friend_id, status) VALUES ($1, $2, 'unknown')", [uid(4), uid(2)], ['23514']);
  });
  test('friendship references require an existing recipient profile', async () => {
    await as('dave', async () => denied('INSERT INTO public.friendships (friend_id) VALUES ($1)', [uid(99)], ['23503']));
  });
  test('client cannot forge friendship created_at on INSERT', async () => {
    await as('dave', async () => denied("INSERT INTO public.friendships (friend_id, created_at) VALUES ($1, '2000-01-01Z')", [uid(2)]));
  });
  for (const [actor, from, to, label] of [
    ['alice', 1, 2, 'accepted same direction'], ['bob', 2, 1, 'accepted reverse direction'],
    ['alice', 1, 3, 'pending same direction'], ['carol', 3, 1, 'pending reverse direction'],
    ['eve', 5, 1, 'rejected same direction'], ['alice', 1, 5, 'rejected reverse direction'],
  ]) {
    test(`unordered pair uniqueness rejects duplicate: ${label}`, async () => {
      await as(actor, async () => denied('INSERT INTO public.friendships (user_id, friend_id) VALUES ($1, $2)', [uid(from), uid(to)], ['23505']));
    });
  }
  test('sender cannot approve or reject own pending request', async () => {
    await as('alice', async () => {
      assert.deepEqual(await respond(fid(2), 'accepted'), []);
      assert.deepEqual(await respond(fid(2), 'rejected'), []);
    });
    assert.equal(await scalar('SELECT status FROM public.friendships WHERE id = $1', [fid(2)]), 'pending');
  });
  test('sender cannot approve even if an additional permissive UPDATE policy is introduced', async () => {
    await db.exec('CREATE POLICY test_permissive_update ON public.friendships FOR UPDATE TO authenticated USING (true) WITH CHECK (true)');
    await as('alice', async () => denied("UPDATE public.friendships SET status = 'accepted' WHERE id = $1", [fid(2)]));
  });
  for (const status of ['accepted', 'rejected']) {
    test(`recipient may transition pending -> ${status}`, async () => {
      await as('carol', async () => assert.deepEqual(await respond(fid(2), status), [{ id: fid(2), status }]));
      assert.equal(await scalar('SELECT status FROM public.friendships WHERE id = $1', [fid(2)]), status);
    });
  }
  test('recipient cannot keep pending, use invalid status or clear status', async () => {
    await as('carol', async () => {
      for (const status of ['pending', 'other', null]) await denied('UPDATE public.friendships SET status = $1 WHERE id = $2', [status, fid(2)], ['42501', '23502']);
    });
  });
  for (const [actor, friendship, label] of [['bob', 1, 'accepted'], ['alice', 3, 'rejected']]) {
    for (const target of ['pending', 'accepted', 'rejected']) {
      test(`recipient cannot change terminal ${label} -> ${target}`, async () => {
        await as(actor, async () => assert.deepEqual(await respond(fid(friendship), target), []));
      });
    }
  }
  test('terminal status trigger independently prevents changing accepted and rejected rows', async () => {
    await db.exec('CREATE POLICY test_permissive_update ON public.friendships FOR UPDATE TO authenticated USING (true) WITH CHECK (true)');
    await as('bob', async () => denied("UPDATE public.friendships SET status = 'rejected' WHERE id = $1", [fid(1)]));
    await as('alice', async () => denied("UPDATE public.friendships SET status = 'accepted' WHERE id = $1", [fid(3)]));
  });
  const immutableFriend = { id: `'${fid(99)}'`, user_id: `'${uid(4)}'`, friend_id: `'${uid(4)}'`, created_at: "'2001-01-01Z'" };
  for (const [field, value] of Object.entries(immutableFriend)) {
    test(`friendship column grant denies recipient UPDATE of ${field}`, async () => {
      await as('carol', async () => denied(`UPDATE public.friendships SET ${field} = ${value}, status = 'accepted' WHERE id = $1`, [fid(2)]));
    });
    test(`friendship trigger rejects ${field} changes even with a widened column grant`, async () => {
      await db.exec(`GRANT UPDATE (${field}) ON public.friendships TO authenticated`);
      await as('carol', async () => denied(`UPDATE public.friendships SET ${field} = ${value}, status = 'accepted' WHERE id = $1`, [fid(2)]));
    });
  }
  test('friendship trigger prevents swapping requester/recipient even with widened grants', async () => {
    await db.exec('GRANT UPDATE (user_id, friend_id) ON public.friendships TO authenticated');
    await as('carol', async () => denied("UPDATE public.friendships SET user_id = friend_id, friend_id = user_id, status = 'accepted' WHERE id = $1", [fid(2)]));
  });
  test('stranger cannot approve, reject, delete or read any unrelated friendship', async () => {
    await as('dave', async () => {
      for (const n of [1, 2, 3, 4]) {
        assert.deepEqual(await respond(fid(n), 'accepted'), []);
        assert.deepEqual(await respond(fid(n), 'rejected'), []);
        assert.deepEqual(await removeFriend(fid(n)), []);
      }
      assert.deepEqual(await rows('SELECT * FROM public.friendships'), []);
    });
  });
  for (const [actor, n, label] of [['alice', 2, 'requester cancels pending'], ['carol', 2, 'recipient removes pending'], ['alice', 1, 'requester removes accepted'], ['bob', 1, 'recipient removes accepted'], ['eve', 3, 'requester removes rejected'], ['alice', 3, 'recipient removes rejected']]) {
    test(`DELETE friendship: ${label}`, async () => {
      await as(actor, async () => assert.deepEqual(await removeFriend(fid(n)), [{ id: fid(n) }]));
    });
  }
  for (const [actor, n, other, point] of [['alice', 1, 'bob', 2], ['bob', 1, 'alice', 4], ['alice', 4, 'frank', 2], ['frank', 4, 'alice', 7]]) {
    test(`${actor} removes accepted friendship ${n}: ${other} loses friends point ${point}`, async () => {
      await as(actor, async () => assert.equal((await removeFriend(fid(n))).length, 1));
      await as(other, async () => assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [pid(point)]), 0));
    });
  }
  test('remove friendship revokes direct profile and RPC name when no other readable point exists', async () => {
    await as('alice', async () => {
      assert.deepEqual(await visibleIds([uid(2)]), [uid(2)]);
      await removeFriend(fid(1));
      assert.deepEqual(await rows('SELECT id FROM public.profiles WHERE id = $1', [uid(2)]), []);
      assert.deepEqual(await visibleIds([uid(2)]), []);
    });
  });
  test('deleting pending or rejected request revokes participant-only RPC name', async () => {
    await as('alice', async () => {
      assert.deepEqual(await visibleIds([uid(3), uid(5)]), [uid(3), uid(5)]);
      await removeFriend(fid(2)); await removeFriend(fid(3));
      assert.deepEqual(await visibleIds([uid(3), uid(5)]), []);
    });
  });
  test('full cancel/reapply/accept/remove/reapply/reject lifecycle enforces immediate revocation', async () => {
    await as('alice', async () => { await removeFriend(fid(2)); await request(uid(1), uid(3)); });
    let id = await scalar('SELECT id FROM public.friendships WHERE user_id = $1 AND friend_id = $2', [uid(1), uid(3)]);
    await as('carol', async () => {
      assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [pid(2)]), 0);
      assert.equal((await respond(id, 'accepted')).length, 1);
      assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [pid(2)]), 1);
      await removeFriend(id);
      const pending = (await request(uid(3), uid(1)))[0]; id = pending.id;
      assert.equal(pending.status, 'pending');
      assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [pid(2)]), 0);
    });
    await as('alice', async () => { assert.equal((await respond(id, 'rejected')).length, 1); });
    await as('carol', async () => assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE id = $1', [pid(2)]), 0));
  });

  test('owner can update own display_name and search sees the new name', async () => {
    await as('dave', async () => assert.deepEqual(await rows("UPDATE public.profiles SET display_name = 'Dave Updated' WHERE id = $1 RETURNING *", [uid(4)]), [{ id: uid(4), display_name: 'Dave Updated' }]));
    await as('alice', async () => assert.deepEqual(await rows("SELECT * FROM public.search_profiles('Dave Updated')"), [{ id: uid(4), display_name: 'Dave Updated' }]));
  });
  test('other users cannot update a readable public-author or hidden profile name', async () => {
    await as('dave', async () => {
      for (const id of [uid(1), uid(2)]) assert.deepEqual(await rows("UPDATE public.profiles SET display_name = 'Attack' WHERE id = $1 RETURNING id", [id]), []);
    });
  });
  test('profile ID UPDATE is denied even for owner', async () => {
    await as('dave', async () => denied('UPDATE public.profiles SET id = $1 WHERE id = $2', [uid(99), uid(4)]));
  });
  test('blank display_name UPDATE fails constraint', async () => {
    await as('dave', async () => denied("UPDATE public.profiles SET display_name = '  ' WHERE id = $1", [uid(4)], ['23514']));
  });
  test('authenticated users cannot INSERT or DELETE profiles', async () => {
    await as('dave', async () => {
      await denied("INSERT INTO public.profiles (id, display_name) VALUES ($1, 'Spoof')", [uid(99)]);
      await denied('DELETE FROM public.profiles WHERE id = $1', [uid(4)]);
    });
  });
  test('search RPC discovers hidden profiles case-insensitively with exact return shape', async () => {
    await as('dave', async () => {
      assert.deepEqual(await rows('SELECT * FROM public.profiles WHERE id = $1', [uid(2)]), []);
      const result = await rows('SELECT * FROM public.search_profiles($1)', ['  bOb  ']);
      assert.deepEqual(result, [{ id: uid(2), display_name: 'Bob Friend' }]);
      assert.deepEqual(Object.keys(result[0]), ['id', 'display_name']);
      assert.ok(!JSON.stringify(result).includes('secret@example'));
    });
  });
  test('search excludes caller even when caller name matches', async () => {
    await as('alice', async () => assert.deepEqual(await rows("SELECT * FROM public.search_profiles('Alice')"), []));
  });
  for (const term of [null, '', ' ', 'A', ' A ', '123456789012345678901']) {
    test(`search rejects invalid trimmed length: ${JSON.stringify(term)}`, async () => {
      await as('dave', async () => assert.deepEqual(await rows('SELECT * FROM public.search_profiles($1)', [term]), []));
    });
  }
  for (const [term, expected] of [['Bo', 'Bob Friend'], ['Abcdefghijklmnopqrst', 'Abcdefghijklmnopqrst']]) {
    test(`search accepts boundary length ${term.length}`, async () => {
      if (term.length === 20) await as('bob', async () => { await db.query('UPDATE public.profiles SET display_name = $1 WHERE id = $2', [term, uid(2)]); });
      await as('dave', async () => assert.deepEqual(await rows('SELECT * FROM public.search_profiles($1)', [term]), [{ id: uid(2), display_name: expected }]));
    });
  }
  test('search returns at most 20 deterministic matches', async () => {
    await as('alice', async () => {
      const first = await rows("SELECT * FROM public.search_profiles('Search Crowd')");
      const second = await rows("SELECT * FROM public.search_profiles('Search Crowd')");
      assert.equal(first.length, 20); assert.deepEqual(first, second);
      assert.deepEqual(first.map(row => row.id), Array.from({ length: 20 }, (_, i) => uid(100 + i)));
    });
  });
  test('search treats SQL wildcard characters as literals, not match-all', async () => {
    await as('dave', async () => {
      for (const term of ['%%', '__', '%_']) assert.deepEqual(await rows('SELECT * FROM public.search_profiles($1)', [term]), []);
    });
  });
  test('search does not leak email strings or interpret SQL input', async () => {
    await as('dave', async () => {
      for (const term of ['alice-secret', 'example.invalid', "' OR true --"]) assert.deepEqual(await rows('SELECT * FROM public.search_profiles($1)', [term]), []);
    });
  });
  test('authenticated role without JWT cannot search or request profiles by arbitrary ID', async () => {
    await as('no-jwt', async () => {
      assert.deepEqual(await rows("SELECT * FROM public.search_profiles('Bob')"), []);
      assert.deepEqual(await visibleIds(allUsers), [uid(1)]);
    });
  });
  test('authenticated role without JWT cannot create points or friendships', async () => {
    await as('no-jwt', async () => {
      await denied(insertPointSql, [], ['42501', '23502']);
      await denied('INSERT INTO public.friendships (friend_id) VALUES ($1)', [uid(2)], ['42501', '23502']);
    });
  });

  const anonDenials = [
    ['search RPC', "SELECT * FROM public.search_profiles('Alice')", []],
    ['read friendships', 'SELECT * FROM public.friendships', []],
    ['insert point', insertPointSql, []],
    ['update public point', "UPDATE public.user_surf_points SET name = 'Anon' WHERE id = $1", [pid(3)]],
    ['delete public point', 'DELETE FROM public.user_surf_points WHERE id = $1', [pid(3)]],
    ['insert profile', "INSERT INTO public.profiles (id, display_name) VALUES ($1, 'Anon')", [uid(99)]],
    ['update profile', "UPDATE public.profiles SET display_name = 'Anon' WHERE id = $1", [uid(1)]],
    ['delete profile', 'DELETE FROM public.profiles WHERE id = $1', [uid(1)]],
    ['insert friendship', 'INSERT INTO public.friendships (user_id, friend_id) VALUES ($1, $2)', [uid(4), uid(2)]],
    ['update friendship', "UPDATE public.friendships SET status = 'accepted' WHERE id = $1", [fid(2)]],
    ['delete friendship', 'DELETE FROM public.friendships WHERE id = $1', [fid(2)]],
  ];
  for (const [label, sql, params] of anonDenials) test(`anon permission denied: ${label}`, async () => { await as('anon', async () => denied(sql, params)); });
  for (const actor of ['anon', 'alice']) {
    test(`${actor} cannot read auth.users emails or hidden profile columns`, async () => {
      await as(actor, async () => {
        await denied('SELECT email FROM auth.users');
        await denied('SELECT email FROM public.profiles', [], ['42703']);
        await denied('SELECT avatar_url FROM public.profiles', [], ['42703']);
      });
    });
    test(`${actor} cannot create an object in public schema to shadow function lookups`, async () => {
      await as(actor, async () => denied('CREATE TABLE public.shadow_attack (id integer)'));
    });
    for (const name of ['handle_new_auth_user', 'guard_surf_point_update', 'guard_friendship_update']) {
      test(`${actor} lacks direct EXECUTE on trigger function ${name}`, async () => {
        const role = actor === 'anon' ? 'anon' : 'authenticated';
        assert.equal(await scalar('SELECT has_function_privilege($1, $2, $3)', [role, `public.${name}()`, 'EXECUTE']), false);
      });
    }
  }
  test('authenticated grants are column-level only for UPDATE on all tables', async () => {
    for (const [table, allowed] of [['profiles', ['display_name']], ['user_surf_points', ['name', 'comment', 'visibility']], ['friendships', ['status']]]) {
      assert.equal(await scalar('SELECT has_table_privilege($1, $2, $3)', ['authenticated', `public.${table}`, 'UPDATE']), false);
      const columns = await rows('SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position', ['public', table]);
      for (const { column_name } of columns) assert.equal(await scalar('SELECT has_column_privilege($1, $2, $3, $4)', ['authenticated', `public.${table}`, column_name, 'UPDATE']), allowed.includes(column_name), `${table}.${column_name}`);
    }
  });
  // Bounds apply to the stored value, not only its trimmed form: padding must
  // not allow oversized API payloads to bypass CHECK constraints. PostgreSQL
  // length() counts characters rather than UTF-8 bytes.
  const pointTextBounds = [
    { field: 'name', min: 1, max: 30 },
    { field: 'comment', min: 0, max: 200 },
    { field: 'prefecture', min: 1, max: 32 },
    { field: 'region', min: 1, max: 100 },
  ];
  const invalidTextCases = ({ min, max }) => [
    ['max+1', 'x'.repeat(max + 1)],
    ['large payload', 'x'.repeat(10_000)],
    ['padded over limit', ` ${'x'.repeat(max - 1)} `],
    ...(min > 0 ? [['empty', ''], ['blank', '   ']] : []),
  ];
  const insertBoundedPoint = async overrides => {
    const values = { name: 'Bounded Point', comment: '', prefecture: 'Kochi', region: 'japan-shikoku', ...overrides };
    return one(`INSERT INTO public.user_surf_points (name, comment, prefecture, region, lat, lon)
      VALUES ($1, $2, $3, $4, 33.5, 133.5) RETURNING name, comment, prefecture, region`,
    [values.name, values.comment, values.prefecture, values.region]);
  };
  for (const bound of pointTextBounds) {
    const { field, min, max } = bound;
    for (const length of [min, max]) {
      test(`point INSERT accepts ${field} character boundary ${length}`, async () => {
        const value = 'a'.repeat(length);
        await as('dave', async () => assert.equal((await insertBoundedPoint({ [field]: value }))[field], value));
      });
    }
    for (const [label, value] of invalidTextCases(bound)) {
      test(`point INSERT CHECK rejects ${field}: ${label}`, async () => {
        const values = { name: 'Valid', comment: '', prefecture: 'Kochi', region: 'japan-shikoku', [field]: value };
        await as('dave', async () => {
          const before = await scalar('SELECT count(*)::int FROM public.user_surf_points');
          await denied(`INSERT INTO public.user_surf_points (name, comment, prefecture, region, lat, lon)
            VALUES ($1, $2, $3, $4, 33.5, 133.5)`,
          [values.name, values.comment, values.prefecture, values.region], ['23514']);
          assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points'), before);
        });
      });
    }
    if (field === 'name' || field === 'comment') {
      for (const length of [min, max]) {
        test(`owner point UPDATE accepts ${field} character boundary ${length}`, async () => {
          const value = 'a'.repeat(length);
          await as('alice', async () => {
            const result = await one(`UPDATE public.user_surf_points SET ${field} = $1 WHERE id = $2 RETURNING ${field}`, [value, pid(1)]);
            assert.equal(result[field], value);
          });
        });
      }
      for (const [label, value] of invalidTextCases(bound)) {
        test(`owner point UPDATE CHECK rejects ${field}: ${label}`, async () => {
          await as('alice', async () => {
            const before = await one('SELECT * FROM public.user_surf_points WHERE id = $1', [pid(1)]);
            await denied(`UPDATE public.user_surf_points SET ${field} = $1 WHERE id = $2`, [value, pid(1)], ['23514']);
            assert.deepEqual(await one('SELECT * FROM public.user_surf_points WHERE id = $1', [pid(1)]), before);
          });
        });
      }
    } else {
      test(`owner still cannot UPDATE immutable ${field}, including oversized values`, async () => {
        await as('alice', async () => denied(`UPDATE public.user_surf_points SET ${field} = $1 WHERE id = $2`, ['x'.repeat(max + 1), pid(1)]));
      });
    }
  }
  test('point INSERT and UPDATE accept exactly 30 name and 200 comment characters together', async () => {
    const name = 'n'.repeat(30);
    const comment = 'c'.repeat(200);
    await as('dave', async () => assert.deepEqual(await insertBoundedPoint({ name, comment }), {
      name, comment, prefecture: 'Kochi', region: 'japan-shikoku',
    }));
    await as('alice', async () => assert.deepEqual(await one(`UPDATE public.user_surf_points
      SET name = $1, comment = $2 WHERE id = $3 RETURNING name, comment`, [name, comment, pid(1)]), { name, comment }));
  });
  for (const region of ['japan-shikoku', 'custom', 'custom/offshore-break']) {
    test(`point region remains free-form and accepts ${region}`, async () => {
      await as('dave', async () => assert.equal((await insertBoundedPoint({ region })).region, region));
    });
  }
  test('point bounds count multibyte characters rather than bytes', async () => {
    await as('dave', async () => {
      const expected = { name: '波'.repeat(30), comment: '海'.repeat(200), prefecture: '県'.repeat(32), region: '域'.repeat(100) };
      assert.deepEqual(await insertBoundedPoint(expected), expected);
      await denied(`INSERT INTO public.user_surf_points (name, prefecture, region, lat, lon)
        VALUES ($1, 'Kochi', 'japan-shikoku', 33.5, 133.5)`, ['波'.repeat(31)], ['23514']);
    });
  });

  const profileBound = { min: 1, max: 30 };
  for (const length of [1, 30]) {
    test(`profile INSERT CHECK accepts display_name boundary ${length} under fixture owner`, async () => {
      // Client profile INSERT remains forbidden. Fixture-owner SQL isolates the
      // table constraint without weakening grants or adding a client policy.
      await db.query('DELETE FROM public.profiles WHERE id = $1', [uid(4)]);
      const value = 'p'.repeat(length);
      assert.deepEqual(await one('INSERT INTO public.profiles (id, display_name) VALUES ($1, $2) RETURNING display_name', [uid(4), value]), { display_name: value });
    });
    test(`profile owner UPDATE accepts display_name boundary ${length}`, async () => {
      const value = 'p'.repeat(length);
      await as('dave', async () => assert.deepEqual(await one('UPDATE public.profiles SET display_name = $1 WHERE id = $2 RETURNING display_name', [value, uid(4)]), { display_name: value }));
    });
  }
  for (const [label, value] of invalidTextCases(profileBound)) {
    test(`profile INSERT CHECK rejects display_name ${label} under fixture owner`, async () => {
      await db.query('DELETE FROM public.profiles WHERE id = $1', [uid(4)]);
      await denied('INSERT INTO public.profiles (id, display_name) VALUES ($1, $2)', [uid(4), value], ['23514']);
      assert.equal(await scalar('SELECT count(*)::int FROM public.profiles WHERE id = $1', [uid(4)]), 0);
    });
    test(`profile owner UPDATE CHECK rejects display_name: ${label}`, async () => {
      await as('dave', async () => {
        await denied('UPDATE public.profiles SET display_name = $1 WHERE id = $2', [value, uid(4)], ['23514']);
        assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(4)]), 'user');
      });
    });
  }
  test('profile display_name accepts 30 multibyte characters and rejects 31', async () => {
    await as('dave', async () => {
      assert.equal((await one('UPDATE public.profiles SET display_name = $1 WHERE id = $2 RETURNING display_name', ['波'.repeat(30), uid(4)])).display_name, '波'.repeat(30));
      await denied('UPDATE public.profiles SET display_name = $1 WHERE id = $2', ['波'.repeat(31), uid(4)], ['23514']);
    });
  });

  const authNameCases = [
    ['oversized full_name', { full_name: `  ${'F'.repeat(45)}  `, name: 'Ignored fallback' }, 'F'.repeat(30)],
    ['oversized name fallback', { full_name: '   ', name: `  ${'N'.repeat(45)}  ` }, 'N'.repeat(30)],
    ['multibyte full_name', { full_name: `  ${'波'.repeat(45)}  ` }, '波'.repeat(30)],
    ['trimmed full_name', { full_name: '  Trimmed Google Name  ', name: 'Ignored fallback' }, 'Trimmed Google Name'],
  ];
  for (const [label, metadata, expected] of authNameCases) {
    test(`auth INSERT trigger normalizes ${label} to a bounded display_name`, async () => {
      await db.query('INSERT INTO auth.users (id, raw_user_meta_data) VALUES ($1, $2)', [uid(12), metadata]);
      await as(uid(12), async () => assert.equal(await scalar('SELECT display_name FROM public.profiles WHERE id = $1', [uid(12)]), expected));
    });
  }
  test('migration backfill trims and truncates full_name/name with the same trigger semantics', async () => {
    const isolated = new PGlite();
    try {
      await isolated.exec(await readFile(new URL('supabase/tests/cloud-auth-bootstrap.sql', root), 'utf8'));
      for (let i = 0; i < authNameCases.length; i += 1) {
        await isolated.query('INSERT INTO auth.users (id, raw_user_meta_data) VALUES ($1, $2)', [uid(20 + i), authNameCases[i][1]]);
      }
      await isolated.exec(await readFile(new URL('supabase/migrations/202611250001_cloud_sharing.sql', root), 'utf8'));
      for (let i = 0; i < authNameCases.length; i += 1) {
        const result = (await isolated.query('SELECT display_name FROM public.profiles WHERE id = $1', [uid(20 + i)])).rows;
        assert.deepEqual(result, [{ display_name: authNameCases[i][2] }], authNameCases[i][0]);
      }
      assert.equal((await isolated.query('SELECT count(*)::int AS value FROM public.profiles')).rows[0].value, 10);
    } finally { await isolated.close(); }
  });
  test('auth user deletion cascades profile, points and friendships without orphan records', async () => {
    await db.query('DELETE FROM auth.users WHERE id = $1', [uid(1)]);
    assert.equal(await scalar('SELECT count(*)::int FROM public.profiles WHERE id = $1', [uid(1)]), 0);
    assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points WHERE created_by = $1', [uid(1)]), 0);
    assert.equal(await scalar('SELECT count(*)::int FROM public.friendships WHERE user_id = $1 OR friend_id = $1', [uid(1)]), 0);
  });

  console.log(`Running ${tests.length} real PostgreSQL/PGlite RLS tests`);
  for (const { name, run } of tests) {
    await db.exec('BEGIN');
    try {
      await run();
      passed += 1;
      console.log(`ok ${passed + failed} - ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`not ok ${passed + failed} - ${name}`);
      console.error(error.stack ?? error);
    } finally {
      await db.exec('ROLLBACK');
    }
  }
  // Prove per-test rollback restored baseline after destructive lifecycle tests.
  assert.equal(await scalar('SELECT count(*)::int FROM public.user_surf_points'), 7);
  assert.equal(await scalar('SELECT count(*)::int FROM public.friendships'), 4);
  assert.equal(await scalar('SELECT count(*)::int FROM public.profiles'), 36);
  console.log(`RESULT: ${passed} passed; ${failed} failed; ${tests.length} total. Per-test rollback baseline: 7 points, 4 friendships, 36 profiles.`);
  console.log(`Migration: ${fileURLToPath(new URL('supabase/migrations/202611250001_cloud_sharing.sql', root))}`);
  console.log('Scope: PostgreSQL grants, SQLSTATEs, RLS, triggers, RPCs and rollback isolation; not live Supabase OAuth, PostgREST, browser or deployment integration.');
  process.exitCode = failed === 0 ? 0 : 1;
} catch (error) {
  console.error('RLS test setup/infrastructure failed:', error.stack ?? error);
  process.exitCode = 1;
} finally {
  await db.close();
}
