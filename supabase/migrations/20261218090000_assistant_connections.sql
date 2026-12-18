-- Assistant connections (MCP over OAuth): let an approved assistant read,
-- and only read, as the person who approved it.
--
-- An assistant's access token is an ordinary user JWT for a session of its
-- own, carrying a client_id claim (the OAuth client). Before this migration
-- second_factor_ok() refused it for owner/admin/editor accounts, because that
-- session never passed the code step, and allowed it in full, writes
-- included, for every other account.
--
-- Now, for any token carrying client_id:
--   * a live approval must exist for (user, client), recorded by the person
--     from a session that did pass the second factor (the consent page sits
--     behind the code step, and the recording function calls
--     require_second_factor itself);
--   * the request must run in a read-only transaction. PostgREST runs GET
--     and HEAD in READ ONLY transactions, so table reads and GET calls to
--     STABLE functions pass, and every insert, update, delete, POST rpc and
--     write inside a SECURITY DEFINER function is refused. Read-only is then
--     a rule of the database, not a convention of the assistant server.
--
-- Nothing here uses the service role, turns enforcement off, copies a
-- browser token or widens a permissive policy. Tokens without client_id
-- take exactly the path they took before.

-- 1. Approvals: one row per person and assistant, with an expiry.
CREATE TABLE IF NOT EXISTS public.assistant_connections (
  user_id uuid NOT NULL,
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 200),
  client_name text NOT NULL DEFAULT '' CHECK (length(client_name) <= 200),
  approved_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
ALTER TABLE public.assistant_connections ENABLE ROW LEVEL SECURITY;

-- Written only through the functions below; a person sees their own rows
-- (the Security page lists them). No insert, update or delete policy.
DROP POLICY IF EXISTS "Users see their own assistant connections" ON public.assistant_connections;
CREATE POLICY "Users see their own assistant connections" ON public.assistant_connections
  FOR SELECT TO authenticated USING (user_id = auth.uid());

-- 2. Whether this request comes from an assistant token, and its client.
CREATE OR REPLACE FUNCTION public.assistant_client_id()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT NULLIF(auth.jwt() ->> 'client_id', '');
$$;

-- 3. The rule, with one branch added in front of the earlier ones.
CREATE OR REPLACE FUNCTION public.second_factor_ok()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    auth.uid() IS NULL
    OR CASE
      WHEN public.assistant_client_id() IS NOT NULL THEN
        current_setting('transaction_read_only', true) = 'on'
        AND EXISTS (
          SELECT 1 FROM public.assistant_connections
           WHERE user_id = auth.uid()
             AND client_id = public.assistant_client_id()
             AND expires_at > now()
        )
      ELSE
        NOT COALESCE((SELECT enforce FROM public.second_factor_settings WHERE id = 1), false)
        OR NOT public.second_factor_required(auth.uid())
        OR EXISTS (
          SELECT 1 FROM public.session_second_factor
           WHERE user_id = auth.uid()
             AND session_id::text = COALESCE(auth.jwt() ->> 'session_id', '')
        )
    END;
$$;
REVOKE ALL ON FUNCTION public.second_factor_ok() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.second_factor_ok() TO authenticated, service_role;

-- 4. Recording an approval: from the consent page, in a verified browser
--    session. An assistant token can never approve itself (its own
--    transaction would also be refused by the rule above). 90 days, then the
--    person approves again.
CREATE OR REPLACE FUNCTION public.approve_assistant_connection(_client_id text, _client_name text DEFAULT '')
RETURNS timestamptz
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _expires timestamptz := now() + interval '90 days';
BEGIN
  PERFORM public.require_second_factor();
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  IF public.assistant_client_id() IS NOT NULL THEN
    RAISE EXCEPTION 'لا يوافق مساعد على نفسه.' USING ERRCODE = '42501';
  END IF;
  IF _client_id IS NULL OR length(btrim(_client_id)) = 0 THEN
    RAISE EXCEPTION 'client_id_required' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.assistant_connections (user_id, client_id, client_name, approved_at, expires_at)
  VALUES (auth.uid(), btrim(_client_id), left(COALESCE(_client_name, ''), 200), now(), _expires)
  ON CONFLICT (user_id, client_id) DO UPDATE
    SET client_name = EXCLUDED.client_name, approved_at = now(), expires_at = _expires;
  RETURN _expires;
END;
$$;
REVOKE ALL ON FUNCTION public.approve_assistant_connection(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_assistant_connection(text, text) TO authenticated;

-- 5. Cutting one off: the person's own row, from a verified browser session.
CREATE OR REPLACE FUNCTION public.revoke_assistant_connection(_client_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _n integer;
BEGIN
  PERFORM public.require_second_factor();
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.assistant_connections
   WHERE user_id = auth.uid() AND client_id = _client_id;
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_assistant_connection(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_assistant_connection(text) TO authenticated;

-- 6. The new table carries the restrictive second-factor policy like every
--    other: an assistant cannot read the list of assistants, and a
--    password-only session of an admin cannot either.
DROP POLICY IF EXISTS second_factor ON public.assistant_connections;
CREATE POLICY second_factor ON public.assistant_connections AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.second_factor_ok())) WITH CHECK ((SELECT public.second_factor_ok()));
