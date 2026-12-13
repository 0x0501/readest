// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/context/AuthContext';

const { refreshSession } = vi.hoisted(() => ({ refreshSession: vi.fn() }));
vi.mock('@/libs/auth/client', () => ({
  authClient: { useSession: () => ({ isPending: true }) },
  mintAccessToken: refreshSession,
}));
afterEach(cleanup);

it.each([
  {
    name: 'success',
    response: 'test-token',
    expected: true,
  },
  { name: 'missing session', response: null, expected: false },
])('reports refresh $name to its caller', async ({ response, expected }) => {
  refreshSession.mockResolvedValue(response);
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  expect(await result.current.refresh()).toBe(expected);
});

it('reports a rejected refresh to its caller', async () => {
  refreshSession.mockRejectedValue(new Error('offline'));
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  expect(await result.current.refresh()).toBe(false);
});
