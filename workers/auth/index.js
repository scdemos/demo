import {
  createDemoSession,
  DEMO_EMAIL,
  DEMO_SESSION_COOKIE,
  readCookie,
  verifyDemoSession,
} from '../shared/demo-session.js';

const JSON_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
};
const HTML_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};
const DEFAULT_RETURN_PATH = '/auth/session';
const SESSION_MAX_AGE = 3600;
const SAME_ORIGIN_PATH = /^\/(?![/\\])/;
// Sites that sign in here and get the session back: any scdemos site on aem.page/aem.live (the demo,
// its branches and the CloneIt clones) and a local dev server. The session goes to them in the URL
// fragment, which the browser never sends to a server.
const SITE_HOST = /^[a-z0-9-]+--[a-z0-9-]+--scdemos\.aem\.(?:page|live)$/;
const LOCAL_HOSTS = ['localhost', '127.0.0.1'];
const HANDOFF = 'demo-session';
const HANDOFF_PAGE = '/auth-handoff.html';

/** Whether an origin is one of the sites above (not this worker's own origin). */
function isSite(origin) {
  try {
    const { protocol, hostname } = new URL(origin);
    return (protocol === 'https:' && SITE_HOST.test(hostname))
      || (LOCAL_HOSTS.includes(hostname) && ['http:', 'https:'].includes(protocol));
  } catch {
    return false;
  }
}

function getSafeReturnPath(value, requestUrl) {
  if (!value || !SAME_ORIGIN_PATH.test(value)) return DEFAULT_RETURN_PATH;
  try {
    const target = new URL(value, requestUrl.origin);
    if (target.origin !== requestUrl.origin) return DEFAULT_RETURN_PATH;
    const path = `${target.pathname}${target.search}${target.hash}`;
    // Recheck after normalization: "/a/..//evil.example" becomes "//evil.example", which a
    // browser (and new URL(path, origin)) would read as another host.
    return SAME_ORIGIN_PATH.test(path) ? path : DEFAULT_RETURN_PATH;
  } catch {
    return DEFAULT_RETURN_PATH;
  }
}

/**
 * Where to go after signing in or out: a path here (as before), or a page on one of the sites. A site
 * page sent as a full URL (`handoff`) gets the session in the fragment. A site page sent only as a
 * path (an older copy of the site code, found from the Referer) comes back without it, since that
 * code can't use it.
 * @returns {{ target: string, handoff: boolean }} target: a path here, or an absolute URL on a site
 */
function getReturnTarget(value, requestUrl, referer = '') {
  const raw = String(value || '');
  if (/^https?:\/\//i.test(raw)) {
    try {
      const target = new URL(raw);
      if (target.origin === requestUrl.origin) {
        return { target: getSafeReturnPath(`${target.pathname}${target.search}`, requestUrl), handoff: false };
      }
      if (isSite(target.origin)) return { target: `${target.origin}${target.pathname}${target.search}`, handoff: true };
    } catch { /* not a URL */ }
    return { target: DEFAULT_RETURN_PATH, handoff: false };
  }
  const path = getSafeReturnPath(raw, requestUrl);
  let from = '';
  try { from = new URL(referer).origin; } catch { /* no Referer */ }
  if (path !== DEFAULT_RETURN_PATH && from !== requestUrl.origin && isSite(from)) {
    const target = new URL(path, from);
    return { target: `${target.origin}${target.pathname}${target.search}`, handoff: false };
  }
  return { target: path, handoff: false };
}

/**
 * The URL to go to. A hand-off goes to the site's /auth-handoff.html with the session (or an empty
 * one) and the page in the fragment; that page stores it and moves on, so the token never sits in
 * the URL of a page that runs analytics.
 */
function returnUrl({ target, handoff }, requestUrl, token) {
  if (!/^https?:/.test(target)) return new URL(target, requestUrl.origin).toString();
  if (!handoff) return target;
  const { origin, pathname, search } = new URL(target);
  const fragment = new URLSearchParams({ [HANDOFF]: token, to: `${pathname}${search}` });
  return `${origin}${HANDOFF_PAGE}#${fragment}`;
}

/**
 * Headers for the sign-in page. The form may only post here (`form-action 'self'`), and browsers
 * apply that to the redirect after it too, so a page returning to a site also allows that origin.
 */
function htmlHeaders({ target }) {
  let site = '';
  try { site = /^https?:/.test(target) ? ` ${new URL(target).origin}` : ''; } catch { /* path */ }
  return {
    ...HTML_HEADERS,
    'Content-Security-Policy': HTML_HEADERS['Content-Security-Policy'].replace("form-action 'self'", `form-action 'self'${site}`),
  };
}

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return {};
  let allowed = false;
  try {
    allowed = new URL(origin).origin === new URL(request.url).origin || isSite(origin);
  } catch {
    return {};
  }
  return allowed ? {
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
  } : {};
}

function json(request, body, init = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    ...init,
    headers: {
      ...JSON_HEADERS,
      ...getCorsHeaders(request),
      ...(init.headers || {}),
    },
  });
}

function redirect(location, headers = {}) {
  return new Response(null, {
    status: 303,
    headers: { Location: location, ...headers },
  });
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function loginPage({ target, handoff }, error = '') {
  let site = '';
  try { site = /^https?:/.test(target) ? new URL(target).host : ''; } catch { /* path */ }
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Demo sign-in</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { display: grid; min-height: 100vh; margin: 0; place-items: center; background: #f5f5f5; color: #222; }
    main { box-sizing: border-box; width: min(90vw, 28rem); padding: 2rem; border: 1px solid #ddd; border-radius: 1rem; background: white; }
    label, input, button { box-sizing: border-box; display: block; width: 100%; }
    input, button { margin-top: .5rem; padding: .75rem; font: inherit; }
    button { border: 0; border-radius: 999px; background: #1473e6; color: white; cursor: pointer; }
    .notice { padding: .75rem; border-radius: .5rem; background: #fff4ce; }
    .error { color: #b00020; }
    @media (prefers-color-scheme: dark) { body { background: #202020; color: #eee; } main { border-color: #555; background: #292929; } .notice { background: #4a3b00; } }
  </style>
</head>
<body>
  <main>
    <h1>Demo sign-in</h1>
    <p class="notice">This demo does not verify your identity. Use any display name.</p>
    ${site ? `<p>You'll go back to ${escapeHtml(site)}.</p>` : ''}
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
    <form method="post" action="/auth/login">
      <input type="hidden" name="returnTo" value="${escapeHtml(target)}">
      ${handoff ? '<input type="hidden" name="handoff" value="1">' : ''}
      <label>Display name <input name="name" required maxlength="80" autocomplete="nickname"></label>
      <button type="submit">Continue</button>
    </form>
  </main>
</body>
</html>`;
}

function normalizeName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 80);
}

function sessionCookie(token, maxAge = SESSION_MAX_AGE) {
  return `${DEMO_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

async function getSession(request) {
  // a site keeps its session itself and sends it as a bearer token; this origin uses the cookie
  const bearer = (request.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1];
  const token = bearer || readCookie(request, DEMO_SESSION_COOKIE);
  return verifyDemoSession(token);
}

async function submitLogin(request, url) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) {
    return json(request, { error: 'Forbidden' }, { status: 403 });
  }

  let data;
  try {
    data = await request.formData();
  } catch {
    return json(request, { error: 'Invalid form data' }, { status: 400 });
  }
  const name = normalizeName(data.get('name'));
  const back = getReturnTarget(data.get('returnTo'), url);
  // a site page sent as a path (older site code) came back here as a full URL without the handoff flag
  back.handoff = back.handoff && data.get('handoff') === '1';
  if (!name) {
    return new Response(loginPage(back, 'Enter a display name.'), {
      status: 400,
      headers: htmlHeaders(back),
    });
  }

  const token = await createDemoSession({ name, email: DEMO_EMAIL }, {
    ttlSeconds: SESSION_MAX_AGE,
  });
  // a site gets the session in the fragment; this origin (demo.bbird.live) keeps it in the cookie
  if (/^https?:/.test(back.target)) return redirect(returnUrl(back, url, token));
  return redirect(returnUrl(back, url), {
    'Set-Cookie': sessionCookie(token),
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    if (pathname === '/auth/login') {
      if (request.method === 'GET') {
        const back = getReturnTarget(url.searchParams.get('returnTo'), url, request.headers.get('Referer'));
        return new Response(loginPage(back), { headers: htmlHeaders(back) });
      }
      if (request.method === 'POST') return submitLogin(request, url);
      return json(request, { error: 'Method not allowed' }, {
        status: 405,
        headers: { Allow: 'GET, POST' },
      });
    }

    if (request.method !== 'GET') {
      return json(request, { error: 'Method not allowed' }, {
        status: 405,
        headers: { Allow: 'GET' },
      });
    }

    if (pathname === '/auth/logout') {
      // a site page sent as a full URL gets an empty session in the fragment, which signs it out there
      const back = getReturnTarget(url.searchParams.get('returnTo'), url, request.headers.get('Referer'));
      const to = back.target === DEFAULT_RETURN_PATH ? { target: '/', handoff: false } : back;
      return redirect(returnUrl(to, url, ''), {
        'Set-Cookie': sessionCookie('', 0),
      });
    }

    if (pathname === '/auth/session') {
      const identity = await getSession(request);
      return json(request, {
        authenticated: Boolean(identity),
        name: identity?.name || '',
        email: identity?.email || '',
        path: pathname,
      });
    }

    return json(request, {
      error: 'Not found',
      availablePaths: ['/auth/login', '/auth/logout', '/auth/session'],
    }, { status: 404 });
  },
};
