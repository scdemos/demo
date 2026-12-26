# Demo APIs

How another app (a Glass, a script) gives people demo access, creates CloneIt demos and deletes them. The
access page, CloneIt and Demo Admin use these same calls.

Base URL: `https://demo.bbird.live`

| Call | What it does | Who may call |
|---|---|---|
| `POST /access/request` | Give the signed-in person demo access | Any Adobe account |
| `POST /access/whoami` | The signed-in person's email and name | Any Adobe account |
| `POST /access/status` | Whether a GitHub user is in the demo's team yet (read only) | Any Adobe account |
| `GET /cloneit/templates` | The sites a demo can be made from | Any Adobe account |
| `GET /cloneit/names/<site>` | Whether a demo name is free for the signed-in person (read only) | Any Adobe account |
| `POST /cloneit/clones` | Create a demo | Members of the demo's GitHub team |
| `GET /cloneit/clones` | The signed-in person's own demos | Any Adobe account |
| `GET /cloneit/clones/<site>` | Follow a create or delete | Whoever started it (and, for a delete, the demo's requester) |
| `DELETE /cloneit/clones/<site>` | Delete a demo | The person who requested it, or a demo admin |
| `POST /cloneit/browse` | People outside Adobe: read on the live templates, to look around before cloning | People `PUBLIC_ACCESS` lets in |
| `GET /cloneit/clones/<site>/share` | Who a demo is shared with | The person who requested it, or a demo admin |
| `PUT /cloneit/clones/<site>/share` | Share a demo as editor or viewer, or change someone's role | The person who requested it, or a demo admin |
| `DELETE /cloneit/clones/<site>/share/<email>` | Stop sharing a demo with someone | The person who requested it, or a demo admin |
| `GET /cloneit/admin/partners` | Who left the partners sheet and can still read a template | Demo admins |
| `DELETE /cloneit/admin/partners/<email>` | Take that access back | Demo admins |

## Signing in

Every call sends the signed-in person's own Adobe IMS access token: `Authorization: Bearer <token>`. The
workers check it with IMS and take the person's email from it, never from the request, so an app always acts
as the person who is signed in. Only `adobe.com` accounts are accepted, unless CloneIt is opened up (below).

To let a new app in, an admin adds its IMS client id to `IMS_CLIENT_IDS` in both
[`access/wrangler.toml`](access/wrangler.toml) and [`cloneit_token/wrangler.toml`](cloneit_token/wrangler.toml)
(today DA's `darkalley`, livedemos.adobe.com's `live-demo-system`, and `lds-Copilot` for dev.livedemos.adobe.com and
stage.livedemos.adobe.com). An app that calls from a browser also needs its origin in `ALLOWED_ORIGINS` there (today
the demo site and `https://livedemos.adobe.com` with its dev and stage hosts). A server
sends no `Origin` and needs only the token.

### People outside Adobe

CloneIt's `PUBLIC_ACCESS` setting ([`cloneit_token/wrangler.toml`](cloneit_token/wrangler.toml)) opens the
CloneIt calls to people with any Adobe account (an Adobe ID, or another company's Enterprise or Federated ID):

| `PUBLIC_ACCESS` | Who may call CloneIt |
|---|---|
| `off` | `adobe.com` only |
| `partners` (today) | also the people in the partners sheet (below) |
| `on` | anyone with an Adobe account |

Adobe people keep everything they have in every mode. Changing the mode is a config change and a redeploy.

The partners are the DA sheet `scdemos/demo-registry/partners`, next to the templates: one row per partner,
with an email (`jane@gmail.com`) or a whole domain (`@partnerco.com`) in a `partner` column. Other columns
(who, why, until when) are notes. Only demo admins can edit it, and the worker picks changes up within a
minute, with no deploy. With no sheet, nobody outside Adobe is let in; when DA can't be read, their calls answer
`503 partners_read_failed_<status>`.

For people outside Adobe (`"audience": "external"` in
`POST /cloneit/whoami`):

- Their Adobe account must have a verified email (`403` `email_not_verified` otherwise).
- They see and clone the live templates in the templates sheet, like Adobe people (never ones in `test`).
- `githubUser` is optional. With one, GitHub invites them to maintain their demo's repo (code, branches,
  issues; not its settings or secrets). Without one, the repo stays public and they edit the demo in DA.
- They write their demo only (`/<site>/CONFIG` and `/<site>/**`), never the template. They can read the
  template they cloned, its content and its config (`/<template>/+**`, `/<template>/CONFIG`), to see how it's
  built: one shared read row per path in the permissions sheet, marked as CloneIt's, lists them. On a Helix 6
  template (`demo-hlx6`) its site config's `view` role does that instead. They keep it after deleting their demo,
  until a demo admin [takes it back](#taking-a-partners-access-back) once they're off the partners sheet.
  Adobe people get exactly the same when they clone: cloning never gives write on the template.
- Demo access (`/access/*`, the GitHub team and Admin Console) stays `adobe.com` only; they don't need it to clone.
  The Access app is still their first step: it asks CloneIt who they are and, for them, calls
  `POST /cloneit/browse`, which gives them read on every live template (`{ "audience", "templates", "joined" }`;
  `joined` has the paths and `<template>: view` for a Helix 6 template's `view` role; nothing for Adobe people)
  before they clone.
- This is about using CloneIt. A demo can be shared (`PUT …/share`) with anyone, let in or not.

#### Taking a partner's access back

Taking someone off the partners sheet keeps them out of CloneIt within a minute, but not out of the templates they
could read already. A demo admin takes that back, in Demo Admin's dashboard or with two calls:

- `GET /cloneit/admin/partners` answers `{ "left": [{ "email", "access" }] }`: the people outside Adobe who aren't on the
  sheet anymore, by email or domain, and have template access recorded as CloneIt's (below). `access` has what will go: the
  paths of the shared read rows, and `<template>: view` for a Helix 6 template's `view` role.
- `DELETE /cloneit/admin/partners/<email>` removes that person's entries and answers `{ "email", "removed" }`. A call
  that failed halfway can be sent again: it does the rest.

CloneIt's access is what its own read rows list, and a `view` entry of someone those rows or the demo registry name
for that template. Other entries stay: `*@adobe.com`, Adobe people and technical accounts, groups, other rows and
roles, demos they made, and shares. A `view` entry also stays when a row that isn't CloneIt's lets the person read
that template or the whole org; if that row goes later, take the entry out by hand. A role doesn't record who added an
entry, so a `view` entry someone had by hand before they looked around as a partner counts as CloneIt's, and one from
a clone that couldn't write its registry row isn't recognized.

A clone that was already running when its requester left still gives them the read on its template when it finishes: they
are listed again then.

Nothing is removed while `PUBLIC_ACCESS` isn't `partners` (`409` `partners_sheet_not_used`), for a current partner
(`409` `still_a_partner`), or when the sheet can't say who is one (`503`): `partners_read_failed_<status>`, or
`partners_sheet_missing`, `partners_sheet_unreadable`, `partners_sheet_incomplete`, `partners_sheet_empty` and
`partners_sheet_invalid_row` (a row with something in it but no valid email or `@domain` in `partner`). A template in
their read rows without a site config stops the removal too (`502` `template_config_missing: <template>`). A branch
Preview only takes `ci-` addresses (`403` `email_needs_prefix`).

Errors are always `{ "error": "<code>" }`. On every call: `401` `sign_in_required` (no token),
`token_not_accepted` (the app's client id isn't listed), `token_invalid` (expired); `403` `user_not_allowed`
(not an Adobe account, or not let in by `PUBLIC_ACCESS`), `origin_not_allowed` (browser origin not listed); `502`
`ims_profile_failed_<status>` (IMS didn't answer; try again).

## 1. Demo access

People need demo access (GitHub team `sc-team` and DA write on the demo) before they can create demos.

```bash
curl -X POST https://demo.bbird.live/access/request \
  -H "Authorization: Bearer $IMS_TOKEN" -H "Content-Type: application/json" \
  -d '{"githubUser":"octocat"}'
```

Answers `{ email, steps: [{ step, ok, … }] }`: each step (GitHub team, Admin Console group) and whether it
worked. People not yet in the scdemos GitHub org get an invitation email first (`"state": "pending"`), and
can create demos once they accept it. Safe to call again.

To know when they have accepted, ask for the GitHub user's state. It only reads, so it can be polled:

```bash
curl -X POST https://demo.bbird.live/access/status \
  -H "Authorization: Bearer $IMS_TOKEN" -H "Content-Type: application/json" \
  -d '{"githubUser":"octocat"}'
```

Answers `{ "github": "active" }` (in the team: ready to create demos), `"pending"` (invitation not accepted
yet) or `"none"` (not invited: use the request above). Errors: `400` `invalid_github_user`.

## 2. Create a demo

Whether a name is free, before creating the demo (it changes nothing):

```bash
curl https://demo.bbird.live/cloneit/names/acme -H "Authorization: Bearer $IMS_TOKEN"
```

```json
{ "site": "acme", "available": true }
```

When it isn't, `reason` says why, with the same codes `POST /cloneit/clones` would answer:
`invalid_site_name`, `site_name_is_template`, `site_name_reserved`, `site_name_needs_prefix`,
`clone_in_progress`, `delete_in_progress`, `site_exists` (another AEM site), `da_folder_exists`,
`repo_exists_not_a_demo`, `repo_owned_by_someone_else`, `unknown_template` (the person's own failed run, whose
template is no longer offered), and `already_yours` (the person's own finished demo: a create gives it back). `"resumes": true` means a create picks up the person's
own earlier run of that name (its repo, or the content a failed run copied). A name can still be taken between
this check and the create, which checks again.

The sites a demo can be made from:

```bash
curl https://demo.bbird.live/cloneit/templates -H "Authorization: Bearer $IMS_TOKEN"
```

```json
{ "templates": [{ "site": "demo", "title": "Demo site", "description": "Frescopa coffee: …", "status": "live" }] }
```

The first live one is the default. Show a choice only when there's more than one. Demo admins edit the list
in DA, in the sheet `scdemos/demo-registry/templates` (columns `site`, `title`, `description`, `status`).
A template with `status` `test` is for trying a new one before everyone gets it: it's listed only with
`?include=test` and only for demo admins (`GET /cloneit/templates?include=test`), and only demo admins can clone
from it (`"template": "<site>"`); for anyone else it doesn't exist (`unknown_template`).

```bash
curl -X POST https://demo.bbird.live/cloneit/clones \
  -H "Authorization: Bearer $IMS_TOKEN" -H "Content-Type: application/json" \
  -d '{"site":"acme","githubUser":"octocat","customerSite":"https://www.acme.com"}'
```

- `site`: the demo's name (lowercase letters, numbers and dashes).
- `githubUser`: the person's GitHub username. It must be in the demo's GitHub team; they become admin of the
  new repo `scdemos/<site>`. Optional for people outside Adobe, who are invited to maintain it instead.
- `template` (optional): the `site` of a template from the list above. Leave it out for the first one.
- `customerSite` (optional): the customer's website, shown in CloneIt's AI prompt.
- `preview` (optional, default `true`): preview every copied page and asset (`aem.page`). `false` skips the bulk
  preview and the publish, the slowest step. The demo then ends with `result.publish` `{ "skipped": true }`, and
  the app previews and publishes `result.contentPaths` itself when it needs to (the demo's pages, plus the
  redirects sheet's source paths, so redirects work on preview).
- `publish` (optional, default `true`): publish what was previewed (`aem.live`). `false` previews only; the demo
  ends with `result.publish` `{ previewed, published: 0, failed, publishSkipped: true }`. Publishing needs the
  preview, so `"preview": false` with `"publish": true` is refused (`publish_needs_preview`).

Answers `202` with the job's status (below), which names its `template`, its `platform` (`hlx6` when the template's
content is in the Helix 6 Source Bus, else `helix5`), the template paths it `skip`s, and whether it will `preview` and `publish`. Errors: `400` `invalid_site_name`,
`site_name_is_template` (any template's name), `unknown_template`,
`site_name_reserved`, `github_user_required`, `invalid_customer_site`, `invalid_preview`, `invalid_publish`, `publish_needs_preview`; `403`
`github_user_not_in_team_<team>` with `signUpUrl`, the access page where they join (or use step 1); `409`
`site_exists`, `da_folder_exists`, `clone_in_progress` or `delete_in_progress` (with `job` when it's yours);
`502` `template_config_read_failed`; `503` `templates_not_configured` (no template sheet, or no rows in it).
Calling again after your own failed run picks it up under the same name.

## 3. Follow it

```bash
curl https://demo.bbird.live/cloneit/clones/acme -H "Authorization: Bearer $IMS_TOKEN"
```

Poll every few seconds while `status` is `running`:

```json
{ "action": "clone", "site": "acme", "status": "running", "phase": "copy", "percent": 31,
  "message": "en/index.html", "count": "112 / 310", "recent": ["…"], "lines": 140, "requester": "sc@adobe.com" }
```

`recent` holds the latest progress lines and `lines` counts all of them, so an app can show each line once.
`status` ends as:

- `done`, with `result`. For a create: `previewUrl`, `liveUrl`, `daUrl`, `repoUrl`, `codeSynced`, `daConfigCopied`,
  `queryIndex`, `publish` (`{ previewed, published, failed }`, with `publishSkipped: true` when only previewed;
  `{ skipped: true }`; or `{ error }`), `copyFailed`,
  `permissions`, `contentPaths`; on Helix 6 also `copyStopped` and `overlaySkipped`.
  For a delete: see below.
- `failed`, with `error` (e.g. `code_sync_not_added`, `no_content`, `rate_limited`, `repo_owned_by_someone_else`,
  `unpublish_failed`) and `details`.

Anyone else gets `404`.

## 4. Delete a demo

```bash
curl -X DELETE https://demo.bbird.live/cloneit/clones/acme -H "Authorization: Bearer $IMS_TOKEN"
```

The person who requested the demo can delete it, and so can demo admins (people who can write the whole
scdemos org in DA). The worker records the requester, with the repo's GitHub id, when their clone creates the repo; demos without
that record (made before this existed, or whose repo was picked up from an earlier run) can be deleted by demo
admins only. It answers `202` with a job (`"action": "delete"`) that you follow like a create, at the
same URL. Each step adds a line to `recent` saying what went:

```
Found 183 pages
Unpublished 183 pages
Unpreviewed 190 pages
Removed permissions for /acme/CONFIG, /acme/**
Deleted its content in DA
Deleted the site
Deleted the GitHub repo scdemos/acme
Marked it deleted in the demo registry
acme is deleted
```

A Helix 6 demo starts with `No scan needed on Helix 6` instead of `Found …`, and its content line is
`Deleted its content in the Source Bus`.

When it's `done`, `result` lists the same: `{ unpublished, unpreviewed, permissionsRemoved, content, site, repo, registry }`.
The demo registry (`demo-registry/demos.json`) is a log: the demo's row stays, dated in a `deleted` column.

Anything already gone (deleted by hand, or by an earlier delete that stopped) is skipped, and the delete goes on
with the rest: `The site was already gone`, `The GitHub repo was already gone`, and so on. That includes the
GitHub repo: without it, the demo's row in the registry (not dated `deleted`) shows it's a CloneIt demo, and
demo admins can delete what's left of it.
If pages fail to unpublish or unpreview, it stops with `unpublish_failed` or `unpreview_failed` before
deleting anything for good; deleting again starts over safely. When the Helix 6 API refuses requests (429) or
fails for now (5xx), the delete waits and tries again, and stops with `rate_limited` after 3 minutes of that. While a delete runs, calling `DELETE` again
answers `409 delete_in_progress` with the `job`, so the one who started it can pick up following it. The demo's requester can follow a delete a demo admin
started.

A delete also stops (`repo_changed`) if the demo's GitHub repo is replaced by another one while it runs, or if a
repo of that name shows up while a delete that started without one runs.

Errors: `400` `invalid_site_name`; `403` `demo_admins_only` (neither the requester nor a demo admin),
`site_is_protected` (a template), `not_a_cloneit_demo`; `409` `clone_in_progress`, `delete_in_progress`,
`content_source_not_the_demo_folder`, `code_not_the_demo_repo` (sites not set up like a CloneIt demo are
never deleted).

## 5. List your demos

```bash
curl https://demo.bbird.live/cloneit/clones -H "Authorization: Bearer $IMS_TOKEN"
```

```json
{ "clones": [{ "site": "acme", "template": "demo", "customerSite": "https://www.acme.com",
  "created": "2026-12-08T10:00:00.000Z", "previewUrl": "https://main--acme--scdemos.aem.page/",
  "liveUrl": "https://main--acme--scdemos.aem.live/", "daUrl": "https://da.live/#/scdemos/acme",
  "repoUrl": "https://github.com/scdemos/acme", "shared": 2 }] }
```

The demos the signed-in person created, newest first, from the demo registry (`demo-registry/demos.json`, a row
per demo CloneIt created; a deleted one is dated `deleted` there and isn't listed). A demo appears once its
create is `done`. `shared` is how many people the demo is shared with (left out when the permissions sheet can't be
read). Demo admins see every demo in Demo Admin.

## 6. Share a demo

The person who requested a demo can let other people work on it, as an editor or a viewer:

```bash
curl -X PUT https://demo.bbird.live/cloneit/clones/acme/share -H "Authorization: Bearer $IMS_TOKEN" \
  -H "Content-Type: application/json" -d '{"email":"ann@adobe.com","role":"editor","githubUser":"ann-gh"}'
```

```json
{ "site": "acme", "email": "ann@adobe.com", "role": "editor", "githubUser": "ann-gh", "github": { "ann-gh": "invited" } }
```

| Role | DA (`/acme/CONFIG` and everything in `/acme`) | Preview and publish | GitHub `scdemos/acme` |
|---|---|---|---|
| `editor` | write | yes (site roles `author` and `publish`) | push, when `githubUser` is given |
| `viewer` | read (on a Helix 6 demo also the site role `view`) | no | none |

- `githubUser` is for editors only. GitHub sends them an invite they have to accept; `github` says what happened:
  `invited`, `push` (they had access already), `admin_already` (an admin, e.g. the requester's own account, is
  never changed) or `failed_<status>`. A GitHub failure doesn't undo the share; send the same call again.
- Sending it again for the same person changes their role: making an editor a viewer takes away their roles and
  their GitHub access (and an invite they haven't accepted), and `github` says `removed` for that user. Access they
  have through the scdemos org or a team (members of the demo's GitHub team have push on every demo repo) isn't
  the share's: `github` then says `team_access_kept`.
- One person's email at a time (no wildcards or whole domains), not the requester's own. It can be anyone's, in or
  outside Adobe, whatever `PUBLIC_ACCESS` says: they get this demo only, and can't use CloneIt or share it on
  because of it. They need an Adobe account with that email to open it in DA. There's no limit on how many people
  a demo is shared with. A GitHub account can be given to one person per demo.
- Taking GitHub access away comes first: if GitHub doesn't confirm it, the call answers `502
  github_access_not_removed_<status>` and changes nothing, and the same call again finishes it.
- Preview and publish: demos created before sharing existed let any `*@adobe.com` preview and publish. On those,
  a viewer can't edit in DA but could still republish what's there with Sidekick. Newer demos allow only the
  requester and their editors.

Who it's shared with:

```bash
curl https://demo.bbird.live/cloneit/clones/acme/share -H "Authorization: Bearer $IMS_TOKEN"
```

```json
{ "site": "acme", "requester": "sc@adobe.com", "shares": [
  { "email": "ann@adobe.com", "role": "editor", "githubUser": "ann-gh" },
  { "email": "bob@adobe.com", "role": "viewer", "githubUser": "" }] }
```

Stop sharing (DA rows, site roles and GitHub access go):

```bash
curl -X DELETE https://demo.bbird.live/cloneit/clones/acme/share/ann%40adobe.com -H "Authorization: Bearer $IMS_TOKEN"
```

The shares are rows in the org's DA permissions sheet, kept together: editors are added to the requester's
`write` rows for `/acme/CONFIG` and `/acme/**` (the comment notes each editor's GitHub user), and viewers share one
`read` row for each. Older one-person rows are folded in on the next change. Deleting the demo removes them along
with the site and the repo.

Errors: `400` `invalid_email`, `invalid_role`, `github_user_only_for_editors`, `invalid_github_user`,
`cannot_share_with_requester`; `403` `not_demo_requester`, `site_is_protected`,
`not_a_cloneit_demo`; `409` `repo_gone`, `site_config_gone`, `github_user_shared_with_someone_else`,
`content_source_not_the_demo_folder`, `code_not_the_demo_repo`; `502` `github_access_not_removed_<status>`.
