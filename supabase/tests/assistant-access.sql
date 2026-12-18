-- ============================================================================
-- Assistant connections (20261218090000). Self-contained, rolled back, no
-- pgTAP needed: each case raises with its name when it does not hold.
--
-- An assistant token is a JWT carrying client_id. It must be refused:
--   * with no approval for that client, or with an approval for another
--     client, another person or an expired one;
--   * for any write, even approved (read-write transaction = POST);
--   * when it tries to approve itself.
-- It must be let through to read (read-only transaction = GET) once its
-- person approved it from a verified browser session, for an admin as for a
-- viewer. A browser session keeps behaving exactly as before.
--
-- The read-write cases come first: a transaction can turn read-only, never
-- back.
-- Run: psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/assistant-access.sql
-- ============================================================================
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('f0000000-0000-4000-8000-00000000aa01', 'assistant-admin@test'),
  ('f0000000-0000-4000-8000-00000000aa02', 'assistant-viewer@test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.user_roles (user_id, role, scope_type, scope_id) VALUES
  ('f0000000-0000-4000-8000-00000000aa01', 'admin', 'system', NULL),
  ('f0000000-0000-4000-8000-00000000aa02', 'viewer', 'system', NULL);
-- The browser session of the admin passed the code step; its id is the person's id.
INSERT INTO public.session_second_factor (session_id, user_id, method)
VALUES ('f0000000-0000-4000-8000-00000000aa01', 'f0000000-0000-4000-8000-00000000aa01', 'code')
ON CONFLICT DO NOTHING;
UPDATE public.second_factor_settings SET enforce = true WHERE id = 1;

-- _client NULL: the browser. _session: the JWT's session_id.
CREATE FUNCTION pg_temp.ask(_uid text, _client text, _sql text, _session text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE _out text;
BEGIN
  PERFORM set_config('request.jwt.claims', (jsonb_build_object(
      'sub', _uid, 'role', 'authenticated',
      'session_id', COALESCE(_session, gen_random_uuid()::text))
    || CASE WHEN _client IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('client_id', _client) END)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql INTO _out;
    EXECUTE 'RESET ROLE';
    RETURN COALESCE(_out, 'ok');
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    RETURN SQLSTATE;
  END;
END $$;

DO $$
DECLARE
  admin text := 'f0000000-0000-4000-8000-00000000aa01';
  viewer text := 'f0000000-0000-4000-8000-00000000aa02';
  r text;
BEGIN
  -- An admin's password-only browser session cannot approve (no second factor).
  r := pg_temp.ask(admin, NULL, 'SELECT public.approve_assistant_connection(''claude'', ''Claude'')::text', gen_random_uuid()::text);
  IF r <> '42501' THEN RAISE EXCEPTION 'unverified browser session approved an assistant: %', r; END IF;

  -- The verified browser session approves; so does the viewer, who needs no code.
  r := pg_temp.ask(admin, NULL, 'SELECT public.approve_assistant_connection(''claude'', ''Claude'')::text', admin);
  IF r !~ '^\d{4}-' THEN RAISE EXCEPTION 'verified admin could not approve: %', r; END IF;
  r := pg_temp.ask(viewer, NULL, 'SELECT public.approve_assistant_connection(''claude'', ''Claude'')::text');
  IF r !~ '^\d{4}-' THEN RAISE EXCEPTION 'viewer could not approve: %', r; END IF;

  -- An assistant cannot approve itself, or another client.
  r := pg_temp.ask(admin, 'rogue', 'SELECT public.approve_assistant_connection(''rogue'')::text');
  IF r <> '42501' THEN RAISE EXCEPTION 'assistant approved itself: %', r; END IF;

  -- Approved, but a write (read-write transaction): refused, for admin and viewer.
  r := pg_temp.ask(admin, 'claude', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'approved assistant passed in a read-write transaction: %', r; END IF;
  r := pg_temp.ask(viewer, 'claude', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'viewer assistant passed in a read-write transaction: %', r; END IF;
  r := pg_temp.ask(admin, 'claude', 'SELECT public.revoke_assistant_connection(''claude'')::text');
  IF r <> '42501' THEN RAISE EXCEPTION 'assistant revoked through a write: %', r; END IF;

  -- The browser session is unchanged: verified passes, unverified does not.
  r := pg_temp.ask(admin, NULL, 'SELECT public.second_factor_ok()::text', admin);
  IF r <> 'true' THEN RAISE EXCEPTION 'verified browser session refused: %', r; END IF;
  r := pg_temp.ask(admin, NULL, 'SELECT public.second_factor_ok()::text', gen_random_uuid()::text);
  IF r <> 'false' THEN RAISE EXCEPTION 'unverified browser session passed: %', r; END IF;

  -- Revoke from the browser removes the row; an expired approval stays in place.
  INSERT INTO public.assistant_connections (user_id, client_id, expires_at)
  VALUES (admin::uuid, 'old', now() - interval '1 minute');
  INSERT INTO public.assistant_connections (user_id, client_id, expires_at)
  VALUES (viewer::uuid, 'cut', now() + interval '1 day');
  r := pg_temp.ask(viewer, NULL, 'SELECT public.revoke_assistant_connection(''cut'')::text');
  IF r <> 'true' THEN RAISE EXCEPTION 'viewer could not revoke: %', r; END IF;
END $$;

-- From here on the transaction is read-only, as PostgREST makes a GET.
SET LOCAL transaction_read_only = on;

DO $$
DECLARE
  admin text := 'f0000000-0000-4000-8000-00000000aa01';
  viewer text := 'f0000000-0000-4000-8000-00000000aa02';
  r text;
BEGIN
  r := pg_temp.ask(admin, 'claude', 'SELECT public.second_factor_ok()::text');
  IF r <> 'true' THEN RAISE EXCEPTION 'approved admin assistant refused a read: %', r; END IF;
  r := pg_temp.ask(viewer, 'claude', 'SELECT public.second_factor_ok()::text');
  IF r <> 'true' THEN RAISE EXCEPTION 'approved viewer assistant refused a read: %', r; END IF;

  r := pg_temp.ask(admin, 'unknown-client', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'unknown client_id let through: %', r; END IF;
  r := pg_temp.ask(admin, '', 'SELECT public.second_factor_ok()::text', gen_random_uuid()::text);
  IF r <> 'false' THEN RAISE EXCEPTION 'empty client_id treated as a verified browser: %', r; END IF;
  r := pg_temp.ask(admin, 'old', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'expired approval let through: %', r; END IF;
  r := pg_temp.ask(viewer, 'cut', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'revoked approval let through: %', r; END IF;

  -- The approval is per person: the viewer's client is not the admin's.
  r := pg_temp.ask('f0000000-0000-4000-8000-00000000aa03', 'claude', 'SELECT public.second_factor_ok()::text');
  IF r <> 'false' THEN RAISE EXCEPTION 'approval of another person let through: %', r; END IF;

  -- Through the restrictive policy: the assistant reads the table it may read,
  -- and sees no assistant connections of anyone else.
  r := pg_temp.ask(admin, 'claude', 'SELECT count(*)::text FROM public.assistant_connections WHERE user_id <> auth.uid()');
  IF r <> '0' THEN RAISE EXCEPTION 'assistant saw another person''s connections: %', r; END IF;
  r := pg_temp.ask(admin, 'unknown-client', 'SELECT count(*)::text FROM public.assistant_connections');
  IF r <> '0' THEN RAISE EXCEPTION 'unknown client read rows: %', r; END IF;

  RAISE NOTICE 'assistant-access: all cases hold';
END $$;

ROLLBACK;
