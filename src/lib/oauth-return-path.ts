/**
 * Where to send someone back to after sign-in, when an assistant (Claude,
 * ChatGPT) asked to connect and they were not signed in yet.
 *
 * The sign-in pages are not touched: the consent address is remembered in
 * this tab only, for a short while, and picked up again on the home page.
 * Only an address of the consent page on this site is ever accepted.
 */
export const CONSENT_PATH = '/.lovable/oauth/consent';
const KEY = 'rouya:pending-oauth-consent';
const MAX_AGE_MS = 15 * 60 * 1000;

/** A same-site path, or "/" for anything else (external, malformed, control characters). */
export function oauthReturnPath(value: unknown): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  const origin = 'https://app.invalid';
  try {
    const target = new URL(value, origin);
    if (target.origin !== origin || target.pathname.startsWith('//')) return '/';
    return target.pathname + target.search + target.hash;
  } catch {
    return '/';
  }
}

/** The consent address only: nothing else is worth remembering across a sign-in. */
export function consentReturnPath(value: unknown): string | null {
  const path = oauthReturnPath(value);
  if (!path.startsWith(`${CONSENT_PATH}?`)) return null;
  const id = new URL(path, 'https://app.invalid').searchParams.get('authorization_id');
  return id ? path : null;
}

export function rememberConsent(path: string, now: number = Date.now(), store: Storage = window.sessionStorage): void {
  const safe = consentReturnPath(path);
  if (!safe) return;
  try {
    store.setItem(KEY, JSON.stringify({ path: safe, at: now }));
  } catch {
    // Private mode: the person opens the assistant's link again after signing in.
  }
}

/** Reads and forgets the remembered address; null when none, stale or tampered with. */
export function takeRememberedConsent(now: number = Date.now(), store: Storage = window.sessionStorage): string | null {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return null;
    store.removeItem(KEY);
    const saved = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof saved.at !== 'number' || now - saved.at > MAX_AGE_MS || now < saved.at) return null;
    return consentReturnPath(saved.path);
  } catch {
    return null;
  }
}

export function forgetConsent(store: Storage = window.sessionStorage): void {
  try {
    store.removeItem(KEY);
  } catch {
    // nothing to forget
  }
}
