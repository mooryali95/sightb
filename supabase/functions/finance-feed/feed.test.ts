// Deno: deno test supabase/functions/finance-feed/feed.test.ts
// Contract v1 test vectors T1–T5; vitest runs the same in src/test/edge/finance-feed.test.ts.
import { assertEquals } from "jsr:@std/assert@1";
import { handleFeed, signFeed, type FeedDeps } from "../_shared/financeFeed.ts";

const SECRET = "test-secret-ruya-feed-v1";
const TS = "1764936000";
const NONCE = "9f1c2a7e5b3d4c60";
const T1 = '{"op":"summaries","project_ids":["11111111-1111-4111-8111-111111111111"]}';
const T2 = '{"op":"companies"}';

Deno.test("T1 signature", async () => {
  assertEquals(await signFeed(SECRET, TS, NONCE, T1), "v1=76f27e0f910991364aaeebcca632b048fd7f03e46543e2751a4661d427907186");
});
Deno.test("T2 signature", async () => {
  assertEquals(await signFeed(SECRET, TS, NONCE, T2), "v1=e64a92158f8ad600cb084f8e7170a8c04ee9fba5fafca0889d3def3795fa6693");
});

function deps(now = Number(TS)): FeedDeps {
  const seen = new Set<string>();
  return {
    // The vectors' secret is shorter than the 32-byte minimum; pad it the
    // same way on both ends of the request below.
    secret: SECRET.padEnd(32, "#"), nowSeconds: () => now,
    recordNonce: async (n) => (seen.has(n) ? false : (seen.add(n), true)),
    catalog: async () => ({ companies: [], projects: [] }),
    summaries: async (ids) => ids.map((id) => ({ project_id: id, gov_item_id: "it_x", currency: "SAR", bac: 1, data_quality_flags: [] })),
  };
}
async function call(d: FeedDeps, body: string, signedBody = body) {
  const sig = await signFeed(d.secret!, TS, NONCE, signedBody);
  const res = await handleFeed(new Request("http://x", { method: "POST", body, headers: { "x-ruya-ts": TS, "x-ruya-nonce": NONCE, "x-ruya-sig": sig } }), d);
  return { status: res.status, body: await res.json() };
}

Deno.test("T1 answers", async () => {
  const r = await call(deps(), T1);
  assertEquals([r.status, r.body.ok, r.body.summaries.length, r.body.missing], [200, true, 1, []]);
});
Deno.test("T3 one added space is bad_signature", async () => {
  const r = await call(deps(), T1.replace(":", ": "), T1);
  assertEquals([r.status, r.body.error], [401, "bad_signature"]);
});
Deno.test("T4 now = ts + 301 is stale_timestamp", async () => {
  const r = await call(deps(Number(TS) + 301), T1);
  assertEquals([r.status, r.body.error], [401, "stale_timestamp"]);
});
Deno.test("T5 the same request twice is replay", async () => {
  const d = deps();
  assertEquals((await call(d, T1)).status, 200);
  const r = await call(d, T1);
  assertEquals([r.status, r.body.error], [409, "replay"]);
});
