# CloneIt worker

The worker behind CloneIt (`tools/cloneit/`) at `https://demo.bbird.live/cloneit/`. It does the whole clone,
and other apps can call the same API. For what CloneIt does and how to use the page, see
[`tools/cloneit/README.md`](../../tools/cloneit/README.md).

| File | What |
|---|---|
| `index.js` | Routes and sign-in (IMS token check) |
| `clone.js` | The clone steps |
| `platform.js` | Every call to AEM and DA: the one place to change for Helix 6 |
| `clone-job.js` | `CloneJob` Durable Object that runs a clone to the end |
| `wrangler.toml` | Settings: `IMS_CLIENT_IDS`, `ALLOWED_ORIGINS`, `GITHUB_TEAM`, … |

## Clone API

Any app whose users sign in with Adobe IMS can create a demo the way CloneIt does (CloneIt uses exactly this).
Base URL: `https://demo.bbird.live/cloneit/`. Every call sends the user's IMS access token
(`Authorization: Bearer …`); the token's client id must be in the worker's `IMS_CLIENT_IDS` (DA's `darkalley`
today: add another app's client id there) and the user's email in `ALLOWED_EMAIL_DOMAINS`. Browsers need their
origin in `ALLOWED_ORIGINS`; server-side callers send no `Origin`.

- `POST /clones` with `{ "site": "acme", "githubUser": "octocat", "customerSite": "https://www.acme.com" }`
  (`customerSite` optional) checks the name, the GitHub user's team membership and starts the clone:
  `202` with its status. Optional `"publish": false` skips the bulk preview and publish, which is the slowest
  step: the clone ends once content, configs and code are in place, with `result.publish` `{ "skipped": true }`,
  and the caller previews and publishes `result.contentPaths` when it needs to. CloneIt always publishes. Errors are `{ "error": "<code>" }`: `400` `invalid_site_name`, `site_name_is_template`,
  `site_name_reserved`, `github_user_required`, `invalid_customer_site`, `invalid_publish`; `403` `github_user_not_in_team_<team>`
  (with `signUpUrl`, the Access App where they join the team); `409` `site_exists`, `da_folder_exists`, `clone_in_progress` (with `job`).
  Starting again after a failed run of yours resumes it with the same name.
- `GET /clones/<site>` returns the status of your clone (`404` for anyone else's). Poll it every few seconds:

```json
{ "site": "acme", "status": "running", "phase": "copy", "percent": 31, "message": "en/index.html",
  "count": "112 / 310", "recent": ["…last 20 progress lines…"], "lines": 140, "requester": "sc@adobe.com" }
```

`status` ends as `done` with `result` (`previewUrl`, `liveUrl`, `daUrl`, `repoUrl`, `codeSynced`,
`daConfigCopied`, `queryIndex`, `publish` `{ previewed, published, failed }` or `{ error }`, `copyFailed`,
`permissions`, `contentPaths`), or `failed` with `error` (`code_sync_not_added`, `no_content`,
`repo_exists_not_a_demo`, `repo_owned_by_someone_else`, …) and `details`.

The clone runs in a Durable Object per site name (`CloneJob`, `workers/cloneit_token/clone-job.js`), one slice per
alarm, with retries. The site config and DA config are created right after the repo, so code sync runs while the
content is copied; folders are listed and files copied 8 at a time. The steps are in `clone.js`; every call to AEM goes through `platform.js` (Admin API and DA
today), so Helix 6 (`api.aem.live`, Source Bus) can be added there without changing the steps.

## APIs Used

The worker makes these calls during a clone, with the technical account:

| API | Endpoint | Purpose |
|-----|----------|---------|
| DA Admin | `GET /config/scdemos/demo/` | Fetch baseline repo config |
| DA Admin | `POST /config/scdemos/{site}/` | Create config for new site |
| DA Admin | `GET /list/scdemos/demo/{path}` | Discover all files recursively |
| DA Admin | `POST /copy/scdemos/demo/{path}` | Copy each file to new site folder |
| AEM Admin | `GET /config/scdemos/sites/demo.json` | Fetch baseline site config |
| AEM Admin | `PUT /config/scdemos/sites/{site}.json` | Create the site config (code = own repo, content = DA folder) |
| AEM Admin | `GET /config/scdemos/sites/demo/content/query.yaml` | Fetch baseline index config |
| AEM Admin | `PUT /config/scdemos/sites/{site}/content/query.yaml` | Create index config (or `POST` if 409 = update) |
| AEM Admin | `POST /code/scdemos/{site}/main/*`, `GET …/scripts/aem.js` | Own repo: full code sync, then wait until code is served |
| AEM Admin | `POST /preview|live/scdemos/{site}/main/*`, `GET /job/…/details` | Bulk preview + publish of every copied path |
| DA Admin | `GET/POST /source/scdemos/demo-registry/demos.json` | Registry row (best effort) |
| CloneIt worker | `POST …/whoami` | Verifies the signed-in user; tells the UI whether demo creation is enabled |
| CloneIt worker | `POST …/clones`, `GET …/clones/<site>` | Starts a clone and reports its progress (see [Clone API](#clone-api)) |
| CloneIt worker | `POST …/standalone` | Own repo: create `scdemos/<site>` from `TEMPLATE_REPO`, add it to the AEM Code Sync installation (auto-discovered), make the requester's GitHub user admin, grant `GITHUB_TEAM` push (if set) |
| CloneIt worker | `POST …/permissions` | Appends `/<site>/CONFIG` and `/<site>/**` (`write`, the caller's email from their IMS token) to the org's DA permissions sheet, and adds the email to the existing `write` rows for `CONFIG` and `/<template>/+**` (skipped when those rows don't exist). Only for a demo the caller requested: the repo `scdemos/<site>` that `/standalone` created (topic `customer-demo`, description ending `(requested by <email>)`); never the template. Needs `GITHUB_PROVISION_TOKEN`. Appends at the end of the sheet and re-reads to check (if two writes overlap, the last one wins); rows already there aren't duplicated |
| CloneIt worker | `POST …/` | Readiness ping (the technical account's token never leaves the worker) |
| CloneIt worker | `POST …/cloneprocess` | No longer used by CloneIt (kept for older pages). **Helix + DA Admin** calls — worker adds the technical account's token and forwards to allowlisted paths only (`/config/{org}/sites/…` and `/code|preview|live|job|status/{org}/{site}/…` on Helix; `/list|copy|source/{org}/…` and site configs `/config/{org}/{site}` on DA; never the org config `/config/{org}/`, which holds the permissions sheet). The browser never stores an API token for those requests. |

## Authentication

- **Who may call:** every route but `/products` needs the caller's own Adobe IMS access token (the DA session,
  read with `DA_SDK` and sent as `Authorization: Bearer …`). The worker validates it with IMS, accepts
  only `IMS_CLIENT_IDS` (DA = `darkalley`) and `ALLOWED_EMAIL_DOMAINS` (`adobe.com`). The `Origin`
  check is a browser convenience, not authentication (it can be spoofed outside a browser).
- **What the worker uses:** a technical account (OAuth **client_credentials**: `ADOBE_CLIENT_ID`,
  `ADOBE_CLIENT_SECRET`) for Admin/DA calls, and `GITHUB_PROVISION_TOKEN` (classic PAT of an `scdemos`
  org owner/bot; scopes `repo`, `read:org`, plus `admin:org` only when `GITHUB_TEAM` is set) to create demo repos. Adding a repo to the AEM Code Sync
  installation requires that user token; the installation id is discovered automatically.
  Without `GITHUB_PROVISION_TOKEN`, CloneIt says demo creation isn't enabled yet.
- The browser reads the user's IMS token with **DA_SDK** (`https://da.live/nx/utils/sdk.js`); nothing else is stored.

## Worker setup (admins)

```bash
wrangler secret put ADOBE_CLIENT_ID --config workers/cloneit_token/wrangler.toml
wrangler secret put ADOBE_CLIENT_SECRET --config workers/cloneit_token/wrangler.toml
wrangler secret put GITHUB_PROVISION_TOKEN --config workers/cloneit_token/wrangler.toml   # required to create demos
```
`GITHUB_TEAM` in `wrangler.toml` (`sc-team`) is the demo's GitHub group: the requester must be in it (people join through the access app) and it gets push on every new demo repo
(without it, `scdemos` org membership is checked and only the requester gets access, as admin). The technical account must keep a role on new sites:
CloneIt copies `scdemos/demo`'s `@techacct.adobe.com` role entries into each new site config.

## Local testing

```bash
# .dev.vars holds the secrets (git-ignored)
npx wrangler dev --config workers/cloneit_token/wrangler.toml --port 8797 --var "PATH_PREFIX:" --var "ALLOWED_ORIGINS:https://da.live,http://localhost:3000"
node workers/cloneit_token/index.test.mjs        # offline tests
# app: open CloneIt from DA with ?ref=local&worker=http://localhost:8797
```

## Branch Previews

Every push to a branch that changes `workers/cloneit_token/` runs `.github/workflows/preview-cloneit-token.yaml`: the worker tests, then `wrangler preview`, which deploys the branch's worker as a Cloudflare [Preview](https://developers.cloudflare.com/workers/previews/) at `https://<branch>-demo-cloneit-token.aem-poc-lab.workers.dev/cloneit/`. Production doesn't change until the branch is merged to `main`.

- Open CloneIt or Demo Admin with `?worker=<branch>` (e.g. `https://<branch>--demo--scdemos.aem.page/tools/cloneit/cloneit.html?worker=<branch>`, or from DA with `?ref=<branch>&worker=<branch>`).
- A Preview only creates, grants and deletes sites whose name starts with `ci-` (`SITE_PREFIX` in `[previews.vars]`). It works on the real scdemos org with production's technical account and GitHub token: delete test demos with Demo Admin (`?worker=<branch>`).
- `[previews.vars]` in `wrangler.toml` is a copy of `[vars]` plus `SITE_PREFIX`: Previews don't inherit `[vars]`, so change both.
- Previews get their secrets from the Preview base config, set once by an admin with the production values:

```bash
cd workers/cloneit_token
npx wrangler@4.168.0 preview base-config secret put ADOBE_CLIENT_ID   # also ADOBE_CLIENT_SECRET, ADOBE_SCOPES, COMMERCE_TOKEN, GITHUB_PROVISION_TOKEN
```

  Changes to the base config only reach Previews created afterwards; for an existing one use `wrangler preview secret put <NAME> --name <branch>`.
- Deleting the branch deletes its Preview (from the workflow on `main`). Preview URLs are public, like the production worker's, and take the same requests.

## Tests

```bash
cd workers/cloneit_token && npm install && npm test   # vitest (API, clone steps) and the offline Node tests
```
