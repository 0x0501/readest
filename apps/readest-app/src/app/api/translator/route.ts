import { validateRequestUser } from '@/libs/auth/verify';
import { getServerRuntimeConfig } from '@/services/runtimeConfig';

async function forward(request: Request) {
  const upstream = getServerRuntimeConfig().translatorBaseUrl;
  if (!upstream) return new Response(null, { status: 404 });
  if (
    request.headers.get('sec-fetch-site') !== 'same-origin' ||
    request.headers.get('x-translator-url') !== upstream
  ) {
    return new Response(null, { status: 403 });
  }
  const { user } = await validateRequestUser(request.headers.get('authorization'));
  if (!user) return new Response(null, { status: 401 });
  const credential = request.headers.get('x-translator-key');
  if (!credential || !/^Bearer \S+$/.test(credential)) {
    return new Response(null, { status: 400 });
  }
  const chat = request.method === 'POST';
  if (Number(request.headers.get('content-length')) > 1024 * 1024) {
    return new Response(null, { status: 413 });
  }
  const body = chat ? await request.arrayBuffer() : undefined;
  if (body && body.byteLength > 1024 * 1024) return new Response(null, { status: 413 });
  try {
    const response = await fetch(`${upstream}/${chat ? 'chat/completions' : 'models'}`, {
      method: request.method,
      headers: {
        Authorization: credential,
        ...(chat && { 'Content-Type': 'application/json' }),
      },
      body,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]),
    });
    const type = response.headers.get('content-type') ?? '';
    return new Response(response.body, {
      status: response.status,
      headers: {
        'Content-Type': type.startsWith('text/event-stream')
          ? 'text/event-stream'
          : 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch {
    return Response.json({ error: 'Translator unavailable' }, { status: 502 });
  }
}

export const GET = forward;
export const POST = forward;
