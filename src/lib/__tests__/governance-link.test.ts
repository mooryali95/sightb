import { describe, it, expect } from 'vitest';
import { governanceId, isGovernanceLinked, readGovId } from '../governance-link';
import { mapCompany, mapProject } from '@/store/helpers';

describe('governance link', () => {
  it('is linked only with a non-blank governance id', () => {
    expect(isGovernanceLinked({ govItemId: 'it_1' })).toBe(true);
    expect(isGovernanceLinked({ govOrgId: 'org_1' })).toBe(true);
    expect(isGovernanceLinked({ govItemId: ' ' })).toBe(false);
    expect(isGovernanceLinked({})).toBe(false);
    expect(isGovernanceLinked(null)).toBe(false);
    expect(governanceId({ govItemId: 'it_1' })).toBe('it_1');
  });
  it('reads the id from a row, before or after the migration', () => {
    expect(readGovId({ gov_item_id: 'it_9' }, 'gov_item_id')).toBe('it_9');
    expect(readGovId({}, 'gov_item_id')).toBeUndefined();
    expect(readGovId({ gov_org_id: null }, 'gov_org_id')).toBeUndefined();
  });
  it('carries the ids through the store mappers', () => {
    const c = mapCompany({ id: 'c', name: 'n', status: 'active', created_at: '', gov_org_id: 'org_1' } as never);
    expect(c.govOrgId).toBe('org_1');
    const p = mapProject({ id: 'p', company_id: 'c', name: 'n', contract_value: 1, currency: 'SAR', duration_months: 1, resource_count: 0, status: 'active', created_at: '', gov_item_id: 'it_1' } as never);
    expect(p.govItemId).toBe('it_1');
    expect(mapProject({ id: 'p', company_id: 'c', name: 'n', contract_value: 1, currency: 'SAR', duration_months: 1, resource_count: 0, status: 'active', created_at: '' } as never).govItemId).toBeUndefined();
  });
});
