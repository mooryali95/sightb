import { defineTool } from "@lovable.dev/mcp-js";
import { fail, supabaseForUser } from "../supabase";

export default defineTool({
  name: "list_companies",
  title: "List companies",
  description: "List the companies the signed-in user may see in Rouya. Use a returned id to filter list_projects.",
  inputSchema: {},
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async (_args, ctx) => {
    const supabase = await supabaseForUser(ctx);
    const { data, error } = await supabase.from("companies").select("id, name, status, description").order("name").order("id").limit(201);
    if (error) fail(`Could not read companies: ${error.message}`);
    const companies = (data ?? []).slice(0, 200).map((c) => ({
      id: String(c.id),
      name: String(c.name ?? ""),
      status: String(c.status ?? ""),
      description: c.description ? String(c.description) : null,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(companies) }],
      structuredContent: { companies, count: companies.length, more_available: (data ?? []).length > 200 },
    };
  },
});
