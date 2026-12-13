import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ProfilePage from '@/app/user/page';

const state = vi.hoisted(() => ({ router: { replace: vi.fn() }, signingOut: false }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams({ redirect: '/reader?ids=book1' }),
}));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => state.router }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null, user: null }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: vi.fn() }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ quotas: [] }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useUserActions', () => ({
  useUserActions: () => ({ signingOut: state.signingOut }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it.each([
  true,
  false,
])('redirects to login only outside an explicit logout, signing out %s', (signingOut) => {
  vi.useFakeTimers();
  state.signingOut = signingOut;
  render(<ProfilePage />);
  act(() => vi.advanceTimersByTime(1000));
  if (signingOut) expect(state.router.replace).not.toHaveBeenCalled();
  else
    expect(state.router.replace).toHaveBeenCalledWith(
      `/auth?redirect=${encodeURIComponent('/reader?ids=book1')}`,
    );
});
