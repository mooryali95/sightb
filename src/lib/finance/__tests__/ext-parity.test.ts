/**
 * Parity between the SQL that feeds the governance system
 * (public.ext_project_finance_summary, migration 20261205090000) and the money
 * rules in src/lib/finance. The `expected` rows in the fixture were produced by
 * running that SQL function on local Postgres over the same fixture; this test
 * runs getProjectSummary and calculateEVM over it and requires the same figures.
 * Change one side, regenerate the other.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fixture from './fixtures/ext-parity.json';
import { getProjectSummary, getCountedExpenses } from '../summary';
import { calculateEVM } from '../evm';
import { getCurrentMonth } from '../contract';
import { flagOutstandingAdvances } from '@/store/outstandingAdvances';
import type { BaselineItem, BudgetItem, ChangeOrder, Expense, Project, Revenue } from '@/types/project';

type Row = Record<string, unknown>;
const n = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
const r2 = (v: number) => Math.round(v * 100) / 100;

function tsSummary(p: Row) {
  const project = {
    id: p.id, name: p.name, contractValue: Number(p.contract_value ?? 0), currency: p.currency,
    startDate: (p.start_date as string | null) ?? '', durationMonths: Number(p.duration_months),
    percentComplete: Number(p.percent_complete ?? 0), managementReserve: 0, taxPercent: 15, vatInclusive: false,
  } as unknown as Project;
  const raw = (p.expenses as Row[]).map((e) => ({
    id: e.id, projectId: p.id, amount: Number(e.amount), month: Number(e.month), approvalStatus: e.approval_status, isVatExempt: false,
  })) as unknown as Expense[];
  const expenses = flagOutstandingAdvances(raw, (p.payment_requests as Row[]).map((r) => ({
    requestType: r.request_type as string, isAdvanceOutstanding: r.is_advance_outstanding as boolean,
    autoCreatedExpenseId: r.auto_created_expense_id as string,
  })));
  const budgetItems = (p.budget_items as Row[]).map((b) => ({
    plannedAmount: Number(b.planned_amount), costType: b.cost_type, startMonth: n(b.start_month), endMonth: n(b.end_month), month: n(b.month),
  })) as unknown as BudgetItem[];
  const revenues = (p.revenues as Row[]).map((r) => ({ status: r.status, amount: Number(r.amount) })) as unknown as Revenue[];
  const changeOrders = (p.change_orders as Row[]).map((c) => ({ status: c.status, amountImpact: Number(c.amount_impact) })) as unknown as ChangeOrder[];
  const summary = getProjectSummary(project, budgetItems, expenses, revenues, changeOrders);

  // projectBaselines.find(b => b.isActive), newest first
  const active = (p.baselines as Row[]).filter((b) => b.is_active)
    .sort((a, b) => Number(b.version) - Number(a.version));
  const bl = active[0];
  const items = bl ? (bl.items as Row[]).map((i) => ({
    plannedAmount: Number(i.planned_amount), costType: i.cost_type, startMonth: n(i.start_month), endMonth: n(i.end_month), month: n(i.month),
  })) as unknown as BaselineItem[] : [];
  const d = project.durationMonths;
  const cm = Math.min(d, getCurrentMonth(project.startDate, d));
  const evm = bl && d > 0 ? calculateEVM(items, expenses, d, cm, project.percentComplete) : null;
  const committed = (p.commitments as Row[]).filter((c) => c.status === 'active').reduce((s, c) => s + Number(c.total_amount), 0);

  return {
    contract_value: summary.contractValue,
    approved_change_orders: summary.effectiveContractValue - summary.contractValue,
    effective_contract_value: summary.effectiveContractValue,
    bac: evm ? evm.bac : summary.bac,
    counted_expenses: summary.totalActual,
    committed,
    invoiced: summary.invoicedRevenue,
    collected: summary.collectedRevenue,
    outstanding: summary.contractRemaining,
    pv: evm?.pv ?? null, ev: evm?.ev ?? null, cpi: evm?.cpi ?? null, eac: evm?.eac ?? null,
    counted_rows: getCountedExpenses(expenses).length,
  };
}

describe('ext_project_finance_summary matches src/lib/finance', () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(fixture.now)); });
  afterAll(() => { vi.useRealTimers(); });

  it('has an expected row for every fixture project', () => {
    expect((fixture.expected as Row[]).map((e) => e.project_id)).toEqual(fixture.projects.map((p) => p.id));
  });

  for (const p of fixture.projects as Row[]) {
    it(`${p.name as string}`, () => {
      const want = (fixture.expected as Row[]).find((e) => e.project_id === p.id)!;
      const got = tsSummary(p);
      for (const k of ['contract_value', 'approved_change_orders', 'effective_contract_value', 'bac', 'counted_expenses',
        'committed', 'invoiced', 'collected', 'outstanding', 'pv', 'ev', 'eac'] as const) {
        const g = got[k];
        expect(g === null ? null : r2(g), k).toBe(want[k] === null ? null : Number(want[k]));
      }
      if (want.cpi === null) expect(got.cpi).toBeNull();
      else expect(got.cpi!).toBeCloseTo(Number(want.cpi), 4);
    });
  }

  it('leaves out the rejected expense and the outstanding advance', () => {
    expect(tsSummary(fixture.projects[0] as Row).counted_rows).toBe(3);
  });
});
