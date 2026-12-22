/* eslint-disable no-console */
import myDemos from './my-demos.js';

// CloneIt: create a demo. The worker does the whole clone (POST /clones, see workers/cloneit_token/clone.js):
// its own repo scdemos/<site> (created from the template's repo, e.g. scdemos/demo, and added to AEM Code Sync) and its own DA folder
// with the demo content, config and index, previewed and published. This page starts it and shows its
// progress (GET /clones/<site>). Customizing it with the customer-demo AI skill is an optional next step.

const ORG = 'scdemos';
const CODE_OWNER = 'scdemos';
const CODE_REPO = 'demo';
const DEFAULT_WORKER_URL = 'https://demo.bbird.live/cloneit/';
// ?worker=<branch> points the app at that branch's Preview of the worker (see README, "Branch Previews"),
// ?worker=http://localhost:8787 at a local `wrangler dev` worker (localhost only)
const PREVIEW_RE = /^[a-z][a-z0-9-]{0,43}$/;
function resolveWorkerUrl() {
  const override = new URLSearchParams(window.location.search).get('worker');
  if (override && PREVIEW_RE.test(override)) return `https://${override}-demo-cloneit-token.aem-poc-lab.workers.dev/cloneit/`;
  if (override && /^http:\/\/localhost:\d+\/?$/.test(override)) return override.endsWith('/') ? override : `${override}/`;
  return DEFAULT_WORKER_URL;
}
const CLONEIT_WORKER_URL = resolveWorkerUrl();
const GH_USER_KEY = 'cloneit.githubUser';
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

const DA_SDK_URL = 'https://da.live/nx/utils/sdk.js';

/** User-facing messages (avoid scattering literals). */
const HELP = 'Adobe employees: ask in #aem-da-scdemos on Slack. Partners: reach out in your partner channel on Slack or Teams.';
const UI = {
  toastSdkFailed:
    'Sign in to Document Authoring and open CloneIt from DA, then refresh.',
  toastReady: 'CloneIt is ready. Enter a site name and your GitHub username to start.',
  toastReadyPartner: 'CloneIt is ready. Enter a site name to start. A GitHub username is optional: add one to work on the code too.',
  toastNotAllowed: `CloneIt is open to Adobe employees and invited partners. ${HELP}`,
  toastPartnersDown: 'The partner list can\'t be read right now. Reload CloneIt in a minute.',
  toastNotVerified: 'Verify the email address of your Adobe account (account.adobe.com), then reload CloneIt.',
  toastSignIn: 'Sign in to da.live with your Adobe account and open CloneIt from DA.',
  ghPlaceholderPartner: 'optional: added as maintainer',
  toastNoTemplates: `No template sites are set up for CloneIt yet. ${HELP}`,
};

/** The worker requires the caller's own IMS token (from the DA SDK) on every request. */
function authHeaders(extra = {}) {
  return app.imsToken ? { ...extra, Authorization: `Bearer ${app.imsToken}` } : extra;
}

/** The sites demos can be made from (GET /templates); the first is the default. One: nothing to choose. */
async function loadTemplates() {
  // ?templates=test also lists the templates still in test (the worker shows them to demo admins only)
  const withTest = new URLSearchParams(window.location.search).get('templates') === 'test';
  const response = await fetch(`${CLONEIT_WORKER_URL}templates${withTest ? '?include=test' : ''}`, { headers: authHeaders() });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `templates: ${response.status}`);
  app.templates = data.templates;
  const select = document.getElementById('template-select');
  // templates in test are listed only for demo admins, so they can try them before everyone gets them
  select.replaceChildren(...app.templates.map((t) => Object.assign(new Option(t.status === 'test' ? `${t.title} (test)` : t.title, t.site), { title: t.description })));
  // the default is the first live template, as in the worker (a test one may come first for demo admins)
  select.value = (app.templates.find((t) => t.status !== 'test') || app.templates[0]).site;
  showTemplateDescription();
  document.getElementById('template-field').hidden = app.templates.length < 2;
}

const selectedTemplate = () => document.getElementById('template-select')?.value || '';
const templateNames = () => app.templates.map((t) => t.site);

/** The picked template's description goes under the picker, e.g. what doesn't work on a Helix 6 demo yet. */
function showTemplateDescription() {
  const desc = document.getElementById('template-desc');
  if (!desc) return;
  const site = selectedTemplate();
  desc.textContent = app.templates.find((t) => t.site === site)?.description || '';
  desc.hidden = !desc.textContent;
}

async function ensureWorkerReady() {
  const response = await fetch(`${CLONEIT_WORKER_URL}whoami`, { method: 'POST', headers: authHeaders() });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Worker: ${response.status}`);
  }
  app.userEmail = data.email || '';
  app.standaloneAvailable = !!data.standalone;
  // partners (people outside Adobe CloneIt lets in) need no GitHub account
  app.external = data.audience === 'external';
  const ghInput = document.getElementById('github-user-input');
  if (app.external && ghInput) ghInput.placeholder = UI.ghPlaceholderPartner;
}

function wait(ms) {
  return new Promise((r) => { setTimeout(r, ms); });
}

const API = {
  AEM_CONFIG: 'https://admin.hlx.page/config',
};

const app = {
  workerReady: false,
  sdkReady: false,
  imsToken: '',
  userEmail: '',
  standaloneAvailable: false,
  external: false,
  templates: [],
};

const SITE_NAME_MAX_LENGTH = 50;
const RESERVED_NAMES = ['admin', 'api', 'config', 'main', 'live', 'preview', 'status', 'job'];
const POLL_MS = 2000;
const POLL_FAILURES = 10; // status calls in a row that may fail (e.g. a network blip) before giving up

function showToast(message, type = 'info') {
  const toast = document.getElementById('toast');
  const messageEl = toast?.querySelector('.toast-message');
  if (!toast || !messageEl) return;
  messageEl.textContent = message;
  toast.className = `toast ${type}`;
  toast.classList.remove('hidden');
  setTimeout(() => {
    toast.classList.add('hidden');
  }, 5000);
}

/** Loads the DA SDK for the signed-in user's IMS token (the worker requires it on every call). */
async function initDaSdk() {
  try {
    const { default: DA_SDK } = await import(DA_SDK_URL);
    // outside a DA context the SDK never resolves: fail fast with a clear message
    const sdk = await Promise.race([DA_SDK, wait(8000).then(() => { throw new Error('no_da_context'); })]);
    app.imsToken = sdk.token || '';
    app.sdkReady = !!app.imsToken;
  } catch (e) {
    console.error('DA SDK unavailable:', e);
    app.sdkReady = false;
  }
}

function validateSiteName(name, templates) {
  const trimmed = (name || '').trim().toLowerCase();
  if (!trimmed) return { valid: false, error: 'Site name is required' };
  if (trimmed.length > SITE_NAME_MAX_LENGTH) {
    return { valid: false, error: `Site name must be ${SITE_NAME_MAX_LENGTH} characters or less` };
  }
  const pattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  if (!pattern.test(trimmed)) {
    return { valid: false, error: 'Use lowercase letters, numbers, and hyphens only' };
  }
  if (templates.includes(trimmed)) {
    return { valid: false, error: 'Cannot use the same name as the template site' };
  }
  if (RESERVED_NAMES.includes(trimmed)) {
    return { valid: false, error: `"${trimmed}" is a reserved name` };
  }
  return { valid: true, value: trimmed };
}

function setCloneStep(step) {
  const stepper = document.getElementById('cloneit-stepper');
  const main = document.getElementById('cloneit-main');
  if (stepper) {
    stepper.dataset.step = String(step);
    stepper.querySelectorAll('.cloneit-steps-step').forEach((el) => {
      const n = Number(el.dataset.stepIndex, 10);
      el.removeAttribute('aria-current');
      if (n === step) el.setAttribute('aria-current', 'step');
    });
  }
  if (main) {
    main.dataset.step = String(step);
  }

  if (step === 2) {
    document.getElementById('progress-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (step === 3) {
    document.getElementById('result-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setProgress(visible, percent, text, fileName, phase, count) {
  const container = document.getElementById('progress-container');
  const fill = document.getElementById('progress-fill');
  const textEl = document.getElementById('progress-text');
  const filesEl = document.getElementById('progress-files');
  const phaseEl = document.getElementById('progress-phase');
  const countEl = document.getElementById('progress-count');
  if (visible) setCloneStep(2);
  if (container) container.style.display = visible ? 'block' : 'none';
  if (fill) fill.style.width = `${percent}%`;
  if (textEl) textEl.textContent = text || '';
  if (phaseEl && phase != null) phaseEl.textContent = phase;
  if (countEl && count != null) countEl.textContent = count;
  if (filesEl && fileName) {
    const item = document.createElement('div');
    item.className = 'progress-file-item';
    item.textContent = fileName;
    filesEl.appendChild(item);
    filesEl.scrollTop = filesEl.scrollHeight;
  }
  if (filesEl && !visible) filesEl.innerHTML = '';
}

function setButtonLoading(loading) {
  const btn = document.getElementById('clone-btn');
  if (!btn) return;
  const text = btn.querySelector('.btn-text');
  const loadingEl = btn.querySelector('.btn-loading');
  btn.disabled = loading;
  btn.setAttribute('aria-busy', loading ? 'true' : 'false');
  if (text) text.style.display = loading ? 'none' : 'inline';
  if (loadingEl) loadingEl.style.display = loading ? 'inline-flex' : 'none';
}

/**
 * @returns {{ html: string, plainLines: string[] }}
 */
function buildResultSummaryHtmlAndPlainLines(siteName, options) {
  const {
    daConfigCopied = false,
    queryIndex = {},
    baselineSite: baselineSiteOpt = '',
    codeSynced = true,
    publish = null,
    copyFailed = [],
    copyStopped = false,
    permissions = null,
    hlx6 = false,
    overlaySkipped = false,
  } = options;
  const baselineSite = baselineSiteOpt || '—';
  const contentLabel = hlx6 ? 'Content (source bus)' : 'DA content';
  const {
    copied: queryIndexCopied = false,
    verified: queryIndexVerified = false,
    skippedNoBaseline = false,
    error: queryIndexError = null,
  } = queryIndex;

  const plainLines = [];
  plainLines.push(`${contentLabel}: ${ORG}/${baselineSite}/ → ${ORG}/${siteName}/`);
  if (daConfigCopied) plainLines.push('DA config copied');
  plainLines.push('AEM site config created');

  const queryYamlUrl = `${API.AEM_CONFIG}/${ORG}/sites/${siteName}/content/query.yaml`;
  let queryLine = '';
  if (skippedNoBaseline) {
    queryLine = `<li>Query index (<code>query.yaml</code>): skipped — baseline <code>${escapeHtml(baselineSite)}</code> has no <code>query.yaml</code> in Admin API (nothing to copy)</li>`;
    plainLines.push(`Query index (query.yaml): skipped — baseline ${baselineSite} has no query.yaml in Admin API`);
  } else if (queryIndexError) {
    queryLine = `<li class="result-summary-warn">Query index (<code>query.yaml</code>): <strong>not copied</strong> — ${escapeHtml(queryIndexError)}</li>`;
    plainLines.push(`Query index (query.yaml): not copied — ${queryIndexError}`);
  } else if (queryIndexCopied && queryIndexVerified) {
    queryLine = `<li>Query index (<code>query.yaml</code>): copied and <strong>verified</strong></li>`;
    plainLines.push('Query index (query.yaml): copied and verified');
  } else if (queryIndexCopied && !queryIndexVerified) {
    queryLine = `<li class="result-summary-warn">Query index (<code>query.yaml</code>): upload reported OK but <strong>verification failed</strong> (GET still empty after retries). Check Admin API or re-upload <code>query.yaml</code> for <code>${ORG}/${siteName}</code> — <a href="${queryYamlUrl}" target="_blank" rel="noopener noreferrer">direct link</a></li>`;
    plainLines.push(`Query index (query.yaml): verification failed — ${queryYamlUrl}`);
  } else {
    queryLine = `<li>Query index (<code>query.yaml</code>): not configured</li>`;
    plainLines.push('Query index (query.yaml): not configured');
  }

  const extra = [];
  if (copyFailed.length) {
    const why = copyStopped ? ' (the Helix 6 API kept refusing requests, so the copy stopped and the demo is incomplete)' : '';
    extra.push([`<strong>${copyFailed.length} file${copyFailed.length === 1 ? '' : 's'} couldn't be copied</strong>${why}: ${copyFailed.map((f) => `<code>${escapeHtml(f)}</code>`).join(', ')}`, `Not copied${why}: ${copyFailed.join(', ')}`]);
  }
  extra.push([`Own repository <code>${ORG}/${escapeHtml(siteName)}</code>, added to AEM Code Sync`, `Own repository ${ORG}/${siteName}, added to AEM Code Sync`]);
  if (!codeSynced) extra.push(['<strong>Code sync still running</strong>: the site may show unstyled for a minute', 'Code sync still running']);
  if (overlaySkipped) {
    extra.push(['<strong>Pages generated by the template\'s content overlay</strong> (e.g. <code>json2html</code> event pages) were not copied', 'Pages generated by the template\'s content overlay were not copied']);
  }
  if (publish?.error) {
    extra.push([`<strong>Automatic preview/publish failed</strong> (${escapeHtml(publish.error)}): use Bulk Preview/Publish below`, `Automatic preview/publish failed: ${publish.error}`]);
  } else if (publish) {
    const failed = publish.failed?.length ? `, ${publish.failed.length} not published (see below)` : '';
    extra.push([`Previewed and published ${publish.published} pages and assets${escapeHtml(failed)}`, `Published ${publish.published}${failed}`]);
  }
  if (hlx6 && permissions) {
    // Helix 6: the site config's roles decide who can edit, not the DA permissions sheet. The requester is
    // admin of the new site through its config, even when joining the template's team roles failed
    const joined = permissions.joined || [];
    const team = joined.length ? `, and added to <code>${escapeHtml(baselineSite)}</code> roles <code>${joined.map(escapeHtml).join('</code>, <code>')}</code>` : '';
    extra.push([`You can edit the demo's content and config (admin role on the new site${team})`, `Edit access: admin role on the new site${joined.length ? `; added to ${baselineSite} roles ${joined.join(', ')}` : ''}`]);
    if (permissions.error) {
      extra.push([`<strong>Not added to the <code>${escapeHtml(baselineSite)}</code> team roles</strong> (${escapeHtml(permissions.error)}): ask an scdemos admin`, `Not added to the ${baselineSite} team roles: ${permissions.error}`]);
    }
  } else if (permissions?.error) {
    extra.push([`<strong>Edit access not added</strong> (${escapeHtml(permissions.error)}): ask an scdemos admin for write on <code>/${escapeHtml(siteName)}/CONFIG</code> and <code>/${escapeHtml(siteName)}/**</code>`, `Edit access not added: ${permissions.error}`]);
  } else if (permissions) {
    const shared = (permissions.joined || []).length ? `, and added to <code>${permissions.joined.map(escapeHtml).join('</code>, <code>')}</code>` : '';
    extra.push([`You can edit the demo's content and config in DA (<code>${escapeHtml(permissions.email)}</code>: write on <code>/${escapeHtml(siteName)}/CONFIG</code> and <code>/${escapeHtml(siteName)}/**</code>${shared})`, `Edit access in DA for ${permissions.email}: /${siteName}/CONFIG and /${siteName}/**${(permissions.joined || []).length ? `; added to ${permissions.joined.join(', ')}` : ''}`]);
  }
  extra.forEach(([, plain]) => plainLines.push(plain));
  const extraHtml = extra.map(([html]) => `<li>${html}</li>`).join('');

  const adminLine = '';

  const html = `
    <li>${contentLabel}: <code>${ORG}/${escapeHtml(baselineSite)}/</code> → <code>${ORG}/${siteName}/</code></li>
    ${daConfigCopied ? '<li>DA config copied</li>' : ''}
    <li>AEM site config created</li>
    ${adminLine}
    ${queryLine}
    ${extraHtml}
  `;

  return { html, plainLines };
}

function buildDetailsClipboardText(siteName, siteUrl, daUrl, githubUrl, plainLines) {
  const next = app.lastPrompt && document.getElementById('ai-handoff')?.hidden === false
    ? ['', 'Next, in your AI coding tool, in the repo:', app.lastClone, app.lastPrompt].filter(Boolean) : [];
  return [
    `Site: ${siteName}`,
    '',
    'Summary:',
    ...plainLines.map((line) => `• ${line}`),
    '',
    'Links:',
    `AEM preview: ${siteUrl}`,
    `Document Authoring: ${daUrl}`,
    `Code repository: ${githubUrl}`,
    ...next,
  ].join('\n');
}

function showResult(success, siteName, errorMessage, options = {}) {
  const container = document.getElementById('result-container');
  const successCard = document.getElementById('result-success');
  const errorCard = document.getElementById('result-error');
  if (!container) return;

  setCloneStep(3);

  const {
    codeConfig,
    contentPaths = [],
  } = options;

  container.style.display = 'block';
  if (success) {
    successCard.style.display = 'block';
    errorCard.style.display = 'none';

    const code = codeConfig || { owner: CODE_OWNER, repo: CODE_REPO };
    const githubUrl = code.source?.url || `https://github.com/${code.owner}/${code.repo}`;

    const { html, plainLines } = buildResultSummaryHtmlAndPlainLines(siteName, options);
    const summaryList = document.getElementById('result-summary-list');
    if (summaryList) summaryList.innerHTML = html;

    const siteUrl = `https://main--${siteName}--${ORG}.aem.page`;
    const daUrl = `https://da.live/#/${ORG}/${siteName}`;

    const siteLink = document.getElementById('result-site-link');
    const daLink = document.getElementById('result-da-link');
    const githubLink = document.getElementById('result-github-link');
    if (siteLink) {
      siteLink.href = siteUrl;
      const urlEl = document.getElementById('result-site-url');
      if (urlEl) urlEl.textContent = siteUrl;
    }
    if (daLink) {
      daLink.href = daUrl;
      const urlEl = document.getElementById('result-da-url');
      if (urlEl) urlEl.textContent = daUrl;
    }
    if (githubLink) {
      githubLink.href = githubUrl;
      const urlEl = document.getElementById('result-github-url');
      if (urlEl) urlEl.textContent = githubUrl;
    }

    const sub = document.getElementById('result-sub');
    if (sub) {
      sub.textContent = 'Your repository, site and DA folder are ready. Demo it as is, or make it look like the customer with the customer-demo AI skill.';
    }
    const handoff = document.getElementById('ai-handoff');
    if (handoff) {
      handoff.hidden = false;
      const prompt = `/customer-demo ${options.customerSite || '<customer website URL>'}`;
      app.lastPrompt = prompt;
      const promptEl = document.getElementById('ai-handoff-prompt');
      if (promptEl) promptEl.textContent = prompt;
      app.lastClone = `git clone https://github.com/${ORG}/${siteName}.git`;
    }

    // automatic publish: only fall back to the manual Bulk app when it failed as a whole
    const pub = options.publish;
    const bulk = document.getElementById('bulk-actions');
    if (bulk) bulk.hidden = !pub?.error;
    const fails = document.getElementById('publish-failures');
    if (fails) {
      const list = pub?.failed || [];
      fails.hidden = !list.length;
      const summary = document.getElementById('publish-failures-summary');
      if (summary) summary.textContent = `${list.length} item${list.length === 1 ? '' : 's'} couldn't be published`;
      const ul = document.getElementById('publish-failures-list');
      if (ul) ul.innerHTML = list.map((f) => `<li><code>${escapeHtml(f)}</code></li>`).join('');
    }

    app.lastClonedSite = siteName;
    app.contentPaths = contentPaths;
    app.lastDetailsCopyText = buildDetailsClipboardText(siteName, siteUrl, daUrl, githubUrl, plainLines);
    updateBulkActionButtons();
  } else {
    successCard.style.display = 'none';
    errorCard.style.display = 'block';
    const msgEl = document.getElementById('result-error-message');
    if (msgEl) msgEl.textContent = (errorMessage || 'An unknown error occurred');
    // not in the demo's GitHub group: point to the Access App in a modal that stays until closed
    if (options.signUp) {
      const modal = document.getElementById('signup-modal');
      modal?.classList.remove('hidden');
      modal?.querySelector('.modal-cta')?.focus();
    }
  }
}

function hideResult() {
  const container = document.getElementById('result-container');
  if (container) container.style.display = 'none';
}

function updateBulkActionButtons() {
  const bulkBtn = document.getElementById('bulk-btn');
  const bulkHint = document.querySelector('#bulk-actions .bulk-hint');
  const hasPaths = app.contentPaths && app.contentPaths.length > 0;

  if (bulkBtn) bulkBtn.disabled = !hasPaths;
  if (bulkHint) {
    bulkHint.textContent = hasPaths
      ? 'Use the DA Bulk app below to preview/publish all content. All content URLs (pages, images, SVGs) should be available in the clipboard.'
      : 'No content. No files were copied.';
  }
}

function buildBulkUrls(siteName, paths) {
  const base = `https://main--${siteName}--${ORG}.aem.page`;
  return paths.map((p) => (p === '/' ? `${base}/` : `${base}${p}`));
}

function showBulkModal(urlCount) {
  const modal = document.getElementById('bulk-modal');
  const messageEl = document.getElementById('bulk-modal-message');
  if (messageEl) messageEl.textContent = `${urlCount} URL(s) have been copied to your clipboard.`;
  if (modal) modal.classList.remove('hidden');
}

function openBulkAppWithUrls(siteName, paths) {
  const urls = buildBulkUrls(siteName, paths);
  const urlsText = urls.join('\n');

  navigator.clipboard.writeText(urlsText).then(
    () => showBulkModal(urls.length),
    () => showToast('Could not copy to clipboard. Open Bulk app and add URLs manually.', 'error'),
  );
}

function handleBulkAction() {
  if (!app.lastClonedSite || !app.contentPaths?.length) {
    showToast('Clone a site first to get content paths', 'error');
    return;
  }
  openBulkAppWithUrls(app.lastClonedSite, app.contentPaths);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function workerPost(path, body) {
  const response = await fetch(`${CLONEIT_WORKER_URL}${path}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || `${path}: ${response.status}`), { status: response.status, data });
  }
  return data;
}

/** GET, PUT or DELETE on the worker (Manage clones); throws Error(code) on a failed answer. */
async function workerCall(path, method = 'GET', body = undefined) {
  const response = await fetch(`${CLONEIT_WORKER_URL}${path}`, {
    method,
    headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `${path}: ${response.status}`), { status: response.status, data });
  return data;
}

/** Tabs: New demo and Manage clones (arrow keys move between them, as in a tab list). */
function setupTabs(manage) {
  const tabs = [document.getElementById('tab-new'), document.getElementById('tab-mine')];
  const sub = document.getElementById('toolbar-sub');
  const subs = [sub.textContent, 'Open, share or delete the demos you made.'];
  const select = (tab) => {
    tabs.forEach((t, i) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
      if (on) sub.textContent = subs[i];
    });
    if (tab === tabs[1] && app.signedIn) manage.load();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      select(next);
    });
  });
}

/** Site name text → slug: "Acme Investments, Inc." → "acme-investments-inc". */
function slugFromName(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SITE_NAME_MAX_LENGTH).replace(/-+$/, '');
}

/** "manulifeim.com/institutional/tw/en" → "https://manulifeim.com/institutional/tw/en"; '' when not a web URL. */
function normalizeCustomerUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return '';
    return url.href.replace(/\/$/, '');
  } catch {
    return '';
  }
}

/** Suggested site name from the customer's domain: "https://www.manulifeim.com/..." → "manulifeim". */
function siteNameFromUrl(raw) {
  const href = normalizeCustomerUrl(raw);
  if (!href) return '';
  const labels = new URL(href).hostname.toLowerCase().replace(/^(www\d?|m)\./, '').split('.');
  labels.pop();
  // second-level public suffixes such as .co.uk / .com.au
  if (labels.length > 1 && /^(co|com|org|net|gov|ac|edu)$/.test(labels[labels.length - 1])) labels.pop();
  return slugFromName(labels[labels.length - 1] || '');
}

/** Worker error codes → what to tell the SC; `signUp` opens the Access App modal. */
function cloneError(code, siteName, githubUser, details = {}) {
  const rename = 'Change the site name (e.g. add -2) and try again.';
  const messages = {
    site_exists: `A demo named "${siteName}" already exists. ${rename}`,
    da_folder_exists: `A DA folder "${ORG}/${siteName}" already exists. ${rename}`,
    repo_exists_not_a_demo: `Repository ${ORG}/${siteName} already exists and wasn't created by CloneIt. ${rename}`,
    repo_owned_by_someone_else: `Repository ${ORG}/${siteName} is someone else's demo. ${rename}`,
    clone_in_progress: `A demo named "${siteName}" is being created by someone else right now. ${rename}`,
    delete_in_progress: `A demo named "${siteName}" is being deleted right now. Try again once it's gone, or ${rename.charAt(0).toLowerCase()}${rename.slice(1)}`,
    code_sync_not_added: `Repository created, but it couldn't be added to AEM Code Sync (${details.reason || 'unknown'}). Ask an scdemos admin to add ${ORG}/${siteName} to AEM Code Sync, then run CloneIt again with the same name.`,
    no_content: `No content could be copied from ${ORG}/${selectedTemplate()}.`,
    unknown_template: `"${selectedTemplate()}" can't be cloned anymore. Refresh CloneIt and pick a template again.`,
    standalone_not_configured: 'Demo creation isn\'t enabled yet: an admin has to set GITHUB_PROVISION_TOKEN on the worker.',
    rate_limited: `AEM kept refusing requests, so the demo stopped. Run CloneIt again with the name "${siteName}" in a few minutes to finish it.`,
    template_config_read_failed: `Couldn't read the settings of ${ORG}/${selectedTemplate()}. Try again in a minute.`,
  };
  if (/^github_user_not_in/.test(code)) {
    return Object.assign(new Error(`GitHub user "${githubUser}" isn't in the demo's GitHub group yet. Sign up with the Access App first.`), { signUp: true });
  }
  if (/^name_check_failed/.test(code)) return new Error(`Couldn't check whether "${siteName}" is free (${code}). Try again in a minute.`);
  return new Error(messages[code] || code);
}

const PHASE_LABELS = {
  repo: 'Repository',
  list: 'Discovering',
  copy: 'Copying',
  config: 'Configuring',
  codesync: 'Code sync',
  permissions: 'Permissions',
  registry: 'Permissions',
  done: 'Done',
};

/** Shows the worker's progress; each progress line once (`lines` counts every line the job wrote). */
function renderJob(job, shown) {
  const label = job.phase === 'publish'
    ? (/^Publishing/.test(job.message) ? 'Publish' : 'Preview')
    : (PHASE_LABELS[job.phase] || job.phase);
  const fresh = Math.min(job.recent.length, Math.max(0, job.lines - shown));
  const lines = job.recent.slice(job.recent.length - fresh);
  setProgress(true, job.percent, job.message, null, label, job.count || '');
  lines.forEach((line) => setProgress(true, job.percent, job.message, line, label, job.count || ''));
  return job.lines;
}

/** Polls the clone until it's done or failed; returns the final status. */
async function followClone(siteName) {
  let shown = 0;
  let failures = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    await wait(POLL_MS);
    let job = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(`${CLONEIT_WORKER_URL}clones/${encodeURIComponent(siteName)}`, { headers: authHeaders() });
      // eslint-disable-next-line no-await-in-loop
      if (res.ok) job = await res.json();
    } catch { /* network blip: try again */ }
    if (!job) {
      failures += 1;
      if (failures >= POLL_FAILURES) throw new Error('Lost contact with the CloneIt worker. The demo is still being created: reopen CloneIt and start it again with the same name to see where it is.');
    } else {
      failures = 0;
      shown = renderJob(job, shown);
      if (job.status !== 'running') return job;
    }
  }
}

/** Starts the clone from a given template (a retry of the requester's own failed run). */
async function startCloneWith(siteName, githubUser, customerSite, template) {
  try {
    return await workerPost('clones', {
      site: siteName, githubUser, customerSite, template,
    });
  } catch (e) {
    throw cloneError(e.message, siteName, githubUser, e.data?.details);
  }
}

/** Starts the clone in the worker, or follows the one this SC already has running for this name. */
async function startClone(siteName, githubUser, customerSite) {
  try {
    return await workerPost('clones', {
      site: siteName, githubUser, customerSite, template: selectedTemplate(),
    });
  } catch (e) {
    // the requester's own failed clone of this name goes on with the template it was started from
    if (e.message === 'template_differs_from_failed_run' && e.data?.template) {
      const select = document.getElementById('template-select');
      if ([...select.options].some((o) => o.value === e.data.template)) {
        select.value = e.data.template;
        showTemplateDescription();
      }
      return startCloneWith(siteName, githubUser, customerSite, e.data.template);
    }
    const job = e.data?.job;
    if (e.message === 'clone_in_progress' && job?.requester === app.userEmail) return job;
    throw cloneError(e.message, siteName, githubUser, e.data?.details);
  }
}

async function cloneSite(siteName, opts = {}) {
  const { githubUser = '', customerSite = '' } = opts;
  if (!app.workerReady) {
    showToast('CloneIt worker is not ready. Sign in to da.live and refresh.', 'error');
    return;
  }
  setButtonLoading(true);
  hideResult();
  const filesEl = document.getElementById('progress-files');
  if (filesEl) filesEl.innerHTML = '';

  try {
    setProgress(true, 3, 'Checking if site name is available…', null, 'Checking', '');
    const started = await startClone(siteName, githubUser, customerSite);
    renderJob(started, 0);
    const job = await followClone(siteName);
    if (job.status === 'failed') throw cloneError(job.error, siteName, githubUser, job.details);

    const r = job.result;
    setProgress(true, 100, 'Done', null, 'Done', '');
    showResult(true, siteName, null, {
      codeConfig: { owner: CODE_OWNER, repo: siteName },
      contentPaths: r.contentPaths || [],
      daConfigCopied: r.daConfigCopied,
      queryIndex: r.queryIndex || {},
      // jobs from before templates were all clones of demo
      baselineSite: job.template || 'demo',
      codeSynced: r.codeSynced,
      publish: r.publish,
      customerSite: r.customerSite || customerSite,
      copyFailed: r.copyFailed || [],
      copyStopped: !!r.copyStopped,
      permissions: r.permissions,
      hlx6: job.platform === 'hlx6',
      overlaySkipped: !!r.overlaySkipped,
    });
    // the page has no warning toast: a stopped copy gets the plain one
    if (r.copyStopped) showToast(`Site ${siteName} was created, but some files weren't copied (see below).`, 'info');
    else showToast(`Site ${siteName} created successfully!`, 'success');
  } catch (error) {
    console.error('Clone failed:', error);
    showResult(false, siteName, error.message, { signUp: !!error.signUp });
    showToast(error.message, 'error');
  } finally {
    setButtonLoading(false);
    setProgress(false);
  }
}

/** The customer site is optional; '' when empty, null when typed but not a web URL. */
function getCustomerSite() {
  const raw = (document.getElementById('customer-site-input')?.value || '').trim();
  if (!raw) return '';
  return normalizeCustomerUrl(raw) || null;
}

function getGithubUser() {
  return (document.getElementById('github-user-input')?.value || '').trim();
}

/** The signed-in person can't use CloneIt: say why where the form was, and leave it out (not a passing toast). */
function showBlocked(message) {
  const note = document.getElementById('blocked-note');
  const form = document.querySelector('#config-card .card-content');
  if (!note) { showToast(message, 'error'); return; }
  note.textContent = message;
  note.hidden = false;
  if (form) form.hidden = true;
}

/** Without the worker's GitHub token, demos can't be created: say so instead of failing later. */
function applyAvailability() {
  const note = document.getElementById('unavailable-note');
  if (note) note.hidden = !app.workerReady || !app.sdkReady || app.standaloneAvailable;
}

function updateCloneButtonState() {
  const cloneBtn = document.getElementById('clone-btn');
  const siteInput = document.getElementById('site-name-input');
  const { value } = validateSiteName(siteInput?.value || '', templateNames());
  // Adobe people need their GitHub username (they become admin of the new repo); for partners it's optional
  const gh = getGithubUser();
  const ghOk = GH_USER_RE.test(gh) || (app.external && !gh);
  const urlOk = getCustomerSite() !== null;
  if (cloneBtn) {
    cloneBtn.disabled = !app.workerReady || !app.sdkReady || !app.standaloneAvailable || !value || !ghOk || !urlOk;
  }
}

function setupEventListeners() {
  const siteInput = document.getElementById('site-name-input');
  const cloneBtn = document.getElementById('clone-btn');
  const previewEl = document.getElementById('site-preview');
  const helpBtn = document.getElementById('help-btn');
  const modal = document.getElementById('help-modal');
  const modalClose = modal?.querySelector('.modal-close');
  const toastClose = document.querySelector('#toast .toast-close');

  if (siteInput) {
    siteInput.addEventListener('input', () => {
      const { value } = validateSiteName(siteInput.value, templateNames());
      if (previewEl) previewEl.textContent = value || 'acme-investments';
      updateCloneButtonState();
    });
    siteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        cloneBtn?.click();
      }
    });
  }

  if (cloneBtn) {
    cloneBtn.addEventListener('click', () => {
      const { valid, value, error } = validateSiteName(siteInput?.value, templateNames());
      if (!valid) {
        showToast(error, 'error');
        return;
      }
      const customerSite = getCustomerSite();
      if (customerSite === null) {
        showToast('Enter a valid customer website URL (e.g. https://www.acme-investments.com/en) or leave it empty', 'error');
        return;
      }
      const gh = getGithubUser();
      if (!GH_USER_RE.test(gh) && !(app.external && !gh)) {
        showToast(app.external ? 'That isn\'t a valid GitHub username. Leave it empty to clone without one.' : 'Enter your GitHub username: you become admin of the new repo.', 'error');
        return;
      }
      if (gh) {
        try { localStorage.setItem(GH_USER_KEY, gh); } catch { /* storage unavailable */ }
      }
      cloneSite(value, { githubUser: gh, customerSite });
    });
  }

  if (helpBtn && modal) {
    helpBtn.addEventListener('click', () => modal.classList.remove('hidden'));
  }
  if (modalClose && modal) {
    modalClose.addEventListener('click', () => modal.classList.add('hidden'));
  }
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  }

  const bulkModal = document.getElementById('bulk-modal');
  const bulkModalClose = bulkModal?.querySelector('.modal-close');
  if (bulkModalClose && bulkModal) {
    bulkModalClose.addEventListener('click', () => bulkModal.classList.add('hidden'));
  }
  if (bulkModal) {
    bulkModal.addEventListener('click', (e) => {
      if (e.target === bulkModal) bulkModal.classList.add('hidden');
    });
  }

  const signupModal = document.getElementById('signup-modal');
  if (signupModal) {
    // closed with its button, a click outside or Escape: focus goes back to the site name field
    const closeSignup = () => {
      signupModal.classList.add('hidden');
      document.getElementById('site-name-input')?.focus();
    };
    signupModal.querySelector('.modal-close')?.addEventListener('click', closeSignup);
    signupModal.addEventListener('click', (e) => {
      if (e.target === signupModal) closeSignup();
    });
    signupModal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSignup();
      // keep Tab inside the dialog: it has two controls, the close button and the link
      if (e.key === 'Tab') {
        const items = [...signupModal.querySelectorAll('.modal-close, .modal-cta')];
        const i = items.indexOf(document.activeElement);
        e.preventDefault();
        items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length]?.focus();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const openModal = document.querySelector('.modal-overlay:not(.hidden)');
      if (openModal) openModal.classList.add('hidden');
    }
  });

  if (toastClose) {
    toastClose.addEventListener('click', () => {
      document.getElementById('toast')?.classList.add('hidden');
    });
  }

  const bulkBtn = document.getElementById('bulk-btn');
  if (bulkBtn) bulkBtn.addEventListener('click', handleBulkAction);

  document.getElementById('github-user-input')?.addEventListener('input', updateCloneButtonState);
  document.getElementById('template-select')?.addEventListener('change', showTemplateDescription);

  // the site name is suggested from the customer site until the SC edits it; clearing it resumes the suggestion
  const customerInput = document.getElementById('customer-site-input');
  if (customerInput && siteInput) {
    let siteEdited = false;
    siteInput.addEventListener('input', (e) => {
      if (e.isTrusted) siteEdited = siteInput.value.trim() !== '';
    });
    customerInput.addEventListener('input', () => {
      if (!siteEdited) {
        siteInput.value = siteNameFromUrl(customerInput.value);
        siteInput.dispatchEvent(new Event('input'));
      }
      updateCloneButtonState();
    });
    customerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        cloneBtn?.click();
      }
    });
  }

  document.getElementById('copy-prompt-btn')?.addEventListener('click', () => {
    if (!app.lastPrompt) return;
    navigator.clipboard.writeText(app.lastPrompt).then(
      () => showToast('Prompt copied. Paste it in your AI coding tool, inside the repo.', 'success'),
      () => showToast('Could not copy. Select the prompt text instead.', 'error'),
    );
  });

  document.getElementById('copy-clone-btn')?.addEventListener('click', () => {
    if (!app.lastClone) return;
    navigator.clipboard.writeText(app.lastClone).then(
      () => showToast(`Copied: ${app.lastClone}`, 'success'),
      () => showToast(`Could not copy. Run: ${app.lastClone}`, 'error'),
    );
  });

  const copyDetailsBtn = document.getElementById('copy-details-btn');
  if (copyDetailsBtn) {
    copyDetailsBtn.addEventListener('click', () => {
      const text = app.lastDetailsCopyText;
      if (!text) {
        showToast('Nothing to copy yet.', 'error');
        return;
      }
      navigator.clipboard.writeText(text).then(
        () => showToast('Details copied to clipboard.', 'success'),
        () => showToast('Could not copy — select text in your browser.', 'error'),
      );
    });
  }

}

async function init() {
  setupEventListeners();
  const manage = myDemos({
    call: workerCall,
    templateTitle: (site) => app.templates.find((t) => t.site === site)?.title || site,
    templatesReady: () => app.templatesReady,
  });
  setupTabs(manage);

  const customerInput = document.getElementById('customer-site-input');
  const cloneBtn = document.getElementById('clone-btn');
  if (customerInput) customerInput.focus();
  if (cloneBtn) cloneBtn.disabled = true;
  setCloneStep(1);
  // remembered from the last own-repo request on this browser
  const ghInput = document.getElementById('github-user-input');
  try { if (ghInput && !ghInput.value) ghInput.value = localStorage.getItem(GH_USER_KEY) || ''; } catch { /* storage unavailable */ }

  // the DA SDK provides the signed-in user's IMS token, which the worker needs on every call
  await initDaSdk();
  // your account, the templates and your demos load side by side
  const account = ensureWorkerReady();
  const templates = loadTemplates();
  // the demos you made can be managed even when the templates can't be read; that error is shown below
  app.templatesReady = templates.catch(() => {});
  if (app.sdkReady) manage.load();
  try {
    await account;
    app.signedIn = true;
    await templates;
    app.workerReady = true;
  } catch (error) {
    console.error('Init failed:', error);
    if (error.message === 'templates_not_configured') showToast(UI.toastNoTemplates, 'error');
    else if (error.message === 'user_not_allowed') showBlocked(UI.toastNotAllowed);
    else if (error.message === 'email_not_verified') showBlocked(UI.toastNotVerified);
    else if (String(error.message).startsWith('partners_read_failed')) showBlocked(UI.toastPartnersDown);
    else showToast(/sign_in|token/.test(error.message)
      ? UI.toastSignIn
      : 'CloneIt worker unavailable. Check ALLOWED_ORIGINS and deployment.', 'error');
  }
  if (!app.signedIn) manage.unavailable(UI.toastSignIn);
  if (!app.sdkReady) showToast(UI.toastSdkFailed, 'error');
  applyAvailability();
  updateCloneButtonState();
  if (app.workerReady && app.sdkReady && app.standaloneAvailable) {
    showToast(app.external ? UI.toastReadyPartner : UI.toastReady, 'success');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
