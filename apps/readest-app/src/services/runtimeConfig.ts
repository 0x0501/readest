export interface ReadestRuntimeConfig {
  githubSignIn?: boolean;
  turnstileSiteKey?: string;
  apiBaseUrl?: string;
  objectStorageType?: string;
  storageFixedQuota?: number;
  translationFixedQuota?: number;
  fontBaseUrl?: string;
  selfHosted?: boolean;
  translatorBaseUrl?: string;
}

declare global {
  interface Window {
    __READEST_RUNTIME_CONFIG?: ReadestRuntimeConfig;
  }
}

// Where /runtime-config.js saves the config it sets, for the next page load.
export const RUNTIME_CONFIG_STORAGE_KEY = 'readest-runtime-config';

const getSavedRuntimeConfig = (): ReadestRuntimeConfig | undefined => {
  if (process.env['NEXT_PUBLIC_APP_PLATFORM'] !== 'web') return undefined;
  try {
    const saved = localStorage.getItem(RUNTIME_CONFIG_STORAGE_KEY);
    return saved ? JSON.parse(saved) : undefined;
  } catch {
    return undefined;
  }
};

export const getRuntimeConfig = () =>
  typeof window === 'undefined'
    ? undefined
    : (window.__READEST_RUNTIME_CONFIG ?? getSavedRuntimeConfig());

export const normalizeTranslatorUrl = (value?: string): string | undefined => {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return undefined;
  }
  return url.href.replace(/\/+$/, '');
};

export const getServerRuntimeConfig = (): ReadestRuntimeConfig => ({
  translatorBaseUrl:
    process.env['SELF_HOSTED'] === 'true'
      ? normalizeTranslatorUrl(process.env['TRANSLATOR_BASE_URL'])
      : undefined,
  // Whether the sign-in page offers GitHub. It mirrors `githubProvider()` in
  // libs/auth/server.ts: a button for a provider the deployment has no
  // credentials for renders fine and can only fail on click.
  githubSignIn: Boolean(process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET']),
  // Public half of the Turnstile pair. Absent, the sign-in, sign-up and reset
  // forms render no widget and send no token — which is what local development
  // runs on, and mirrors the server registering the captcha plugin only when it
  // has a secret (ADR-017).
  turnstileSiteKey:
    process.env['TURNSTILE_SITE_KEY'] ?? process.env['NEXT_PUBLIC_TURNSTILE_SITE_KEY'],
  apiBaseUrl:
    process.env['API_BASE_URL'] ??
    process.env['NEXT_PUBLIC_API_BASE_URL'] ??
    process.env['SITE_URL'],
  // These were previously baked as NEXT_PUBLIC_* build args; now read from runtime env so
  // the published image can be configured without rebuilding.
  objectStorageType:
    process.env['OBJECT_STORAGE_TYPE'] ?? process.env['NEXT_PUBLIC_OBJECT_STORAGE_TYPE'],
  // A self-hosted deployment unlocks every premium feature: there is no store
  // to buy from, and the operator already runs the infrastructure the paywall
  // funds.
  selfHosted:
    (process.env['SELF_HOSTED'] || process.env['NEXT_PUBLIC_SELF_HOSTED']) === 'true' || undefined,
  storageFixedQuota: (() => {
    const raw =
      process.env['STORAGE_FIXED_QUOTA'] ?? process.env['NEXT_PUBLIC_STORAGE_FIXED_QUOTA'];
    return raw ? parseInt(raw, 10) : undefined;
  })(),
  translationFixedQuota: (() => {
    const raw =
      process.env['TRANSLATION_FIXED_QUOTA'] ?? process.env['NEXT_PUBLIC_TRANSLATION_FIXED_QUOTA'];
    return raw ? parseInt(raw, 10) : undefined;
  })(),
  // Base URL of the directory holding the self-hosted CJK webfont bundles.
  // Readest's own CDN only answers CORS for readest.com origins, so a
  // self-hosted deployment on a custom domain has to serve them itself (#5550).
  // `||` not `??`: compose passes the variable through even when it is unset,
  // and an empty string would build root-relative font URLs.
  fontBaseUrl:
    process.env['FONT_BASE_URL'] || process.env['NEXT_PUBLIC_FONT_BASE_URL'] || undefined,
});
