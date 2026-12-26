# CloneIt worker

The worker behind CloneIt (`tools/cloneit/`) at `https://demo.bbird.live/cloneit/`. It does the whole clone,
and deletes demos; other apps can call the same API ([`workers/API.md`](../API.md)). For what CloneIt does and how to use the page, see
[`tools/cloneit/README.md`](../../tools/cloneit/README.md).

| File | What |
|---|---|
| `index.js` | Routes and sign-in (IMS token check) |
| `clone.js` | The clone steps |
| `platform.js` | Every call to AEM and DA: `helix5` (Admin API and DA) and `hlx6` (Helix 6 Source Bus) |
| `admin.js` | The delete steps, and the Demo Admin list of demos |
| `clone-job.js` | `CloneJob` Durable Object that runs a clone or delete to the end |
| `org-config.js` | `OrgConfig` Durable Object: every change the worker makes to the org's DA permissions sheet, one at a time |
| `templates.js` | The template sites, from the DA sheet `scdemos/demo-registry/templates` |
| `wrangler.toml` | Settings: `IMS_CLIENT_IDS`, `ALLOWED_ORIGINS`, `GITHUB_TEAM`, … |

## API

The calls other apps use (create, follow and delete a demo) are documented with Access's in
[`workers/API.md`](../API.md).

## Templates

A demo is made from a template site: its repo `scdemos/<template>`, its DA content and config, and its AEM site
config. The templates are the rows of the DA sheet `scdemos/demo-registry/templates` (`site`, `title`,
`description`, `status`, `skip`); only demo admins can edit it, since it decides what may be copied. The first live row
is the default. CloneIt lists `title` in its template choice and shows the picked template's `description` under
it, so the description is the place for what someone should know before cloning (e.g. what doesn't work on that
template yet). `status` `test` keeps a template to demo admins (listed and cloneable only for them); blank or
`live` is for everyone CloneIt lets in: Adobe people, and partners or anyone else once `PUBLIC_ACCESS` lets them
in (see [API.md](../API.md#people-outside-adobe)). `skip` lists the template's paths a clone leaves out, comma-separated and from the
template's root (`/de, /en/internal, /en/old-page, /en/products.json`): a folder with everything in it, a
page (without `.html`), or another file (with its extension). `/drafts` and
`/demo-docs` are always left out. A clone keeps the list it started with, also when it's run again.
Every row is protected: no demo can take its name, and it is never deleted. The worker reads the sheet with the
technical account and keeps it for a minute.

To add a template site `<t>`:

1. Make `scdemos/<t>` a GitHub template repository and add it to AEM Code Sync.
2. Give its AEM site config the technical account's roles (as `demo` has), so the worker can read it.
3. Put its content and DA config in `scdemos/<t>/`, and add a DA permissions row `/<t>/+**` (`write`) for the
   groups who maintain it. Requesters never get write on it: CloneIt adds them to its shared read rows (below).
4. Add the row to the sheet with `status` `test`, and try it as a demo admin: open CloneIt (and Demo Admin) with
   `?templates=test` to see it in the template choice, or call `POST /cloneit/clones` with `"template": "<t>"`;
   then delete the test demo. Without that parameter, and for everyone else, nothing changes.
5. Clear `status` (or set it to `live`). CloneIt shows everyone a template choice once two or more are live.

A template whose content is in the Helix 6 Source Bus (`demo-hlx6`) makes Helix 6 demos: each gets its own Source
Bus site and a repo made from the one the template's site config names (`scdemos/demo`, so step 1 is that repo).
The site config's roles decide who edits and who reads: the requester and the template's admins are the demo's
admins, and the requester joins the template's `view` role, which matches a DA template's shared read rows (read its
content and config, nothing more). A requester the role takes in already isn't added again: `demo-hlx6` lists
`*@adobe.com`, so only people outside Adobe are. People outside Adobe who sign in to look around before they clone
(`POST /cloneit/browse`) get the template's read rows and its `view` role too: EW still reads a Helix 6 site's
comments and library sources through DA, which checks the rows first. A viewer of a Helix 6 demo gets the demo's
`view` role besides the read rows, and loses both when the share is removed. The template's editor config
(`editor.da` in its site config) comes along, the pages its content overlay makes don't.

Demo Admin deletes Helix 6 demos too. The Helix 6 API's bulk jobs unpublish and unpreview everything under `/`, so
there's no scan. They leave out the redirects and metadata sheets, which the delete removes one by one first, and
`/.helix/` and `/.snapshots/`. The Source Bus content goes to its trash, and then the trash is emptied. Some things
stay: the versions the Source Bus keeps of each deleted file, the images in the media bus, and the requester's
place in the template's `view` role (like the read rows of a DA template). The redirects on live and any snapshots stay too, and a later
demo with the same name gets them back: it has the same content bus. Unpublishing the redirects sheet doesn't
remove the redirects on Helix 6 (`live/unpublish.js` passes the request where the partition name belongs), and the
bulk job keeps every redirect it finds.

## How a job runs

Changes to the org's DA permissions sheet (a clone adding its requester, a delete removing a demo's rows) go
through one `OrgConfig` Durable Object, one after another. DA has no conditional write for config, so two jobs
writing at once could each write back the other's old copy. Hand edits in DA can still overlap with a job,
and so can a branch Preview's jobs: each Preview has its own Durable Objects but writes the same sheet.

A clone or a delete runs in a Durable Object per site name (`CloneJob`, `workers/cloneit_token/clone-job.js`), one slice per
alarm, with retries, so the two can't overlap. A delete runs the steps in `admin.js`, one per slice. The site config and DA config are created right after the repo, so code sync runs while the
content is copied; folders are listed and files copied 8 at a time. The steps are in `clone.js`; every call to AEM goes through `platform.js`, the
template's platform: `helix5` (Admin API and DA) or `hlx6` (Helix 6 API, `api.aem.live`, content in the Source Bus).

On Helix 6 each file is read from the template and written to the demo, with links to the template pointed at the
demo. The Helix 6 API allows 10 requests a second per site, so the worker sends 4 and slows down near the limit.
When the API refuses (429) or fails for now (5xx), the job waits and tries again; after 3 minutes without getting
anywhere, the copy stops and the demo is done but incomplete (`copyStopped`), other steps fail (`rate_limited`).

## APIs Used

The worker makes these calls during a clone, with the technical account:

| API | Endpoint | Purpose |
|-----|----------|---------|
| DA Admin | `GET /source/scdemos/demo-registry/templates.json` | The template sites (cached a minute) |
| DA Admin | `GET /config/scdemos/{template}/` | Fetch baseline repo config |
| DA Admin | `POST /config/scdemos/{site}/` | Create config for new site |
| DA Admin | `GET /list/scdemos/{template}/{path}` | Discover all files recursively |
| DA Admin | `POST /copy/scdemos/{template}/{path}` | Copy each file to new site folder |
| AEM Admin | `GET /config/scdemos/sites/{template}.json` | Fetch baseline site config |
| AEM Admin | `PUT /config/scdemos/sites/{site}.json` | Create the site config (code = own repo, content = DA folder) |
| AEM Admin | `GET /config/scdemos/sites/{template}/content/query.yaml` | Fetch baseline index config |
| AEM Admin | `PUT /config/scdemos/sites/{site}/content/query.yaml` | Create index config (or `POST` if 409 = update) |
| AEM Admin | `POST /code/scdemos/{site}/main/*`, `GET …/scripts/aem.js` | Own repo: full code sync, then wait until code is served |
| AEM Admin | `POST /preview|live/scdemos/{site}/main/*`, `GET /job/…/details` | Bulk preview + publish of every copied path |
| Helix 6 API | `GET /scdemos/sites/{template}/source/{path}/`, `GET …/source/{path}` | Helix 6: list and read the template's files |
| Helix 6 API | `POST /scdemos/sites/{site}/source/{path}` | Helix 6: write each file to the demo (images are fetched and stored by the API) |
| Helix 6 API | `POST /scdemos/sites/{site}/preview/` and `…/live/` (`forceAsync`), `GET …/jobs/{topic}/{job}/details` | Helix 6: bulk preview + publish |
| AEM Admin | `GET/POST /config/scdemos/sites/{template}/access/admin/role.json` | Helix 6: add the requester (or someone outside Adobe who looks around first) to the template's `view` role |
| DA Admin | `GET/POST /source/scdemos/demo-registry/demos.json` | Registry row (best effort) |
| CloneIt worker | `POST …/whoami` | Verifies the signed-in user; tells the UI whether demo creation is enabled |
| CloneIt worker | `POST …/clones`, `GET …/clones/<site>`, `DELETE …/clones/<site>` | Starts a clone or delete and reports its progress (see [`workers/API.md`](../API.md)) |
| CloneIt worker | `POST …/admin/clones` | Demo admins: the CloneIt demos and how many people each is shared with, for Demo Admin |
| CloneIt worker | `GET …/admin/partners`, `DELETE …/admin/partners/<email>` | Demo admins: who left the partners sheet with read on a template, and taking it back (see [`workers/API.md`](../API.md#taking-a-partners-access-back)) |
| CloneIt worker | `POST …/standalone` | Own repo: create `scdemos/<site>` from the default template's repo, add it to the AEM Code Sync installation (auto-discovered), make the requester's GitHub user admin, grant `GITHUB_TEAM` push (if set) |
| CloneIt worker | `POST …/permissions` | Appends `/<site>/CONFIG` and `/<site>/**` (`write`, the caller's email from their IMS token) to the org's DA permissions sheet, and adds the email to the template's shared `read` rows for `/<template>/CONFIG` and `/<template>/+**` (made by the first requester, comment `CloneIt: people who cloned this template can browse it (read only)`), for everyone, Adobe or not: nobody gets write on the template by cloning it. Never to the org's `CONFIG` row: whoever can write that can rewrite every permission. Only for a demo the caller requested: the repo `scdemos/<site>` that `/standalone` created (topic `customer-demo`, description ending `(requested by <email>)`); never the template. Needs `GITHUB_PROVISION_TOKEN`. Appends at the end of the sheet and re-reads to check (if two writes overlap, the last one wins); rows already there aren't duplicated |
| CloneIt worker | `POST …/` | Readiness ping (the technical account's token never leaves the worker) |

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
CloneIt copies the template's (e.g. `scdemos/demo`'s) `@techacct.adobe.com` role entries into each new site config.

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
- A Preview takes back template access (`DELETE …/admin/partners/<email>`) only from addresses that start with `ci-`: the read
  rows and roles it changes are production's. Someone outside Adobe who opens the Access app with
  `?cloneit=<branch>` does get the read on the live templates (`POST …/browse`), whatever their address.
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
