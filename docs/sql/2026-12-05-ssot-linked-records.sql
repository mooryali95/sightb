-- ============================================================================
-- Owner block, 5 December 2026: apply 20261205110000_ssot_linked_records
-- (records linked to governance: names, grouping, portfolios, milestones and
-- risks are read-only in Ruya on the server, and approving a change order on
-- a linked project needs a governance decision id). Run once in Lovable
-- Cloud's SQL editor after 2026-12-05-gov-ids-readonly.sql; running it again
-- changes nothing. The last line is one verification row: ssot_linked_ok
-- must read true.
-- Run 2026-12-05-ssot-decisions-and-risk-export.sql right after it, in the
-- same sitting: it adds the governance writer of gov_decision_id (RD-2),
-- without which approving a change order on a linked project waits.
-- For the one-time reconciliation list, afterwards, run on its own:
--   SELECT * FROM public.ssot_link_report();
-- Body below is supabase/migrations/20261205110000_ssot_linked_records.sql
-- byte for byte, inside one transaction.
-- ============================================================================
BEGIN;

-- Single source of truth for records linked to governance (منظومة الحوكمة),
-- 5 December 2026. Follows 20261205090000_governance_link and
-- 20261205100000_gov_ids_readonly; neither is edited.
--
-- Once a company carries gov_org_id or a project carries gov_item_id, the
-- governance system owns its identity, hierarchy, plan, risks and decisions.
-- The client already hides the create and edit points (see
-- src/lib/__tests__/governance-readonly-guard.test.tsx); this migration makes
-- the server refuse them too, for every role but the service role and the
-- owner's SQL editor:
--
--   1. companies.name / projects.name: read-only once linked (the name is
--      wb_orgs.name_ar / wb_items.name in governance).
--   2. projects.portfolio_id: read-only once linked (grouping comes from
--      wb_items -> wb_portfolios; Ruya portfolios are legacy).
--   3. portfolios under a linked company: no insert, update or delete.
--   4. milestones of a linked project: no insert, update or delete (the plan
--      belongs to the governance Planner).
--   5. risks of a linked project, or of a portfolio under a linked company:
--      no insert, update or delete (governance's wb_risks is the register).
--   6. change_orders.gov_decision_id (text, a wb_decisions.id reference, set
--      by the governance side only): on a linked project a change order may
--      become 'approved' only when it carries a decision id. Ruya keeps the
--      numbers (amount_impact, duration_impact); governance owns the approval.
--      ext_project_finance_summary is not changed: its approved sum must stay
--      equal to src/lib/finance (the parity test), and with this rule every
--      newly approved order on a linked project already carries a decision.
--
-- Unlinked records are untouched: Ruya keeps working for projects that are
-- not in governance. No table is dropped and no row is rewritten.
--
-- ssot_link_report() lists what predates these rules: approved change orders
-- on linked projects without a decision id, and Ruya-entered risks and
-- milestones on linked projects, for the owner to reconcile once.
--
-- Idempotent: every statement can run twice.

-- The link checks read past RLS (a caller may write a child row of a project
-- whose parent row it cannot see) and return one boolean, never a row. The
-- triggers below run as the caller, so the caller needs EXECUTE on them.
CREATE OR REPLACE FUNCTION public.ssot_project_linked(p_project uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  PERFORM public.require_second_factor();
  RETURN EXISTS (SELECT 1 FROM public.projects p
                 WHERE p.id = p_project AND NULLIF(btrim(p.gov_item_id), '') IS NOT NULL);
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_project_linked(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssot_project_linked(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ssot_company_linked(p_company uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  PERFORM public.require_second_factor();
  RETURN EXISTS (SELECT 1 FROM public.companies c
                 WHERE c.id = p_company AND NULLIF(btrim(c.gov_org_id), '') IS NOT NULL);
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_company_linked(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssot_company_linked(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ssot_portfolio_linked(p_portfolio uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  PERFORM public.require_second_factor();
  RETURN EXISTS (SELECT 1 FROM public.portfolios pf
                 JOIN public.companies c ON c.id = pf.company_id
                 WHERE pf.id = p_portfolio AND NULLIF(btrim(c.gov_org_id), '') IS NOT NULL);
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_portfolio_linked(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssot_portfolio_linked(uuid) TO authenticated, service_role;

-- 1 and 2: names and grouping of linked companies and projects.
CREATE OR REPLACE FUNCTION public.ssot_linked_identity_readonly()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  gov_col text := TG_ARGV[0];
  col text;
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') OR NULLIF(btrim(to_jsonb(OLD) ->> gov_col), '') IS NULL THEN
    RETURN NEW;
  END IF;
  FOREACH col IN ARRAY TG_ARGV[1:] LOOP
    IF (to_jsonb(NEW) ->> col) IS DISTINCT FROM (to_jsonb(OLD) ->> col) THEN
      RAISE EXCEPTION 'ssot_linked_readonly: %.% belongs to the governance system once linked', TG_TABLE_NAME, col
        USING ERRCODE = '42501',
              HINT = 'هذا السجل مرتبط بمنظومة الحوكمة، فاسمه وتصنيفه يُداران من الحوكمة.';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_linked_identity_readonly() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS companies_linked_identity_readonly ON public.companies;
CREATE TRIGGER companies_linked_identity_readonly
  BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.ssot_linked_identity_readonly('gov_org_id', 'name');

DROP TRIGGER IF EXISTS projects_linked_identity_readonly ON public.projects;
CREATE TRIGGER projects_linked_identity_readonly
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.ssot_linked_identity_readonly('gov_item_id', 'name', 'portfolio_id');

-- 3, 4 and 5: portfolios, milestones and risks under a linked record.
CREATE OR REPLACE FUNCTION public.ssot_linked_children_readonly()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  r jsonb;
  locked boolean := false;
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  FOREACH r IN ARRAY ARRAY[
    CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END,
    CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END] LOOP
    CONTINUE WHEN r IS NULL;
    IF TG_TABLE_NAME = 'portfolios' THEN
      locked := locked OR public.ssot_company_linked((r ->> 'company_id')::uuid);
    ELSE
      locked := locked
        OR public.ssot_project_linked((r ->> 'project_id')::uuid)
        OR (TG_TABLE_NAME = 'risks' AND public.ssot_portfolio_linked((r ->> 'portfolio_id')::uuid));
    END IF;
  END LOOP;
  IF locked THEN
    RAISE EXCEPTION 'ssot_linked_readonly: % of a record linked to governance are read-only in Ruya', TG_TABLE_NAME
      USING ERRCODE = '42501',
            HINT = 'المحافظ والمعالم والمخاطر للسجلات المرتبطة بمنظومة الحوكمة تُدار من الحوكمة.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_linked_children_readonly() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS portfolios_linked_readonly ON public.portfolios;
CREATE TRIGGER portfolios_linked_readonly
  BEFORE INSERT OR UPDATE OR DELETE ON public.portfolios
  FOR EACH ROW EXECUTE FUNCTION public.ssot_linked_children_readonly();

DROP TRIGGER IF EXISTS milestones_linked_readonly ON public.milestones;
CREATE TRIGGER milestones_linked_readonly
  BEFORE INSERT OR UPDATE OR DELETE ON public.milestones
  FOR EACH ROW EXECUTE FUNCTION public.ssot_linked_children_readonly();

DROP TRIGGER IF EXISTS risks_linked_readonly ON public.risks;
CREATE TRIGGER risks_linked_readonly
  BEFORE INSERT OR UPDATE OR DELETE ON public.risks
  FOR EACH ROW EXECUTE FUNCTION public.ssot_linked_children_readonly();

-- 6: approval of a change order on a linked project is a governance decision.
ALTER TABLE public.change_orders ADD COLUMN IF NOT EXISTS gov_decision_id text;

CREATE OR REPLACE FUNCTION public.ssot_change_order_decision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.gov_decision_id IS DISTINCT FROM OLD.gov_decision_id
     OR TG_OP = 'INSERT' AND NEW.gov_decision_id IS NOT NULL THEN
    RAISE EXCEPTION 'ssot_linked_readonly: change_orders.gov_decision_id is set by the governance system only'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'approved'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved')
     AND NULLIF(btrim(NEW.gov_decision_id), '') IS NULL
     AND public.ssot_project_linked(NEW.project_id) THEN
    RAISE EXCEPTION 'ssot_linked_readonly: approving a change order on a linked project needs a governance decision'
      USING ERRCODE = '42501',
            HINT = 'اعتماد أمر التغيير لمشروع مرتبط بمنظومة الحوكمة قرار يُتخذ في الحوكمة.';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_change_order_decision() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS change_orders_decision ON public.change_orders;
CREATE TRIGGER change_orders_decision
  BEFORE INSERT OR UPDATE ON public.change_orders
  FOR EACH ROW EXECUTE FUNCTION public.ssot_change_order_decision();

-- What predates the rules, for the owner to reconcile once. Ids and names
-- only, never an amount.
CREATE OR REPLACE FUNCTION public.ssot_link_report()
RETURNS TABLE (kind text, id uuid, project_id uuid, gov_item_id text, label text, issue text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
  SELECT 'change_order', co.id, p.id, p.gov_item_id, co.description, 'approved_without_gov_decision'
  FROM public.change_orders co JOIN public.projects p ON p.id = co.project_id
  WHERE co.status = 'approved' AND NULLIF(btrim(co.gov_decision_id), '') IS NULL
    AND NULLIF(btrim(p.gov_item_id), '') IS NOT NULL
  UNION ALL
  SELECT 'risk', r.id, p.id, p.gov_item_id, r.title, 'ruya_risk_on_linked_project'
  FROM public.risks r JOIN public.projects p ON p.id = r.project_id
  WHERE NULLIF(btrim(p.gov_item_id), '') IS NOT NULL
  UNION ALL
  SELECT 'milestone', m.id, p.id, p.gov_item_id, m.name, 'ruya_milestone_on_linked_project'
  FROM public.milestones m JOIN public.projects p ON p.id = m.project_id
  WHERE NULLIF(btrim(p.gov_item_id), '') IS NOT NULL
  ORDER BY 1, 3, 5;
$fn$;
REVOKE ALL ON FUNCTION public.ssot_link_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssot_link_report() TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205110000', 'ssot_linked_records')
ON CONFLICT (version) DO NOTHING;

COMMIT;

SELECT
  (SELECT count(*) FROM pg_trigger
     WHERE NOT tgisinternal AND tgenabled <> 'D'
       AND tgname IN ('companies_linked_identity_readonly', 'projects_linked_identity_readonly',
                      'portfolios_linked_readonly', 'milestones_linked_readonly',
                      'risks_linked_readonly', 'change_orders_decision')) = 6
  AND EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'change_orders' AND column_name = 'gov_decision_id')
  AND NOT has_function_privilege('authenticated', 'public.ssot_link_report()', 'EXECUTE')
  AND EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205110000')
  AS ssot_linked_ok;
