/// <reference types="node" />
/**
 * An assistant's OAuth token (it carries client_id) only reads, through the
 * database's rule. The service-role functions act past that rule, so the
 * guard refuses such a token before asking anything — even while
 * enforcement is off, even for a viewer. An unreadable token counts as one.
 */
import { describe, it, expect } from 'vitest';
import { hasClientId, requireSecondFactor } from '../../../supabase/functions/_shared/sessionGate.ts';

const token = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

/** A client that lets everything through: enforcement off. */
const open = {
  from: () => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq']) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: { enforce: false }, error: null });
    return chain;
  },
};

describe('assistant tokens at the service-role functions', () => {
  it('recognises a client_id claim, and treats an unreadable token as an assistant', () => {
    expect(hasClientId(token({ sub: 'u1', client_id: 'claude' }))).toBe(true);
    expect(hasClientId(token({ sub: 'u1', session_id: 'x' }))).toBe(false);
    expect(hasClientId(token({ sub: 'u1', client_id: '' }))).toBe(false);
    expect(hasClientId('not-a-jwt')).toBe(true);
    expect(hasClientId('h.%%%.s')).toBe(true);
  });

  it('refuses an assistant token even while enforcement is off', async () => {
    const res = await requireSecondFactor(open, token({ sub: 'u1', client_id: 'claude' }), 'u1', {});
    expect(res?.status).toBe(403);
  });

  it('leaves a browser token to the usual rule', async () => {
    expect(await requireSecondFactor(open, token({ sub: 'u1', session_id: 'x' }), 'u1', {})).toBeNull();
  });
});
