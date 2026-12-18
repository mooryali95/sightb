import { describe, expect, it } from 'vitest';
import { consentReturnPath, oauthReturnPath, rememberConsent, takeRememberedConsent } from '../oauth-return-path';

function memoryStore(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() { return m.size; },
  };
}

const CONSENT = '/.lovable/oauth/consent?authorization_id=abc123';

describe('return path after sign-in', () => {
  it('keeps a path on this site with its query', () => {
    expect(oauthReturnPath(CONSENT)).toBe(CONSENT);
  });

  it.each(['https://evil.example/x', '//evil.example', '/\\evil.example/', 'javascript:alert(1)', '/a\nb', 42, null])(
    'refuses %s',
    (value) => expect(oauthReturnPath(value)).toBe('/'),
  );

  it('accepts only the consent page, and only with an authorization id', () => {
    expect(consentReturnPath(CONSENT)).toBe(CONSENT);
    expect(consentReturnPath('/users')).toBeNull();
    expect(consentReturnPath('/.lovable/oauth/consent')).toBeNull();
    expect(consentReturnPath('/.lovable/oauth/consent?x=1')).toBeNull();
    expect(consentReturnPath('//evil.example/.lovable/oauth/consent?authorization_id=1')).toBeNull();
  });
});

describe('remembering the consent request across sign-in', () => {
  it('gives the address back once, then forgets it', () => {
    const store = memoryStore();
    rememberConsent(CONSENT, 1000, store);
    expect(takeRememberedConsent(2000, store)).toBe(CONSENT);
    expect(takeRememberedConsent(2000, store)).toBeNull();
  });

  it('does not remember any other page', () => {
    const store = memoryStore();
    rememberConsent('/users', 1000, store);
    expect(takeRememberedConsent(1001, store)).toBeNull();
  });

  it('drops a request older than 15 minutes', () => {
    const store = memoryStore();
    rememberConsent(CONSENT, 0, store);
    expect(takeRememberedConsent(15 * 60 * 1000 + 1, store)).toBeNull();
  });

  it('ignores a stored value pointing somewhere else', () => {
    const store = memoryStore();
    store.setItem('rouya:pending-oauth-consent', JSON.stringify({ path: 'https://evil.example', at: 1000 }));
    expect(takeRememberedConsent(1001, store)).toBeNull();
  });
});
