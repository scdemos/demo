// Manage clones: the caller's own demos (GET /clones), with their links, who each is shared with (GET, PUT and
// DELETE /clones/<site>/share) and Delete (DELETE /clones/<site>, followed at GET /clones/<site>).

const MESSAGES = {
  invalid_email: 'Enter one email address.',
  cannot_share_with_requester: 'That\'s you: you have the demo already.',
  github_user_only_for_editors: 'Only editors get GitHub access: pick Editor, or leave the GitHub username empty.',
  invalid_github_user: 'That isn\'t a valid GitHub username.',
  github_user_shared_with_someone_else: 'That GitHub account is already shared with someone else on this demo.',
  not_demo_requester: 'Only the person who made this demo can share it.',
  demo_admins_only: 'Only the person who made this demo can delete it.',
  clone_in_progress: 'This demo is still being created. Try again once it\'s done.',
  delete_in_progress: 'This demo is already being deleted.',
  unpublish_failed: 'Some pages didn\'t unpublish, so nothing was deleted for good. Delete it again.',
  unpreview_failed: 'Some pages didn\'t unpreview, so nothing was deleted for good. Delete it again.',
  rate_limited: 'AEM is busy right now. Delete it again in a few minutes.',
};
const say = (code) => MESSAGES[code] || `Something went wrong (${code || 'unknown'}). Try again in a few minutes.`;
const POLL_MS = 3000;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
};
const button = (text, className, label) => {
  const b = el('button', { type: 'button', className, textContent: text });
  if (label) b.setAttribute('aria-label', label);
  return b;
};
const link = (href, text) => el('a', {
  href, textContent: text, target: '_blank', rel: 'noopener noreferrer',
});
const plainHost = (url) => String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');

/**
 * Sets up the Manage clones tab. `call(path, method, body)` calls the worker with the caller's token and throws
 * Error(code) on a failed answer; `templateTitle(site)` names a template, once `templatesReady()` resolves.
 */
export default function myDemos({ call, templateTitle, templatesReady }) {
  const list = document.getElementById('my-demos-list');
  const status = document.getElementById('my-demos-status');
  const count = document.getElementById('my-demos-count');
  const dialog = document.getElementById('delete-dialog');
  let demos = [];
  // a reload while a demo is being deleted would drop its progress line
  let deleting = 0;
  // each load and delete counts up: a list asked for before a delete started is dropped
  let version = 0;

  const showCount = () => {
    count.textContent = demos.length ? String(demos.length) : '';
    status.textContent = demos.length ? '' : 'You have no demos yet. Create one in New demo.';
    status.hidden = !!demos.length;
  };

  /** Asks to type the demo's name; resolves true when they confirm. */
  const confirmDelete = (site) => new Promise((resolve) => {
    const input = document.getElementById('delete-dialog-input');
    const confirm = document.getElementById('delete-dialog-confirm');
    document.getElementById('delete-dialog-site').textContent = site;
    document.getElementById('delete-dialog-typed').textContent = site;
    input.value = '';
    confirm.disabled = true;
    input.oninput = () => { confirm.disabled = input.value.trim() !== site; };
    dialog.onclose = () => resolve(dialog.returnValue === 'delete' && input.value.trim() === site);
    dialog.returnValue = '';
    dialog.showModal();
    input.focus();
  });

  /** The share panel under a demo: who has it, Edit and Remove each, and a form to share it. */
  function sharePanel(demo, shareButton) {
    const path = `clones/${encodeURIComponent(demo.site)}/share`;
    const people = el('ul', { className: 'my-demo-people' });
    const note = el('p', { className: 'my-demo-note', role: 'status' });
    let shares = [];

    const email = el('input', {
      type: 'email', required: true, autocomplete: 'off', placeholder: 'name@company.com', id: `share-email-${demo.site}`,
    });
    const role = el('select', { id: `share-role-${demo.site}` }, new Option('Editor', 'editor'), new Option('Viewer', 'viewer'));
    const gh = el('input', {
      autocomplete: 'off', placeholder: 'Optional, editors only', id: `share-gh-${demo.site}`,
    });
    const submit = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', textContent: 'Share' });
    const cancel = button('Cancel', 'btn btn-secondary btn-sm');
    cancel.hidden = true;
    const field = (text, input) => el('p', {}, el('label', { htmlFor: input.id, textContent: text }), input);
    const form = el('form', { className: 'my-demo-share-form' }, field('Email', email), field('Role', role), field('GitHub username', gh), submit, cancel);

    const syncGithub = () => { gh.disabled = role.value !== 'editor'; if (gh.disabled) gh.value = ''; };
    role.addEventListener('change', syncGithub);
    // an address outside Adobe takes a second click, in case it's a typo
    let confirmed = '';
    let askedAt = 0;
    const unconfirm = () => {
      if (!confirmed) return;
      confirmed = '';
      submit.textContent = 'Share';
      note.textContent = '';
    };
    email.addEventListener('input', unconfirm);
    const endEdit = () => {
      confirmed = '';
      form.reset();
      email.readOnly = false;
      submit.textContent = 'Share';
      cancel.hidden = true;
      syncGithub();
    };
    cancel.addEventListener('click', endEdit);

    const label = () => {
      shareButton.textContent = shares.length ? `Shared (${shares.length})` : 'Share';
      shareButton.classList.toggle('is-shared', !!shares.length);
    };
    const draw = () => {
      people.replaceChildren(...shares.map((sh) => {
        const edit = button('Edit', 'btn btn-secondary btn-sm', `Change ${sh.email}'s access`);
        const remove = button('Remove', 'btn btn-secondary btn-sm', `Stop sharing with ${sh.email}`);
        edit.addEventListener('click', () => {
          unconfirm();
          email.value = sh.email;
          email.readOnly = true;
          role.value = sh.role;
          syncGithub();
          gh.value = sh.githubUser || '';
          submit.textContent = 'Save';
          cancel.hidden = false;
          role.focus();
        });
        remove.addEventListener('click', async () => {
          remove.disabled = true;
          note.textContent = `Removing ${sh.email}…`;
          try {
            await call(`${path}/${encodeURIComponent(sh.email)}`, 'DELETE');
            shares = shares.filter((x) => x.email !== sh.email);
            // removing the person being edited ends the edit: Save would give their access back
            if (email.readOnly && email.value === sh.email) endEdit();
            draw();
          } catch (e) {
            note.textContent = say(e.message);
            remove.disabled = false;
          }
        });
        return el(
          'li',
          { className: 'my-demo-person-row' },
          el('span', { className: 'my-demo-person', textContent: sh.email }),
          el('span', { className: 'my-demo-role', textContent: `${sh.role === 'editor' ? 'Editor' : 'Viewer'}${sh.githubUser ? ` · GitHub ${sh.githubUser}` : ''}` }),
          el('span', { className: 'my-demo-person-actions' }, edit, remove),
        );
      }));
      note.textContent = shares.length ? '' : 'Not shared with anyone yet.';
      label();
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      // the second click of a double-click doesn't count: the warning has to be seen
      if (confirmed && Date.now() - askedAt < 800) return;
      const who = email.value.trim().toLowerCase();
      if (!email.readOnly && !who.endsWith('@adobe.com') && confirmed !== who) {
        confirmed = who;
        askedAt = Date.now();
        submit.textContent = 'Share anyway';
        note.textContent = `${who} is outside Adobe. Check the address, then click Share anyway.`;
        return;
      }
      submit.disabled = true;
      note.textContent = `${email.readOnly ? 'Saving' : 'Sharing with'} ${email.value.trim()}…`;
      try {
        const done = await call(path, 'PUT', { email: email.value.trim(), role: role.value, githubUser: gh.value.trim() });
        // DA can serve the sheet from before the change for a moment: the list follows what the worker did
        shares = [...shares.filter((x) => x.email !== done.email), { email: done.email, role: done.role, githubUser: done.githubUser || '' }]
          .sort((x, y) => x.email.localeCompare(y.email));
        endEdit();
        draw();
        // the share is made even when GitHub didn't take it: say so, and how to finish it
        const github = done.github?.[done.githubUser];
        if (String(github).startsWith('failed_')) {
          note.textContent = `Shared with ${done.email}, but GitHub access for ${done.githubUser} didn't go through. Click Edit, then Save to try again.`;
        } else if (github === 'invited') {
          note.textContent = `GitHub sent ${done.githubUser} an invitation to the repo: they get push once they accept it.`;
        }
      } catch (err) {
        note.textContent = say(err.message);
      } finally {
        submit.disabled = false;
      }
    });

    const panel = el(
      'div',
      { className: 'my-demo-share' },
      el('h4', { textContent: 'Shared with' }),
      people,
      note,
      form,
      el('p', { className: 'my-demo-hint', textContent: 'Editors can change its content and config in DA, and preview and publish it; with a GitHub username they also get push on its repo. Viewers can read it in DA.' }),
    );
    // Share waits for the list: a list arriving after a share would hide it
    (async () => {
      note.textContent = 'Loading…';
      submit.disabled = true;
      try {
        ({ shares } = await call(path, 'GET'));
        draw();
        submit.disabled = false;
      } catch (e) {
        note.textContent = say(e.message);
      }
    })();
    return panel;
  }

  /** Deletes the demo and follows the job, showing each step; resolves true once it's deleted. */
  async function remove(demo, line) {
    const show = (text) => { line.textContent = text; };
    try {
      await call(`clones/${encodeURIComponent(demo.site)}`, 'DELETE');
    } catch (e) {
      if (e.message !== 'delete_in_progress') {
        show(say(e.message));
        return false;
      }
    }
    show('Deleting…');
    for (;;) {
      await new Promise((r) => { setTimeout(r, POLL_MS); });
      let job;
      try {
          job = await call(`clones/${encodeURIComponent(demo.site)}`, 'GET');
      } catch (e) {
        show(say(e.message));
        return false;
      }
      if (job.recent?.length) show(job.recent[job.recent.length - 1]);
      if (job.status === 'done') return true;
      if (job.status === 'failed') {
        show(say(job.error));
        return false;
      }
    }
  }

  function row(demo) {
    const shareButton = button('Share', 'btn btn-secondary btn-sm my-demo-share-btn', `Share ${demo.site}`);
    shareButton.setAttribute('aria-expanded', 'false');
    const del = button('Delete', 'btn btn-danger-outline btn-sm', `Delete ${demo.site}`);
    const line = el('p', { className: 'my-demo-progress', role: 'status' });
    const created = demo.created ? new Date(demo.created).toLocaleDateString() : '';
    const meta = [templateTitle(demo.template), demo.customerSite ? plainHost(demo.customerSite) : '', created].filter(Boolean).join(' · ');
    const li = el(
      'li',
      { className: 'my-demo' },
      el(
        'div',
        { className: 'my-demo-head' },
        el('div', { className: 'my-demo-title' }, el('h3', { textContent: demo.site }), el('p', { className: 'my-demo-meta', textContent: meta })),
        el('div', { className: 'my-demo-actions' }, shareButton, del),
      ),
      el(
        'p',
        { className: 'my-demo-links' },
        link(demo.previewUrl, 'Preview'),
        link(demo.liveUrl, 'Live'),
        link(demo.daUrl, 'Edit in DA'),
        link(demo.repoUrl, 'GitHub'),
      ),
      line,
    );
    shareButton.textContent = demo.shared ? `Shared (${demo.shared})` : 'Share';
    shareButton.classList.toggle('is-shared', !!demo.shared);
    shareButton.addEventListener('click', () => {
      const open = li.querySelector('.my-demo-share');
      if (open) {
        open.remove();
        shareButton.setAttribute('aria-expanded', 'false');
        return;
      }
      shareButton.setAttribute('aria-expanded', 'true');
      li.append(sharePanel(demo, shareButton));
    });
    del.addEventListener('click', async () => {
      if (!await confirmDelete(demo.site)) return;
      shareButton.disabled = true;
      del.disabled = true;
      li.querySelector('.my-demo-share')?.remove();
      li.classList.add('is-deleting');
      deleting += 1;
      version += 1;
      const deleted = await remove(demo, line);
      deleting -= 1;
      if (deleted) {
        demos = demos.filter((d) => d.site !== demo.site);
        li.remove();
        showCount();
        return;
      }
      li.classList.remove('is-deleting');
      shareButton.disabled = false;
      del.disabled = false;
    });
    return li;
  }

  return {
    /** Says why the demos can't be listed (not signed in, not allowed). */
    unavailable(text) {
      // a list still on its way is dropped, one already drawn is taken away
      version += 1;
      demos = [];
      list.replaceChildren();
      showCount();
      status.hidden = false;
      status.textContent = text;
    },
    /** Loads the caller's demos and draws them. */
    async load() {
      if (deleting) return;
      version += 1;
      const asked = version;
      status.hidden = false;
      status.textContent = 'Loading…';
      try {
        const [{ clones }] = await Promise.all([call('clones', 'GET'), templatesReady()]);
        if (deleting || asked !== version) return;
        demos = clones;
        list.replaceChildren(...demos.map(row));
        showCount();
      } catch (e) {
        if (asked !== version) return;
        status.textContent = `Couldn't load your demos: ${say(e.message)}`;
      }
    },
  };
}
