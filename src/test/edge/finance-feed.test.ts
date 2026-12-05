/// <reference types="node" />
/**
 * finance-feed, contract v1 (supabase/functions/_shared/financeFeed.ts): the
 * HMAC vectors T1–T5 the governance side reproduces too, the order of checks,
 * and what the feed may say: every existing requested project carries figures (the link is governance's decision), a non-SAR
 * project carries none, and the catalogue never carries an amount.
 */
import { describe, it, expect } from 'vitest';
import { handleFeed, signFeed, parseOp, safeEqual, NONCE_RETENTION_SECONDS, MAX_SKEW_SECONDS, type FeedDeps } from '../../../supabase/functions/_shared/financeFeed.ts';

const SECRET = 'test-secret-ruya-feed-v1';
const TS = '1764936000';
const NONCE = '9f1c2a7e5b3d4c60';
const T1 = '{"op":"summaries","project_ids":["11111111-1111-4111-8111-111111111111"]}';
const T2 = '{"op":"companies"}';
const KEY = SECRET.padEnd(32, '#'); // the feed refuses a secret under 32 bytes

function deps(over: Partial<FeedDeps> = {}): FeedDeps {
  const seen = new Set<string>();
  return {
    secret: KEY, nowSeconds: () => Number(TS),
    recordNonce: async (n) => (seen.has(n) ? false : (seen.add(n), true)),
    catalog: async () => ({
      companies: [{ id: 'c1', name: 'شركة', status: 'active', gov_org_id: 'org_1', contract_value: 9 }],
      projects: [{ id: 'p1', company_id: 'C1', name: 'مشروع', currency: 'SAR', status: 'active', gov_item_id: null, contract_value: 9 }],
    }),
    summaries: async (ids) => ids.map((id) => ({ project_id: id, gov_item_id: 'it_x', currency: 'SAR', bac: '800000.00', cpi: '1.1250', data_quality_flags: [] })),
    ...over,
  };
}
async function call(d: FeedDeps, body: string, o: { signed?: string; ts?: string; nonce?: string; method?: string } = {}) {
  const ts = o.ts ?? TS, nonce = o.nonce ?? NONCE;
  const sig = await signFeed(KEY, ts, nonce, o.signed ?? body);
  const res = await handleFeed(new Request('http://x', {
    method: o.method ?? 'POST', body: o.method === 'GET' ? undefined : body,
    headers: { 'x-ruya-ts': ts, 'x-ruya-nonce': nonce, 'x-ruya-sig': sig },
  }), d);
  return { status: res.status, body: await res.json() };
}

describe('finance-feed signature (contract v1 vectors)', () => {
  it('T1 and T2', async () => {
    expect(await signFeed(SECRET, TS, NONCE, T1)).toBe('v1=76f27e0f910991364aaeebcca632b048fd7f03e46543e2751a4661d427907186');
    expect(await signFeed(SECRET, TS, NONCE, T2)).toBe('v1=e64a92158f8ad600cb084f8e7170a8c04ee9fba5fafca0889d3def3795fa6693');
  });
  it('T3: one added space is bad_signature', async () => {
    expect((await call(deps(), T1.replace(':', ': '), { signed: T1 })).body.error).toBe('bad_signature');
  });
  it('T4: now = ts + 301 is stale_timestamp, ts + 300 passes', async () => {
    expect((await call(deps({ nowSeconds: () => Number(TS) + 301 }), T1)).body.error).toBe('stale_timestamp');
    expect((await call(deps({ nowSeconds: () => Number(TS) + 300 }), T1)).status).toBe(200);
  });
  it('T5: the same request twice is replay', async () => {
    const d = deps();
    expect((await call(d, T1)).status).toBe(200);
    expect(await call(d, T1)).toMatchObject({ status: 409, body: { error: 'replay' } });
  });
  it('safeEqual', () => {
    expect(safeEqual('v1=ab', 'v1=ab')).toBe(true);
    expect(safeEqual('v1=ab', 'v1=ac')).toBe(false);
    expect(safeEqual('v1=ab', 'v1=abc')).toBe(false);
  });
});

describe('finance-feed checks', () => {
  it('refuses in the contract order', async () => {
    expect((await call(deps(), T1, { method: 'GET' })).status).toBe(405);
    expect((await call(deps(), ' '.repeat(64 * 1024 + 1))).body.error).toBe('body_too_large');
    expect((await call(deps({ secret: 'short' }), T1)).body.error).toBe('not_configured');
    expect((await call(deps(), T1, { nonce: 'short' })).body.error).toBe('bad_request');
    expect((await call(deps(), '{"op":"drop"}')).body.error).toBe('bad_op');
  });
  it('validates ids', () => {
    expect(parseOp('{"op":"summaries","project_ids":[]}')).toBe('bad_request');
    expect(parseOp('{"op":"summaries","project_ids":["x"]}')).toBe('bad_uuid');
    const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parseOp(JSON.stringify({ op: 'summaries', project_ids: many }))).toBe('too_many_ids');
  });
  it('returns every existing project with its gov_item_id, lists unknown ids as missing, and blanks non-SAR amounts', async () => {
    const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222', c = '33333333-3333-4333-8333-333333333333';
    const d = deps({ summaries: async () => [
      { project_id: a, gov_item_id: 'it_a', currency: 'SAR', bac: '10.50', data_quality_flags: [] },
      { project_id: b, gov_item_id: null, currency: 'SAR', bac: '1' },
      { project_id: c, gov_item_id: 'it_c', currency: 'USD', bac: '5', data_quality_flags: [] },
    ] });
    const r = await call(d, JSON.stringify({ op: 'summaries', project_ids: [a, b, c, '44444444-4444-4444-8444-444444444444'] }));
    expect(r.body).toMatchObject({ ok: true, contract: 'v1', as_of: '2025-12-05T12:00:00Z' });
    expect(r.body.summaries.map((s: { project_id: string }) => s.project_id)).toEqual([a, b, c]);
    expect(r.body.summaries[1]).toMatchObject({ gov_item_id: null, bac: 1 });
    expect(r.body.summaries[0].bac).toBe(10.5);
    expect(r.body.summaries[2]).toMatchObject({ bac: null, cpi: null, data_quality_flags: ['non_sar_currency'] });
    expect(r.body.missing).toEqual(['44444444-4444-4444-8444-444444444444']);
  });
  it('keeps nonces longer than the whole signature window', () => {
    expect(NONCE_RETENTION_SECONDS).toBeGreaterThan(2 * MAX_SKEW_SECONDS);
  });
  it('never puts an amount in the catalogue', async () => {
    const co = (await call(deps(), T2)).body;
    expect(co.companies).toEqual([{ id: 'c1', name: 'شركة', status: 'active', gov_org_id: 'org_1' }]);
    const pr = (await call(deps(), '{"op":"projects","company_ids":["c0000000-0000-4000-8000-000000000001"]}')).body;
    expect(pr.projects).toEqual([]);
    expect(JSON.stringify((await call(deps(), '{"op":"projects"}', { nonce: 'another-nonce-0001' })).body)).not.toContain('contract_value');
  });
});
