/**
 * The assistant server's own database client.
 *
 * This code runs in a backend function, not in the browser, so it cannot use
 * src/services (those wrap the browser's signed-in client). Every query here
 * carries the caller's own verified token: row-level security, the role
 * scopes and the second-factor rule decide what comes back, exactly as they
 * do for the same person in the app. No service-role key, ever.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ToolError, type ToolContext } from "@lovable.dev/mcp-js";

type RuntimeGlobals = typeof globalThis & {
  Deno?: { env?: { get?: (name: string) => string | undefined } };
  process?: { env?: Record<string, string | undefined> };
};

function runtimeEnv(name: string): string | undefined {
  const runtime = globalThis as RuntimeGlobals;
  return runtime.Deno?.env?.get?.(name) ?? runtime.process?.env?.[name];
}

function configuredEnv(names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = runtimeEnv(name)?.trim();
    if (value) return value;
  }
  return undefined;
}

function supabaseProjectUrl(): string {
  const url = configuredEnv(["SUPABASE_URL", "VITE_SUPABASE_URL"]);
  if (!url) throw new Error("SUPABASE_URL (or VITE_SUPABASE_URL) is required");
  return url;
}

function supabasePublishableKey(): string {
  const direct = configuredEnv(["SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY"]);
  if (direct) return direct;
  const keyset = runtimeEnv("SUPABASE_PUBLISHABLE_KEYS");
  if (keyset) {
    try {
      const parsed: unknown = JSON.parse(keyset);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const keys = parsed as Record<string, unknown>;
        const key = [keys.default, ...Object.values(keys)]
          .find((v): v is string => typeof v === "string" && v.trim().startsWith("sb_publishable_"))
          ?.trim();
        if (key) return key;
      }
    } catch {
      // A malformed dictionary can sit beside a working legacy key.
    }
  }
  const legacy = configuredEnv(["SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY"]);
  if (legacy) return legacy;
  throw new Error("SUPABASE_PUBLISHABLE_KEY, SUPABASE_PUBLISHABLE_KEYS, or SUPABASE_ANON_KEY is required");
}

/**
 * A client acting as the signed-in caller, refused outright when the
 * database would hide everything from this session anyway.
 *
 * Owner, admin and editor accounts must pass the second factor; a session
 * that has not is shown no rows at all. Without this check a tool would
 * answer "no projects", which reads as a fact. It says why instead.
 */
export async function supabaseForUser(ctx: ToolContext): Promise<SupabaseClient> {
  const token = ctx.getToken();
  if (!ctx.isAuthenticated() || !token) throw new ToolError("Not signed in. Connect this assistant to Rouya again.");
  const client = createClient(supabaseProjectUrl(), supabasePublishableKey(), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // GET: PostgREST runs it in a read-only transaction, the only kind the
  // database lets an assistant token through (20261218090000).
  const { data, error } = await client.rpc("second_factor_ok", undefined, { get: true });
  if (error) throw new ToolError(`Could not confirm this session with Rouya: ${error.message}`);
  if (data !== true) {
    throw new ToolError(
      "Rouya refused this connection: it has not been approved from a verified session of this account, " +
        "or the approval expired or was revoked. Connect this assistant to Rouya again. No data was read.",
    );
  }
  return client;
}

export function fail(message: string): never {
  throw new ToolError(message);
}
