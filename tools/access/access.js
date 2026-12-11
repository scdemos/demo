// Demo access app (opened from da.live), the first step for everyone. It asks the CloneIt worker who the
// signed-in person is (whoami: audience):
//   Adobe people enter their GitHub username; the access worker adds them to the scdemos GitHub team and the
//   CAS Hub group da-demosite-authors (write on the demo site).
//   Partners (people outside Adobe that CloneIt lets in, see workers/API.md) get read on the live templates
//   (CloneIt's /browse) and go on to CloneIt; the access worker stays Adobe-only.
//   Both end on the same three buttons: Explore Demo, Demo Hub, Clone It. Anyone else is told how to get invited.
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

function link(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_top';
  a.textContent = text;
  return a;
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
  if (!failed.length) {
    const row = document.createElement('div');
    row.className = 'access-actions';
    row.append(...actions());
    next.append(row);
  }
  if (failed.length) {
    const f = document.createElement('p');
    f.textContent = `Fix what failed and submit again. ${HELP}`;
    next.append(f);
  }
  $('result').hidden = false;
}

// where everyone goes next, Adobe or partner: the site, the demo hub, and CloneIt
const DEMO_SITE = 'https://demo.bbird.live';
const DEMO_HUB = 'https://demo.bbird.live/demo';

function button(href, text, primary = false) {
  const a = link(href, text);
  a.className = `access-button${primary ? ' primary' : ''}`;
  if (!primary) {
    a.target = '_blank';
    a.rel = 'noopener';
  }
  return a;
}

const actions = () => [button(DEMO_SITE, 'Explore Demo'), button(DEMO_HUB, 'Demo Hub'), button(CLONEIT_APP, 'Clone It', true)];

/** Partners: read on the live templates (in the background), then three places to go. */
async function showPartner(email) {
  $('adobe-intro').hidden = true;
  $('start').hidden = true;
  $('partner-who').textContent = email;
  $('partner-actions').replaceChildren(...actions());
  const next = $('partner-next');
  const note = document.createElement('p');
  try {
    const { templates } = await post('browse', {}, CLONEIT);
    if (templates.length) {
      note.append('Curious how it\'s built? You can read ');
      templates.forEach((t, i) => {
        if (i) note.append(i === templates.length - 1 ? ' and ' : ', ');
        note.append(link(`https://da.live/#/scdemos/${t}`, `the ${t} site`));
      });
      note.append(' in Experience Workspace. If it asks which account to use, pick the one you signed in with here.');
    } else {
      note.textContent = `No demo site is open to partners yet: ${PARTNER_HELP}`;
    }
  } catch (e) {
    note.textContent = `Reading the demo site isn't set up yet (${say(e.message)}).`;
  }
  next.replaceChildren(note);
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
    // not let in (or can't be told yet): what signing up gives doesn't apply to them
    if (['user_not_allowed', 'email_not_verified'].includes(e.message)) $('adobe-intro').hidden = true;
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
