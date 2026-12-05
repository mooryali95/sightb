import { test, expect } from '@playwright/test';
import { stubSupabase } from './support/stub';
import { USER_ID } from './support/seed';

/**
 * A company and project linked to the governance system (منظومة الحوكمة):
 * the badge «مرتبط بـ«منظومة»» is reachable by keyboard and explains itself
 * on focus (UX-6, UX-10), and nothing on the page writes a governance id —
 * those belong to governance's wb_finance_links (owner decision R6).
 */
const LINKED_COMPANY = '55555555-5555-4555-8555-555555555555';
const LINKED_PROJECT = '66666666-6666-4666-8666-666666666666';

test('the governance badge opens its explanation on keyboard focus, and no gov id is written', async ({ page }) => {
  const wire = await stubSupabase(page, {
    companies: [{ id: LINKED_COMPANY, name: 'شركة مرتبطة', description: null, logo: null, status: 'active', created_at: '2026-01-02T00:00:00Z', gov_org_id: 'org_e2e' }],
    projects: [{
      id: LINKED_PROJECT, company_id: LINKED_COMPANY, portfolio_id: null, name: 'مشروع مرتبط', description: null,
      contract_value: 500000, currency: 'SAR', start_date: '2026-01-01', end_date: '2026-12-31', duration_months: 12,
      resource_count: 0, status: 'active', user_id: USER_ID, created_at: '2026-01-02T00:00:00Z', gov_item_id: 'it_e2e',
    }],
  });

  await page.goto(`/project/${LINKED_PROJECT}`);
  const badge = page.getByRole('button', { name: 'مرتبط بـ«منظومة»' });
  await expect(badge).toBeVisible();
  await badge.focus();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText('منظومة الحوكمة');
  await expect(tip).toContainText('it_e2e');

  const govWrites = wire.writes.filter((w) => /gov_(org|item)_id/.test(JSON.stringify(w.body ?? {})));
  expect(govWrites).toEqual([]);
});
