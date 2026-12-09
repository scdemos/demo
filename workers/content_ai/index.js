const RUNTIME_BASE_URL = 'https://316182-824erinmonkey.adobeioruntime.net/api/v1/web/content-ai';
const MAX_BODY_BYTES = 16384;
const MAX_RESPONSE_BYTES = 700000;
const SOURCE = { name: 'demo-bird', type: 'ACQUISITION' };

function reply(status, body, origin, extra = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      ...extra,
    },
  });
}

async function readBody(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return new TextDecoder().decode(bytes);
}

export async function handleRequest(request, env, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const url = new URL(request.url);
  const kind = url.pathname.slice(1);
  if (!['search', 'gensearch'].includes(kind) || url.search) {
    return reply(404, { error: 'Route not found.' });
  }
  const origin = request.headers.get('Origin');
  const allowedOrigins = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
  if (!origin || !allowedOrigins.includes(origin)) {
    return reply(403, { error: 'Origin is not allowed.' });
  }
  if (request.method === 'OPTIONS') {
    const method = request.headers.get('Access-Control-Request-Method');
    const headers = request.headers.get('Access-Control-Request-Headers') || '';
    if (method !== 'POST' || headers.split(',').some((h) => (
      h.trim() && h.trim().toLowerCase() !== 'content-type'
    ))) {
      return reply(403, { error: 'Preflight is not allowed.' }, origin);
    }
    return reply(204, null, origin, {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    });
  }
  if (request.method !== 'POST') {
    return reply(405, { error: 'Use POST.' }, origin, { Allow: 'POST, OPTIONS' });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return reply(415, { error: 'Use application/json.' }, origin);
  }
  // Cloudflare supplies this at ingress; client-controlled forwarded headers are never used.
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !env.RUNTIME_AUTH || !env.CLIENT_LIMITER || !env.TOTAL_LIMITER) {
    return reply(503, { error: 'Search is not configured.' }, origin);
  }
  try {
    const client = await env.CLIENT_LIMITER.limit({ key: `cas-hub-content-ai:${ip}` });
    const total = client.success
      && await env.TOTAL_LIMITER.limit({ key: 'cas-hub-content-ai:all' });
    if (!client.success || !total.success) {
      return reply(429, { error: 'Search is busy. Please try again shortly.' }, origin, {
        'Retry-After': '60',
      });
    }
    const raw = await readBody(request);
    if (raw === null) return reply(413, { error: 'Request body is too large.' }, origin);
    let body;
    try {
      body = JSON.parse(raw);
    } catch (error) {
      return reply(400, { error: 'Invalid JSON.' }, origin);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || (body.contentSource !== undefined && (!body.contentSource
        || body.contentSource.name !== SOURCE.name || body.contentSource.type !== SOURCE.type))) {
      return reply(400, { error: 'Content source is not allowed.' }, origin);
    }
    const upstream = await fetchImpl(`${RUNTIME_BASE_URL}/${kind}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        'X-Require-Whisk-Auth': env.RUNTIME_AUTH,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(58000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      const status = [400, 413, 415, 429, 504].includes(upstream.status) ? upstream.status : 502;
      return reply(status, { error: 'Search is temporarily unavailable.' }, origin,
        status === 429 ? { 'Retry-After': '60' } : {});
    }
    if (!upstream.headers.get('Content-Type')?.includes('application/json')) {
      await upstream.body?.cancel();
      return reply(502, { error: 'Invalid search response.' }, origin);
    }
    const rawResponse = await upstream.arrayBuffer();
    if (rawResponse.byteLength > MAX_RESPONSE_BYTES) {
      return reply(502, { error: 'Invalid search response.' }, origin);
    }
    const data = JSON.parse(new TextDecoder().decode(rawResponse));
    if ((kind === 'search' && !Array.isArray(data?.results))
      || (kind === 'gensearch' && (typeof data?.result !== 'string' || !Array.isArray(data.hits)))) {
      return reply(502, { error: 'Invalid search response.' }, origin);
    }
    return reply(200, data, origin);
  } catch (error) {
    const status = ['TimeoutError', 'AbortError'].includes(error.name) ? 504 : 502;
    return reply(status, { error: 'Search is temporarily unavailable.' }, origin);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
