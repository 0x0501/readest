import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET, POST } from '@/app/api/translator/route';

vi.mock('@/libs/auth/verify', () => ({
  validateRequestUser: async (auth: string) =>
    auth === 'Bearer session' ? { user: { id: 'test' }, token: 'session' } : {},
}));

const upstream = 'https://llm.example.org/v1';
const request = (method: string, headers: Record<string, string> = {}) =>
  new Request('https://reader.example.org/api/translator', {
    method,
    headers: {
      'sec-fetch-site': 'same-origin',
      authorization: 'Bearer session',
      'x-translator-url': upstream,
      'x-translator-key': 'Bearer example',
      cookie: 'session=test',
      ...headers,
    },
    body: method === 'POST' ? '{"stream":true}' : undefined,
  });

const forward = vi.fn();

beforeEach(() => {
  vi.stubEnv('SELF_HOSTED', 'true');
  vi.stubEnv('TRANSLATOR_BASE_URL', upstream);
  vi.stubGlobal('fetch', forward);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  forward.mockReset();
});

test('forwards model discovery and chat streams with only the provider credential', async () => {
  forward.mockResolvedValueOnce(Response.json({ data: [] }));
  expect(await (await GET(request('GET'))).json()).toEqual({ data: [] });
  expect(forward.mock.calls[0]![0]).toBe(`${upstream}/models`);
  forward.mockResolvedValueOnce(
    new Response('data: hello\n\n', {
      headers: { 'content-type': 'text/event-stream', 'set-cookie': 'unexpected=value' },
    }),
  );
  const result = await POST(request('POST'));
  const [url, options] = forward.mock.calls[1]!;
  expect(url).toBe(`${upstream}/chat/completions`);
  expect(options.redirect).toBe('error');
  expect(new Headers(options.headers).get('authorization')).toBe('Bearer example');
  expect(new Headers(options.headers).has('cookie')).toBe(false);
  expect(result.headers.get('content-type')).toBe('text/event-stream');
  expect(result.headers.has('set-cookie')).toBe(false);
  expect(await result.text()).toBe('data: hello\n\n');
});

test('rejects anonymous, cross-origin, mismatched and disabled requests before forwarding', async () => {
  const cases: Record<string, string>[] = [
    { authorization: '' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-translator-url': 'https://elsewhere.example.org/v1' },
    { 'x-translator-key': '' },
  ];
  for (const headers of cases) {
    expect((await POST(request('POST', headers))).status).toBeGreaterThanOrEqual(400);
  }
  vi.stubEnv('SELF_HOSTED', 'false');
  expect((await GET(request('GET'))).status).toBe(404);
  expect(forward).not.toHaveBeenCalled();
});
