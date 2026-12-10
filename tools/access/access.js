// Demo access app (opened from da.live), the first step for everyone. It asks the CloneIt worker who the
// signed-in person is (whoami: audience):
//   Adobe people enter their GitHub username; the access worker adds them to the scdemos GitHub team and the
//   CAS Hub group da-demosite-authors (write on the demo site).
//   Partners (people outside Adobe that CloneIt lets in, see workers/API.md) get read on the public templates
//   (CloneIt's /browse) and go on to CloneIt; the access worker stays Adobe-only.
//   Anyone else is told how to get invited.
const DA_SDK_URL = 'https://da.live/nx/utils/sdk.js';
const params = new URLSearchParams(window.location.search);
// ?worker= is only honored for local testing
const WORKER = params.get('worker')?.startsWith('http://localhost') ? params.get('worker') : 'https://demo.bbird.live/access';
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
// ?cloneit=<branch> uses that branch's Preview of the CloneIt worker (and passes it on to CloneIt)
const PREVIEW_RE = /^[a-z][a-z0-9-]{0,43}$/;
const CLONEIT_BRANCH = PREVIEW_RE.test(params.get('cloneit') || '') ? params.get('cloneit') : '';
const CLONEIT = CLONEIT_BRANCH ? `https://${CLONEIT_BRANCH}-demo-cloneit-token.aem-poc-lab.workers.dev/cloneit` : 'https://demo.bbird.live/cloneit';
const CLONEIT_APP = `https://da.live/app/scdemos/demo/tools/cloneit/cloneit${CLONEIT_BRANCH ? `?worker=${CLONEIT_BRANCH}` : ''}`;

// where to ask for help, shown with every message that needs a person
const ADOBE_HELP = 'ask in #aem-da-scdemos on Slack.';
const PARTNER_HELP = 'reach out in your partner channel on Slack or Teams.';
const HELP = `Adobe employees: ${ADOBE_HELP} Partners: ${PARTNER_HELP}`;

const MESSAGES = {
  sign_in_required: 'Open this page from da.live while signed in with your Adobe account.',
  token_not_accepted: 'Open this page from da.live while signed in with your Adobe account.',
  token_invalid: 'Your Adobe sign-in expired. Reload the page.',
  no_email_on_account: 'Your Adobe account has no email address.',
  user_not_allowed: `The demo is open to Adobe employees and invited partners. Adobe employees: sign in to da.live with your @adobe.com account. Partners: ${PARTNER_HELP}`,
  email_not_verified: 'Verify the email address of your Adobe account (account.adobe.com), then reload this page.',
  ims_profile_failed: 'Adobe sign-in didn\'t answer. Reload the page.',
  invalid_github_user: 'That isn\'t a valid GitHub username.',
  github_user_not_found: 'GitHub has no user with that name. Check the spelling.',
  not_configured: `Access requests aren't set up yet. ${HELP}`,
  partners_read_failed: 'The partner list can\'t be read right now. Reload this page in a minute.',
};
const say = (code) => MESSAGES[code] || MESSAGES[String(code).replace(/_(\d+|network)$/, '')] || code;

const $ = (id) => document.getElementById(id);

let imsToken = '';

function setStatus(text, error = false) {
  const el = $('status');
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('error', error);
}

async function post(path, body = {}, base = WORKER) {
  const res = await fetch(`${base}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${imsToken}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function li(text, ok = true) {
  const el = document.createElement('li');
  el.textContent = `${ok ? '✓' : '✕'} ${text}`;
  if (!ok) el.className = 'fail';
  return el;
}

function link(href, text, newTab = false) {
  const a = document.createElement('a');
  a.href = href;
  a.target = newTab ? '_blank' : '_top';
  if (newTab) a.rel = 'noopener';
  a.textContent = text;
  return a;
}

// first stop for everyone: the demo site and its demo area, to get comfortable with them
const SITE = 'https://demo.bbird.live/en/';
const DEMO_AREA = 'https://demo.bbird.live/demo-docs/';
function exploreItem() {
  const item = li('Explore ');
  item.append(link(SITE, 'demo.bbird.live', true), ' and ', link(DEMO_AREA, 'the demo area', true), ' to get comfortable with the site: use cases, guides and how-tos.');
  return item;
}

function showResult(r) {
  const steps = $('result-steps');
  const next = $('result-next');
  steps.replaceChildren();
  next.replaceChildren();
  const failed = r.steps.filter((s) => !s.ok);
  $('result-title').textContent = failed.length ? 'Almost there' : 'You have access';
  r.steps.forEach((s) => {
    if (s.step === 'github') {
      steps.append(s.ok
        ? li(s.state === 'pending'
          ? `GitHub: invitation to scdemos sent to ${s.login}. Accept it in the email or at github.com/scdemos.`
          : `GitHub: ${s.login} added to the demo's GitHub group.`)
        : li(`GitHub: not added (${say(s.error)})`, false));
    }
    if (s.step === 'adminConsole') {
      steps.append(s.ok
        ? li(`Experience Workspace: ${r.email} added to the demo authors in the CAS Hub org.`)
        : li(`Experience Workspace: not added (${say(s.error)})`, false));
    }
  });
  const p = document.createElement('p');
  p.append(
    'Next: sign out of da.live and back in, choose the CAS Hub organization, then open ',
    link('https://da.live/#/scdemos/demo', 'the demo site'),
    ' or ',
    link('https://da.live/app/scdemos/demo/tools/cloneit/cloneit', 'CloneIt'),
    '.',
  );
  next.append(p);
  if (failed.length) {
    const f = document.createElement('p');
    f.textContent = `Fix what failed and submit again. ${HELP}`;
    next.append(f);
  }
  $('result').hidden = false;
}

/** Partners: read on the public templates, then on to CloneIt. */
async function showPartner(email) {
  $('adobe-intro').hidden = true;
  $('partner-who').textContent = email;
  const gets = $('partner-gets');
  const next = $('partner-next');
  gets.append(exploreItem());
  try {
    const { templates } = await post('browse', {}, CLONEIT);
    templates.forEach((t) => {
      const item = li('Read ');
      item.append(link(`https://da.live/#/scdemos/${t}`, `the ${t} site`), ' in Experience Workspace: every page, sheet and its config, to see how it\'s built.');
      gets.append(item);
    });
    if (!templates.length) gets.append(li(`No demo site is open to partners yet: ${PARTNER_HELP}`, false));
  } catch (e) {
    gets.append(li(`Reading the demo site: not set up (${say(e.message)})`, false));
  }
  const clone = li('Make your own demo: ');
  clone.append(link(CLONEIT_APP, 'open CloneIt'), '. A GitHub account is optional; add one there to work on the code too.');
  gets.append(clone);
  const p = document.createElement('p');
  p.textContent = 'Experience Workspace may ask which account to use: pick the one you signed in with here.';
  next.replaceChildren(p);
  setStatus('');
  $('partner').hidden = false;
}

async function init() {
  try {
    const { default: DA_SDK } = await import(DA_SDK_URL);
    const sdk = await Promise.race([DA_SDK, new Promise((_, no) => { setTimeout(() => no(new Error('sign_in_required')), 8000); })]);
    imsToken = sdk.token || '';
    if (!imsToken) throw new Error('sign_in_required');
    // who is this? CloneIt knows Adobe people and the partners it lets in
    let me = null;
    let cloneitError = null;
    try {
      me = await post('whoami', {}, CLONEIT);
    } catch (e) {
      // not let in: say why. CloneIt unreachable: Adobe people can still sign up below
      if (['user_not_allowed', 'email_not_verified'].includes(e.message)) throw e;
      cloneitError = e;
    }
    if (me?.audience === 'external') {
      await showPartner(me.email);
      return;
    }
    try {
      me = await post('whoami');
    } catch (e) {
      // not an Adobe account, and CloneIt couldn't say whether they're a partner: show why it couldn't
      if (e.message === 'user_not_allowed' && cloneitError) throw cloneitError;
      throw e;
    }
    $('who').textContent = me.name ? `${me.name} (${me.email})` : me.email;
    setStatus('');
    $('form').hidden = false;
  } catch (e) {
    setStatus(say(e.message), true);
  }
}

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const githubUser = $('github-user').value.trim();
  if (!GH_USER_RE.test(githubUser)) { setStatus(say('invalid_github_user'), true); return; }
  $('submit').disabled = true;
  setStatus('Setting up your access…');
  try {
    showResult(await post('request', { githubUser }));
    setStatus('');
  } catch (err) {
    setStatus(say(err.message), true);
  } finally {
    $('submit').disabled = false;
  }
});

init();
