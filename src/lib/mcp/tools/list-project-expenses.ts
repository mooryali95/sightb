import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { fail, supabaseForUser } from "../supabase";

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD (Gregorian).");

export default defineTool({
  name: "list_project_expenses",
  title: "List project expenses",
  description:
    "List one project's expenses, newest first, with date, description, category, vendor, net amount and approval status. Rejected expenses are listed but are not part of actual cost; use get_project_financial_summary for totals rather than adding these rows up.",
  inputSchema: {
    project_id: z.string().uuid().describe("Project id from list_projects."),
    from: DAY.optional().describe("First day to include, YYYY-MM-DD."),
    to: DAY.optional().describe("Last day to include, YYYY-MM-DD."),
    search: z.string().trim().min(1).max(100).optional().describe("Part of the description."),
    approval_status: z.string().trim().min(1).max(40).optional().describe("Exact approval status to keep."),
    limit: z.number().int().min(1).max(200).optional().describe("Rows to return, 50 by default."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ project_id, from, to, search, approval_status, limit }, ctx) => {
    const supabase = await supabaseForUser(ctx);
    const size = limit ?? 50;
    let query = supabase
      .from("expenses")
      .select("id, date, description, category, vendor, responsible, amount, approval_status, is_vat_exempt")
      .eq("project_id", project_id)
      .order("date", { ascending: false })
      .order("id")
      .limit(size + 1);
    if (from) query = query.gte("date", from);
    if (to) query = query.lte("date", to);
    if (search) query = query.ilike("description", `%${search.replace(/[%_\\]/g, "\\$&")}%`);
    if (approval_status) query = query.eq("approval_status", approval_status);
    const { data, error } = await query;
    if (error) fail(`Could not read expenses: ${error.message}`);
    const rows = data ?? [];
    const expenses = rows.slice(0, size).map((e) => ({
      id: String(e.id),
      date: String(e.date ?? ""),
      description: String(e.description ?? ""),
      category: String(e.category ?? ""),
      vendor: e.vendor ? String(e.vendor) : null,
      responsible: e.responsible ? String(e.responsible) : null,
      amount: Number(e.amount ?? 0),
      approval_status: String(e.approval_status ?? ""),
      is_vat_exempt: e.is_vat_exempt === true,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(expenses) }],
      structuredContent: { expenses, count: expenses.length, more_available: rows.length > size },
    };
  },
});
