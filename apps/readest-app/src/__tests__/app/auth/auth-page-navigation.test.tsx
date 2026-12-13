import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AuthPage from '@/app/auth/page';

const state = vi.hoisted(() => ({
  router: { replace: vi.fn(), back: vi.fn() },
  reading: false,
  signedIn: false,
}));

vi.mock('next/navigation', () => ({ useRouter: () => state.router }));
vi.mock('@/services/environment', () => ({ isWebAppPlatform: () => false }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: { getState: () => ({ viewStates: state.reading ? { book: {} } : {} }) },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: state.signedIn ? {} : null }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: vi.fn() }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({}) }));
vi.mock('@/hooks/useTurnstile', () => ({ useTurnstile: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
});

it.each([true, false])('returns to an open book without reopening it, signed in %s', (signedIn) => {
  state.reading = true;
  state.signedIn = signedIn;
  window.history.replaceState({}, '', '/auth?redirect=/reader');
  render(<AuthPage />);
  if (!signedIn) fireEvent.click(screen.getByRole('button', { name: 'Go Back' }));
  expect(state.router.back).toHaveBeenCalledTimes(1);
  expect(state.router.replace).not.toHaveBeenCalled();
});

it.each([
  ['/reader', '/reader'],
  ['//other.test', '/library'],
  ['/\\other.test', '/library'],
])('replaces the login page with a local destination for %s', (redirect, destination) => {
  state.reading = false;
  state.signedIn = true;
  window.history.replaceState({}, '', `/auth?redirect=${encodeURIComponent(redirect)}`);
  render(<AuthPage />);
  expect(state.router.replace).toHaveBeenCalledWith(destination);
});
