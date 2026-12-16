# MCP preparation — read-only assistants

## Scope
- Added four authenticated, read-only tools in `src/lib/mcp`: companies, projects, the existing `project_financial_summary` RPC, and expense rows with date filtering.
- The SDK owns the generated `supabase/functions/mcp/index.ts`; never edit it directly. Publishing, not development deployment, activates this revision.
- The consent page is `/.lovable/oauth/consent`. Its auth calls live in the new `src/services/oauthConsentService.ts`; existing services and login files were not edited.
- OAuth server activation succeeded in this turn. No table or data migration was needed. No existing RLS, roles, second-factor rules or financial formulas were changed.

## Confirmed blockers for Claude / GitHub
1. The live `second_factor_settings.enforce` is **true**. `second_factor_ok()` binds approval to `auth.jwt()->>'session_id'` in `session_second_factor`. An OAuth assistant session is not established as the browser's verified session. The MCP factory checks this rule explicitly and refuses before querying private rows; do not report an empty result as "no projects". Do not grant service-role access, disable enforcement, copy browser JWTs, or widen RLS. A supported, verified delegated-session second-factor design is required before claiming external account access works for owner/admin/editor accounts.
2. Login and its code step are protected. The preparation uses a short-lived, same-tab pending consent path plus a home-page return helper instead of modifying them. This contains no account data or tokens. Test both password and passkey round trips, switching accounts, expired requests and sign-out. Prefer integrating a validated `next` in the protected login flow through a GitHub PR, preserving it through every method and the code step. No return-path allow-list change was made.
3. No Quality allow-list exception is needed for the current server: it creates a caller-scoped SDK client, not an import of the generated browser client. Consent imports that browser client only through `src/services`. Do not broaden the production data-access guard or the ESLint rule.
4. Summary RPC already exists and is used, not reimplemented. Future custody/fund or company/portfolio totals must use the existing financial source of truth and be added through the team owning protected financial files. Never sum a limited expense page to produce a total. Companies and projects currently have bounded lists; expense results explicitly say whether more rows are available.

## Validation and release
- Extract the MCP manifest after each MCP change.
- Confirmed active ES256 signing; the signing-key tool reported no rotation was needed. OAuth server debug confirmed the consent path, registration and canonical Site URL. Neither establishes a real client round trip.
- Test consent approve, deny, already-authorized redirect, invalid/expired IDs, action failures and full login round trip. Unit mocks are not a hosted OAuth flow.
- Republish after the final extraction. The old published revision remains unchanged until then.
- No remote MCP hosted flow, real client connection, or authenticated financial access has been verified by this preparation alone.
