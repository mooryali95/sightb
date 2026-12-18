import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { fail, supabaseForUser } from "../supabase";

export default defineTool({
  name: "list_projects",
  title: "List projects",
  description:
    "List the projects the signed-in user may see in Rouya, with status, contract value (net of VAT) and dates. Use the returned id with the other project tools.",
  inputSchema: {
    search: z.string().trim().min(1).max(100).optional().describe("Part of the project name."),
    status: z.string().trim().min(1).max(40).optional().describe("Exact project status to keep."),
    company_id: z.string().uuid().optional().describe("Only projects of this company."),
    limit: z.number().int().min(1).max(200).optional().describe("Rows to return, 50 by default."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ search, status, company_id, limit }, ctx) => {
    const supabase = await supabaseForUser(ctx);
    const size = limit ?? 50;
    let query = supabase
      .from("projects")
      .select("id, name, status, currency, contract_value, start_date, end_date, percent_complete, company_id, portfolio_id")
      .order("name")
      .order("id")
      .limit(size + 1);
    if (search) query = query.ilike("name", `%${search.replace(/[%_\\]/g, "\\$&")}%`);
    if (status) query = query.eq("status", status);
    if (company_id) query = query.eq("company_id", company_id);
    const { data, error } = await query;
    if (error) fail(`Could not read projects: ${error.message}`);
    const projects = (data ?? []).slice(0, size).map((p) => ({
      id: String(p.id),
      name: String(p.name ?? ""),
      status: String(p.status ?? ""),
      currency: String(p.currency ?? "SAR"),
      contract_value: Number(p.contract_value ?? 0),
      start_date: p.start_date ? String(p.start_date) : null,
      end_date: p.end_date ? String(p.end_date) : null,
      percent_complete: Number(p.percent_complete ?? 0),
      company_id: p.company_id ? String(p.company_id) : null,
      portfolio_id: p.portfolio_id ? String(p.portfolio_id) : null,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(projects) }],
      structuredContent: { projects, count: projects.length, more_available: (data ?? []).length > size },
    };
  },
});
