/**
 * Rouya's server for outside assistants (Claude, ChatGPT).
 *
 * Read-only on purpose: an assistant can look, never record, approve or
 * delete. Each person connects with their own account and sees what that
 * account sees in the app.
 */
import { auth, defineMcp } from "@lovable.dev/mcp-js";
import listCompaniesTool from "./tools/list-companies";
import listProjectsTool from "./tools/list-projects";
import getProjectFinancialSummaryTool from "./tools/get-project-financial-summary";
import listProjectExpensesTool from "./tools/list-project-expenses";

// Inlined at build time; the direct address is the issuer tokens are signed for.
const projectRef = import.meta.env["VITE_SUPABASE_PROJECT_ID"] ?? "project-ref-unset";

export default defineMcp({
  name: "project-sight-hub",
  title: "Project sight Hub",
  version: "0.1.0",
  instructions:
    "Read-only access to Rouya (رؤية), a project and financial management platform. Find a company or project first, then read its financial summary or its expenses. All amounts are net of VAT; dates are Gregorian YYYY-MM-DD. Quote totals from the financial summary instead of summing expense rows. Nothing can be created or changed here.",
  auth: auth.oauth.issuer({
    issuer: `https://${projectRef}.supabase.co/auth/v1`,
    acceptedAudiences: "authenticated",
  }),
  tools: [listCompaniesTool, listProjectsTool, getProjectFinancialSummaryTool, listProjectExpensesTool],
});
