import { describe, it, expect } from 'vitest';
import worker from '../index.js';

const ORIGIN = 'https://demo.bbird.live';

function request(path, init = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init));
}

function login(name = 'Ada Lovelace', returnTo = '/learn/free/article-1') {
  return request('/auth/login', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      Origin: ORIGIN,
    },
    body: new URLSearchParams({ name, returnTo }),
  });
}

function cookieFrom(response) {
  return response.headers.get('set-cookie')?.split(';')[0] || '';
}

describe('demo login flow', () => {
  it('serves a name form and preserves a safe return path', async () => {
    const response = await request('/auth/login?returnTo=%2Flearn%2Ffree%2Farticle-1');
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('name="name"');
    expect(html).toContain('value="/learn/free/article-1"');
  });

  it('does not put an external return target in the form', async () => {
    const response = await request('/auth/login?returnTo=https%3A%2F%2Fevil.example%2Fsteal');
    expect(await response.text()).toContain('value="/auth/session"');
  });

  it('does not redirect off-site when a return path normalizes to a protocol-relative URL', async () => {
    const response = await login('Demo', '/a/..//evil.example/landing');
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get('Location')).origin).toBe(ORIGIN);
  });

  it('creates a signed, short-lived, secure session and returns to the requested path', async () => {
    const response = await login();
    const cookie = response.headers.get('set-cookie');

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${ORIGIN}/learn/free/article-1`);
    expect(cookie).toContain('bbird_demo_session=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=3600');
  });

  it('returns the chosen name and a fixed fake email for a valid session', async () => {
    const loginResponse = await login('Ada Lovelace');
    const response = await request('/auth/session', {
      headers: { Cookie: cookieFrom(loginResponse) },
    });

    expect(await response.json()).toMatchObject({
      authenticated: true,
      name: 'Ada Lovelace',
      email: 'visitor@example.invalid',
    });
  });

  it('treats a tampered session as anonymous', async () => {
    const loginResponse = await login();
    const cookie = `${cookieFrom(loginResponse)}tampered`;
    const response = await request('/auth/session', { headers: { Cookie: cookie } });

    expect(await response.json()).toMatchObject({
      authenticated: false,
      name: '',
      email: '',
    });
  });

  it('rejects a cross-origin login submission', async () => {
    const response = await request('/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Origin: 'https://evil.example',
      },
      body: new URLSearchParams({ name: 'Ada' }),
    });

    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('does not grant credentialed CORS access to an unknown origin', async () => {
    const response = await request('/auth/session', {
      headers: { Origin: 'https://evil.example' },
    });

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('allows the site feature preview to read session state', async () => {
    const preview = 'https://authflow--demo--scdemos.aem.page';
    const response = await request('/auth/session', {
      headers: { Origin: preview },
    });

    expect(response.headers.get('access-control-allow-origin')).toBe(preview);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('requires a non-empty display name', async () => {
    const response = await login('   ');
    expect(response.status).toBe(400);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('clears the demo session on logout', async () => {
    const response = await request('/auth/logout');
    const cookie = response.headers.get('set-cookie');

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
    expect(cookie).toContain('bbird_demo_session=');
    expect(cookie).toContain('Max-Age=0');
  });
});

describe('sign-in for other sites (hand-off)', () => {
  const CLONE = 'https://main--acme--scdemos.aem.live';
  const page = `${CLONE}/en/offers?x=1`;

  function handoffOf(location) {
    const url = new URL(location);
    return { page: `${url.origin}${url.pathname}`, params: new URLSearchParams(url.hash.slice(1)) };
  }

  function loginFor(returnTo, extra = {}) {
    return request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: ORIGIN },
      body: new URLSearchParams({ name: 'Ada', returnTo, ...extra }),
    });
  }

  it('keeps a site page sent as a full URL in the form, marks it for hand-off and names the site', async () => {
    const html = await (await request(`/auth/login?returnTo=${encodeURIComponent(`${page}#top`)}`)).text();
    expect(html).toContain(`value="${CLONE}/en/offers?x=1"`);
    expect(html).toContain('name="handoff" value="1"');
    expect(html).toContain('main--acme--scdemos.aem.live');
  });

  it('lets the form return to that site, and only that site (CSP form-action)', async () => {
    const site = await request(`/auth/login?returnTo=${encodeURIComponent(page)}`);
    expect(site.headers.get('content-security-policy')).toContain(`form-action 'self' ${CLONE};`);
    const here = await request('/auth/login?returnTo=%2Fen%2F');
    expect(here.headers.get('content-security-policy')).toContain("form-action 'self';");
    const evil = await request('/auth/login?returnTo=https%3A%2F%2Fevil.example%2F');
    expect(evil.headers.get('content-security-policy')).toContain("form-action 'self';");
  });

  it('hands the session to the site in the fragment, without a cookie', async () => {
    const response = await loginFor(page, { handoff: '1' });
    const { page: landing, params } = handoffOf(response.headers.get('location'));
    expect(response.status).toBe(303);
    expect(landing).toBe(`${CLONE}/auth-handoff.html`);
    expect(params.get('to')).toBe('/en/offers?x=1');
    expect(response.headers.get('set-cookie')).toBeNull();
    const token = params.get('demo-session');
    const session = await request('/auth/session', { headers: { Authorization: `Bearer ${token}`, Origin: CLONE } });
    expect(await session.json()).toMatchObject({ authenticated: true, name: 'Ada' });
    expect(session.headers.get('access-control-allow-origin')).toBe(CLONE);
  });

  it('returns an older site (path + Referer) to its own page without the session', async () => {
    const html = await (await request('/auth/login?returnTo=%2Fen%2Foffers', { headers: { Referer: `${CLONE}/en/offers` } })).text();
    expect(html).toContain(`value="${CLONE}/en/offers"`);
    expect(html).not.toContain('name="handoff"');
    const response = await loginFor(`${CLONE}/en/offers`);
    expect(response.headers.get('location')).toBe(`${CLONE}/en/offers`);
  });

  it('ignores a Referer from a site that is not allowed', async () => {
    const html = await (await request('/auth/login?returnTo=%2Fen%2F', { headers: { Referer: 'https://evil.example/en/' } })).text();
    expect(html).toContain('value="/en/"');
  });

  it.each([
    'https://evil.example/x',
    'https://main--acme--scdemos.aem.live.evil.example/x',
    'https://evil.example/main--acme--scdemos.aem.live/x',
    'http://main--acme--scdemos.aem.live/x',
    'https://main--acme--scdemosx.aem.live/x',
    'https://acme--scdemos.aem.live/x',
    'javascript:alert(1)',
    '//main--acme--scdemos.aem.live/x',
  ])('does not hand a session to %s', async (target) => {
    const response = await loginFor(target, { handoff: '1' });
    expect(new URL(response.headers.get('location')).origin).toBe(ORIGIN);
  });

  it('allows a local dev server', async () => {
    const response = await loginFor('http://localhost:3000/en/', { handoff: '1' });
    const { page: landing, params } = handoffOf(response.headers.get('location'));
    expect(landing).toBe('http://localhost:3000/auth-handoff.html');
    expect(params.get('to')).toBe('/en/');
    expect(params.get('demo-session')).toBeTruthy();
  });

  it('lets a site check its session across origins with the Authorization header', async () => {
    const response = await request('/auth/session', { method: 'OPTIONS', headers: { Origin: CLONE } });
    expect(response.headers.get('access-control-allow-origin')).toBe(CLONE);
    expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
  });

  it('treats a tampered bearer token as anonymous', async () => {
    const { params } = handoffOf((await loginFor(page, { handoff: '1' })).headers.get('location'));
    const token = `${params.get('demo-session')}x`;
    const session = await request('/auth/session', { headers: { Authorization: `Bearer ${token}` } });
    expect(await session.json()).toMatchObject({ authenticated: false });
  });

  it('signs a site out by returning to it with an empty session', async () => {
    const response = await request(`/auth/logout?returnTo=${encodeURIComponent(page)}`);
    const { page: landing, params } = handoffOf(response.headers.get('location'));
    expect(landing).toBe(`${CLONE}/auth-handoff.html`);
    expect(params.get('demo-session')).toBe('');
    expect(params.get('to')).toBe('/en/offers?x=1');
  });

  it('still signs out here to the home page without a site', async () => {
    const response = await request('/auth/logout?returnTo=https%3A%2F%2Fevil.example%2F');
    expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
  });
});
