-- Loaded after the migration. Users 7+ exercise the auth.users INSERT trigger.
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8000-000000000007', 'grace-secret@example.invalid', '{"full_name":"Grace Trigger","name":"Wrong Name"}'),
  ('00000000-0000-4000-8000-000000000008', 'henry-secret@example.invalid', '{"name":"Henry Trigger"}'),
  ('00000000-0000-4000-8000-000000000009', 'ivan-secret@example.invalid', '{}'),
  ('00000000-0000-4000-8000-000000000010', 'jane-secret@example.invalid', '{"full_name":" ","name":" Jane Trimmed "}'),
  ('00000000-0000-4000-8000-000000000011', 'empty-secret@example.invalid', '{"full_name":" ","name":" "}');
INSERT INTO auth.users (id, raw_user_meta_data)
SELECT ('00000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
       pg_catalog.jsonb_build_object('full_name', 'Search Crowd ' || pg_catalog.lpad(n::text, 2, '0'))
FROM pg_catalog.generate_series(100, 124) AS n;

INSERT INTO public.user_surf_points
  (id, created_by, name, prefecture, region, lat, lon, comment, visibility, created_at, updated_at)
VALUES
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Alice private', 'Kochi', 'Shikoku', 33.5, 133.5, 'secret', 'private', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Alice friends', 'Kochi', 'Shikoku', 33.6, 133.6, 'shared', 'friends', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'Alice public', 'Kochi', 'Shikoku', 33.7, 133.7, 'public', 'public', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002', 'Bob friends', 'Chiba', 'Kanto', 35.1, 140.1, '', 'friends', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000002', 'Bob private', 'Chiba', 'Kanto', 35.2, 140.2, '', 'private', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000005', 'Eve friends', 'Miyazaki', 'Kyushu', 31.8, 131.4, '', 'friends', '2020-01-01Z', '2020-01-01Z'),
  ('10000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000006', 'Frank friends', 'Chiba', 'Kanto', 35.3, 140.3, '', 'friends', '2020-01-01Z', '2020-01-01Z');

-- Only pending requests are inserted directly; accepted/rejected states go
-- through real recipient-role UPDATEs in the test runner's baseline setup.
INSERT INTO public.friendships (id, user_id, friend_id) VALUES
  ('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
  ('20000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003'),
  ('20000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001');
