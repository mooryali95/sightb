/**
 * Guard for the governance link (owner decision R6, WP7).
 *
 * 1. The governance ids are read-only in Ruya: governance's wb_finance_links is
 *    the single writer. No production file may name gov_org_id / gov_item_id
 *    except the readers allowed below, and no store slice or service may map
 *    govOrgId / govItemId back into a write. The server refuses it as well
 *    (migration 20261205100000_gov_ids_readonly.sql); this keeps a client path
 *    from being written in the first place.
 * 2. The create points removed for linked records stay removed: a new
 *    portfolio under a linked company, and adding milestones or risks to a
 *    linked project or to a portfolio of a linked company.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { render, screen } from '@testing-library/react';
import { RisksSection } from '@/components/project/RisksSection';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'test') continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(relative(ROOT, p));
    }
  }
  return out;
}

// Files allowed to name the columns: they only read them.
const READERS = new Set([
  'src/integrations/supabase/types.ts',
  'src/lib/governance-link.ts',
  'src/store/helpers.ts',
]);

describe('governance ids are read-only in Ruya (R6)', () => {
  const files = walk(join(ROOT, 'src'));

  it('no production file names gov_org_id or gov_item_id except the readers', () => {
    const offenders = files.filter((f) => !READERS.has(f) && /gov_(org|item)_id/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('the store mappers only read the ids, never write them', () => {
    const helpers = read('src/store/helpers.ts');
    const lines = helpers.split('\n').filter((l) => /gov_(org|item)_id/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/readGovId\(d, 'gov_(org|item)_id'\)/);
  });

  it('no store slice or service carries govOrgId or govItemId into a write', () => {
    const writers = files.filter((f) => f.startsWith('src/store/slices/') || f.startsWith('src/services/'));
    expect(writers.length).toBeGreaterThan(0);
    expect(writers.filter((f) => /gov(Org|Item)Id/.test(read(f)))).toEqual([]);
  });

  it('the server-side trigger exists in the migration', () => {
    const sql = read('supabase/migrations/20261205100000_gov_ids_readonly.sql');
    expect(sql).toContain("EXECUTE FUNCTION public.gov_ids_readonly('gov_org_id')");
    expect(sql).toContain("EXECUTE FUNCTION public.gov_ids_readonly('gov_item_id')");
    expect(sql).toMatch(/current_user IN \('service_role'/);
  });
});

describe('removed create points stay removed for linked records', () => {
  it('a new portfolio is offered only under an unlinked company', () => {
    const src = read('src/components/sidebar/CompanyBranch.tsx');
    expect(src).toMatch(/\{!isGovernanceLinked\(company\) && \(\s*<button onClick=\{\(\) => navigate\(`\/portfolio\/new/);
    expect(src.match(/\/portfolio\/new/g)).toHaveLength(1);
  });

  it('portfolio risks are read-only under a linked company', () => {
    const src = read('src/pages/PortfolioDetail.tsx');
    expect(src).toMatch(/<RisksSection[^>]*readOnly=\{isGovernanceLinked\(company\)\}/);
  });

  it('project milestones and risks are read-only when the project is linked', () => {
    const src = read('src/pages/project-detail/ProjectSection.tsx');
    expect(src).toMatch(/<MilestonesSection[^>]*readOnly=\{[^}]*isGovernanceLinked\(project\)\}/);
    expect(src).toMatch(/<RisksSection[^>]*readOnly=\{[^}]*isGovernanceLinked\(project\)\}/);
  });

  it('a read-only risks section offers no add, edit or delete', () => {
    render(<RisksSection projectId="p1" risks={[]} readOnly />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
