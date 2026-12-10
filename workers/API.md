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

## Signing in

Every call sends the signed-in person's own Adobe IMS access token: `Authorization: Bearer <token>`. The
workers check it with IMS and take the person's email from it, never from the request, so an app always acts
as the person who is signed in. Only `adobe.com` accounts are accepted.

To let a new app in, an admin adds its IMS client id to `IMS_CLIENT_IDS` in both
[`access/wrangler.toml`](access/wrangler.toml) and [`cloneit_token/wrangler.toml`](cloneit_token/wrangler.toml)
(today DA's `darkalley`, livedemos.adobe.com's `live-demo-system`, and `lds-Copilot` for dev.livedemos.adobe.com and
stage.livedemos.adobe.com). An app that calls from a browser also needs its origin in `ALLOWED_ORIGINS` there (today
the demo site and `https://livedemos.adobe.com` with its dev and stage hosts). A server
sends no `Origin` and needs only the token.

Errors are always `{ "error": "<code>" }`. On every call: `401` `sign_in_required` (no token),
`token_not_accepted` (the app's client id isn't listed), `token_invalid` (expired); `403` `user_not_allowed`
(not an Adobe account), `origin_not_allowed` (browser origin not listed).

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
  new repo `scdemos/<site>`.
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
  `permissions`, `contentPaths`; on Helix 6 also `copyStopped`, `overlaySkipped` and `queryIndex.buildError`.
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
  "repoUrl": "https://github.com/scdemos/acme" }] }
```

The demos the signed-in person created, newest first, from the demo registry (`demo-registry/demos.json`, a row
per demo CloneIt created; a deleted one is dated `deleted` there and isn't listed). A demo appears once its
create is `done`. Demo admins see every demo in Demo Admin.
