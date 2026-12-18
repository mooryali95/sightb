/**
 * finance-feed, contract v1: the read-only feed the governance system
 * (منظومة الحوكمة) pulls Ruya's money figures from. Pure logic, no Deno or
 * Supabase imports, so the same file runs under Deno (the function and
 * finance-feed/feed.test.ts) and under vitest (src/test/edge/finance-feed.test.ts).
 *
 * Signature: msg = "v1:" + ts + ":" + nonce + ":" + rawBody,
 * sig = hex(HMAC_SHA256(RUYA_FEED_SECRET, msg)), sent as `x-ruya-sig: v1=<hex>`
 * with `x-ruya-ts` (Unix seconds) and `x-ruya-nonce` (16–64 of [A-Za-z0-9_-]).
 * Checks, in order: POST (405), body ≤ 64 KB (413), headers (400),
 * |now − ts| ≤ 300 (401 stale_timestamp), signature (401 bad_signature),
 * nonce unseen (409 replay).
 *
 * Identity belongs to governance; the feed returns ids, names, status and the
 * governance link. The link itself lives in governance (wb_finance_links, the
 * owner's decision), so `summaries` returns figures for every requested
 * project that exists, whatever its gov_item_id; the HMAC limits who can ask.
 * gov_item_id is echoed so governance can refuse a row whose Ruya-side link
 * points at a different item. Unknown ids are listed in `missing`.
 *
 * Additive operations (same signature, same contract v1 envelope):
 * - `change_orders` {project_ids}: change orders of linked projects with the
 *   governance decision each carries (ext_change_orders_for_decision).
 * - `record_decision` {change_order_id, gov_item_id, gov_decision_id}: the
 *   single writer of change_orders.gov_decision_id (RD-2,
 *   ext_record_change_order_decision). It records the decision only; the
 *   approval stays a Ruya action. `result` is one of recorded, unchanged,
 *   already_decided, not_linked, item_mismatch, not_found, bad_decision.
 * - `risks`: the read-only export of Ruya risks of linked records for
 *   governance's wb_risks (RD-1, ext_linked_risks).
 */

export const FEED_CONTRACT = "v1";
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_SKEW_SECONDS = 300;
export const MAX_IDS = 200;
export const MIN_SECRET_BYTES = 32;
/** A request is valid for ±MAX_SKEW_SECONDS, so a nonce must outlive both ends of that window plus a margin. */
export const NONCE_RETENTION_SECONDS = 2 * MAX_SKEW_SECONDS + 300;

const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TS_RE = /^\d{1,12}$/;
const SIG_RE = /^v1=[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FeedError =
  | "bad_request" | "bad_op" | "too_many_ids" | "bad_uuid"
  | "stale_timestamp" | "bad_signature" | "method_not_allowed" | "replay"
  | "body_too_large" | "not_configured" | "internal";

const STATUS: Record<FeedError, number> = {
  bad_request: 400, bad_op: 400, too_many_ids: 400, bad_uuid: 400,
  stale_timestamp: 401, bad_signature: 401, method_not_allowed: 405, replay: 409,
  body_too_large: 413, not_configured: 500, internal: 500,
};

const MESSAGE: Record<FeedError, string> = {
  bad_request: "طلب غير مكتمل أو بصيغة خاطئة",
  bad_op: "عملية غير معروفة",
  too_many_ids: "عدد المعرّفات يتجاوز الحد (200)",
  bad_uuid: "معرّف غير صالح",
  stale_timestamp: "الطابع الزمني خارج النافذة المسموحة",
  bad_signature: "التوقيع غير مطابق",
  method_not_allowed: "الطريقة غير مسموحة",
  replay: "الطلب مكرر",
  body_too_large: "حجم الطلب يتجاوز الحد",
  not_configured: "الخدمة غير مهيأة",
  internal: "خطأ داخلي",
};

const enc = new TextEncoder();

const toHex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** `v1=<hex>` for the given request parts. */
export async function signFeed(secret: string, ts: string, nonce: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`v1:${ts}:${nonce}:${rawBody}`));
  return `v1=${toHex(mac)}`;
}

/** Constant-time comparison of two strings of the same alphabet. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export type FeedOp =
  | { op: "companies" }
  | { op: "projects"; company_ids?: string[] }
  | { op: "summaries"; project_ids: string[] }
  | { op: "change_orders"; project_ids: string[] }
  | { op: "record_decision"; change_order_id: string; gov_item_id: string; gov_decision_id: string }
  | { op: "risks" };

const GOV_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Validates the body JSON into one of the operations. */
export function parseOp(rawBody: string): FeedOp | FeedError {
  let body: unknown;
  try { body = JSON.parse(rawBody); } catch { return "bad_request"; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return "bad_request";
  const b = body as Record<string, unknown>;
  const ids = (v: unknown, required: boolean): string[] | FeedError | undefined => {
    if (v === undefined) return required ? "bad_request" : undefined;
    if (!Array.isArray(v) || (required && v.length === 0)) return "bad_request";
    if (v.length > MAX_IDS) return "too_many_ids";
    if (!v.every((x) => typeof x === "string" && UUID_RE.test(x))) return "bad_uuid";
    return [...new Set((v as string[]).map((x) => x.toLowerCase()))];
  };
  switch (b.op) {
    case "companies": return { op: "companies" };
    case "projects": {
      const c = ids(b.company_ids, false);
      if (typeof c === "string") return c;
      return c ? { op: "projects", company_ids: c } : { op: "projects" };
    }
    case "summaries": {
      const p = ids(b.project_ids, true);
      if (typeof p === "string") return p;
      return { op: "summaries", project_ids: p as string[] };
    }
    case "change_orders": {
      const p = ids(b.project_ids, true);
      if (typeof p === "string") return p;
      return { op: "change_orders", project_ids: p as string[] };
    }
    case "record_decision": {
      const { change_order_id: co, gov_item_id: item, gov_decision_id: dec } = b;
      if (typeof co !== "string" || typeof item !== "string" || typeof dec !== "string") return "bad_request";
      if (!UUID_RE.test(co)) return "bad_uuid";
      if (!GOV_ID_RE.test(item) || !GOV_ID_RE.test(dec)) return "bad_request";
      return { op: "record_decision", change_order_id: co.toLowerCase(), gov_item_id: item, gov_decision_id: dec };
    }
    case "risks": return { op: "risks" };
    default: return "bad_op";
  }
}

export interface FeedDeps {
  /** RUYA_FEED_SECRET; empty or shorter than 32 bytes means not configured. */
  secret: string | undefined;
  /** Seconds since the epoch. */
  nowSeconds: () => number;
  /** Records the nonce; false when it was already seen. Also prunes old rows. */
  recordNonce: (nonce: string) => Promise<boolean>;
  /** ext_link_catalog() */
  catalog: () => Promise<{ companies: Record<string, unknown>[]; projects: Record<string, unknown>[] }>;
  /** ext_project_finance_summary(ids, now) */
  summaries: (ids: string[], asOf: string) => Promise<Record<string, unknown>[]>;
  /** ext_change_orders_for_decision(ids); absent means the operation is not configured. */
  changeOrders?: (ids: string[]) => Promise<Record<string, unknown>[]>;
  /** ext_record_change_order_decision(id, decision, item); returns its result word. */
  recordDecision?: (changeOrderId: string, govDecisionId: string, govItemId: string) => Promise<string>;
  /** ext_linked_risks() */
  linkedRisks?: () => Promise<Record<string, unknown>[]>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

export const feedError = (code: FeedError) => json(STATUS[code], { ok: false, error: code, message: MESSAGE[code] });

/** Verifies the request and answers it. Never throws. */
export async function handleFeed(req: Request, deps: FeedDeps): Promise<Response> {
  try {
    if (req.method !== "POST") return feedError("method_not_allowed");
    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY_BYTES) return feedError("body_too_large");
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.byteLength > MAX_BODY_BYTES) return feedError("body_too_large");
    if (!deps.secret || enc.encode(deps.secret).byteLength < MIN_SECRET_BYTES) return feedError("not_configured");

    const ts = req.headers.get("x-ruya-ts") ?? "";
    const nonce = req.headers.get("x-ruya-nonce") ?? "";
    const sig = req.headers.get("x-ruya-sig") ?? "";
    if (!TS_RE.test(ts) || !NONCE_RE.test(nonce) || !SIG_RE.test(sig)) return feedError("bad_request");
    let rawBody: string;
    try { rawBody = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return feedError("bad_request"); }

    const now = deps.nowSeconds();
    if (Math.abs(now - Number(ts)) > MAX_SKEW_SECONDS) return feedError("stale_timestamp");
    if (!safeEqual(sig, await signFeed(deps.secret, ts, nonce, rawBody))) return feedError("bad_signature");
    if (!(await deps.recordNonce(nonce))) return feedError("replay");

    const op = parseOp(rawBody);
    if (typeof op === "string") return feedError(op);
    const asOf = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

    if (op.op === "companies") {
      const { companies } = await deps.catalog();
      return json(200, { ok: true, op: "companies", as_of: asOf, companies: companies.map(pickCompany) });
    }
    if (op.op === "projects") {
      const { projects } = await deps.catalog();
      const only = op.company_ids ? new Set(op.company_ids) : null;
      return json(200, {
        ok: true, op: "projects", as_of: asOf,
        projects: projects.filter((p) => !only || only.has(String(p.company_id).toLowerCase())).map(pickProject),
      });
    }
    if (op.op === "change_orders") {
      if (!deps.changeOrders) return feedError("not_configured");
      const rows = await deps.changeOrders(op.project_ids);
      return json(200, { ok: true, op: "change_orders", as_of: asOf, change_orders: rows.map(pickChangeOrder) });
    }
    if (op.op === "record_decision") {
      if (!deps.recordDecision) return feedError("not_configured");
      const result = await deps.recordDecision(op.change_order_id, op.gov_decision_id, op.gov_item_id);
      return json(200, {
        ok: result === "recorded" || result === "unchanged", op: "record_decision", as_of: asOf,
        change_order_id: op.change_order_id, result,
      });
    }
    if (op.op === "risks") {
      if (!deps.linkedRisks) return feedError("not_configured");
      const rows = await deps.linkedRisks();
      return json(200, { ok: true, op: "risks", as_of: asOf, risks: rows.map(pickRisk) });
    }
    const rows = await deps.summaries(op.project_ids, asOf);
    // The link is governance's decision (wb_finance_links); unknown ids are "missing".
    const found = new Set(rows.map((r) => String(r.project_id).toLowerCase()));
    return json(200, {
      ok: true, op: "summaries", as_of: asOf, contract: FEED_CONTRACT,
      summaries: rows.map(pickSummary),
      missing: op.project_ids.filter((id) => !found.has(id)),
    });
  } catch (e) {
    console.error("[finance-feed]", e instanceof Error ? e.message : String(e));
    return feedError("internal");
  }
}

const pickCompany = (c: Record<string, unknown>) => ({
  id: c.id, name: c.name, status: c.status ?? null, gov_org_id: c.gov_org_id ?? null,
});

const pickProject = (p: Record<string, unknown>) => ({
  id: p.id, company_id: p.company_id, name: p.name, currency: p.currency ?? "SAR",
  status: p.status ?? null, gov_item_id: p.gov_item_id ?? null,
});

const pickChangeOrder = (c: Record<string, unknown>) => ({
  id: c.id, project_id: c.project_id, gov_item_id: c.gov_item_id ?? null, description: c.description,
  change_type: c.change_type, amount_impact: num(c.amount_impact), duration_impact: num(c.duration_impact),
  status: c.status, gov_decision_id: c.gov_decision_id ?? null, created_at: c.created_at,
});

const RISK_FIELDS = [
  "id", "project_id", "gov_item_id", "portfolio_id", "gov_org_id", "title", "description", "probability",
  "impact", "category", "status", "mitigation_plan", "owner", "identified_date", "closed_date", "created_at",
] as const;

function pickRisk(r: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of RISK_FIELDS) out[k] = r[k] ?? null;
  out.financial_impact = num(r.financial_impact);
  return out;
}

/**
 * `outstanding` is the unbilled remainder of the contract
 * (effective_contract_value − collected − invoiced, contractRemaining in
 * summary.ts), not receivables; receivables are `invoiced`.
 */
const AMOUNTS = [
  "contract_value", "approved_change_orders", "effective_contract_value", "bac", "counted_expenses",
  "committed", "invoiced", "collected", "outstanding", "pv", "ev", "cpi", "eac",
] as const;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function pickSummary(r: Record<string, unknown>) {
  const sar = (r.currency ?? "SAR") === "SAR";
  const out: Record<string, unknown> = { project_id: r.project_id, gov_item_id: r.gov_item_id, currency: r.currency ?? "SAR" };
  for (const k of AMOUNTS) out[k] = sar ? num(r[k]) : null;
  const flags = Array.isArray(r.data_quality_flags) ? [...(r.data_quality_flags as string[])] : [];
  if (!sar && !flags.includes("non_sar_currency")) flags.push("non_sar_currency");
  out.data_quality_flags = flags;
  out.computed_at = r.computed_at;
  return out;
}
