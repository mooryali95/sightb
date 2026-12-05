/// <reference types="node" />
/**
 * finance-feed, contract v1 (supabase/functions/_shared/financeFeed.ts): the
 * HMAC vectors T1–T5 the governance side reproduces too, the order of checks,
 * and what the feed may say: every existing requested project carries figures (the link is governance's decision), a non-SAR
 * project carries none, and the catalogue never carries an amount.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { handleFeed, signFeed, parseOp, safeEqual, feedError, FEED_CONTRACT, MAX_IDS, MIN_SECRET_BYTES, NONCE_RETENTION_SECONDS, MAX_SKEW_SECONDS, type FeedDeps, type FeedError } from '../../../supabase/functions/_shared/financeFeed.ts';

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

/**
 * The shared contract (R10): src/test/fixtures/contract-v1.json is byte-for-byte
 * the governance repo's tests/contract/contract-v1.json. Both sides pin the same
 * SHA-256, so a change on one side fails here until it is copied across and both
 * pins move together.
 */
describe('finance-feed shared contract v1 (golden vector)', () => {
  const RAW = readFileSync(resolve(process.cwd(), 'src/test/fixtures/contract-v1.json'));
  const G = JSON.parse(RAW.toString('utf8'));
  const GOLDEN_SHA256 = 'd1763ea778387153ca4284af3c4090bc68683c51713900b1fb8bfa956d7ed9d0';

  it('is the same file the governance repo holds', () => {
    expect(createHash('sha256').update(RAW).digest('hex')).toBe(GOLDEN_SHA256);
  });
  it('pins the contract version and limits', () => {
    expect(FEED_CONTRACT).toBe('v1');
    expect(G.contract).toBe(FEED_CONTRACT);
    expect(G.signature.max_ids).toBe(MAX_IDS);
    expect(G.signature.max_skew_seconds).toBe(MAX_SKEW_SECONDS);
    expect(G.signature.min_secret_bytes).toBe(MIN_SECRET_BYTES);
  });
  it('signs every vector the same way', async () => {
    for (const v of G.vectors) expect(await signFeed(G.secret, G.ts, G.nonce, v.body), v.name).toBe(v.sig);
  });
  it('answers each error code with the agreed status', async () => {
    for (const [code, status] of Object.entries(G.error_status as Record<string, number>)) {
      expect(feedError(code as FeedError).status, code).toBe(status);
    }
  });
  it('accepts the golden T1 and stamps summaries with the contract version', async () => {
    const t1 = G.vectors.find((v: { name: string }) => v.name === 'T1');
    const d = deps({ secret: G.secret, nowSeconds: () => Number(G.ts) });
    const ok = await handleFeed(new Request('http://x', { method: 'POST', body: t1.body,
      headers: { 'x-ruya-ts': G.ts, 'x-ruya-nonce': G.nonce, 'x-ruya-sig': t1.sig } }), d);
    const body = await ok.json();
    expect(ok.status).toBe(200);
    expect(body.contract).toBe(G.summaries_response.contract);
    expect(Object.keys(body).sort()).toEqual(Object.keys(G.summaries_response).sort());
    const t3 = G.vectors.find((v: { name: string }) => v.name === 'T3');
    const bad = await handleFeed(new Request('http://x', { method: 'POST', body: t3.body,
      headers: { 'x-ruya-ts': G.ts, 'x-ruya-nonce': 'golden-nonce-0002', 'x-ruya-sig': t1.sig } }), d);
    expect(bad.status).toBe(G.error_status.bad_signature);
  });
});

describe('finance-feed decisions and risk export (RD-1, RD-2)', () => {
  const CO = '22222222-2222-4222-8222-222222222222';
  it('parses the additive operations', () => {
    expect(parseOp(`{"op":"change_orders","project_ids":["${CO}"]}`)).toEqual({ op: 'change_orders', project_ids: [CO] });
    expect(parseOp('{"op":"risks"}')).toEqual({ op: 'risks' });
    expect(parseOp(JSON.stringify({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1', gov_decision_id: 'dec_9' })))
      .toEqual({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1', gov_decision_id: 'dec_9' });
    expect(parseOp(JSON.stringify({ op: 'record_decision', change_order_id: 'x', gov_item_id: 'it_1', gov_decision_id: 'd' }))).toBe('bad_uuid');
    expect(parseOp(JSON.stringify({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1', gov_decision_id: 'a b' }))).toBe('bad_request');
    expect(parseOp(JSON.stringify({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1' }))).toBe('bad_request');
  });
  it('is not configured without its dependency', async () => {
    expect((await call(deps(), '{"op":"risks"}')).body.error).toBe('not_configured');
  });
  it('records a decision and reports a refusal without throwing', async () => {
    const seen: string[][] = [];
    const d = deps({ recordDecision: async (id, dec, item) => { seen.push([id, dec, item]); return dec === 'dec_9' ? 'recorded' : 'already_decided'; } });
    const ok = await call(d, JSON.stringify({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1', gov_decision_id: 'dec_9' }));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, op: 'record_decision', change_order_id: CO, result: 'recorded' });
    expect(seen).toEqual([[CO, 'dec_9', 'it_1']]);
    const no = await call(d, JSON.stringify({ op: 'record_decision', change_order_id: CO, gov_item_id: 'it_1', gov_decision_id: 'dec_8' }), { nonce: 'another-nonce-0001' });
    expect(no.body).toMatchObject({ ok: false, result: 'already_decided' });
  });
  it('exports risks and change orders with only the listed fields', async () => {
    const d = deps({
      linkedRisks: async () => [{ id: 'r1', project_id: 'p1', gov_item_id: 'it_1', title: 'خطر', financial_impact: '1000.00', user_id: 'u1' }],
      changeOrders: async () => [{ id: CO, project_id: 'p1', gov_item_id: 'it_1', amount_impact: '50.00', status: 'proposed', user_id: 'u1' }],
    });
    const r = await call(d, '{"op":"risks"}');
    expect(r.body.risks[0]).toMatchObject({ id: 'r1', gov_item_id: 'it_1', title: 'خطر', financial_impact: 1000, gov_org_id: null });
    expect(r.body.risks[0]).not.toHaveProperty('user_id');
    const c = await call(d, `{"op":"change_orders","project_ids":["${CO}"]}`, { nonce: 'another-nonce-0002' });
    expect(c.body.change_orders[0]).toMatchObject({ id: CO, amount_impact: 50, status: 'proposed', gov_decision_id: null });
    expect(c.body.change_orders[0]).not.toHaveProperty('user_id');
  });
});
