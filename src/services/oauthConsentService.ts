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
  client?: { name?: string | null; client_name?: string | null; redirect_uri?: string | null } | null;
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

/** Records the answer and returns where the auth service wants the browser to go next. */
export async function answerConsentRequest(authorizationId: string, approve: boolean): Promise<string> {
  const { data, error } = approve
    ? await supabase.auth.oauth.approveAuthorization(authorizationId)
    : await supabase.auth.oauth.denyAuthorization(authorizationId);
  if (error) throw error;
  const raw = (data ?? {}) as RawDetails;
  const target = raw.redirect_url ?? raw.redirect_to;
  if (!target) throw new Error('no_redirect');
  return target;
}
