const AUTH_ORIGIN = 'https://demo.bbird.live';
const AUTH_PATHS = {
  login: '/auth/login',
  logout: '/auth/logout',
  session: '/auth/session',
};

const AUTH_LABELS = {
  login: 'Login',
  logout: 'Logout',
};

function authUrl(path) {
  return new URL(path, AUTH_ORIGIN).toString();
}

export function getDefaultAuthLabel(type) {
  return AUTH_LABELS[type] || '';
}

/** Whether this page is on the worker's own origin, where the session is its cookie. */
function onAuthOrigin() {
  return window.location.origin === AUTH_ORIGIN;
}

/**
 * Where sign-in or sign-out comes back to. On the auth origin it's a path, as the cookie lives
 * there. Any other site (a clone, aem.page/aem.live, localhost) sends its full page URL, and the
 * worker comes back with the session in the fragment, which scripts.js stores (`demo-session`).
 * @param {string} returnTo path or URL
 * @returns {string}
 */
function toReturnTarget(returnTo) {
  try {
    const target = new URL(returnTo, window.location.href);
    if (target.origin !== window.location.origin && target.origin !== AUTH_ORIGIN) {
      return onAuthOrigin() ? '/' : `${window.location.origin}/`;
    }
    if (onAuthOrigin()) return `${target.pathname}${target.search}${target.hash}`;
    return `${target.origin}${target.pathname}${target.search}`;
  } catch {
    return onAuthOrigin() ? '/' : `${window.location.origin}/`;
  }
}

export function getLoginUrl(returnTo = window.location.href) {
  const target = new URL(AUTH_PATHS.login, AUTH_ORIGIN);
  target.searchParams.set('returnTo', toReturnTarget(returnTo));
  return target.toString();
}

export function getLogoutUrl() {
  const target = new URL(AUTH_PATHS.logout, AUTH_ORIGIN);
  // another site comes back to this page, with an empty session that signs it out here too
  if (!onAuthOrigin()) target.searchParams.set('returnTo', toReturnTarget(window.location.href));
  return target.toString();
}

/**
 * Points authored sign-in/sign-out links (`/auth/login`, `/auth/logout`, relative or on the
 * auth origin) at the auth worker; sign-in comes back to the current page unless the link
 * already names a `returnTo`.
 * @param {Iterable<HTMLAnchorElement>} links
 */
export function decorateAuthLinks(links) {
  [...links].forEach((a) => {
    const url = new URL(a.getAttribute('href'), window.location.href);
    if (url.origin !== window.location.origin && url.origin !== AUTH_ORIGIN) return;
    if (url.pathname === AUTH_PATHS.login) a.href = getLoginUrl(url.searchParams.get('returnTo') || undefined);
    else if (url.pathname === AUTH_PATHS.logout) a.href = getLogoutUrl();
  });
}

/** Shape aligned with `workers/auth` `/auth/session` JSON (anonymous when not logged in). */
const ANONYMOUS_SESSION = {
  authenticated: false,
  name: '',
  email: '',
};


/** The session another site got back from sign-in (see takeSignInHandoff in scripts.js). */
const SESSION_KEY = 'demo-session';

function storedSession() {
  try {
    return localStorage.getItem(SESSION_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * Loads `/auth/session` JSON (anonymous on non-OK or failure). On the auth origin the session is
 * its cookie; any other site sends the session it stored as a bearer token, and forgets it once
 * the worker says it's no longer valid (expired).
 * `redirect: 'manual'` — never follow a redirect to a login page.
 */
let sessionPromise;

export function getSessionState() {
  const token = onAuthOrigin() ? '' : storedSession();
  if (!onAuthOrigin() && !token) {
    return Promise.resolve({ ...ANONYMOUS_SESSION, path: AUTH_PATHS.session });
  }
  sessionPromise ??= fetchSessionState(token);
  return sessionPromise;
}

async function fetchSessionState(token) {
  try {
    const response = await fetch(authUrl(AUTH_PATHS.session), {
      method: 'GET',
      credentials: token ? 'omit' : 'include',
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok) {
      return { ...ANONYMOUS_SESSION, path: AUTH_PATHS.session };
    }
    const session = await response.json();
    if (token && !session.authenticated) {
      try { localStorage.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
    }
    return session;
  } catch {
    return { ...ANONYMOUS_SESSION, path: AUTH_PATHS.session };
  }
}
