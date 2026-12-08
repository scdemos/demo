# CloneIt

Create a demo from the **scdemos demo site** (`scdemos/demo`: content and code) in one run. Every demo
gets **its own repo** `scdemos/<site>` (created from `scdemos/demo`, added to AEM Code Sync, you as admin)
and **its own DA folder**, so it can be demoed as is and customized later (content and code) with the
`customer-demo` AI skill. CloneIt shows that prompt and an "Open in VS Code" link at the end.

CloneIt copies all of the demo site's content except the top-level `drafts` and `demo-docs` folders (so `/en`, `/de`, `/media`, … all come along), **all DA config sheets** (`scdemos/demo` references rewritten; publish
approvers set to you), the AEM site config (you as admin, `*@adobe.com` author/publish), the query
index config, then **preview and publish everything automatically** and add a row to the demo
registry (`da.live/#/scdemos/demo-registry`, sheet `demos.json`).

## What It Does

CloneIt creates the new demo by (code sync runs before publishing):

0. **Repository** – the worker creates `scdemos/{site}` from the template repo, adds it to AEM Code Sync and grants access; CloneIt then runs a full code sync and waits until code is served.
2. **Copying DA config** – Fetches every sheet of the template's DA config (library, apps, skills, mcp-servers, prompts, flags, …) via [DA Config GET](https://opensource.adobe.com/da-admin/#tag/Config/operation/getConfig), rewrites template references to the new site, sets `publish-workflow-config` to one `/*` rule with **you** as approver, and creates it via [DA Config POST](https://opensource.adobe.com/da-admin/#tag/Config/operation/createConfig). Skipped if baseline has no config.
3. **Copying DA content** – Recursively copies every file from `scdemos/demo` to the new site folder except the top-level `drafts` and `demo-docs` folders, including hidden per-page asset folders. Uses the [DA List API](https://admin.da.live/list) to discover all files, then the [DA Copy API](https://opensource.adobe.com/da-admin/#tag/Copy) per file (the Copy API does not recurse into folders). A file that fails to copy is listed in the result; the rest still copy. In every copied page and sheet (`.html`, `.json`), links to the template's DA content (`https://content.da.live/scdemos/demo/…`, e.g. images in `/media/`) are pointed at the new site's copy: the template's content needs a sign-in, so the new site couldn't load them.
4. **Creating the AEM site config** – Fetches the baseline configuration from the [AEM Admin API](https://www.aem.live/docs/admin.html#tag/siteConfig/operation/createSiteSite) for the template, points code at the demo's own repo, sidekick, headers, robots (without the template's sitemap host) and public config (template references rewritten, other programs' DAM mappings dropped), sets content to the new DA URL, and creates the site via `PUT /config/{org}/sites/{site}.json` (`POST` on 409, when AEM Code Sync already created a default config). Roles per [AdminAccessConfig](https://www.aem.live/docs/admin.html#schema/AdminAccessConfig): **you** as `admin`, `*@adobe.com` as `author` and `publish`, plus the template's `@techacct.adobe.com` entries so automation keeps working.
5. **Copying query index config** – Fetches the template’s `query.yaml` and writes it with **`PUT`** (create per [IndexConfig](https://www.aem.live/docs/admin.html#schema/IndexConfig)); on **409** conflict, **`POST`** (update). Then **GETs the same URL** (with retries) so you see **copied and verified** when propagation succeeds. If the baseline has no `query.yaml`, CloneIt shows that nothing was copied. If the write fails, the error is shown; if write succeeds but `GET` stays empty, the UI warns with a link to the Admin API URL for manual checks.

6. **Preview + publish** – bulk preview, then bulk publish of every copied path through the Admin API (jobs are polled). If that fails, the result card says so and **Bulk Preview/Publish** remains as the manual fallback.
7. **Edit access** – the worker adds two rows to the org's DA permissions sheet (`da.live/config#/scdemos/`, tab `permissions`): `/<site>/CONFIG` and `/<site>/**`, both `write` for **you**, and adds you to the existing `write` rows for `CONFIG` (org config, so every site config) and `/demo/+**` (the template), so you can edit the demo's content and config without asking an admin. See [Permissions](https://www.aem.live/docs/ew/administering/permissions). Best effort: if it fails, the result card says so.
8. **Registry** – appends who/when/site/customer site to `scdemos/demo-registry/demos.json`.

After a successful clone, use **Copy handoff** to copy a plain-text block (Preview URL, DA content, Code) for email or Slack.

The new site uses `https://content.da.live/scdemos/{sitename}/` as its content source.

### Helix 6 template

Opened from `demo-hlx6` (`da.live/app/scdemos/demo-hlx6/tools/cloneit/cloneit`), CloneIt clones `demo-hlx6` instead of `demo`; opened from any other site it clones `demo`. When the template keeps its content in the Helix 6 source bus (its site config's content source is `sourcebus`, or a `https://api.aem.live/…/source` url, as on `scdemos/demo-hlx6`), the new site gets its own source bus instead of a DA folder (`source.js`):

1. The site config is created first (the source bus answers 404 for a site without one): content source `https://api.aem.live/scdemos/sites/{site}/source` with the template's source type, the template's DA config (a Helix 6 site keeps it in `editor.da`) rewritten as in step 2. Roles: **you** and the template's admins as `admin`, plus the template's `@techacct.adobe.com` entries. There is no `*@adobe.com` `author` or `publish`: on Helix 6 these roles decide who can edit and publish, so every Adobe user could change the demo. To change who manages all Helix 6 demos, change the template's `admin` role. AEM Code Sync gives a new repo a default config with its content in DA, sometimes before CloneIt's (the PUT answers 409) and sometimes right after it. CloneIt replaces that default, and only that one, and checks again after the copy.
2. Every file is read from the template's source bus and written to the new site's (the source bus can't copy across sites), from the browser with your own IMS token: the `admin` role in the new site config lets you write. The same folders are left out as above, and the trash too. Images (`media_…`) point at the template's `aem.page` host when the page is written, so the source bus stores them for the new site; other links to the template's hosts point at the new site. Requests are paced per site: at most 4 at a time and 4 starts per second. The API allows 10 requests per second per site and counts the browser's preflight too, so that's 8. A 429 waits for its `retry-after` (60 s). So does a network error, which is what the browser shows when a preflight gets the 429, unless a GET without a token (no preflight) shows the site isn't in the penalty; then it's retried after 2 to 60 s like a 503. After any retry the rest of the copy runs at half speed, down to one start per second. When 3 files in a row still fail with a 429, a 5xx or no answer after 5 retries, the copy stops and the result lists every file that wasn't copied.
3. Preview and publish go through the Helix 6 API (`POST https://api.aem.live/scdemos/sites/{site}/preview/` and `…/live/`, jobs polled), with your token. Files below dot folders (`.da`, page attachments) aren't previewed. A Helix 6 bulk publish only updates the sitemap index, not the indexes in `query.yaml`, so CloneIt then starts an index job on `/*` (`POST …/index/`).
4. No DA permissions rows: on Helix 6 the site config's roles decide who can edit. Instead of joining the DA `CONFIG` and `/demo/+**` rows, the worker adds you to the template's `author`, `publish` and `config_admin` roles (`HLX6_TEMPLATE` in `wrangler.toml`), so you can edit the template like the rest of the team. Best effort: if it fails, the result card says so. The template itself gives `*@adobe.com` the `view` role, which lets any Adobe user read its source and so run CloneIt.

Code sync, copying `query.yaml` and the registry work as above. CloneIt copies the stored source files, not pages that the template's content overlay generates (such as the `json2html` event pages): the clone gets no overlay, and the result says so. Demo Admin can't delete a Helix 6 demo yet (it only deletes demos whose content is in `content.da.live/scdemos/{site}/`).

**Edit in DA:** `https://da.live/#/scdemos/{sitename}`

## How to Use

**Note:** Sign in to Document Authoring with your Adobe account and open CloneIt from DA (e.g. Sidekick or `da.live/app/scdemos/demo/tools/cloneit/cloneit`); the worker only accepts signed-in `@adobe.com` users. You're made admin of the new site automatically.

1. If CloneIt says demo creation isn't enabled, an admin still has to set `GITHUB_PROVISION_TOKEN` on the worker.
2. Optionally enter the **customer site** URL (e.g. `https://www.acme-investments.com/en`): the **site name** is then suggested from its domain (`acme-investments`) and you can edit it. Without a customer site, type the site name yourself (lowercase, numbers and hyphens, max 50 chars; if it's taken, add e.g. `-2`). CloneIt doesn't read or copy the customer's website; it puts the URL in the ready-to-paste AI prompt shown at the end.
3. Enter your **GitHub username** once (remembered in this browser). It must be an scdemos member; you become admin of the new repo.
4. Click **Create demo** and wait for the progress steps.
5. Open the preview, DA or repo links. To customize it, open the repo (**Open in VS Code**) and paste the prompt CloneIt shows (`/customer-demo <customer site>`) there to make it look like the customer.

---

## App Structure (for maintainers)

### File layout

All CloneIt files live under the project’s `tools/cloneit/` folder:

| File | Role |
|------|------|
| `cloneit.html` | Single-page UI: header, config card (optional customer site, site name, GitHub user), progress, result (with AI handoff), bulk modal, help modal, toast |
| `cloneit.js` | Constants, DA_SDK org-config fetch, validation, worker proxy calls, clone flow, event wiring, init |
| `source.js` | Helix 6 templates: source-bus listing, copy, link rewrites, pacing and retries, bulk jobs (no DOM) |
| `cloneit.css` | Styles (no preprocessor). Scoped by section/component class names. |
| `README.md` | This documentation |

### HTML structure (`cloneit.html`)

- **Header** – Title, subtitle, Help button
- **Config card** – Optional customer site URL, site name (suggested from its domain), GitHub user, live preview URL, Create demo button
- **Progress section** – Shown during clone: phase, progress bar, status text, file list
- **Result section** – Success card (summary list, Bulk Preview/Publish button, Preview/DA/Code links) or error card
- **Bulk modal** – “URLs copied” message and “Open DA Bulk app” button
- **Help modal** – What CloneIt does, naming rules, after-clone steps, bulk flow
- **Toast** – Temporary success/error/info messages

---

## APIs Used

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
| Helix 6 API | `GET /scdemos/sites/{template}/source/{path}` | Helix 6 template: list and read every file (your token) |
| Helix 6 API | `POST /scdemos/sites/{site}/source/{path}` | Helix 6 template: write each file to the new site |
| Helix 6 API | `POST /scdemos/sites/{site}/preview/`, `…/live/`, `GET …/jobs/{topic}/{job}/details` | Helix 6 template: bulk preview + publish |
| CloneIt worker | `POST …/whoami` | Verifies the signed-in user; tells the UI whether demo creation is enabled |
| CloneIt worker | `POST …/standalone` | Own repo: create `scdemos/<site>` from `TEMPLATE_REPO`, add it to the AEM Code Sync installation (auto-discovered), make the requester's GitHub user admin, grant `GITHUB_TEAM` push (if set) |
| CloneIt worker | `POST …/permissions` | Appends `/<site>/CONFIG` and `/<site>/**` (`write`, the caller's email from their IMS token) to the org's DA permissions sheet, and adds the email to the existing `write` rows for `CONFIG` and `/<template>/+**` (skipped when those rows don't exist). Only for a demo the caller requested: the repo `scdemos/<site>` that `/standalone` created (topic `customer-demo`, description ending `(requested by <email>)`); never the template. Needs `GITHUB_PROVISION_TOKEN`. Appends at the end of the sheet and re-reads to check (if two writes overlap, the last one wins); rows already there aren't duplicated. For a clone of the Helix 6 template (`template` in the request equals `HLX6_TEMPLATE`), it adds the caller to that site's `author`, `publish` and `config_admin` roles instead (`POST /config/{org}/sites/{template}/access/admin/role.json`, re-read to check) and writes no DA rows |
| CloneIt worker | `POST …/` | Readiness ping (the technical account's token never leaves the worker) |
| CloneIt worker | `POST …/cloneprocess` | **Helix + DA Admin** clone calls — worker adds the technical account's token and forwards to allowlisted paths only (`/config/{org}/sites/…` and `/code|preview|live|job|status/{org}/{site}/…` on Helix; `/list|copy|source/{org}/…` and site configs `/config/{org}/{site}` on DA; never the org config `/config/{org}/`, which holds the permissions sheet). The browser never stores an API token for those requests. |

## Authentication

- **Backward compatible:** while `LEGACY_COMPAT` is `"true"` (default), requests without an `Authorization`
  header behave like the previous worker (`POST /` returns the technical token, `/cloneprocess` uses the old
  allowlist), so the currently deployed CloneIt page keeps working. Set it to `"false"` once every page
  sends a token: the old behavior gives anyone who fakes an allowed `Origin` an admin token. Only
  `ALLOWED_ORIGINS` get this; origins in `IMS_ONLY_ORIGINS` (the demo-hlx6 pages) always need a token.
- **Who may call (new routes and new paths):** the caller's own Adobe IMS access token (the DA session,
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
# worker: .dev.vars holds the secrets (git-ignored)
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

## References

- [Repoless documentation](https://www.aem.live/docs/repoless)
- [AEM Admin API – Create Site](https://www.aem.live/docs/admin.html#tag/siteConfig/operation/createSiteSite)
- [AEM Admin API – Create Index Config](https://www.aem.live/docs/admin.html#tag/indexConfig/operation/createIndexConfig)
- [DA Admin API – Create Source](https://opensource.adobe.com/da-admin/#tag/Source/operation/createSource)
- [DA Admin API – Get Config](https://opensource.adobe.com/da-admin/#tag/Config/operation/getConfig)
- [DA Admin API – Create Config](https://opensource.adobe.com/da-admin/#tag/Config/operation/createConfig)
