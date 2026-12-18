/**
 * oauthConsentService
 * ---------------------------------------------------------------
 * The three calls behind the page where someone lets an assistant (Claude,
 * ChatGPT) connect to their account. The auth service owns the request, the
 * tokens and the clients; this only asks it what is being requested and
 * tells it the person's answer.
 */
import { supabase } from '@/integrations/supabase/client';

export interface ConsentRequest {
  clientName: string;
  redirectHost: string | null;
  scopes: string[];
}

export type ConsentLookup =
  | { kind: 'redirect'; url: string }
  | { kind: 'request'; request: ConsentRequest };

interface RawDetails {
  redirect_url?: string | null;
  redirect_to?: string | null;
  redirect_uri?: string | null;
  scope?: string | null;
  client?: {
    id?: string | null;
    client_id?: string | null;
    name?: string | null;
    client_name?: string | null;
    redirect_uri?: string | null;
  } | null;
}

function host(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    return new URL(uri).host || null;
  } catch {
    return null;
  }
}

export async function getConsentRequest(authorizationId: string): Promise<ConsentLookup> {
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error) throw error;
  const raw = (data ?? {}) as RawDetails;
  const immediate = raw.redirect_url ?? raw.redirect_to;
  // Already granted earlier: the auth service sends the person straight on.
  if (immediate && !raw.client) return { kind: 'redirect', url: immediate };
  return {
    kind: 'request',
    request: {
      clientName: raw.client?.name ?? raw.client?.client_name ?? '',
      redirectHost: host(raw.redirect_uri ?? raw.client?.redirect_uri),
      scopes: (raw.scope ?? '').split(/\s+/).filter(Boolean),
    },
  };
}

/**
 * Before the auth service issues the assistant its token, the database
 * records that this person approved this client from a verified session
 * (20261218090000). Without that row every request of the assistant is
 * refused, so approving fails closed: no client id, no approval.
 */
async function recordAssistantApproval(authorizationId: string): Promise<void> {
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error) throw error;
  const client = ((data ?? {}) as RawDetails).client;
  const clientId = client?.client_id ?? client?.id;
  if (!clientId) throw new Error('no_client_id');
  const { error: rpcError } = await supabase.rpc('approve_assistant_connection', {
    _client_id: clientId,
    _client_name: client?.name ?? client?.client_name ?? '',
  });
  if (rpcError) throw rpcError;
}

/** Records the answer and returns where the auth service wants the browser to go next. */
export async function answerConsentRequest(authorizationId: string, approve: boolean): Promise<string> {
  if (approve) await recordAssistantApproval(authorizationId);
  const { data, error } = approve
    ? await supabase.auth.oauth.approveAuthorization(authorizationId)
    : await supabase.auth.oauth.denyAuthorization(authorizationId);
  if (error) throw error;
  const raw = (data ?? {}) as RawDetails;
  const target = raw.redirect_url ?? raw.redirect_to;
  if (!target) throw new Error('no_redirect');
  return target;
}

export interface AssistantConnection {
  clientId: string;
  clientName: string;
  approvedAt: string;
  expiresAt: string;
}

/** The assistants this person has approved, for the Security page. */
export async function listAssistantConnections(): Promise<AssistantConnection[]> {
  const { data, error } = await supabase
    .from('assistant_connections')
    .select('client_id, client_name, approved_at, expires_at')
    .order('approved_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r) => ({
    clientId: r.client_id,
    clientName: r.client_name,
    approvedAt: r.approved_at,
    expiresAt: r.expires_at,
  }));
}

/** Cuts an assistant off at once: its next request is refused by the database. */
export async function revokeAssistantConnection(clientId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('revoke_assistant_connection', { _client_id: clientId });
  if (error) throw error;
  return data === true;
}
