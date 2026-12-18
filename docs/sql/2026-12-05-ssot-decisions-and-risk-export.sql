-- ============================================================================
-- Owner block, 5 December 2026: apply 20261205120000_ssot_decisions_and_risk_export
-- (RD-2: the governance feed records change_orders.gov_decision_id, so
-- approving a change order on a linked project works once governance has
-- decided; RD-1: the read-only export of Ruya risks of linked records for
-- governance's wb_risks). Run once in Lovable Cloud's SQL editor, in the
-- same sitting as and right after 2026-12-05-ssot-linked-records.sql (that
-- one alone would leave linked approvals waiting on a writer that does not
-- exist yet); running it again changes nothing. The last line is one
-- verification row: ssot_decisions_ok must read true.
-- Body below is supabase/migrations/20261205120000_ssot_decisions_and_risk_export.sql
-- byte for byte, inside one transaction.
-- ============================================================================
BEGIN;

-- Governance decisions in, Ruya risks out (منظومة الحوكمة), 5 December 2026.
-- Follows 20261205110000_ssot_linked_records; it is not edited.
--
-- RD-2: 20261205110000 lets a change order on a linked project become
-- 'approved' only when change_orders.gov_decision_id is set, and only the
-- service role may set it. Nothing set it, so approval on linked projects
-- would have stopped. ext_record_change_order_decision() is that writer:
-- the finance-feed function calls it (op "record_decision", HMAC-signed by
-- governance) with a wb_decisions.id. It records the decision only; the
-- approval itself stays a Ruya action (the form, which then also adds the
-- order's budget items), so the money rules in src/lib/finance do not move.
-- ext_change_orders_for_decision() lists what governance has to decide.
--
-- RD-1: risks of linked records are frozen in Ruya by 20261205110000
-- (risks_linked_readonly) and governance's wb_risks is the register.
-- ext_linked_risks() is the read-only export governance imports from, once
-- and then for reconciliation: every Ruya risk of a linked project, or of a
-- portfolio under a linked company, with its governance ids.
--
-- All three are service-role only (the feed); none is callable from the app.
-- No table is changed. Idempotent: every statement can run twice.

CREATE OR REPLACE FUNCTION public.ext_record_change_order_decision(
  p_change_order uuid, p_gov_decision_id text, p_gov_item_id text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  co record;
  dec text := NULLIF(btrim(p_gov_decision_id), '');
BEGIN
  IF dec IS NULL OR length(dec) > 128 THEN
    RETURN 'bad_decision';
  END IF;
  SELECT c.id, c.gov_decision_id, p.gov_item_id INTO co
  FROM public.change_orders c JOIN public.projects p ON p.id = c.project_id
  WHERE c.id = p_change_order
  FOR UPDATE OF c;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF NULLIF(btrim(co.gov_item_id), '') IS NULL THEN
    RETURN 'not_linked';
  END IF;
  IF co.gov_item_id IS DISTINCT FROM NULLIF(btrim(p_gov_item_id), '') THEN
    RETURN 'item_mismatch';
  END IF;
  IF co.gov_decision_id = dec THEN
    RETURN 'unchanged';
  END IF;
  IF NULLIF(btrim(co.gov_decision_id), '') IS NOT NULL THEN
    RETURN 'already_decided';
  END IF;
  UPDATE public.change_orders SET gov_decision_id = dec WHERE id = p_change_order;
  RETURN 'recorded';
END;
$fn$;
REVOKE ALL ON FUNCTION public.ext_record_change_order_decision(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ext_record_change_order_decision(uuid, text, text) TO service_role;

-- Change orders of linked projects, with the decision they carry (or not).
CREATE OR REPLACE FUNCTION public.ext_change_orders_for_decision(p_ids uuid[])
RETURNS TABLE (id uuid, project_id uuid, gov_item_id text, description text, change_type text,
               amount_impact numeric, duration_impact integer, status text,
               gov_decision_id text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
  SELECT c.id, c.project_id, p.gov_item_id, c.description, c.change_type,
         c.amount_impact, c.duration_impact, c.status, c.gov_decision_id, c.created_at
  FROM public.change_orders c JOIN public.projects p ON p.id = c.project_id
  WHERE p.id = ANY(p_ids) AND NULLIF(btrim(p.gov_item_id), '') IS NOT NULL
  ORDER BY c.project_id, c.created_at;
$fn$;
REVOKE ALL ON FUNCTION public.ext_change_orders_for_decision(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ext_change_orders_for_decision(uuid[]) TO service_role;

-- RD-1: the read-only export of Ruya risks of linked records, for wb_risks.
CREATE OR REPLACE FUNCTION public.ext_linked_risks()
RETURNS TABLE (id uuid, project_id uuid, gov_item_id text, portfolio_id uuid, gov_org_id text,
               title text, description text, probability text, impact text, category text,
               status text, mitigation_plan text, owner text, identified_date text,
               closed_date text, financial_impact numeric, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
  SELECT r.id, r.project_id, NULLIF(btrim(p.gov_item_id), ''), r.portfolio_id,
         NULLIF(btrim(COALESCE(pc.gov_org_id, fc.gov_org_id)), ''),
         r.title, r.description, r.probability, r.impact, r.category,
         r.status, r.mitigation_plan, r.owner, r.identified_date,
         r.closed_date, r.financial_impact, r.created_at
  FROM public.risks r
  LEFT JOIN public.projects p ON p.id = r.project_id
  LEFT JOIN public.companies pc ON pc.id = p.company_id
  LEFT JOIN public.portfolios pf ON pf.id = r.portfolio_id
  LEFT JOIN public.companies fc ON fc.id = pf.company_id
  WHERE NULLIF(btrim(p.gov_item_id), '') IS NOT NULL
     OR NULLIF(btrim(fc.gov_org_id), '') IS NOT NULL
  ORDER BY r.created_at, r.id;
$fn$;
REVOKE ALL ON FUNCTION public.ext_linked_risks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ext_linked_risks() TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205120000', 'ssot_decisions_and_risk_export')
ON CONFLICT (version) DO NOTHING;

COMMIT;

SELECT
  has_function_privilege('service_role', 'public.ext_record_change_order_decision(uuid, text, text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.ext_change_orders_for_decision(uuid[])', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.ext_linked_risks()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.ext_record_change_order_decision(uuid, text, text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.ext_linked_risks()', 'EXECUTE')
  AND EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205120000')
  AS ssot_decisions_ok;
