-- Money approvals need an admin; role lookups are pinned to the caller;
-- receipts follow current project access.

-- 1. Who counts as an admin for a project or company: owner or admin at
--    system scope, or admin of that project or of its company. Pinned to the
--    caller; reached only from the trigger functions below.
CREATE OR REPLACE FUNCTION public.is_scope_admin(_project_id uuid, _company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role IN ('admin', 'owner')
      AND (
        ur.scope_type = 'system'
        OR (ur.scope_type = 'project' AND _project_id IS NOT NULL AND ur.scope_id = _project_id)
        OR (ur.scope_type = 'company' AND ur.scope_id = CASE
              WHEN _project_id IS NOT NULL THEN (SELECT p.company_id FROM public.projects p WHERE p.id = _project_id)
              ELSE _company_id END)
      )
  )
$$;
REVOKE ALL ON FUNCTION public.is_scope_admin(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_scope_admin(uuid, uuid) TO service_role;

-- 2. A custody comes from a fund of its own project. Only an admin may hold
--    one without a fund (deleting a fund unlinks its custodies).
CREATE OR REPLACE FUNCTION public.guard_custody_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _fund_project uuid;
BEGIN
  IF NEW.source_fund_id IS NOT NULL THEN
    SELECT project_id INTO _fund_project FROM public.project_funds WHERE id = NEW.source_fund_id;
    IF FOUND AND _fund_project IS DISTINCT FROM NEW.project_id THEN
      RAISE EXCEPTION 'الدفعة المصدر لا تتبع مشروع هذه العهدة.' USING ERRCODE = '42501';
    END IF;
  ELSIF auth.uid() IS NOT NULL AND NOT public.is_scope_admin(NEW.project_id, NEW.company_id) THEN
    IF TG_OP = 'INSERT' OR OLD.source_fund_id IS NOT NULL OR NEW.amount > OLD.amount THEN
      RAISE EXCEPTION 'العهدة يجب أن تأتي من دفعة. اختر الدفعة المصدر.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_custody_source() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_a_guard_custody_source ON public.custodies;
CREATE TRIGGER trg_a_guard_custody_source
  BEFORE INSERT OR UPDATE OF amount, source_fund_id, project_id ON public.custodies
  FOR EACH ROW EXECUTE FUNCTION public.guard_custody_source();

-- 3. A fund's amount is what the organisation received: only an admin sets it.
CREATE OR REPLACE FUNCTION public.guard_fund_amount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND (NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.carried_in IS DISTINCT FROM OLD.carried_in
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.fund_number IS DISTINCT FROM OLD.fund_number
       OR NEW.ledger_entry_id IS DISTINCT FROM OLD.ledger_entry_id)
     AND NOT (public.is_scope_admin(OLD.project_id, NULL) AND public.is_scope_admin(NEW.project_id, NULL)) THEN
    RAISE EXCEPTION 'تعديل مبلغ الدفعة أو ترحيلها صلاحية مدير فقط.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_fund_amount() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_a_guard_fund_amount ON public.project_funds;
CREATE TRIGGER trg_a_guard_fund_amount
  BEFORE UPDATE ON public.project_funds
  FOR EACH ROW EXECUTE FUNCTION public.guard_fund_amount();

-- 4. A settlement is approved, rejected and carried forward by an admin, and
--    stands once approved. Totals refreshed by other triggers pass through.
CREATE OR REPLACE FUNCTION public.guard_settlement_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  IF public.is_scope_admin(NEW.project_id, NULL)
     AND (TG_OP = 'INSERT' OR public.is_scope_admin(OLD.project_id, NULL)) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'submitted')
       OR NEW.carry_status IS NOT NULL OR NEW.carried_to_fund_id IS NOT NULL
       OR NEW.approved_by IS NOT NULL OR NEW.approval_date IS NOT NULL THEN
      RAISE EXCEPTION 'اعتماد التسوية وترحيل المتبقي صلاحية مدير فقط.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'التسوية معتمدة ولا يعدّلها إلا مدير.' USING ERRCODE = '42501';
  END IF;
  IF (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved', 'rejected'))
     OR NEW.carry_status IS DISTINCT FROM OLD.carry_status
     OR NEW.carried_to_fund_id IS DISTINCT FROM OLD.carried_to_fund_id
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.approval_date IS DISTINCT FROM OLD.approval_date
     OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'اعتماد التسوية وترحيل المتبقي صلاحية مدير فقط.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_settlement_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_a_guard_settlement_approval ON public.fund_settlements;
CREATE TRIGGER trg_a_guard_settlement_approval
  BEFORE INSERT OR UPDATE ON public.fund_settlements
  FOR EACH ROW EXECUTE FUNCTION public.guard_settlement_approval();

-- 5. A payment request is approved by an admin. An editor prepares it, and
--    schedules or pays it only after that approval, unchanged.
CREATE OR REPLACE FUNCTION public.guard_payment_request_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  IF public.is_scope_admin(NEW.project_id, NULL)
     AND (TG_OP = 'INSERT' OR public.is_scope_admin(OLD.project_id, NULL)) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'submitted')
       OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'اعتماد طلب الصرف صلاحية مدير فقط.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'اعتماد طلب الصرف صلاحية مدير فقط.' USING ERRCODE = '42501';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (NEW.status IN ('draft', 'submitted') AND OLD.status IN ('draft', 'submitted', 'rejected', 'cancelled'))
    OR (NEW.status = 'cancelled' AND OLD.status <> 'paid')
    OR (NEW.status = 'scheduled' AND OLD.status = 'approved')
    OR (NEW.status = 'paid' AND OLD.status IN ('approved', 'scheduled'))
  ) THEN
    RAISE EXCEPTION 'لا يُصرف الطلب قبل اعتماد المدير.' USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('approved', 'scheduled', 'paid')
     AND (NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.request_type IS DISTINCT FROM OLD.request_type
       OR NEW.resource_id IS DISTINCT FROM OLD.resource_id
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.linked_reimbursement_ids IS DISTINCT FROM OLD.linked_reimbursement_ids) THEN
    RAISE EXCEPTION 'الطلب معتمد: لا يُغيّر مبلغه أو مستفيده إلا مدير.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_payment_request_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_a_guard_payment_request_approval ON public.payment_requests;
CREATE TRIGGER trg_a_guard_payment_request_approval
  BEFORE INSERT OR UPDATE ON public.payment_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_request_approval();

-- 6. Role lookups answer only about the caller. Server-side callers with no
--    signed-in user (signup trigger, service role) are unaffected.
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT (auth.uid() IS NULL OR _user_id = auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id
      AND (
        role = _role
        OR (role = 'owner' AND _role IN ('admin', 'editor', 'viewer'))
      )
      AND scope_type = 'system'
    )
$$;

CREATE OR REPLACE FUNCTION public.second_factor_required(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT (auth.uid() IS NULL OR p_user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user_id AND role IN ('owner', 'admin', 'editor'));
$$;

-- 7. Removing a transfer that has no source fund is the owner's repair.
CREATE OR REPLACE FUNCTION public.repair_orphan_cash_transfer(_transfer_id uuid, _reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _t public.cash_transfers%ROWTYPE;
  _custody_name text;
  _before jsonb;
  _after jsonb;
  _email text;
  _row_id uuid;
BEGIN PERFORM public.require_second_factor();
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.has_role(auth.uid(), 'owner'::app_role) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(btrim(_reason), '') = '' THEN
    RAISE EXCEPTION 'سبب الإصلاح مطلوب.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO _t FROM public.cash_transfers WHERE id = _transfer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'التحويل غير موجود.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.project_funds f WHERE f.id = _t.from_fund_id) THEN
    RAISE EXCEPTION 'هذا التحويل له دفعة أصل — لا يجوز إصلاحه كتحويل يتيم.' USING ERRCODE = 'P0001';
  END IF;

  SELECT resource_name INTO _custody_name FROM public.custodies WHERE id = _t.to_custody_id;
  _before := jsonb_build_object(
    'transfer', to_jsonb(_t),
    'custody', public.custody_snapshot(_t.to_custody_id)
  );

  DELETE FROM public.cash_transfers WHERE id = _transfer_id;

  _after := jsonb_build_object('custody', public.custody_snapshot(_t.to_custody_id));

  SELECT email INTO _email FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.cash_transfer_repairs
    (project_id, transfer_id, custody_id, custody_name, amount, transfer_date,
     missing_fund_id, reason, before_snapshot, after_snapshot, performed_by, performed_by_email)
  VALUES
    (_t.project_id, _t.id, _t.to_custody_id, _custody_name, _t.amount, _t.transfer_date,
     _t.from_fund_id, btrim(_reason), _before, _after, auth.uid(), _email)
  RETURNING id INTO _row_id;

  INSERT INTO public.system_audit_log
    (user_id, user_email, action, entity_type, entity_id, entity_name, details)
  VALUES (
    auth.uid(), _email, 'orphan_cash_transfer_repair', 'cash_transfer', _t.id,
    'حذف تحويل بلا دفعة أصل — ' || _t.amount::text,
    jsonb_build_object('repair_id', _row_id, 'reason', btrim(_reason),
                       'before', _before, 'after', _after)
  );

  RETURN jsonb_build_object('repair_id', _row_id, 'before', _before, 'after', _after);
END;
$function$;

-- 8. The extra spend of an advance is charged to a fund or custody of the
--    advance's own project.
CREATE OR REPLACE FUNCTION public.split_settle_advance(_payment_request_id uuid, _settle_amount numeric, _overflow_amount numeric, _overflow_source text, _overflow_fund_id uuid, _overflow_custody_id uuid, _category text, _description text, _date text, _month integer, _budget_item_id uuid, _notes text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _pr          public.payment_requests%ROWTYPE;
  _uid         uuid := auth.uid();
  _outstanding numeric;
  _event_id    uuid;
  _expense_id  uuid;
BEGIN PERFORM public.require_second_factor();
  IF _uid IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'P0001'; END IF;

  SELECT * INTO _pr FROM public.payment_requests
   WHERE id = _payment_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'payment_request_not_found' USING ERRCODE = 'P0001'; END IF;

  IF NOT public.can_edit(_uid, 'project'::scope_type, _pr.project_id) THEN
    RAISE EXCEPTION 'insufficient_permission' USING ERRCODE = 'P0001';
  END IF;

  IF _pr.request_type <> 'advance' OR NOT _pr.is_advance_outstanding THEN
    RAISE EXCEPTION 'advance_not_outstanding' USING ERRCODE = 'P0001';
  END IF;

  IF _settle_amount <= 0 OR _overflow_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amounts' USING ERRCODE = 'P0001';
  END IF;

  _outstanding := GREATEST(_pr.amount - COALESCE(_pr.refunded_amount, 0), 0);
  IF _settle_amount > _outstanding THEN
    RAISE EXCEPTION 'settle_exceeds_outstanding' USING ERRCODE = 'P0001';
  END IF;

  IF _overflow_source = 'fund' THEN
    IF _overflow_fund_id IS NULL THEN RAISE EXCEPTION 'fund_required' USING ERRCODE = 'P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.project_funds f
                    WHERE f.id = _overflow_fund_id AND f.project_id = _pr.project_id) THEN
      RAISE EXCEPTION 'الدفعة المختارة لا تتبع مشروع هذه السلفة.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF _overflow_source = 'custody' THEN
    IF _overflow_custody_id IS NULL THEN RAISE EXCEPTION 'custody_required' USING ERRCODE = 'P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.custodies c
                    WHERE c.id = _overflow_custody_id AND c.project_id = _pr.project_id) THEN
      RAISE EXCEPTION 'العهدة المختارة لا تتبع مشروع هذه السلفة.' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid_overflow_source' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.expenses(
    user_id, project_id, budget_item_id, category, description, amount,
    date, month, resource_id, notes, fund_id, custody_id,
    source_payment_request_id, approval_status, approved_by, is_vat_exempt
  ) VALUES (
    _uid, _pr.project_id, _budget_item_id, _category, _description, _overflow_amount,
    _date, _month, _pr.resource_id,
    'فائض تسوية سلفة #' || _payment_request_id::text
      || COALESCE(' — ' || NULLIF(btrim(_notes), ''), ''),
    CASE WHEN _overflow_source = 'fund'    THEN _overflow_fund_id    END,
    CASE WHEN _overflow_source = 'custody' THEN _overflow_custody_id END,
    _payment_request_id, 'approved', _uid::text, false
  ) RETURNING id INTO _expense_id;

  INSERT INTO public.settlement_events(
    payment_request_id, project_id, event_type, amount,
    expense_id, overflow_expense_id, notes, created_by
  ) VALUES (
    _payment_request_id, _pr.project_id, 'documented', _settle_amount,
    NULL, _expense_id, NULLIF(btrim(_notes), ''), _uid
  ) RETURNING id INTO _event_id;

  RETURN jsonb_build_object(
    'event_id', _event_id,
    'expense_id', _expense_id,
    'overflow_amount', _overflow_amount,
    'settle_amount', _settle_amount
  );
END $function$;

-- 9. Receipts follow current project access; having uploaded a file is no
--    longer a standing right to read it.
DROP POLICY IF EXISTS "Expense receipts readable by uploader or project members" ON storage.objects;
DROP POLICY IF EXISTS "Expense receipts readable by project members" ON storage.objects;
CREATE POLICY "Expense receipts readable by project members"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'expense-receipts' AND public.can_access_expense_receipt(name));

DROP POLICY IF EXISTS "Resource receipts readable when linked to accessible record" ON storage.objects;
CREATE POLICY "Resource receipts readable when linked to accessible record"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'resource-receipts'
    AND (
      (owner = auth.uid() AND public.has_access(auth.uid(), 'project'::scope_type, ((storage.foldername(name))[1])::uuid))
      OR public.can_access_resource_receipt(name)
      OR (public.has_role(auth.uid(), 'admin'::app_role)
          AND public.has_access(auth.uid(), 'project'::scope_type, ((storage.foldername(name))[1])::uuid))
    )
  );