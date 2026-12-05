-- ============================================================================
-- Owner block, 5 December 2026: apply 20261205090000_governance_link
-- (the governance link: gov ids on companies/projects, the finance-feed
-- replay table and the two service-role functions). Run once in Lovable
-- Cloud's SQL editor; running it again changes nothing. The last line is one
-- verification row: governance_link_ok must read true.
-- Body below is supabase/migrations/20261205090000_governance_link.sql
-- byte for byte, inside one transaction.
-- ============================================================================
BEGIN;

-- Governance link (منظومة الحوكمة ← رؤية), contract v1.
--
-- Identity belongs to the governance system: a Ruya company or project
-- stores only the governance id it maps to (companies.gov_org_id → wb_orgs.id,
-- projects.gov_item_id → wb_items.id). Ruya owns the money figures only, and
-- the governance side pulls them, read-only, through the finance-feed edge
-- function, which signs every request (HMAC) and calls the two functions
-- below with the service role. Nothing here is callable by anon or by a
-- signed-in user.
--
-- ext_project_finance_summary mirrors src/lib/finance (getProjectSummary,
-- calculateEVM, getBaselineMonthlyPV, getTotalPlanned, getCurrentMonth)
-- field by field; src/lib/finance/__tests__/ext-parity.test.ts holds the two
-- together on fixtures. Change one, change both.
--
-- Idempotent: every statement can run twice.

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS gov_org_id text;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS gov_item_id text;
CREATE UNIQUE INDEX IF NOT EXISTS companies_gov_org_uidx ON public.companies (gov_org_id) WHERE gov_org_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS projects_gov_item_uidx ON public.projects (gov_item_id) WHERE gov_item_id IS NOT NULL;

-- Replay guard for finance-feed: one row per nonce seen in the last minutes.
CREATE TABLE IF NOT EXISTS public.ext_feed_nonces (
  nonce text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ext_feed_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ext_feed_nonces FROM anon, authenticated, PUBLIC;
-- No permissive policy: only the service role (which bypasses RLS) reads or
-- writes it. The second-factor rule covers it like every other table.
DROP POLICY IF EXISTS second_factor ON public.ext_feed_nonces;
CREATE POLICY second_factor ON public.ext_feed_nonces AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.second_factor_ok())) WITH CHECK ((SELECT public.second_factor_ok()));

CREATE OR REPLACE FUNCTION public.ext_project_finance_summary(p_ids uuid[], p_now timestamptz DEFAULT now())
RETURNS TABLE (
  project_id uuid,
  gov_item_id text,
  currency text,
  contract_value numeric,
  approved_change_orders numeric,
  effective_contract_value numeric,
  bac numeric,
  counted_expenses numeric,
  committed numeric,
  invoiced numeric,
  collected numeric,
  outstanding numeric,
  pv numeric,
  ev numeric,
  cpi numeric,
  eac numeric,
  data_quality_flags text[],
  computed_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
WITH p AS (
  SELECT pr.id, pr.gov_item_id, COALESCE(NULLIF(pr.currency, ''), 'SAR') AS currency,
         COALESCE(pr.contract_value, 0)::numeric AS contract_value,
         (pr.contract_value IS NULL OR pr.contract_value = 0) AS no_cv,
         COALESCE(pr.duration_months, 0) AS d,
         pr.percent_complete,
         COALESCE(pr.percent_complete, 0)::numeric AS pc,
         -- start_date is text; getCurrentMonth treats '' as no start date.
         CASE WHEN pr.start_date ~ '^\d{4}-\d{2}-\d{2}' THEN left(pr.start_date, 10)::date END AS start_d
  FROM public.projects pr
  WHERE pr.id = ANY (p_ids)
),
pm AS (   -- getCurrentMonth, in Riyadh time; calculateEVM receives min(D, month)
  SELECT p.*,
    LEAST(p.d, CASE
      WHEN p.start_d IS NULL THEN ceil(p.d / 2.0)::int
      ELSE GREATEST(1, LEAST(p.d,
        (extract(year FROM (p_now AT TIME ZONE 'Asia/Riyadh'))::int - extract(year FROM p.start_d)::int) * 12
        + (extract(month FROM (p_now AT TIME ZONE 'Asia/Riyadh'))::int - extract(month FROM p.start_d)::int) + 1))
    END) AS cm
  FROM p
),
-- getCountedExpenses: not rejected, not an advance still outstanding
-- (flagOutstandingAdvances: a paid advance request that created the expense
-- and is still outstanding).
ce AS (
  SELECT e.project_id, e.amount::numeric AS amount, e.month, e.approval_status
  FROM public.expenses e
  WHERE e.project_id = ANY (p_ids)
    AND e.approval_status IS DISTINCT FROM 'rejected'
    AND NOT EXISTS (
      SELECT 1 FROM public.payment_requests r
      WHERE r.request_type::text = 'advance' AND r.auto_created_expense_id = e.id AND r.is_advance_outstanding)
),
bl AS (   -- the active baseline; the newest when several are active
  SELECT DISTINCT ON (b.project_id) b.project_id, b.id,
         count(*) OVER (PARTITION BY b.project_id) AS n_active
  FROM public.cost_baselines b
  WHERE b.project_id = ANY (p_ids) AND b.is_active
  ORDER BY b.project_id, b.version DESC, b.created_at DESC
),
bi AS (   -- distributeItem's s / e for each baseline item
  SELECT pm.id AS project_id, pm.d, i.planned_amount::numeric AS planned,
         COALESCE(NULLIF(i.cost_type, ''), 'fixed') AS ctype,
         (COALESCE(i.start_month, 0) = 0 AND COALESCE(i.end_month, 0) = 0 AND COALESCE(i.month, 0) = 0) AS spread,
         GREATEST(1, COALESCE(NULLIF(i.start_month, 0), NULLIF(i.month, 0), 1)) AS s,
         LEAST(pm.d, COALESCE(NULLIF(i.end_month, 0), NULLIF(i.start_month, 0), NULLIF(i.month, 0), pm.d)) AS e
  FROM pm JOIN bl ON bl.project_id = pm.id
  JOIN public.baseline_items i ON i.baseline_id = bl.id
  WHERE pm.d > 0
),
mpv AS (  -- getBaselineMonthlyPV, one row per item and month
  SELECT bi.project_id, m.m,
    CASE
      WHEN bi.spread THEN bi.planned / bi.d
      WHEN bi.ctype = 'one_time' THEN CASE WHEN m.m = bi.s THEN bi.planned ELSE 0 END
      WHEN bi.ctype = 'recurring' THEN bi.planned
      ELSE bi.planned / NULLIF(bi.e - bi.s + 1, 0)
    END AS v
  FROM bi
  CROSS JOIN LATERAL generate_series(
    CASE WHEN bi.spread THEN 1 ELSE bi.s END,
    CASE WHEN bi.spread THEN bi.d WHEN bi.ctype = 'one_time' THEN CASE WHEN bi.s <= bi.d THEN bi.s ELSE 0 END ELSE bi.e END) AS m(m)
),
agg AS (
  SELECT pm.*,
    bl.id IS NOT NULL AS has_bl,
    COALESCE(bl.n_active, 0) AS n_active,
    (SELECT COALESCE(sum(c.amount_impact), 0) FROM public.change_orders c
      WHERE c.project_id = pm.id AND c.status = 'approved')::numeric AS aco,
    (SELECT COALESCE(sum(v), 0) FROM mpv WHERE mpv.project_id = pm.id) AS bl_bac,
    (SELECT COALESCE(sum(v), 0) FROM mpv WHERE mpv.project_id = pm.id AND mpv.m <= pm.cm) AS bl_pv,
    -- getTotalPlanned over budget_items, the summary's BAC without a baseline
    (SELECT COALESCE(sum(CASE WHEN b.cost_type = 'recurring'
        THEN b.planned_amount * GREATEST(1,
          COALESCE(NULLIF(b.end_month, 0), NULLIF(b.start_month, 0), 1) - COALESCE(NULLIF(b.start_month, 0), 1) + 1)
        ELSE b.planned_amount END), 0)
      FROM public.budget_items b WHERE b.project_id = pm.id)::numeric AS total_planned,
    (SELECT round(COALESCE(sum(ce.amount), 0), 2) FROM ce WHERE ce.project_id = pm.id) AS spent,
    (SELECT COALESCE(sum(ce.amount), 0) FROM ce WHERE ce.project_id = pm.id AND ce.month BETWEEN 1 AND pm.cm) AS ac,
    EXISTS (SELECT 1 FROM ce WHERE ce.project_id = pm.id AND ce.approval_status = 'pending') AS has_pending,
    (SELECT COALESCE(sum(c.total_amount), 0) FROM public.commitments c
      WHERE c.project_id = pm.id AND c.status = 'active')::numeric AS committed,
    (SELECT round(COALESCE(sum(r.amount), 0), 2) FROM public.revenues r
      WHERE r.project_id = pm.id AND r.status = 'invoiced')::numeric AS invoiced,
    (SELECT round(COALESCE(sum(r.amount), 0), 2) FROM public.revenues r
      WHERE r.project_id = pm.id AND r.status = 'collected')::numeric AS collected
  FROM pm LEFT JOIN bl ON bl.project_id = pm.id
),
evm AS (
  SELECT agg.*,
    CASE WHEN agg.has_bl AND agg.d > 0 THEN agg.bl_bac ELSE agg.total_planned END AS bac_v,
    (agg.has_bl AND agg.d > 0) AS evm_ok,
    agg.pc / 100 * agg.bl_bac AS ev_v
  FROM agg
),
evm2 AS (
  SELECT evm.*,
    CASE WHEN evm.ac > 0 THEN evm.ev_v / evm.ac WHEN evm.ev_v = 0 THEN 1 ELSE 0 END AS cpi_v
  FROM evm
)
SELECT
  x.id, x.gov_item_id, x.currency,
  CASE WHEN sar THEN round(x.contract_value, 2) END,
  CASE WHEN sar THEN round(x.aco, 2) END,
  CASE WHEN sar THEN round(x.contract_value + x.aco, 2) END,
  CASE WHEN sar THEN round(x.bac_v, 2) END,
  CASE WHEN sar THEN x.spent END,
  CASE WHEN sar THEN round(x.committed, 2) END,
  CASE WHEN sar THEN x.invoiced END,
  CASE WHEN sar THEN x.collected END,
  CASE WHEN sar THEN round(x.contract_value + x.aco - x.collected - x.invoiced, 2) END,
  CASE WHEN sar AND x.evm_ok THEN round(x.bl_pv, 2) END,
  CASE WHEN sar AND x.evm_ok THEN round(x.ev_v, 2) END,
  CASE WHEN sar AND x.evm_ok THEN round(x.cpi_v, 4) END,
  CASE WHEN sar AND x.evm_ok THEN round(CASE WHEN x.cpi_v > 0 THEN x.bl_bac / x.cpi_v ELSE x.bl_bac END, 2) END,
  array_remove(ARRAY[
    CASE WHEN NOT x.has_bl THEN 'no_active_baseline' END,
    CASE WHEN x.n_active > 1 THEN 'multiple_active_baselines' END,
    CASE WHEN x.start_d IS NULL THEN 'no_start_date' END,
    CASE WHEN x.d <= 0 THEN 'zero_duration' END,
    CASE WHEN NOT sar THEN 'non_sar_currency' END,
    CASE WHEN x.no_cv THEN 'no_contract_value' END,
    CASE WHEN x.has_pending THEN 'pending_expenses_present' END,
    CASE WHEN x.percent_complete IS NULL THEN 'percent_complete_missing' END
  ]::text[], NULL),
  p_now
FROM evm2 x
CROSS JOIN LATERAL (SELECT x.currency = 'SAR' AS sar) c
ORDER BY x.id;
$fn$;
REVOKE ALL ON FUNCTION public.ext_project_finance_summary(uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ext_project_finance_summary(uuid[], timestamptz) TO service_role;

-- Companies and projects for linking: ids, names, status, currency and the
-- governance link. Never an amount.
CREATE OR REPLACE FUNCTION public.ext_link_catalog()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
  SELECT jsonb_build_object(
    'companies', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'status', c.status, 'gov_org_id', c.gov_org_id) ORDER BY c.name)
      FROM public.companies c), '[]'::jsonb),
    'projects', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'company_id', p.company_id, 'name', p.name,
        'currency', COALESCE(NULLIF(p.currency, ''), 'SAR'), 'status', p.status, 'gov_item_id', p.gov_item_id) ORDER BY p.name)
      FROM public.projects p), '[]'::jsonb));
$fn$;
REVOKE ALL ON FUNCTION public.ext_link_catalog() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ext_link_catalog() TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205090000', 'governance_link')
ON CONFLICT (version) DO NOTHING;

COMMIT;

SELECT
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema = 'public'
       AND ((table_name = 'companies' AND column_name = 'gov_org_id')
         OR (table_name = 'projects' AND column_name = 'gov_item_id'))) = 2
  AND to_regclass('public.ext_feed_nonces') IS NOT NULL
  AND to_regprocedure('public.ext_project_finance_summary(uuid[],timestamptz)') IS NOT NULL
  AND to_regprocedure('public.ext_link_catalog()') IS NOT NULL
  AND NOT has_function_privilege('authenticated', 'public.ext_project_finance_summary(uuid[],timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.ext_link_catalog()', 'EXECUTE')
  AND EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205090000')
  AS governance_link_ok;
