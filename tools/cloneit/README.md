# CloneIt

Create a demo from the **scdemos demo site** (`scdemos/demo`: content and code) in one run. Every demo
gets **its own repo** `scdemos/<site>` (created from `scdemos/demo`, added to AEM Code Sync, you as admin)
and **its own DA folder**, so it can be demoed as is and customized later (content and code) with the
`customer-demo` AI skill. CloneIt shows that prompt, the clone command and what to expect at the end; it works the same in any AI coding tool.

CloneIt copies all of the demo site's content except the top-level `drafts` and `demo-docs` folders and any paths the template's row in [the template sheet](../../workers/cloneit_token/README.md#templates) skips (so `/en`, `/de`, `/media`, … come along unless skipped), **all DA config sheets** (`scdemos/demo` references rewritten; publish
approvers set to you), the AEM site config (you as admin; people you share it with as editors get author and publish), the query
index config, then **preview and publish everything automatically** and add a row to the demo
registry (`da.live/#/scdemos/demo-registry`, sheet `demos.json`).

## Manage clones

The **Manage clones** tab lists the demos you made (`GET /clones`), newest first, with their template, customer
site, date and links to preview, live, DA and GitHub. **Share** (or **Shared (X)**) lists who has the demo, and
lets you add anyone as Editor or Viewer (it asks again for an address outside Adobe), change their role or remove them (`/clones/<site>/share`). **Delete**
asks you to type the demo's name, then deletes it and shows each step (`DELETE /clones/<site>`). See
[`workers/API.md`](../../workers/API.md).

## Testing a new template

A template site whose row in the [template sheet](../../workers/cloneit_token/README.md#templates) has
`status` `test` stays hidden from everyone until you set it to `live`. To try it as a demo admin (you have
`write` on `/` in the scdemos DA permissions), add `?templates=test` to the CloneIt URL:

```
https://da.live/app/scdemos/demo/tools/cloneit/cloneit?templates=test
```

The template choice then lists it as "Title (test)". Clone a demo from it, check the demo, and delete the demo
in [Demo Admin](../demo-admin/README.md). Without the parameter, or for anyone who isn't a demo admin, CloneIt
shows only the live templates. Other apps calling the API use `GET /cloneit/templates?include=test` and
`POST /cloneit/clones` with `"template": "<site>"` (see [`workers/API.md`](../../workers/API.md)).

When it works, set its `status` to `live` (or leave it blank). CloneIt lists it for everyone within a minute (reopen CloneIt if it's already open).

A template whose content is in the Helix 6 Source Bus (`demo-hlx6`) makes Helix 6 demos: see
[Templates](../../workers/cloneit_token/README.md#templates).

## What It Does

The worker does the whole clone (`POST /clones`, see [`workers/API.md`](../../workers/API.md)); this page starts it and shows its
progress, so a clone keeps going if you close the tab. The steps (code sync runs before publishing):

0. **Repository** – the worker creates `scdemos/{site}` from the template's repo (the template you pick; the choice shows only when [the template sheet](../../workers/cloneit_token/README.md#templates) has more than one), adds it to AEM Code Sync and grants access; CloneIt then runs a full code sync and waits until code is served.
2. **Copying DA config** – Fetches every sheet of the template's DA config (library, apps, skills, mcp-servers, prompts, flags, …) via [DA Config GET](https://opensource.adobe.com/da-admin/#tag/Config/operation/getConfig), rewrites template references to the new site, sets `publish-workflow-config` to one `/*` rule with **you** as approver, and creates it via [DA Config POST](https://opensource.adobe.com/da-admin/#tag/Config/operation/createConfig). Skipped if baseline has no config.
3. **Copying DA content** – Recursively copies every file from `scdemos/demo` to the new site folder except the top-level `drafts` and `demo-docs` folders and the template's skipped paths, including hidden per-page asset folders. Uses the [DA List API](https://admin.da.live/list) to discover all files, then the [DA Copy API](https://opensource.adobe.com/da-admin/#tag/Copy) per file (the Copy API does not recurse into folders). A file that fails to copy is listed in the result; the rest still copy. In every copied page and sheet (`.html`, `.json`), links to the template's DA content (`https://content.da.live/scdemos/demo/…`, e.g. images in `/media/`) are pointed at the new site's copy: the template's content needs a sign-in, so the new site couldn't load them.
   The copy includes the template's `metadata` sheet, whose `**/**` row holds the products the demo plugs in (Adobe Web SDK, Target, Launch, Journey Optimizer, GA4, GTM; see `scripts/integrations.js`), so the demo starts with the template's. To plug in your own, change those cells in your demo's `metadata` sheet in Experience Workspace, then preview and publish it (aem.page uses the previewed sheet, aem.live the published one). An empty cell turns that product off.
4. **Creating the AEM site config** – Fetches the baseline configuration from the [AEM Admin API](https://www.aem.live/docs/admin.html#tag/siteConfig/operation/createSiteSite) for the template, points code at the demo's own repo, sidekick, headers, robots (without the template's sitemap host) and public config (template references rewritten, other programs' DAM mappings dropped), sets content to the new DA URL, and creates the site via `PUT /config/{org}/sites/{site}.json` (`POST` on 409, when AEM Code Sync already created a default config). Roles per [AdminAccessConfig](https://www.aem.live/docs/admin.html#schema/AdminAccessConfig): **you** as `admin`, plus the template's `@techacct.adobe.com` entries so automation keeps working. Nobody else can preview or publish the demo until you share it with them as an editor ([Share a demo](../../workers/API.md#6-share-a-demo)). Demos created before this let any `*@adobe.com` preview and publish, and keep doing so.
5. **Copying query index config** – Fetches the template’s `query.yaml` and writes it with **`PUT`** (create per [IndexConfig](https://www.aem.live/docs/admin.html#schema/IndexConfig)); on **409** conflict, **`POST`** (update). Then **GETs the same URL** (with retries) so you see **copied and verified** when propagation succeeds. If the baseline has no `query.yaml`, CloneIt shows that nothing was copied. If the write fails, the error is shown; if write succeeds but `GET` stays empty, the UI warns with a link to the Admin API URL for manual checks.

6. **Preview + publish** – bulk preview, then bulk publish of every copied path through the Admin API (jobs are polled). If that fails, the result card says so and **Bulk Preview/Publish** remains as the manual fallback.
7. **Edit access** – the worker adds two rows to the org's DA permissions sheet (`da.live/config#/scdemos/`, tab `permissions`): `/<site>/CONFIG` and `/<site>/**`, both `write` for **you**, so you can edit the demo's content and config without asking an admin, and adds you to the template's shared `read` rows (`/demo/CONFIG`, `/demo/+**`), so you can see how it's built. You never get write on the template this way; that's for its maintainers. You aren't added to the org's `CONFIG` row, which would let you change every permission in scdemos. See [Permissions](https://www.aem.live/docs/ew/administering/permissions). Best effort: if it fails, the result card says so.
8. **Registry** – appends who/when/site/customer site to `scdemos/demo-registry/demos.json`.

After a successful clone, use **Copy handoff** to copy a plain-text block (Preview URL, DA content, Code) for email or Slack.

The new site uses `https://content.da.live/scdemos/{sitename}/` as its content source.

**Edit in DA:** `https://da.live/#/scdemos/{sitename}`

## How to Use

**Note:** Sign in to Document Authoring with your Adobe account and open CloneIt from DA (e.g. Sidekick or `da.live/app/scdemos/demo/tools/cloneit/cloneit`); the worker only accepts signed-in `@adobe.com` users. You're made admin of the new site automatically.

1. If CloneIt says demo creation isn't enabled, an admin still has to set `GITHUB_PROVISION_TOKEN` on the worker.
2. Optionally enter the **customer site** URL (e.g. `https://www.acme-investments.com/en`): the **site name** is then suggested from its domain (`acme-investments`) and you can edit it. Without a customer site, type the site name yourself (lowercase, numbers and hyphens, max 50 chars; if it's taken, add e.g. `-2`). CloneIt doesn't read or copy the customer's website; it puts the URL in the ready-to-paste AI prompt shown at the end.
3. Enter your **GitHub username** once (remembered in this browser). It must be an scdemos member; you become admin of the new repo.
4. Click **Create demo** and wait for the progress steps.
5. Open the preview, DA or repo links. To customize it, clone the repo (**Copy clone command**), open it in your AI coding tool (Claude Code, GitHub Copilot, Cursor, Codex, Gemini) and paste the prompt CloneIt shows (`/customer-demo <customer site>`) there to make it look like the customer.

---

## App Structure (for maintainers)

### File layout

All CloneIt files live under the project’s `tools/cloneit/` folder:

| File | Role |
|------|------|
| `cloneit.html` | Single-page UI: header, config card (optional customer site, site name, GitHub user), progress, result (with AI handoff), bulk modal, help modal, toast |
| `cloneit.js` | Constants, DA_SDK token, validation, starting the clone in the worker and showing its status, result, event wiring, init |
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

## Worker and API

The clone runs in the CloneIt worker. Its API (which other apps can use too), authentication, setup, local
testing and branch Previews are in [`workers/cloneit_token/README.md`](../../workers/cloneit_token/README.md).

## References

- [Repoless documentation](https://www.aem.live/docs/repoless)
- [AEM Admin API – Create Site](https://www.aem.live/docs/admin.html#tag/siteConfig/operation/createSiteSite)
- [AEM Admin API – Create Index Config](https://www.aem.live/docs/admin.html#tag/indexConfig/operation/createIndexConfig)
- [DA Admin API – Create Source](https://opensource.adobe.com/da-admin/#tag/Source/operation/createSource)
- [DA Admin API – Get Config](https://opensource.adobe.com/da-admin/#tag/Config/operation/getConfig)
- [DA Admin API – Create Config](https://opensource.adobe.com/da-admin/#tag/Config/operation/createConfig)
