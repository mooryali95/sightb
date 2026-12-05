/**
 * finance-feed (contract v1): the signed, read-only feed the governance system
 * (منظومة الحوكمة) pulls Ruya's financial figures from. No user token:
 * `verify_jwt = false` in supabase/config.toml, and every request is checked
 * against RUYA_FEED_SECRET (HMAC-SHA256, timestamp window, single-use nonce)
 * in ../_shared/financeFeed.ts before the service role reads anything.
 * Ruya never writes into governance, and this function writes nothing but the
 * nonce it has just seen.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handleFeed, NONCE_RETENTION_SECONDS } from "../_shared/financeFeed.ts";

Deno.serve((req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  return handleFeed(req, {
    secret: Deno.env.get("RUYA_FEED_SECRET"),
    nowSeconds: () => Math.floor(Date.now() / 1000),
    recordNonce: async (nonce) => {
      await admin.from("ext_feed_nonces").delete().lt("seen_at", new Date(Date.now() - NONCE_RETENTION_SECONDS * 1000).toISOString());
      const { error } = await admin.from("ext_feed_nonces").insert({ nonce });
      if (!error) return true;
      if (error.code === "23505") return false;
      throw new Error(`nonce: ${error.message}`);
    },
    catalog: async () => {
      const { data, error } = await admin.rpc("ext_link_catalog");
      if (error) throw new Error(`catalog: ${error.message}`);
      return data as { companies: Record<string, unknown>[]; projects: Record<string, unknown>[] };
    },
    summaries: async (ids, asOf) => {
      const { data, error } = await admin.rpc("ext_project_finance_summary", { p_ids: ids, p_now: asOf });
      if (error) throw new Error(`summaries: ${error.message}`);
      return (data ?? []) as Record<string, unknown>[];
    },
  });
});
