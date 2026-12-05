/**
 * The governance link (منظومة الحوكمة), contract v1. Identity — companies,
 * portfolios, projects, milestones and risks — belongs to the governance
 * system; Ruya keeps the money only. A company or project carries just the
 * governance id it maps to (companies.gov_org_id, projects.gov_item_id,
 * migration 20261205090000_governance_link.sql), and once it does, Ruya stops
 * creating or changing the planning records the governance side owns:
 * portfolios under a linked company, and milestones and risks of a linked
 * project. Existing rows stay, read-only; no table is dropped. Unlinked
 * companies and projects behave as before until the owner links them.
 *
 * The ids themselves are read-only here (owner decision R6): governance's
 * wb_finance_links is the single writer, and migration
 * 20261205100000_gov_ids_readonly.sql refuses any change to them from a
 * session that is not the service role. No client path writes them.
 */
export interface GovLinked { govOrgId?: string; govItemId?: string }

/** The governance id this company or project is linked to, if any. */
export function governanceId(x: GovLinked | null | undefined): string | undefined {
  const id = x?.govItemId ?? x?.govOrgId;
  return id && id.trim() !== '' ? id : undefined;
}

/** True when the governance system owns this record's identity and planning. */
export function isGovernanceLinked(x: GovLinked | null | undefined): boolean {
  return governanceId(x) !== undefined;
}

/** A governance id read from a row whose generated type may not list it yet. */
export function readGovId(row: unknown, column: 'gov_org_id' | 'gov_item_id'): string | undefined {
  const v = (row as Record<string, unknown> | null)?.[column];
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

export const GOVERNANCE_LOCK_NOTE =
  'هذا السجل مرتبط بمنظومة الحوكمة (Governance): الهوية والمراحل والمخاطر تُدار هناك، ورؤية تعرضها للقراءة فقط وتحتفظ بالأرقام المالية.';

/** The badge's label and tooltip title on a linked company or project. */
export const GOVERNANCE_BADGE_LABEL = 'مرتبط بـ«منظومة»';
