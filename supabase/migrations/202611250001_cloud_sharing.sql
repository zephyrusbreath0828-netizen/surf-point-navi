BEGIN;

-- No dependency on pgcrypto: gen_random_uuid() is built into PostgreSQL.
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT 'user'
    CHECK (pg_catalog.length(display_name) BETWEEN 1 AND 30
      AND pg_catalog.length(pg_catalog.btrim(display_name)) > 0)
);

CREATE TABLE public.user_surf_points (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (pg_catalog.length(name) BETWEEN 1 AND 30
    AND pg_catalog.length(pg_catalog.btrim(name)) > 0),
  prefecture text NOT NULL CHECK (pg_catalog.length(prefecture) BETWEEN 1 AND 32
    AND pg_catalog.length(pg_catalog.btrim(prefecture)) > 0),
  region text NOT NULL CHECK (pg_catalog.length(region) BETWEEN 1 AND 100
    AND pg_catalog.length(pg_catalog.btrim(region)) > 0),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
  comment text NOT NULL DEFAULT '' CHECK (pg_catalog.length(comment) <= 200),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'friends', 'public')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE public.friendships (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT friendships_no_self CHECK (user_id <> friend_id)
);

CREATE UNIQUE INDEX friendships_unordered_pair_key
  ON public.friendships (LEAST(user_id, friend_id), GREATEST(user_id, friend_id));
CREATE INDEX friendships_recipient_idx ON public.friendships (friend_id, status);
CREATE INDEX friendships_requester_idx ON public.friendships (user_id, status);
CREATE INDEX user_surf_points_owner_visibility_idx ON public.user_surf_points (created_by, visibility);
CREATE INDEX user_surf_points_public_idx ON public.user_surf_points (visibility) WHERE visibility = 'public';

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_surf_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;

-- Supabase can configure permissive default privileges. Reset them explicitly.
REVOKE ALL ON TABLE public.profiles, public.user_surf_points, public.friendships
  FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles, public.user_surf_points TO anon, authenticated;
GRANT UPDATE (display_name) ON TABLE public.profiles TO authenticated;
GRANT INSERT (id, created_by, name, prefecture, region, lat, lon, comment, visibility)
  ON TABLE public.user_surf_points TO authenticated;
GRANT UPDATE (name, comment, visibility) ON TABLE public.user_surf_points TO authenticated;
GRANT DELETE ON TABLE public.user_surf_points TO authenticated;
GRANT SELECT, DELETE ON TABLE public.friendships TO authenticated;
GRANT INSERT (id, user_id, friend_id, status) ON TABLE public.friendships TO authenticated;
GRANT UPDATE (status) ON TABLE public.friendships TO authenticated;

CREATE POLICY friendships_read_participants ON public.friendships
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR auth.uid() = friend_id);
CREATE POLICY friendships_request_self ON public.friendships
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND friend_id <> auth.uid() AND status = 'pending');
CREATE POLICY friendships_recipient_response ON public.friendships
  FOR UPDATE TO authenticated
  USING (auth.uid() = friend_id AND status = 'pending')
  WITH CHECK (auth.uid() = friend_id AND status IN ('accepted', 'rejected'));
CREATE POLICY friendships_delete_participants ON public.friendships
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR auth.uid() = friend_id);

CREATE POLICY user_surf_points_read_public ON public.user_surf_points
  FOR SELECT TO anon, authenticated USING (visibility = 'public');
CREATE POLICY user_surf_points_read_owner_or_friend ON public.user_surf_points
  FOR SELECT TO authenticated
  USING (
    created_by = auth.uid()
    OR (
      visibility = 'friends'
      AND EXISTS (
        SELECT 1 FROM public.friendships AS f
        WHERE f.status = 'accepted'
          AND ((f.user_id = auth.uid() AND f.friend_id = created_by)
            OR (f.friend_id = auth.uid() AND f.user_id = created_by))
      )
    )
  );
CREATE POLICY user_surf_points_insert_self ON public.user_surf_points
  FOR INSERT TO authenticated WITH CHECK (created_by = auth.uid());
CREATE POLICY user_surf_points_update_owner ON public.user_surf_points
  FOR UPDATE TO authenticated USING (created_by = auth.uid()) WITH CHECK (created_by = auth.uid());
CREATE POLICY user_surf_points_delete_owner ON public.user_surf_points
  FOR DELETE TO authenticated USING (created_by = auth.uid());

CREATE POLICY profiles_read_own_or_visible_author ON public.profiles
  FOR SELECT TO anon, authenticated
  USING (id = auth.uid() OR EXISTS (
    SELECT 1 FROM public.user_surf_points AS p WHERE p.created_by = profiles.id
  ));
CREATE POLICY profiles_update_own_name ON public.profiles
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

CREATE FUNCTION public.guard_surf_point_update()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.prefecture IS DISTINCT FROM OLD.prefecture
    OR NEW.region IS DISTINCT FROM OLD.region
    OR NEW.lat IS DISTINCT FROM OLD.lat
    OR NEW.lon IS DISTINCT FROM OLD.lon
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
    RAISE EXCEPTION 'Only name, comment and visibility may be changed' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_surf_point_update() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER user_surf_points_guard_update BEFORE UPDATE ON public.user_surf_points
  FOR EACH ROW EXECUTE FUNCTION public.guard_surf_point_update();

CREATE FUNCTION public.guard_friendship_update()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.friend_id IS DISTINCT FROM OLD.friend_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR auth.uid() IS DISTINCT FROM OLD.friend_id
    OR OLD.status <> 'pending'
    OR NEW.status IS NULL
    OR NEW.status NOT IN ('accepted', 'rejected') THEN
    RAISE EXCEPTION 'Only the recipient may accept or reject a pending request' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_friendship_update() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER friendships_guard_update BEFORE UPDATE ON public.friendships
  FOR EACH ROW EXECUTE FUNCTION public.guard_friendship_update();

-- This trigger alone needs elevated INSERT on profiles during auth user creation.
CREATE FUNCTION public.handle_new_auth_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, pg_catalog.left(COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'name'), ''),
    'user'
  ), 30));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_auth_user_created_cloud_profile AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

INSERT INTO public.profiles (id, display_name)
SELECT u.id, pg_catalog.left(COALESCE(
  NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'full_name'), ''),
  NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'name'), ''),
  'user'
), 30) FROM auth.users AS u;

-- Definer access is necessary for name-only discovery beyond ordinary profile RLS.
-- Literal substring matching means '%' and '_' never become enumeration wildcards.
CREATE FUNCTION public.search_profiles(search_term text)
RETURNS TABLE (id uuid, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.display_name FROM public.profiles AS p
  WHERE auth.uid() IS NOT NULL
    AND p.id <> auth.uid()
    AND pg_catalog.length(pg_catalog.btrim(search_term)) BETWEEN 2 AND 20
    AND pg_catalog.strpos(pg_catalog.lower(p.display_name), pg_catalog.lower(pg_catalog.btrim(search_term))) > 0
  ORDER BY pg_catalog.lower(p.display_name), p.id
  LIMIT 20;
$$;
REVOKE ALL ON FUNCTION public.search_profiles(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_profiles(text) TO authenticated;

-- This definer RPC additionally exposes participants' names, not their rows.
-- Point readability is deliberately mirrored from the point SELECT policies because
-- the function owner can bypass RLS. Never replace this with an unfiltered lookup.
CREATE FUNCTION public.visible_profiles(profile_ids uuid[])
RETURNS TABLE (id uuid, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.display_name FROM public.profiles AS p
  WHERE p.id = ANY(profile_ids)
    AND (
      p.id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.friendships AS f
        WHERE (f.user_id = auth.uid() AND f.friend_id = p.id)
           OR (f.friend_id = auth.uid() AND f.user_id = p.id)
      )
      OR EXISTS (
        SELECT 1 FROM public.user_surf_points AS s
        WHERE s.created_by = p.id AND (
          s.visibility = 'public' OR s.created_by = auth.uid()
          OR (s.visibility = 'friends' AND EXISTS (
            SELECT 1 FROM public.friendships AS f
            WHERE f.status = 'accepted'
              AND ((f.user_id = auth.uid() AND f.friend_id = s.created_by)
                OR (f.friend_id = auth.uid() AND f.user_id = s.created_by))
          ))
        )
      )
    )
  ORDER BY p.id;
$$;
REVOKE ALL ON FUNCTION public.visible_profiles(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.visible_profiles(uuid[]) TO anon, authenticated;

COMMIT;
