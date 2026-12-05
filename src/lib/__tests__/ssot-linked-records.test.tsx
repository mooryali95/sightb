/**
 * Guard for the server-side single-source rules on records linked to
 * governance (migration 20261205110000_ssot_linked_records.sql), and for the
 * client points that match them.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const MIGRATION = 'supabase/migrations/20261205110000_ssot_linked_records.sql';

describe('linked records are read-only on the server', () => {
  const sql = read(MIGRATION);

  it('locks names and grouping of linked companies and projects', () => {
    expect(sql).toContain("ssot_linked_identity_readonly('gov_org_id', 'name')");
    expect(sql).toContain("ssot_linked_identity_readonly('gov_item_id', 'name', 'portfolio_id')");
  });

  it('locks portfolios, milestones and risks under a linked record', () => {
    for (const t of ['portfolios', 'milestones', 'risks']) {
      expect(sql).toMatch(new RegExp(`BEFORE INSERT OR UPDATE OR DELETE ON public\\.${t}\\s+FOR EACH ROW EXECUTE FUNCTION public\\.ssot_linked_children_readonly\\(\\)`));
    }
  });

  it('approving a change order on a linked project needs a governance decision', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS gov_decision_id text');
    expect(sql).toMatch(/EXECUTE FUNCTION public\.ssot_change_order_decision\(\)/);
  });

  it('only the service role and the owner pass, and no table is dropped', () => {
    expect(sql).toMatch(/current_user IN \('service_role', 'postgres', 'supabase_admin'\)/);
    expect(sql).not.toMatch(/DROP TABLE/i);
  });

  it('the owner block carries the migration byte for byte', () => {
    expect(read('docs/sql/2026-12-05-ssot-linked-records.sql')).toContain(sql);
  });
});

describe('client points match the server', () => {
  it('the change-order form does not offer approval on a linked project', () => {
    expect(read('src/pages/project-detail/ProjectSection.tsx')).toMatch(/<ChangeOrdersSection[^>]*approvalLocked=\{isGovernanceLinked\(project\)\}/);
    expect(read('src/components/project/changeorders/ChangeOrderFormDialog.tsx')).toMatch(/disabled=\{approvalLocked && k === 'approved'/);
  });

  it('a portfolio under a linked company offers no edit or delete', () => {
    const src = read('src/pages/PortfolioDetail.tsx');
    expect(src).toContain("{!isGovernanceLinked(company) && (isAdmin || canEdit('company', portfolio.companyId)) && (");
    expect(src).toContain('{isAdmin && !isGovernanceLinked(company) && (');
  });
});
