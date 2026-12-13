import { getAIFetch } from '@/services/ai/utils/httpFetch';
import { getRuntimeConfig, normalizeTranslatorUrl } from '@/services/runtimeConfig';
import { getAccessToken } from '@/utils/access';
import type { CustomTranslator } from '@/types/translation';

export const getTranslatorFetch = (
  config: Pick<CustomTranslator, 'baseUrl' | 'viaReadest'>,
): typeof fetch => {
  if (!config.viaReadest || !getRuntimeConfig()?.selfHosted) return getAIFetch();
  return async (_input, init) => {
    const upstream = normalizeTranslatorUrl(config.baseUrl);
    if (!upstream || upstream !== getRuntimeConfig()?.translatorBaseUrl) {
      throw new Error('Invalid Base URL');
    }
    const token = await getAccessToken();
    if (!token) throw new Error('Login Required');
    return window.fetch('/api/translator', {
      method: init?.method,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Translator-Key': new Headers(init?.headers).get('authorization') ?? '',
        'X-Translator-Url': upstream,
        'Content-Type': 'application/json',
      },
      body: init?.body,
      signal: init?.signal,
      redirect: 'error',
      cache: 'no-store',
    });
  };
};
