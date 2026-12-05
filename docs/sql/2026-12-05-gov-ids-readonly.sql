-- ============================================================================
-- Owner block, 5 December 2026: apply 20261205100000_gov_ids_readonly
-- (owner decision R6: governance ids are read-only in Ruya; the governance
-- system's wb_finance_links is the single writer). Run once in Lovable
-- Cloud's SQL editor after 2026-12-05-governance-link.sql; running it again
-- changes nothing. The last line is one verification row: gov_ids_readonly_ok
-- must read true.
-- For the drift report, afterwards and as often as wanted, run on its own:
--   SELECT * FROM public.gov_link_report();
-- Body below is supabase/migrations/20261205100000_gov_ids_readonly.sql
-- byte for byte, inside one transaction.
-- ============================================================================
BEGIN;

-- Governance ids are read-only in Ruya (owner decision R6, 5 December 2026).
--
-- The governance system's wb_finance_links is the single writer of the link
-- between a governance org/item and a Ruya company/project. Ruya only reads
-- companies.gov_org_id and projects.gov_item_id: no page, service or signed-in
-- session may set, change or clear them. The governance side writes them with
-- the service role; the owner can still correct one from the SQL editor
-- (postgres). Every other role — anon, authenticated, and any role a future
-- grant adds — is refused here, on the server, whatever the client sends.
--
-- An insert or update that leaves the id as it was (null on a new row, or the
-- same value on an edit that sends the whole row) passes untouched.
--
-- gov_link_report() lists every company and project with its governance id,
-- or the lack of one, for the owner to compare against wb_finance_links.
-- Ruya cannot see governance's table, so it reports what it holds and flags
-- what is suspicious on this side alone (a linked project under an unlinked
-- company, a blank id).
--
-- Idempotent: every statement can run twice.

CREATE OR REPLACE FUNCTION public.gov_ids_readonly()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  col text := TG_ARGV[0];
  old_v text;
  new_v text;
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  new_v := to_jsonb(NEW) ->> col;
  IF TG_OP = 'UPDATE' THEN
    old_v := to_jsonb(OLD) ->> col;
  END IF;
  IF new_v IS DISTINCT FROM old_v THEN
    RAISE EXCEPTION 'gov_ids_readonly: %.% is set by the governance system only', TG_TABLE_NAME, col
      USING ERRCODE = '42501',
            HINT = 'الربط بمنظومة الحوكمة يُدار من الحوكمة (wb_finance_links)، ورؤية تقرؤه فقط.';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.gov_ids_readonly() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS companies_gov_org_id_readonly ON public.companies;
CREATE TRIGGER companies_gov_org_id_readonly
  BEFORE INSERT OR UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.gov_ids_readonly('gov_org_id');

DROP TRIGGER IF EXISTS projects_gov_item_id_readonly ON public.projects;
CREATE TRIGGER projects_gov_item_id_readonly
  BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.gov_ids_readonly('gov_item_id');

-- The drift report: one row per company and project. Names and ids only,
-- never an amount.
CREATE OR REPLACE FUNCTION public.gov_link_report()
RETURNS TABLE (kind text, id uuid, company_id uuid, name text, gov_id text, linked boolean, issue text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
  SELECT 'company', c.id, c.id, c.name, c.gov_org_id,
         NULLIF(btrim(c.gov_org_id), '') IS NOT NULL,
         CASE WHEN c.gov_org_id IS NOT NULL AND btrim(c.gov_org_id) = '' THEN 'blank_gov_id' END
  FROM public.companies c
  UNION ALL
  SELECT 'project', p.id, p.company_id, p.name, p.gov_item_id,
         NULLIF(btrim(p.gov_item_id), '') IS NOT NULL,
         CASE
           WHEN p.gov_item_id IS NOT NULL AND btrim(p.gov_item_id) = '' THEN 'blank_gov_id'
           WHEN NULLIF(btrim(p.gov_item_id), '') IS NOT NULL AND NULLIF(btrim(c.gov_org_id), '') IS NULL
             THEN 'project_linked_company_unlinked'
         END
  FROM public.projects p LEFT JOIN public.companies c ON c.id = p.company_id
  ORDER BY 1, 6 DESC, 4;
$fn$;
REVOKE ALL ON FUNCTION public.gov_link_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gov_link_report() TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205100000', 'gov_ids_readonly')
ON CONFLICT (version) DO NOTHING;

COMMIT;

SELECT
  (SELECT count(*) FROM pg_trigger
     WHERE NOT tgisinternal AND tgenabled <> 'D'
       AND ((tgrelid = 'public.companies'::regclass AND tgname = 'companies_gov_org_id_readonly')
         OR (tgrelid = 'public.projects'::regclass AND tgname = 'projects_gov_item_id_readonly'))) = 2
  AND to_regprocedure('public.gov_link_report()') IS NOT NULL
  AND NOT has_function_privilege('authenticated', 'public.gov_link_report()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.gov_link_report()', 'EXECUTE')
  AND EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205100000')
  AS gov_ids_readonly_ok;
