// Who may use CloneIt. Adobe people (ALLOWED_EMAIL_DOMAINS, adobe.com) always may. PUBLIC_ACCESS opens it to
// others, people with any Adobe account (an Adobe ID, or another company's Enterprise or Federated ID):
//   off      → Adobe people only (the default, and what any other value means)
//   partners → also the emails and domains in the partners sheet (partners.js: demo-registry/partners, a row
//              per jane@gmail.com or @partnerco.com; demo admins edit it, no deploy needed)
//   on       → anyone with an Adobe account
// Others ("external") must have a verified email on their Adobe account (anyone can make an Adobe ID with an
// address that isn't theirs). They clone the live templates, get read (never write) on the template they clone,
// and need no GitHub account; Access (sc-team, Admin Console) stays Adobe-only.

const MODES = ['off', 'partners', 'on'];

const list = (v) => String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

/** PUBLIC_ACCESS, or 'off' when it's unset or anything else. */
export const publicMode = (env) => (MODES.includes(String(env.PUBLIC_ACCESS || '').trim().toLowerCase())
  ? String(env.PUBLIC_ACCESS).trim().toLowerCase() : 'off');

const domainOf = (email) => email.slice(email.lastIndexOf('@') + 1);

/** Whether the email is on ALLOWED_EMAIL_DOMAINS (adobe.com): Adobe people. */
export const isInternal = (email, env) => list(env.ALLOWED_EMAIL_DOMAINS || 'adobe.com').includes(domainOf(email));

/** Whether the partners (the sheet's entries, partners.js) list the email, or its domain ("@partnerco.com"). */
export function isPartner(email, partners = []) {
  return partners.some((p) => (p.startsWith('@') ? domainOf(email) === p.slice(1) : p === email));
}

/** Whether the email may use CloneIt as someone other than an Adobe person, under PUBLIC_ACCESS. */
const externalAllowed = (email, env, partners) => {
  const mode = publicMode(env);
  return mode === 'on' || (mode === 'partners' && isPartner(email, partners));
};

/** Whether deciding about this email needs the partners sheet: someone outside Adobe, with PUBLIC_ACCESS partners. */
export const needsPartners = (email, env) => !isInternal(email, env) && publicMode(env) === 'partners';

/** IMS profiles say it as true or "true". */
const verified = (profile) => profile?.emailVerified === true || String(profile?.emailVerified) === 'true';

/**
 * The caller's audience from their verified IMS profile: 'internal', 'external', or throws 403
 * (user_not_allowed; email_not_verified for an external caller whose Adobe account hasn't verified its email).
 */
export function audienceOf(email, profile, env, partners = []) {
  const fail = (msg) => Object.assign(new Error(msg), { status: 403 });
  if (isInternal(email, env)) return 'internal';
  if (!externalAllowed(email, env, partners)) throw fail('user_not_allowed');
  if (!verified(profile)) throw fail('email_not_verified');
  return 'external';
}

/** Whether a demo may be shared with this email: someone who could sign in and use it under PUBLIC_ACCESS. */
export const mayShareWith = (email, env, partners = []) => isInternal(email, env) || externalAllowed(email, env, partners);
