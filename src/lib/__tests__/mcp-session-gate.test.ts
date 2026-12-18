import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '@lovable.dev/mcp-js';
const { rpc, createClient } = vi.hoisted(() => ({ rpc: vi.fn(), createClient: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient }));
import { supabaseForUser } from '../mcp/supabase';

const ctx = (signedIn: boolean, token?: string) => ({
  isAuthenticated: () => signedIn,
  getToken: () => token,
}) as ToolContext;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SUPABASE_URL', 'https://app.invalid');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  createClient.mockReturnValue({ rpc });
});

describe('assistant caller gate', () => {
  it('rejects unsigned requests before creating a client', async () => {
    await expect(supabaseForUser(ctx(false))).rejects.toThrow('Not signed in');
    expect(createClient).not.toHaveBeenCalled();
  });
  it('rejects a session missing its required second verification', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    await expect(supabaseForUser(ctx(true, 'test-token'))).rejects.toThrow('No data was read');
    // GET: a read-only transaction, the only kind the database lets an assistant through.
    expect(rpc).toHaveBeenCalledWith('second_factor_ok', undefined, { get: true });
  });
  it('fails closed when the session check fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'unavailable' } });
    await expect(supabaseForUser(ctx(true, 'test-token'))).rejects.toThrow('Could not confirm');
  });
  it('uses only the verified caller token and public key for permitted requests', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const client = await supabaseForUser(ctx(true, 'test-token'));
    expect(client.rpc).toBe(rpc);
    expect(createClient).toHaveBeenCalledWith('https://app.invalid', 'sb_publishable_test', {
      global: { headers: { Authorization: 'Bearer test-token' } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });
});
