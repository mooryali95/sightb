import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { fail, supabaseForUser } from "../supabase";

const REASONS: Record<string, string> = {
  unauthenticated: "Not signed in.",
  insufficient_permission: "This account may not see this project's financial summary.",
  project_not_found: "Project not found, or not visible to this account.",
};

export default defineTool({
  name: "get_project_financial_summary",
  title: "Project financial summary",
  description:
    "The financial figures of one project as the Rouya database computes them: contract, collected and invoiced revenue, actual expenses, funds, custody, payables, profit and margin. Amounts are net of VAT.",
  inputSchema: {
    project_id: z.string().uuid().describe("Project id from list_projects."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ project_id }, ctx) => {
    const supabase = await supabaseForUser(ctx);
    // The same server function the app's own screens verify against, so an
    // assistant can never quote a figure the app would not show.
    const { data, error } = await supabase.rpc("project_financial_summary", { _project_id: project_id }, { get: true });
    if (error) {
      const known = Object.keys(REASONS).find((k) => error.message.includes(k));
      fail(known ? REASONS[known] : `Could not read the summary: ${error.message}`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) fail(REASONS.project_not_found);
    const summary: Record<string, string | number | null> = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      summary[key] = typeof value === "number" || typeof value === "string" ? value : value == null ? null : String(value);
    }
    return {
      content: [{ type: "text", text: JSON.stringify(summary) }],
      structuredContent: { summary },
    };
  },
});
