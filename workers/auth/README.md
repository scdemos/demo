# Demo Login Worker

Public demo login for the scdemos/demo site (ported from [aem-sandbox/examples](https://github.com/aem-sandbox/examples/tree/main/workers/auth)).

This worker intentionally **does not verify identity**. It asks for a display name, assigns the
reserved fake address `visitor@example.invalid`, and stores that demo identity in a signed,
short-lived cookie. It demonstrates the browser-to-worker session contract without collecting real
email addresses or requiring an account with an external identity provider.

Do not use this worker to authorize access to private content. A production implementation replaces
the demo login handler with OAuth or OpenID Connect while keeping the same site-facing routes.

## Route contract

| Route | Purpose |
| --- | --- |
| `GET /auth/login?returnTo=<path or URL>` | Shows the demo sign-in form. |
| `POST /auth/login` | Creates the signed demo session and returns to `returnTo`. |
| `GET /auth/session` | Returns the session as JSON, from the cookie or an `Authorization: Bearer <token>` header. |
| `GET /auth/logout?returnTo=<URL>` | Clears the demo session and returns to the home page, or to `returnTo`. |

`returnTo` is a path on this site, or a full URL on one of the sites that sign in here: any
`*--*--scdemos.aem.page` / `.aem.live` site (the demo, its branches and its CloneIt clones) and a local
dev server (`localhost`, `127.0.0.1`). Anything else (another host, protocol-relative, malformed or
non-HTTP targets) falls back to `/auth/session`, so the worker can't be used as an open redirect.

### Sites other than this one

The session cookie belongs to this host, so another site can't use it. A site sends its page as a
full URL; after sign-in the worker returns to it with the session in the fragment
(`#demo-session=<token>`), which the browser never sends to a server. The site's `scripts.js` stores
it and takes it off the URL, then checks it with `GET /auth/session` and an `Authorization: Bearer`
header (CORS allows those sites). Signing out with `returnTo` comes back with an empty
`#demo-session=`, which clears it there.

The token can show up in the first RUM beacon of a sampled visit, as `aem.js` reports the page URL
before `scripts.js` runs. That's acceptable only because this is demo sign-in with a public key:
anyone can create a token anyway. A real sign-in should hand off through a page that loads no
telemetry, or exchange a one-time code instead.

An older copy of the site code sends only a path. The worker then returns to that site (found from
the `Referer`) without the token, since that code can't use it.

## Session

The worker stores this payload in an HMAC-SHA256-signed cookie:

```json
{
  "v": 1,
  "name": "Ada Lovelace",
  "email": "visitor@example.invalid",
  "exp": 1788796800
}
```

The cookie is host-only, `HttpOnly`, `Secure`, `SameSite=Lax`, available on `/`, and expires after
one hour. The signing key is intentionally a public constant in this example. It demonstrates the
mechanics of a signed session, but anyone can forge a cookie because the key is public.

The fixed `.invalid` email makes the response shape realistic without collecting or inventing a
real address. The chosen display name is held only in the visitor's cookie; the worker has no user
database.

There is no session-secret configuration step for this public demo. A real implementation must
store its signing key in a Worker environment secret and must not share it with browsers or source
control. This demo remains separate from origin protection and does not make content private.

## Site integration

- `scripts/shared/auth-api.js` calls the four `/auth/*` routes.
- `blocks/header/header.js` changes **Login** to **Logout** when `/auth/session` is authenticated.
- The existing info marker exposes the chosen name and fake email in its tooltip.
- Login and Logout remain available in the mobile header.

Example authenticated session response:

```json
{
  "authenticated": true,
  "name": "Ada Lovelace",
  "email": "visitor@example.invalid",
  "path": "/auth/session"
}
```

## Cloudflare routing

`wrangler.toml` routes `demo.bbird.live/auth/*` to this worker. Remove the existing Cloudflare
Access application from that route before testing the public demo; otherwise Access intercepts the
request before this worker can show its form.

## Production adaptation

Keep the route contract, but replace the demo implementation:

1. `/auth/login` redirects to the chosen identity provider.
2. `/auth/callback` validates state and PKCE, exchanges the authorization code, and creates the
   application session.
3. `/auth/session` verifies that session and returns the minimum identity the site needs.
4. `/auth/logout` clears the application session and, when appropriate, signs out at the provider.

If login controls access to content rather than only personalizing public pages, protect every
alternate origin and representation as a separate authorization concern.

## Tests

```bash
npm install --prefix ./workers/auth
npm test --prefix ./workers/auth
```
