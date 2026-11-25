-- Minimal Supabase auth surface for a real, local PostgreSQL engine.
-- The test connection is a superuser; client assertions always SET LOCAL ROLE.
CREATE ROLE anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
REVOKE ALL ON TABLE auth.users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION auth.uid() FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;

-- Model permissive Supabase-style defaults: the migration must explicitly
-- remove these grants instead of relying on a pristine PostgreSQL installation.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
GRANT CREATE ON SCHEMA public TO PUBLIC, anon, authenticated;

-- Seed users BEFORE the migration so backfill is actually exercised.
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8000-000000000001', 'alice-secret@example.invalid', '{"full_name":"Alice Owner","name":"Ignored Name","avatar_url":"https://example.invalid/ignored"}'),
  ('00000000-0000-4000-8000-000000000002', 'bob-secret@example.invalid', '{"name":"Bob Friend"}'),
  ('00000000-0000-4000-8000-000000000003', 'carol-secret@example.invalid', '{"full_name":"  ","name":"Carol Stranger"}'),
  ('00000000-0000-4000-8000-000000000004', 'dave-secret@example.invalid', '{}'),
  ('00000000-0000-4000-8000-000000000005', 'eve-secret@example.invalid', '{"full_name":"Eve Private"}'),
  ('00000000-0000-4000-8000-000000000006', 'frank-secret@example.invalid', '{"full_name":"Frank Reverse"}');
