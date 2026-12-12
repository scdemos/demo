> retired on dec 12, 2026. the hlx6 backlog is the github project https://github.com/orgs/scdemos/projects/1 ('scdemos/demo on hlx6'): one issue per item in scdemos/demo, label hlx6. this file isn't updated anymore and shows the state on dec 12.

# scdemos/demo -> Helix 6 Migration

## Overview

`scdemos/demo-hlx6` is a copy of `scdemos/demo` on Helix 6: same code (this repo), content on the
source bus (`https://api.aem.live/scdemos/sites/demo-hlx6/source/...`) instead of DA's legacy store
(`admin.da.live`). This document tracks what it takes to run the demo there: what is done, what we
still have to do on our side, and where Helix 6 or the DA apps don't support something yet. It's
our worklist, so the open items name the PR, issue or prepared fix behind them.

**Research scope**: walkthrough of all 31 how-to scripts on demo-hlx6 on Oct 9 (9 work, 10 partly,
10 broken, 2 not testable), caught up with main on Nov 24
([#103](https://github.com/scdemos/demo/pull/103) to [#154](https://github.com/scdemos/demo/pull/154)),
content and DA site config copied again from demo on Nov 24. PR, issue and branch states were checked
again on Nov 25, the day [adobe/da-nx#936](https://github.com/adobe/da-nx/pull/936) merged.

**demo moved to the Frescopa redesign** ([#105](https://github.com/scdemos/demo/pull/105)) with
language markets ([#110](https://github.com/scdemos/demo/pull/110), [#118](https://github.com/scdemos/demo/pull/118)).
demo-hlx6 runs the same code and has had demo's content again since Nov 24: same pages, same preview
and publish state, same index. The Oct 9 walkthrough results are out of date until the walkthrough is
run again (see "Config and content").

- demo: https://main--demo--scdemos.aem.page/
- demo-hlx6: https://main--demo-hlx6--scdemos.aem.page/
- Helix 6 API: https://github.com/adobe/helix-api-service ([migration.md](https://github.com/adobe/helix-api-service/blob/main/migration.md))

---

## Completed ✓

Site setup and content:

- [x] Site created with the source bus as content source. The org needs nothing enabled beyond that.
- [x] Content copied again on Nov 24: all 280 non-draft files of demo (plus `.da/translate.json`,
  `.da/adobe-target.json`, the form schemas and the `.da/icons`). What demo dropped since October (21
  folders such as `/es/`, `/learn/`, `/faqs/` and 80 single files) went to `/.trash`, and 488 paths were
  unpublished and unpreviewed. Links to demo's hosts point at demo-hlx6, except the `demo.bbird.live`
  worker endpoints (contact form, login, content search, RSS feeds).
- [x] Preview and publish state matches demo for 286 of its 290 files, including the 2 how-tos demo
  took down (`how-to-use-msm`, `how-to-manage-translations-and-rollouts`). The other 4 are unlinked
  videos under `/demo-docs/media/old/`. `/query-index.json` has the same 110 rows as demo's.
- [x] `/en/offers/member-week` (the header's announcement bar links to it) is live on demo without a DA
  source. Rebuilt on demo-hlx6 from demo's delivered HTML; the rendered page matches demo's. Restored in
  demo's DA on Dec 11 ([#200](https://github.com/scdemos/demo/issues/200)).
- [x] DA site config copied again into `editor.da`, with every demo URL pointed at demo-hlx6: the new
  `apps` (Frescopa Studio, Manage Tags, Media Library, Manage Schemas, Workfront, FindReplace Pro),
  the new `library` rows (Page Insights, Brand Visibility, Block Inspector, LanguageTool, Anchor Links),
  the `channels` sheet for the Frescopa app, and demo's `flags` and `data` rows.
- [x] Library: `blocks.json`, `templates.json` and `icons.json` point at demo-hlx6 instead of demo.
- [x] Videos: 24 screencasts re-encoded to 3.2-4.0 MB (the source bus refuses larger uploads, see
  below): the 16 from October and 8 of the new ones. Every mp4 link plays, except one that is missing
  on demo too (see "Broken images and videos").
- [x] Icons: the 10 svgs under `/icons/` existed only as previewed content on demo, not in DA or git.
  Copied from demo's aem.page to the source bus, previewed and published.
- [x] Index and sitemap: demo's current `query.yaml` (with `publisheddate`, without the `faqs` index)
  and its `sitemap.yaml` (origin set to demo-hlx6's aem.live host) written, site reindexed.
- [x] json2html: worker config for `scdemos/demo-hlx6/main` (events from demo-hlx6's `events.json`,
  press releases from the AEM author) and `content.overlay` set. The 9 event and 4 press pages render on
  aem.live. Pages outside `/en/events/` and `/en/press/` still preview from the source bus.
- [x] Form editor paths: `/en/app` (the Frescopa app document) and `/demo-docs/demo-slides` open in the
  form editor, as on demo. On demo these `editor.path` rows live in the DA org config, but da.live skips
  the org config for Helix 6 sites and reads only the site's `editor.da`
  ([utils.js#L419-L423](https://github.com/adobe/da-live/blob/33cfe07e3baf4379a52287cb28ec30e0d8ffe476/blocks/shared/utils.js#L419-L423)),
  so the two rows went into demo-hlx6's `editor.da` `data` sheet. Checked: browse links both app docs to
  `da.live/form`, and the form editor loads `experience` with its schema.
- [x] Draft pages the how-tos link to (experimentation challenger, FAQ block demo) copied and published.
- [x] Access roles: since Nov 25 they follow demo's DA permissions sheet, not demo's site roles.
  `*@adobe.com` can only read (`view`). `author` and `publish` hold the two demo IMS groups and the people
  on demo's `/demo/+**` row, `config_admin` the groups and people on its `CONFIG` row, and `admin` holds
  demo-hlx6's earlier admins plus everyone on the org-wide `/+**` row. Clone it makes these admins `admin`
  of every Helix 6 clone (see the verification item below).
- [x] Scheduler: demo-hlx6 registered with its own API key.
- [x] Publish request worker: demo-hlx6 registered (same settings as demo). It only helps once the worker
  supports Helix 6, see request publish below.
- [x] Images that pointed at `content.da.live/scdemos/demo/...` (63 refs in 13 docs) were interned
  into the media bus on save.
- [x] **Direct Dynamic Media delivery** ([scdemos/demo#162](https://github.com/scdemos/demo/pull/162), merged):
  DA saves editable images as links so Helix 6 keeps the DAM URL. Preview drops `data-edit-as`, so the
  demo renders the bare links as pictures and keeps the Smart Crop query and alt text. On the
  [hlx6 preview](https://hlx6--demo-hlx6--scdemos.aem.page/drafts/dynamic-media-link-images), both
  images load from DAM and the named DAM link is still clickable. The site's DA settings are unchanged.

Fixed upstream:

- [x] Site apps read the Helix 6 editor config: [adobe/da-nx#990](https://github.com/adobe/da-nx/pull/990).
  Verified [Your Apps on demo-hlx6](https://da.live/apps#/scdemos/demo-hlx6): nine cards, config returned 200.
- [x] Canvas routes Helix 6 sites to the source bus: [adobe/da-live#1249](https://github.com/adobe/da-live/pull/1249)
- [x] Co-editing saves without a 401, image writes use POST: [adobe/da-collab#197](https://github.com/adobe/da-collab/pull/197), [adobe/da-collab#193](https://github.com/adobe/da-collab/pull/193)
- [x] Canvas metadata: page metadata and section metadata were ignored in the canvas because Helix 6
  returns pretty-printed HTML: [adobe/da-universal#306](https://github.com/adobe/da-universal/issues/306),
  [adobe/da-universal#307](https://github.com/adobe/da-universal/pull/307) (merged Oct 28, not rechecked on demo-hlx6 yet)
- [x] Fragment picker lists Helix 6 sites: [adobe-rnd/aem-apps#44](https://github.com/adobe-rnd/aem-apps/pull/44).
  Retested Oct 29: list, search, preview and insert work. Loading takes 20-30s (paced listing) vs ~3s on demo.
- [x] Schema editor lists, saves and deletes schemas on the source bus: [adobe/da-nx#936](https://github.com/adobe/da-nx/pull/936)
  (merged Nov 25). A new schema's name is checked first (HEAD, then POST), because the source bus has no
  create-only save. Replaced on Dec 10 by the aem-apps schema editor; the old one is being removed.
- [x] Scheduled publish of canvas pages (`.html` paths were refused at publish time): [adobe/da-live#1436](https://github.com/adobe/da-live/pull/1436).
  Scheduled snapshot publish is untested on Helix 6.
- [x] YAML site config (`query.yaml`, `sitemap.yaml`) can be written through api.aem.live:
  [adobe/helix-api-service#473](https://github.com/adobe/helix-api-service/pull/473). Used for the Nov 24
  copy: both writes answered 204 and read back unchanged.
- [x] **Bulk preview/publish from da.live**: [adobe/da-nx#1059](https://github.com/adobe/da-nx/pull/1059) (merged Nov 26).
  The app sent per-page requests to the legacy host and got 404. The array API sent its batches to
  `/preview/*` and `/live/*` and got 400. The app now uses the Helix 6 host, and array calls use
  `/preview/` and `/live/`. On the deployed branch, Preview and Publish each succeeded for both test
  pages in da.live. The array API passed preview, publish, unpreview and unpublish on the same pages.
- [x] **robots.txt** ([#175](https://github.com/scdemos/demo/issues/175)) can be written through api.aem.live as
  JSON: `config/robots.txt` with `{"body": "..."}` or `config/robots.json` with `{"txt": "..."}`. A
  `text/plain` body still gets 400 ([adobe/helix-api-service#472](https://github.com/adobe/helix-api-service/issues/472)).
- [x] Helix 6 media images show in the focal point dialog: [adobe/da-live#1810](https://github.com/adobe/da-live/pull/1810)
  (merged Nov 26).

Fixed on main (this repo):

- [x] html2json CDN worker: main no longer calls html2json with a hardcoded `scdemos/demo` path; the
  worker takes its origin from `ORIGIN_HOSTNAME` ([workers/cdn/index.js](https://github.com/scdemos/demo/blob/8b0b6a69914d07e9e7ab421eb873cfae8396dc1e/workers/cdn/index.js#L101)).
- [x] `how-to-author-ue` and `how-to-reuse-demo-site` are gone from demo (404), and with them the
  `content.zip` link. demo-hlx6 drops them with the next content copy.

---

## Not Applicable

- **Universal Editor**: retired for this demo ([#90](https://github.com/scdemos/demo/pull/90)), and there
  is no UE on Helix 6 + DA.
- **Old comments**: `.da/comments` isn't copied. Commenting itself is tracked under "DA apps" below.
- **Versions and dates**: not carried over, by decision. Every doc shows the copy date.
- **Classic editor**: `da.live/edit` redirects to the canvas because of the `ew.enabled` site flag, same as on demo.
- **Everything behind the demo.bbird.live CDN**: login and gated content
  ([#111](https://github.com/scdemos/demo/pull/111)), Edge Commerce product pages, cart and orders
  ([#144](https://github.com/scdemos/demo/pull/144), [#145](https://github.com/scdemos/demo/pull/145)), the
  contact form worker and Target offers only work on demo's production host. demo-hlx6 has no production
  host, and its aem.page/aem.live hosts behave like demo's. The same goes for the `public` part of demo's
  site config (product bus mixer, product indexer, content fragment path mappings) and its `robots.txt`:
  both are for the CDN host and weren't copied.
- **Dynamic Media smart crop dialog**: the picker finds no approved assets with crops. Same AEM author
  as demo, so not a Helix 6 issue.
- **Ping header on overlay sites**: helix-admin's ping also sends `x-api-upgrade-available` when only a
  site's `content.overlay` is on the source bus
  ([index.js#L101-L110](https://github.com/adobe/helix-admin/blob/cb2d5d65fe788f3fcd0f5013e3c474994c60fd19/src/index.js#L101-L110)).
  That is intended
  ([adobe/helix-admin#3771](https://github.com/adobe/helix-admin/issues/3771), closed as completed on
  Oct 14). da.live and the apps follow the ping alone, so a DA site with a source bus overlay counts as
  Helix 6.
- **Image copies keep query params**: a `media_<hash>.png?width=750&format=png` URL from another EDS
  site is stored as the 750px rendition under a new hash. Helix 5 copied the same bytes at preview
  ([mdast-process-images.js#L59-L86](https://github.com/adobe/helix-html2md-lib/blob/65bf45bee30e57ff98e2d7a7a898af879c305f84/src/mdast-process-images.js#L59-L86)).
  Helix 6 copies on save, on purpose ([adobe/helix-api-service#74](https://github.com/adobe/helix-api-service/pull/74),
  [Slack, Aug 27](https://cq-dev.slack.com/archives/C09KTUTCFK8/p1787837268015579)), and puts the new
  media URL in the doc. Clone It drops the rendition params before import
  ([source.js#L94-L130](https://github.com/scdemos/demo/blob/315639c56ee83991e752a4b6f2c91adf2838983d/tools/cloneit/source.js#L94-L130)).
- **`.md` files on the source bus**: the source bus takes html, json, gif, ico, jpeg, jpg, png, svg, webp,
  avif, mp4 and pdf. The list is deliberate:
  [adobe/helix-api-service#318](https://github.com/adobe/helix-api-service/issues/318) asked for `.link`
  and was closed with "we will not support `.link` files in source bus". The EW chat doesn't need `.md`
  there any more:
  - da-agent never supported Helix 6 and is due to be removed before Christmas
    ([Slack, 2026-10-30](https://cq-dev.slack.com/archives/C09KTUTCFK8/p1793391128002559?thread_ts=1793369006.544449)).
    Its `.md` project memory goes with it, and CMA won't have project memory
    ([SITES-54760 thread, 2026-11-23](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795444687667769?thread_ts=1795429693.558869),
    [2026-11-25](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795614332464599?thread_ts=1795429693.558869)).
  - CMA and Coworker keep skills in their own store, not in the content repo (Hannes Hertach and Markus Haack,
    [Slack, 2026-11-25](https://cq-dev.slack.com/archives/C09KTUTCFK8/p1795627215802429?thread_ts=1795626254.173009),
    [2026-11-26](https://cq-dev.slack.com/archives/C09KTUTCFK8/p1795680990886429?thread_ts=1795626254.173009)).
    On a CMA site the ew-extensions skills app uploads skills to the CMA bridge
    ([nx-skills-editor.js#L1135-L1158](https://github.com/adobe-rnd/ew-extensions/blob/42453867aa147aa9e3019f1511e4deda85717a71/blocks/skills/nx-skills-editor.js#L1135-L1158),
    [skills-editor-api.js#L791-L808](https://github.com/adobe-rnd/ew-extensions/blob/42453867aa147aa9e3019f1511e4deda85717a71/blocks/skills/skills-editor-api.js#L791-L808)). Tested on the Helix 6 site
    benpeter/hlx6-cma (2026-11-26): an uploaded skill shows up as a "Personal" skill, and neither the source
    bus nor admin.da.live has a `.da` folder for the site afterwards.
  - CMA can also copy a site's old da-agent skills, read-only
    ([Adobe-AEM-Sites/aem-sites-claudebridge#388](https://github.com/Adobe-AEM-Sites/aem-sites-claudebridge/pull/388)).

  **CMA site skills** ([#215](https://github.com/scdemos/demo/issues/215)): CMA reads the old site
  skills when the first eligible chat starts. The live demo-hlx6 editor config still has six skills.
  Do not upload personal copies or change the chat setting before the CMA team confirms pilot access.

---

## Won't Do

Known problems that won't be fixed.

- **A failed config lookup looks like "no site"**: when helix-admin can't load a site's config, for
  example because the config service answers 5xx, it treats that like a site without config
  ([config/utils.js#L33-L41](https://github.com/adobe/helix-admin/blob/cb2d5d65fe788f3fcd0f5013e3c474994c60fd19/src/config/utils.js#L33-L41),
  [index.js#L219-L224](https://github.com/adobe/helix-admin/blob/cb2d5d65fe788f3fcd0f5013e3c474994c60fd19/src/index.js#L219-L224)).
  The ping then answers 404 without the upgrade header, exactly as for a legacy DA site, so da.live can
  take a Helix 6 site for legacy and save to `admin.da.live`. Only browsers that haven't opened the site
  before are affected. Answering 502 for a failed lookup would fix it. Found in the second review on Nov 24;
  it has been discussed at length since and won't be changed.

- **MSM panel (da-live)**: we won't fix the panel as-is for scdemo, since MSM is getting a full overhaul
  (see MSM inheritance below, [Slack](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795640325947449?thread_ts=1795639365.103839)). The fix stays on
  [da-live/msmhlx6](https://github.com/adobe/da-live/tree/msmhlx6) without a PR, on top of
  [adobe/da-live#1341](https://github.com/adobe/da-live/pull/1341) (open), see also
  [adobe/da-live#1473](https://github.com/adobe/da-live/issues/1473).
  da-nx#801 removed the `mergeCopy` export that merge from base imports, so the merge is broken on
  #1341. `main` does not contain that panel. The separate `msmmerge` fix is on hold with the four other
  #1341 fixes (see "Fixes found along the way"). The
  aem-apps MSM app ([adobe-rnd/aem-apps#42](https://github.com/adobe-rnd/aem-apps/pull/42), merged Nov 4)
  is DA-only too.

- **Conditional writes aren't atomic**: a source bus write with `If-Match` or `If-None-Match` checks the
  ETag with a HEAD and then writes without a condition
  ([post.js#L51-L61](https://github.com/adobe/helix-api-service/blob/729986f9bd24f9770eeee6a4bc6614d465d20eb9/src/source/post.js#L51-L61)).
  Two writers that start at the same time both get 201, and one change is lost. Legacy DA passes the
  condition on to storage. Request publish relies on it for its requests sheet, so of two requests sent at
  the same moment, one can be lost. Sean Steimer filed it as
  [adobe/helix-api-service#571](https://github.com/adobe/helix-api-service/issues/571) (closed, not planned) and
  closed both fixes without merging them on Nov 23:
  [adobe/helix-shared#1329](https://github.com/adobe/helix-shared/pull/1329) (closed) and
  [adobe/helix-api-service#574](https://github.com/adobe/helix-api-service/pull/574) (closed).
  Nobody is working on it.

- **Old icons in git ([#192](https://github.com/scdemos/demo/issues/192))**: the redesigned header and
  footer draw their icons inline. The logo is already in git. Only old preview pages and drafts refer to
  the missing SVGs; the redesign doesn't need them.

- **Old da-nx schema editor**: it is being removed in favour of the aem-apps schema editor (Slack, Dec 10).
  Its three side fixes are closed: markup and entities in schema text
  ([da-nx#1071](https://github.com/adobe/da-nx/pull/1071) closed, [#218](https://github.com/scdemos/demo/issues/218)),
  sheets that hide a schema ([da-nx#1069](https://github.com/adobe/da-nx/pull/1069) closed,
  [#219](https://github.com/scdemos/demo/issues/219)) and failed save or delete
  ([da-nx#1070](https://github.com/adobe/da-nx/pull/1070) closed, [#220](https://github.com/scdemos/demo/issues/220)).
  The new editor doesn't have these bugs.

---

## Pending: Blocked on Helix 6

- [ ] **View users' edits saved as an author** ([#277](https://github.com/scdemos/demo/issues/277)): EW lets a user with only the
  `view` role type. Alone, their saves fail with 403, but while an author has the same doc open, da-collab
  saves their edits under the author's account: it treats every Helix 6 connection as writable and saves with
  the first writable connection's token. demo-hlx6 gives `*@adobe.com` the `view` role, so this applies
  today. Needs a da-collab fix: [adobe/da-collab#215](https://github.com/adobe/da-collab/issues/215). The demo-hlx6 switch doesn't wait for it (Dec 11).

- [ ] **Sidekick bulk publish and the query index** ([#275](https://github.com/scdemos/demo/issues/275)): a bulk publish on Helix 6
  only updates the internal sitemap index ([adobe/helix-api-service#632](https://github.com/adobe/helix-api-service/issues/632)), and Sidekick
  uses that route when 2 or more pages are selected (one page is a normal publish), so pages bulk-published from Sidekick on demo-hlx6 stay out of
  `query-index.json`, and pages already in it keep their old rows (a new `query.yaml` column only came with the next
  single publish, Dec 10). Clone it and the Demo Admin reset update the index themselves.
  [adobe/helix-api-service#633](https://github.com/adobe/helix-api-service/pull/633) (draft) updates all indexes; it stays a draft until it's
  clear whether the sitemap-only filter was on purpose.

Things Helix 6 doesn't support yet, or supports differently. We can't fix these in our apps or config.

- [ ] **Media over ~4.5 MB**: source writes answer 413 from 4.55 MB up, which is why the videos were
  re-encoded. [adobe/helix-api-service#403](https://github.com/adobe/helix-api-service/issues/403),
  [#408](https://github.com/adobe/helix-api-service/pull/408) (presigned upload, open).
  Workaround, tried on demo-hlx6 on 2026-11-25: a `POST` to `/{org}/sites/{site}/media/{path}` with the JSON
  body `{"url": "<public file url>"}` and an IMS bearer token stored a 5.5 MB mp4 in the media bus (200 in
  1.2 s) and returned `media_<hash>.mp4`. That file is served byte for byte on aem.page and aem.live, and
  range requests work. The API fetches the url itself, without credentials, so the file must be public and
  its host must not block cloud IPs (a Blender url got 502). Limits from the code: 20 MB for images and
  PDFs, 36 MB for mp4, 10 s to fetch. Not tried: PDFs, files over 20 MB, the API key header, and whether
  SC roles have `media:upload`. It does not fix the editor: da-live and EW still save through the source
  PUT, so authors still get the 413. The file lands in the media bus, which authors can't browse, under a
  hash name, and the route is commented out in the OpenAPI spec.

- [ ] **Rate limit: 429 on preflights ([#171](https://github.com/scdemos/demo/issues/171))**: the 429 of
  api.aem.live comes from its Fastly service (config backup `s2dVksBUsvEKaaYF13wIh6.json` in adobe/aem.page),
  not from helix-api-service. The limit is keyed by org, site and topic and counted per Fastly POP: every
  `/source/*` call of a site shares one bucket (10 requests per second over 10 seconds, then a 1-minute
  penalty box). Since Dec 8 the 429 has CORS headers, exposes `retry-after`, `x-retry-after` and
  `x-ratelimit-*`, and sends `retry-after: 60`. OPTIONS still count and still get the 429 during the
  penalty, on purpose (Stefan Guggisberg: OPTIONS trigger Lambda calls). So a call that needs a new
  preflight still fails with `Failed to fetch`: folder crawls (a new URL per call) and calls with
  `cache: 'no-store'` (Chrome then skips its preflight cache). Calls without `Authorization` and repeated
  calls to a URL whose preflight Chrome cached (up to 2 h) see the 429. Preflights count against the
  10/s. Since later on Dec 8 every direct API response exposes `x-ratelimit-limit` and `x-ratelimit-rate`.
  Tested Dec 3 and Dec 8. [adobe/da-live#1397](https://github.com/adobe/da-live/issues/1397) (closed Dec
  10 by the content search fix). Proposed: Fastly answers every preflight itself with a 204, without
  counting it or calling the Lambda, which only adds three fixed headers since [helix-api-service#613](https://github.com/adobe/helix-api-service/pull/613) and
  [helix-api-service#621](https://github.com/adobe/helix-api-service/pull/621) (merged Dec 8) moved CORS to Fastly (read from code, not tested). A smaller step: a 204
  during the penalty only. Apps wait for `retry-after` on a 429. App fixes on Helix 6 sites:
  - Media library ([adobe/da-nx#944](https://github.com/adobe/da-nx/pull/944)): one pacer per site at 4
    counted requests/s, a 60 s pause on a readable 429 or `Failed to fetch`, "This site is busy" after 3
    minutes.
  - Translations ([adobe/da-nx#1082](https://github.com/adobe/da-nx/pull/1082), draft) and content search
    ([adobe/da-live#1849](https://github.com/adobe/da-live/pull/1849), merged Dec 10) use the shared site
    limiter from [adobe/da-nx#1106](https://github.com/adobe/da-nx/pull/1106) (merged Dec 9): at most 5
    counted requests/s, a wait of at least 1 s before the next call once `x-ratelimit-rate` reaches 70%
    of `x-ratelimit-limit`, and a pause for `retry-after` on a 429. Content search, replace, browse list
    and delete count tell the author the site is busy and, after 3 attempts, that the results are
    incomplete. Content search and replace now call the API directly, not through admin.da.live.
  - Fragment picker ([adobe-rnd/aem-apps#79](https://github.com/adobe-rnd/aem-apps/pull/79), open): 6
    counted requests/s, a 2 s wait per listing while `x-ratelimit-rate` is at 70% of the limit or more,
    waits out `retry-after` on a readable 429 and 60 s on `Failed to fetch`, gives up after two pauses and
    names the folders it couldn't load. It and [adobe-rnd/aem-apps#75](https://github.com/adobe-rnd/aem-apps/pull/75)
    change the same line in `source.js`, so whichever merges second needs a one-line fix.
  - Clone it ([scdemos/demo#166](https://github.com/scdemos/demo/pull/166)) now copies in the Clone it
    worker: at most 4 requests/s per site, a 1 s pause once `x-ratelimit-rate` passes 70%, and after a 429
    the job comes back after `retry-after`. After 3 minutes of refusals the copy stops and the demo is
    marked incomplete. Request publish ([#183](https://github.com/scdemos/demo/issues/183))
    paces by site, waits for `retry-after` and says the site is busy when it gives up; its worker answers a
    429 with `503` `rate-limited` and `Retry-After`. Not tested live with the limit tripped yet. EW chat's local `agnthlx6` paces per site and isn't pushed.
  - Snapshot admin ([adobe/da-nx#1114](https://github.com/adobe/da-nx/pull/1114), open, built on
    [adobe/da-nx#1106](https://github.com/adobe/da-nx/pull/1106)): reads fragments straight from the API through the shared
    limiter, lists the pages it couldn't read and asks "Fragments may be missing" before review and
    publish. Tested live on a Helix 6 test site.
    The "Add new" bug in snapshot admin is a separate side fix
    ([#259](https://github.com/scdemos/demo/issues/259), under "Fixes found along the way").
  - Schema editor: [adobe/da-nx#1122](https://github.com/adobe/da-nx/pull/1122) (closed) went with the old
    editor. The aem-apps editor gets the pacing in [adobe-rnd/aem-apps#84](https://github.com/adobe-rnd/aem-apps/pull/84)
    (draft): every Helix 6 call goes through nx2's per-site limiter, and a 429 left after the retries shows
    a busy message. On demo-hlx6 the limiter loads in the app frame.
  - Form editor (da-live): reads all schemas at once, drops a schema whose read fails without notice and
    ignores a failed save
    ([schemas.js#L128](https://github.com/adobe/da-live/blob/ec7c6398a596f4e40ddb25216761cb8a6724fdd6/blocks/form/utils/schemas.js#L128),
    [persistence.js#L117](https://github.com/adobe/da-live/blob/ec7c6398a596f4e40ddb25216761cb8a6724fdd6/blocks/form/utils/persistence.js#L117)).
    [adobe/da-live#1868](https://github.com/adobe/da-live/pull/1868) (draft, Dec 10) says "Site busy" on a 429. [adobe/da-live#1828](https://github.com/adobe/da-live/pull/1828) (draft,
    confirms saves) conflicts with main since the JSON change.

  Calls through admin.da.live (da-admin forwards them for Helix 6 sites; that's going away) get a readable
  429 with `retry-after: 60`, but no `x-ratelimit-*`, and count in the bucket at the POP da-admin reaches.
  Tested Dec 8.

- [ ] **Medialog**: [adobe/helix-api-service#522](https://github.com/adobe/helix-api-service/pull/522) merged Dec 12 (Tobias
  Bocanegra) and is live in helix-api-service 1.96.0: `/media` uploads, previews of image files and unpreviews
  write the medialog on Helix 6 sites. Page previews still log nothing. Live results per case:
  [scdemos/demo#172 comment](https://github.com/scdemos/demo/issues/172#issuecomment-7660529584).
  [adobe/helix-api-service#177](https://github.com/adobe/helix-api-service/issues/177) ported the endpoint.
  [adobe/helix-api-service#526](https://github.com/adobe/helix-api-service/pull/526) (open, no review yet) logs the images of
  Helix 6 page previews and the upload path as the name of an upload; until it's merged, editor uploads are
  logged without a name or a page. The media library ([adobe/da-nx#944](https://github.com/adobe/da-nx/pull/944)) drops entries with
  neither and only links a page to images already in its index, so neither shows. da-nx can fix both
  without [adobe/helix-api-service#526](https://github.com/adobe/helix-api-service/pull/526): keep unnamed uploads and add the `media_` images of
  previewed pages. A review comment on [adobe/helix-api-service#522](https://github.com/adobe/helix-api-service/pull/522) (Dec 10) asks to also log
  images added to source documents; the reply proposes an `ingest` with the original URL when a save pulls
  in an outside image, as its own PR after both (no answer yet). Even after a merge of
  [adobe/helix-api-service#526](https://github.com/adobe/helix-api-service/pull/526) (open), editor uploads come back as `media_<hash>` once their
  page is previewed again, and images saved from a URL (AEM Assets selector, copied `media_` URLs) lose the
  original URL, because nothing logs at save. [adobe/helix-api-service#526](https://github.com/adobe/helix-api-service/pull/526) only logs pages
  previewed after it's deployed, and bulk preview skips unchanged pages unless `forceUpdate: true` (read
  from code); the media library's full build reads every previewed page, so the da-nx fix also covers
  older images.

- [ ] **MSM inheritance**: demo is the MSM base for `demo-ca` (the org's `msm` sheet; `demo-us`,
  `demo-wealth` and `demo-advisor` are gone). The da-msm worker reads pages only from legacy DA, and
  Helix 6 previews read the source bus without going through the worker, so demo-hlx6 can't be a base
  today. The `msm` sheet is in the DA org config, which da.live doesn't read for Helix 6 sites. Sean
  Steimer plans Helix 6 support in the next MSM version, tentatively for mid-January
  ([Slack](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795639833844779?thread_ts=1795639365.103839)).
  In his plan MSM and Loc become one app, smart overwrite replaces inheritance (his current thinking),
  and the worker stays only for link rewriting and placeholders
  ([Slack](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795640178769409?thread_ts=1795639365.103839)).
  [adobe/da-live#1794](https://github.com/adobe/da-live/pull/1794) (open, draft: 3-way review in the
  canvas editor) is the first piece. MSM is getting a full overhaul, so we won't fix MSM as-is on Helix 6
  for scdemo ([Slack](https://cq-dev.slack.com/archives/C0BAAAFRX5L/p1795640326777499?thread_ts=1795639365.103839)). See also the
  MSM panel under "Won't Do".

- [ ] **Permissions model**: on Helix 6, access is the site's role list (`admin`, `author`, `publish`, `view`
  and others, granted to emails or IMS groups as `<imsorgid>/<group>`), and each role covers the whole site.
  The path rows of the DA org permissions sheet (access per folder) have no Helix 6 equivalent; fine-grained
  access is [adobe/helix-api-service#291](https://github.com/adobe/helix-api-service/issues/291) (open), and
  [adobe/helix-api-service#581](https://github.com/adobe/helix-api-service/pull/581) (open) adds path-based ACLs
  to the role resolution.
  From reading helix-api-service, `basic_publish` isn't a role on api.aem.live (not verified, not filed).
  da.live's permissions page ([adobe/da-live#1503](https://github.com/adobe/da-live/pull/1503)) sends Helix 6
  sites to tools.aem.live's user-admin, which edits the site's role list
  ([permissions.js#L28-L33](https://github.com/adobe/da-live/blob/f18b897a7bc8cd43939f0eaa87fd6459a04e9f86/blocks/permissions/permissions.js#L28-L33)).

- [ ] **Bulk preview of press pages (overlays that need the user's login)**: the press pages come from
  AEM Content Fragments through json2html, which passes the caller's IMS token on to the AEM author.
  A single preview sends the token to any Adobe source, the overlay included. A bulk preview job only
  takes the token along when the site's base `content.source` is an Adobe source
  ([Job.js#L335-L336](https://github.com/adobe/helix-api-service/blob/97307f02efbe1fac47321107456228b8709894d0/src/job/Job.js#L335-L336),
  added in [adobe/helix-api-service#391](https://github.com/adobe/helix-api-service/pull/391)), and it
  never checks `content.overlay`. On demo the base is `content.da.live`, so the token comes along. On
  Helix 6 the base is the source bus, which doesn't count, so the AEM author answers 401 and all 4 press
  pages fell back to 404. Previewing them one at a time worked. Fix: also check `content.overlay` there
  (helix-admin has the same code, but legacy DA sites don't hit it). Not filed.

- [ ] **Setting `content.overlay`**: the source bus site config only takes `content` as a whole object
  (`config/content/overlay.json` answers 400 "invalid object path"). Writing the whole object works and
  keeps the `contentBusId`, which comes from the source URL. Minor, not filed.

- [ ] **Review changes in the canvas ([#258](https://github.com/scdemos/demo/issues/258))**: the canvas's
  "review changes" view reads the published page as `.md`. On Helix 6 a GET on a `.md` preview or live path
  returns the status JSON, so the view shows that instead of the page.
  [adobe/helix-api-service#525](https://github.com/adobe/helix-api-service/pull/525) (open) returns the stored
  markdown, as helix-admin does.

- [ ] **Deleting a site ([#256](https://github.com/scdemos/demo/issues/256))**: deleting a Helix 6 site from
  the org view in da.live fails with a CORS error. da-nx sends `DELETE .../source//` for the site root, and
  Fastly answers any `//` path on api.aem.live with `400 Illegal path`, the preflight included. With one
  slash, helix-api-service versions every file of the site and then answers `400 Destination cannot be a
  subfolder of source`: no source route deletes a whole site
  ([adobe/helix-api-service#624](https://github.com/adobe/helix-api-service/issues/624)). da-live refuses the
  delete for Helix 6 sites with a message ([adobe/da-live#1859](https://github.com/adobe/da-live/pull/1859)),
  and da-nx drops the double slash ([adobe/da-nx#1117](https://github.com/adobe/da-nx/pull/1117)), to merge
  after the da-live PR.
---

## Pending: DA apps that only talk to the legacy store

Most DA apps build `admin.da.live` URLs themselves, so on Helix 6 they see an empty site. The shared fix
is da-nx's `nx2/utils/api.js` (`source.*`, `config.*`), which picks the source bus or the legacy store per
site. Apps served from other origins detect Helix 6 themselves, as aem-apps#44 does. "Prepared" means a
pushed branch with tests, live-checked on demo-hlx6 and on legacy DA sites, not yet a PR. Each branch went
through an adversarial review on Nov 24 and a comparison with main on legacy sites on Nov 25; the fixes
from both are pushed. When the Helix 6 check fails, the apps use the legacy store, as main does. Bugs that
main has too are not in these branches. Each is its own small branch and PR, listed under "Fixes found
along the way" below.

- [ ] **Quick edit**: [da-nx#1080](https://github.com/adobe/da-nx/pull/1080) (open, in review, `qehlx6`).
  The portal opens Helix 6 pages through the source bus and uses legacy DA if the upgrade check fails.
  Overlaps with [#896](https://github.com/adobe/da-nx/pull/896), [#992](https://github.com/adobe/da-nx/pull/992)
  and [#1073](https://github.com/adobe/da-nx/pull/1073). In the combined code, make
  [#1075](https://github.com/adobe/da-nx/pull/1075)'s retry test fail the document `HEAD`, not the upgrade check.
  Current main merged on Dec 10, no conflicts left; 5,074 tests passed and a live check passed on Helix 6 and
  legacy. Review requested from Markus Haack, Hannes Hertach and Sharanya Vinod.

- [ ] **Translations and rollouts**: [da-nx#1082](https://github.com/adobe/da-nx/pull/1082) (draft, `lochlx6`).
  The translation app, the editor's Rollout panel and the GLaaS image picker use the source bus on Helix 6,
  translated images go to the media bus, and none of them calls admin.da.live for the site. The image picker
  now accepts the `media_<hash>` names of Helix 6 images, and GLaaS gets them under that name (not yet sent
  through GLaaS end to end). The GLaaS step keeps the `./media_` refs of translated pages. Overwrite and merge
  find earlier translated images by their `/translated-images/` path, which Helix 6 pages don't have;
  [da-nx#1115](https://github.com/adobe/da-nx/pull/1115) (draft, `locpair`, stacked on
  [#1082](https://github.com/adobe/da-nx/pull/1082)) names the source image in the translated `./media_`
  ref so they pair on Helix 6 too. Checked the site ping, active folder and config on demo-hlx6. When combining
  with [#1076](https://github.com/adobe/da-nx/pull/1076), have its failing-read test match `translate.json`,
  not the ping. Keep the response checks from [#1077](https://github.com/adobe/da-nx/pull/1077) and
  [#1079](https://github.com/adobe/da-nx/pull/1079). It has main merged in, so legacy sites keep the
  retry layer from [#877](https://github.com/adobe/da-nx/pull/877). On Helix 6 it uses the shared site
  limiter from [#1106](https://github.com/adobe/da-nx/pull/1106) (merged Dec 9): 2.5 calls/s, at
  least 1 s before the next call once `x-ratelimit-rate` reaches 70% of the limit, a 60 s pause after a
  429 or a network error, 3 retries, and it names the pages or projects that got no answer. A rollout on
  a Helix 6 test site with the limit tripped on purpose paused once for 60 s and then finished. With 4
  extra requests/s on the site, a rollout waited at least 1 s after each reading of 7 or more and got
  no 429.
  The GLaaS and Lionbridge connectors call the API outside the limiter, as on main. A rollout in a tab
  hidden for more than 5 minutes slows to about one call a minute (Chrome timer throttling). If
  [da-nx#1050](https://github.com/adobe/da-nx/pull/1050) (copy and smart overwrite on the da-merge engine)
  merges first, recheck [#1115](https://github.com/adobe/da-nx/pull/1115).

- [ ] **Media library**: [adobe/da-nx#944](https://github.com/adobe/da-nx/pull/944) (open, in review). Main is merged in
  (Dec 11), with [da-nx#1128](https://github.com/adobe/da-nx/pull/1128) (merged Dec 10, standard preview hosts for media).
  The app lists pages and saves its index on the source bus. It releases the lock by writing
  `locked: false`; on legacy DA it still deletes the file. On demo-hlx6, a disposable file read back
  the unlocked value and was removed. The trash still holds 45 older lock files. It includes the
  heartbeat fix from [#1074](https://github.com/adobe/da-nx/pull/1074) (closed) and checks the index
  before it takes the lock. Images still need the media log (above);
  [#866](https://github.com/adobe/da-nx/pull/866) has no merge order with this change.
  It waits out the source bus rate limit (60 s pause after a 429 or a network error, one pacer per site)
  and says the site is busy after 3 minutes instead of "Site not found".
  It has main merged in with [#1104](https://github.com/adobe/da-nx/pull/1104): its source `HEAD` uses
  this PR's source helpers, and its name check doesn't run on Helix 6 sites, since uploads are in the
  media bus and the check would remove their names.

- [ ] **Request publish** ([#183](https://github.com/scdemos/demo/issues/183)): [worker #42](https://github.com/cloudadoption/publish-requests-worker/pull/42)
  merged Dec 11 (Sagar, `668a9ce`), and its release deployed the production worker. [aem-apps #75](https://github.com/adobe-rnd/aem-apps/pull/75)
  merged Dec 11 too (Sagar, `a2f59e1`), after approvals by Varun Mitra (Dec 9) and Kunwar Saluja (Dec 10). The live
  tests haven't been rerun since Dec 8. The worker
  reads rules from `config/editor/da.json`, stores requests on the source bus and checks Helix 6 roles, so
  IMS-group authors and approvers can submit and approve (tested Dec 8 with `da-demosite-authors` accounts).
  Setup reads and writes `config/editor/da.json`. The plugins and inboxes use the Helix 6 API for preview,
  publish and approval versions. On a rate limit the worker answers `503` `rate-limited` with `Retry-After`,
  and the apps pace by site, wait for `retry-after` and tell the author the site is busy (not tested live with
  the limit tripped). demo-hlx6 still has the Dec 8 test rules, library rows and one pending request. A push
  to the worker branch deploys shared CI, which uses production KV and can send real email.
  [aem-apps #77](https://github.com/adobe-rnd/aem-apps/pull/77) (closed) kept `env` and `ref` in the v1 inbox's links; only branch tests
  needed it, and Sagar closed it on Dec 11 without merging.

- [ ] **Manage tags** ([#260](https://github.com/scdemos/demo/issues/260)): [aem-apps #83](https://github.com/adobe-rnd/aem-apps/pull/83)
  (open, `taghlx6`), stacked on [aem-apps #82](https://github.com/adobe-rnd/aem-apps/pull/82) (`tagfixes`,
  fixes from the review of [aem-apps #81](https://github.com/adobe-rnd/aem-apps/pull/81)).
  [aem-apps #81](https://github.com/adobe-rnd/aem-apps/pull/81) (merged Dec 10, Sagar Sane's taxonomy location check) refuses source
  bus taxonomy URLs. The fix accepts them, and on Helix 6 sites the app and the
  plugin load, save, preview, publish and search pages on the source bus, paced like the fragments plugin. Tested Dec 10
  on demo-hlx6 and a legacy site. demo-hlx6 has scratch files under `/drafts/taghlx6-test/` (a published taxonomy and
  two tagged pages) for the PR's test URLs, and `benpeter/da-testsite` has `/drafts/tagfixes-test/taxonomy.json`
  for [aem-apps #82](https://github.com/adobe-rnd/aem-apps/pull/82). Not fixed yet: without `?taxonomy=`, the app reuses the taxonomy path it saved for
  the last site ([tags.js#L180-L183](https://github.com/adobe-rnd/aem-apps/blob/0b408b4e02da7803b929693d7519d4aa3ecbb872/tools/apps/tags/tags.js#L180-L183)). Current main merged into `tagfixes` and `taghlx6` on Dec 11, no conflicts left.

- [ ] **EW chat (da-agent)** ([#184](https://github.com/scdemos/demo/issues/184)): keep `agnthlx6`
  local. A branch push replaces the shared CI worker, not the worker da.live uses. The DA bridge can
  forward source reads and saves, but doesn't fix the collab room or the version, copy, move and
  delete calls. Check CMA pilot access first.

- [ ] **Comments** ([#198](https://github.com/scdemos/demo/issues/198)): the canvas offers comments,
  but saving one shows "Could not save comment" and sends no request. The comments store needs a
  document ID; the source bus stores one (`doc-id`) but does not send it to the browser.
  [helix-api-service#622](https://github.com/adobe/helix-api-service/pull/622) (open, `docidhdr`) sends
  it as `X-Doc-Id`; browsers can read it once the Fastly VCL exposes it too. A fix also needs a
  comments store for Helix 6 (da-live, next) and an ID that survives renames: nx2 renames by copy +
  delete, which assigns a new `doc-id`. Server-side move stays off, so nx2 will copy a page's comments
  to the new ID on rename (single pages). A path-based ID would lose comments on rename and could attach old
  comments to a recreated page. [da-live#1780](https://github.com/adobe/da-live/issues/1780) is open.
  Until then, [da-live#1846](https://github.com/adobe/da-live/pull/1846) (merged Dec 8) hides comments
  on documents without an ID, with no message.

---

## Fixes found along the way (not Helix 6)

These bugs exist on main too. They turned up while the Helix 6 fixes were compared with legacy sites. Each is its own small branch and PR (one fix per branch, red test first), so none rides along with a Helix 6 PR. The branches are pushed. See each item for its PR status. The MSM branches are based on the #1341 head (`5e814350`), the others on `origin/main`. The five MSM branches are on hold, since MSM is getting a full overhaul (see the MSM panel under "Won't Do").

- [ ] **API: org-level `.da` paths**: [da-nx#1072](https://github.com/adobe/da-nx/pull/1072) (open, `nodaping`), [bug on main](https://github.com/adobe/da-nx/blob/87147d4a881441f968b11243d9445a6cb992f551/nx2/utils/api.js#L680-L699).
  For `/{org}/.da/...` paths nx2 pings `/ping/{org}/.da` and caches the failure. The branch skips the browser ping and uses the legacy store. In da.live, Browse renders the org folder and the list returns 200.

- [ ] **Media library: index lock refresh**: in [da-nx#944](https://github.com/adobe/da-nx/pull/944) (open, `mlhlx6`); [da-nx#1074](https://github.com/adobe/da-nx/pull/1074) (closed, `mllockhb`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/media-library/indexing/build.js#L271-L318).
  The build stops its 60-second lock refresh only after it deletes the lock, so a late refresh can write the lock again and the next build sees it as held for up to 10 minutes.

- [ ] **Translations: unreadable `translate.json`**: [da-nx#1076](https://github.com/adobe/da-nx/pull/1076) (draft, `loccfg`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/loc/utils/utils.js#L320).
  A read that throws is cached as an empty config. Validation reports missing languages and translate skips the site's DNT rules. The draft shows the error and retries next time. Merge [da-nx#996](https://github.com/adobe/da-nx/pull/996) first so a config error can't send empty pages for a waiting language.

- [ ] **Translations: copy and archive in the dashboard**: [da-nx#1077](https://github.com/adobe/da-nx/pull/1077) (draft, `loccopy`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/loc/views/dashboard/index.js#L61).
  A 403 or 500 shows as done: copy adds a project that doesn't exist, archive drops one that is still active.

- [ ] **Translations: first load of the dashboard**: [da-nx#1078](https://github.com/adobe/da-nx/pull/1078) (draft, `locdash`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/loc/views/dashboard/dashboard.js#L146).
  A failed or cancelled first load leaves the loading bar and nothing else, and later filter changes wait on the same failed load.

- [ ] **Translations: dependent languages**: [da-nx#996](https://github.com/adobe/da-nx/pull/996) (open), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/loc/views/translate/index.js#L370).
  When a source read fails, the page can go to the vendor without content and the dependent language is not retried. #996 covers the `locdeps` fix and keeps the language waiting if a read throws. It needs a test conflict fixed and a review.

- [ ] **Translations: failed page or project read**: [da-nx#1079](https://github.com/adobe/da-nx/pull/1079) (draft, `locreads`).
  The app shows the error when a project fails to load or a page read fails during validation or rollout. [da-nx#996](https://github.com/adobe/da-nx/pull/996) covers the vendor-send case.

- [ ] **Quick edit: failed preview**: [da-nx#1073](https://github.com/adobe/da-nx/pull/1073) (draft, `qepvstat`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/quick-edit-portal/src/utils.js#L284-L285).
  The message ends after the colon, because admin.hlx.page answers over HTTP/2, which has no status text. The branch adds the status code.

- [ ] **Snapshot admin: new snapshot** ([#259](https://github.com/scdemos/demo/issues/259)): [da-nx#1118](https://github.com/adobe/da-nx/pull/1118) (open, `snapnew`).
  A snapshot made with "Add new" has no org and site until a reload, so "Find Fragments" reads `/source/undefined/undefined/` and finds nothing, and the name field gets the wrong length limit. Checked live on a Helix 6 and a legacy DA test site.

- [ ] **Quick edit: failed start**: [da-nx#1075](https://github.com/adobe/da-nx/pull/1075) (draft, `qeretry`), [bug on main](https://github.com/adobe/da-nx/blob/d352ce19c3164d947e2caaacc627198ca9cc951b/nx/blocks/quick-edit-portal/quick-edit-portal.js#L122-L127).
  A network error on the image cookie or the document check is kept for the life of the page, so nothing opens until a reload.

- [ ] **MSM (on top of #1341): merge from base**: [da-live/msmmerge](https://github.com/adobe/da-live/tree/msmmerge), [bug on #1341](https://github.com/adobe/da-live/blob/5e8143502a17bc6619deb806557fd67ed5f8779b/blocks/edit/da-prepare/actions/msm/helpers/utils.js#L69-L77).
  #1341 imports `mergeCopy` from loc code that da-nx#801 moved to the public SDK, so every merge fails with "mergeCopy is not a function".

- [ ] **MSM (on top of #1341): inherited pages**: [da-live/msmhead](https://github.com/adobe/da-live/tree/msmhead), [bug on #1341](https://github.com/adobe/da-live/blob/5e8143502a17bc6619deb806557fd67ed5f8779b/blocks/edit/da-prepare/actions/msm/helpers/config.js#L71-L77).
  Any failed HEAD counts as "no page of its own", so a 403 or 5xx lists a satellite as inherited, and Cancel inheritance overwrites its page.

- [ ] **MSM (on top of #1341): resume inheritance**: [da-live/msmstat](https://github.com/adobe/da-live/tree/msmstat), [bug on #1341](https://github.com/adobe/da-live/blob/5e8143502a17bc6619deb806557fd67ed5f8779b/blocks/edit/da-prepare/actions/msm/helpers/utils.js#L45-L54).
  A failed status read counts as "not previewed, not published", so the override is deleted and preview and live keep serving it.

- [ ] **MSM (on top of #1341): result of resume inheritance**: [da-live/msmrepub](https://github.com/adobe/da-live/tree/msmrepub), [bug on #1341](https://github.com/adobe/da-live/blob/5e8143502a17bc6619deb806557fd67ed5f8779b/blocks/edit/da-prepare/actions/msm/msm.js#L234-L254).
  A failed re-preview or re-publish is ignored and the row shows success.

- [ ] **MSM (on top of #1341): one unreadable satellite**: [da-live/msmauth](https://github.com/adobe/da-live/tree/msmauth), [bug on #1341](https://github.com/adobe/da-live/blob/5e8143502a17bc6619deb806557fd67ed5f8779b/blocks/shared/utils.js#L78-L95).
  A 401 from DA sends the whole editor to /not-found.

- [x] **Clone it: site name check** ([#233](https://github.com/scdemos/demo/issues/233)): [#238](https://github.com/scdemos/demo/pull/238) (closed, `cloneck`),
  [bug on main](https://github.com/scdemos/demo/blob/28f0fa3e1c039750141373569ef518521fc9c090/tools/cloneit/cloneit.js#L463-L475).
  Fixed on main by [#243](https://github.com/scdemos/demo/pull/243): the worker checks the name before it
  creates the repo, only an AEM 404 and an empty DA folder count as free, and any other answer stops the
  clone with `name_check_failed_*`. [#238](https://github.com/scdemos/demo/pull/238) had nothing left to
  merge and is closed (Dec 10).

---

## Pending: Tools and workers in this repo

Most of these came with main since Nov 17. They call `admin.da.live` and admin.hlx.page directly, or
only accept demo's hosts. Read from the code, not tried on demo-hlx6.

- [x] **Clone it**: [#166](https://github.com/scdemos/demo/pull/166) (merged Dec 11 by Kunwar Saluja, which deployed the production worker;
  branch `clonehx6` deleted). Main was merged in before (`efce67c`), with Kunwar's Clone it
  changes ([#265](https://github.com/scdemos/demo/pull/265) share, [#266](https://github.com/scdemos/demo/pull/266) public access switch, [#269](https://github.com/scdemos/demo/pull/269) template
  status). On Dec 10 it was ported onto the worker
  clone from [#243](https://github.com/scdemos/demo/pull/243): the Helix 6 steps are a second platform, `hlx6`,
  in `workers/cloneit_token/platform.js`. `POST /clones` picks it when the template's site config has its
  content in the source bus, so a `demo-hlx6` row in the template sheet (`scdemos/demo-registry/templates`)
  clones it as a Helix 6 demo, with its repo made from `scdemos/demo`. The row is there since Dec 10, with
  status `test` (demo admins only, `?templates=test`). The requester
  and the template's admins get the `admin` site role, `*@adobe.com` gets none, and the requester joins the
  template's `author` and `publish` roles (no `config_admin` any more, like main's DA grants). The worker
  writes the clone's site config again when AEM Code Sync replaces it with its default, and builds the query
  index after the publish. A clone of a DA template makes the same calls as on main (compared in tests). The
  worker also deletes Helix 6 demos (see Demo Admin below), a redirect source without a page no longer counts
  as a failed preview on Helix 6 (Helix 6 previews it as 404, though the redirect works), and the worker allows
  demo-hlx6's origins again.
  Tested: worker suite, lint, 75 tests outside the repo, and a live copy, preview, publish and index build
  between two Helix 6 scratch sites. On Dec 10 a full clone from the branch's worker Preview (`ci-hlx6-1210`)
  copied every file, previewed and published 197 pages and assets and built the query index in about 2
  minutes; pages, redirects, code and the index answer as on demo-hlx6. Its result listed the 4 redirect
  sources as not previewed; a second clone after the fix (`ci-hlx6-1210b`, deleted the same way afterwards)
  lists nothing failed and answers like the first one on 65 paths. The tests are in the repo now (vitest 270 since the
  Dec 11 merge). On Dec 11 a clone of demo-hlx6 from the merged branch (`ci-hlx6-1211`) answered like the Dec 10
  clones on 65 paths, and its delete left nothing behind, live redirects included. Open: on Helix 6 the requester
  joins the template's `author` and `publish` roles, while main gives a requester only read on the template, so a
  partner who clones demo-hlx6 could edit and publish it. A viewer share ([#265](https://github.com/scdemos/demo/pull/265)) adds no site role,
  so from the code a viewer gets nothing on a Helix 6 demo. Both are open under "Open demo-hlx6 to everyone".

- [x] **Demo Admin** ([#204](https://github.com/scdemos/demo/issues/204), closed Dec 11): works per template since
  [#249](https://github.com/scdemos/demo/pull/249). With `?templates=test` it lists demo-hlx6. On main, backup and
  reset go through admin.da.live, whose Helix 6 forwarding answers copy and delete with 410 (tried Dec 10 on
  demo-hlx6), so a backup or reset there fails at its first copy and changes nothing. On main the worker refuses to delete a source-bus clone.
  [#166](https://github.com/scdemos/demo/pull/166) adds a Helix 6 delete (Dec 10): it removes the redirects and
  metadata sheets one by one, unpublishes and unpreviews everything under `/` in bulk, moves the Source Bus
  content to the trash and empties it, then deletes the site, repo and registry row as before. Versions,
  media-bus images and snapshots stay. Until [adobe/helix-api-service#629](https://github.com/adobe/helix-api-service/pull/629) (merged Dec 10, in release
  v1.95.22; confirmed by the Dec 11 delete of `ci-hlx6-1211`), unpublishing `/redirects.json` on Helix 6 left the live redirects, because
  helix-api-service passed the request info where the partition name belongs
  ([unpublish.js#L62](https://github.com/adobe/helix-api-service/blob/2b74a80e28b4b35547dad13c6ccbca48083ebfb2/src/live/unpublish.js#L62)),
  so a later demo with the same name served them again ([adobe/helix-api-service#628](https://github.com/adobe/helix-api-service/issues/628), closed). On the branch's worker Preview it deleted `ci-hlx6-1210`
  in about a minute, and 65 paths answer 404 on aem.page and aem.live.
  Backup and reset: [#263](https://github.com/scdemos/demo/pull/263) (merged Dec 10, `adminhx6`) backs up and resets
  Helix 6 templates through the Helix 6 API. The backup is in the new Helix 6 site `scdemos/demo-backup` (created
  Dec 10: site config only, code from `scdemos/demo`, demo-hlx6's admins as its only role), one folder per template.
  Demo Admin reads each file and writes it with PUT, byte for byte, at 2.5 calls a second per site. Reset restores
  what differs, moves what was added to `.trash`, republishes the restored pages, unpublishes the added ones and
  updates the query index. Tested in the browser: a backup of demo-hlx6 (335 files, byte for byte) and a reset of a
  test clone (source, aem.page, aem.live and query index match the backup). The first backup of demo-hlx6 into `scdemos/demo-backup` ran from da.live with `?ref=adminhx6` (Dec 10): 335 files in about 12 minutes, byte for byte, with its row in the operations log. Kunwar approved and merged
  [#263](https://github.com/scdemos/demo/pull/263) on Dec 10, and [#166](https://github.com/scdemos/demo/pull/166) (merged Dec 11) brought the delete. The production
  worker hasn't deleted a Helix 6 demo yet.

- [ ] **Open demo-hlx6 to everyone on demo** ([#261](https://github.com/scdemos/demo/issues/261)): done Dec 11 except a cleanup. After
  [#276](https://github.com/scdemos/demo/pull/276) merged (Kunwar, `e625a9a`), the row got status `live` and a caution as its description:
  it's a Helix 6 demo and not every tool works there yet. Clone it shows the description under the template choice
  since [#262](https://github.com/scdemos/demo/pull/262) (merged Dec 10, `tpldesc`). [#276](https://github.com/scdemos/demo/pull/276) gives requesters (and partners
  browsing before they clone) the template's `view` role instead of `author` and `publish`, and adds viewer shares
  to the demo's `view` role. Its live test passed on Dec 11, and so did the test with a partner account on
  production after the switch: `view` on demo-hlx6 and no `author` or `publish` after its clone. Left: that test
  account's 4 entries in the scdemos DA permissions sheet (read on `/demo` and `/demo-hlx6`), which need
  someone with `CONFIG` write to remove ([#278](https://github.com/scdemos/demo/issues/278) tracks the gap behind it). The first test also found, not caused by the PR, that da-collab saves a
  `view` user's edits under an author's account while the author has the same doc open: it treats every Helix 6
  connection as writable and saves with the first writable connection's token. demo-hlx6 gives `*@adobe.com` the
  `view` role, so this applies today; [#277](https://github.com/scdemos/demo/issues/277) tracks it, and the switch didn't wait for it. Since
  [#269](https://github.com/scdemos/demo/pull/269) (merged Dec 10), `live` means everyone Clone it lets in; with `PUBLIC_ACCESS` at `partners`
  ([#266](https://github.com/scdemos/demo/pull/266), merged Dec 10) that includes the partners in `scdemos/demo-registry/partners` (one tester
  today), which is fine (Ben, Dec 11).

- [ ] **Clone it: taking back a partner's template access** ([#278](https://github.com/scdemos/demo/issues/278)): `/cloneit/browse` puts a partner
  into the read rows of the live templates and into demo-hlx6's `view` role, and a clone does the same for the
  requester. Taking someone out of the partners sheet leaves both, and Clone it has no route that removes them. A
  demo admin without `CONFIG` write on the scdemos org can't remove the rows by hand either (partner test, Dec 11).

- [x] **Frescopa Studio** ([#205](https://github.com/scdemos/demo/issues/205)): [#239](https://github.com/scdemos/demo/pull/239) merged Dec 11
  (Kunwar, `96c1a14`). Preview, Publish and Status use the Helix 6 API on upgraded sites. On main, Studio
  still reads and saves `.html` through DA on demo-hlx6, and the phone app still points at demo; both move
  with [#272](https://github.com/scdemos/demo/issues/272).

- [ ] **Page insights** ([#206](https://github.com/scdemos/demo/issues/206)): the worker rejects
  demo-hlx6 at preflight. Do not simply change `SITE`: the write check treats a missing `X-da-actions`
  header as write access, and the Helix 6 bridge omits it. GA4 reports also combine both hostnames.

- [x] **Access app** ([#207](https://github.com/scdemos/demo/issues/207)): since [#244](https://github.com/scdemos/demo/pull/244)
  (Dec 8) the access worker only accepts adobe.com accounts; the requests sheet write through admin.da.live
  is gone. Adobe sign-ups join `da-demosite-authors`, which has roles on demo-hlx6.

- [ ] **Content search worker** ([#208](https://github.com/scdemos/demo/issues/208)):
  [#240](https://github.com/scdemos/demo/pull/240) (draft, `srchcors`, linked to the issue) adds demo-hlx6 origins
  to the content-search worker. Both live preflights lacked the allow-origin header; the updated config
  passed both locally. Search still uses demo's content. Merge and deploy `workers/content_search`
  manually. The other workers are tracked elsewhere: Clone It in [#187](https://github.com/scdemos/demo/issues/187)
  ([#166](https://github.com/scdemos/demo/pull/166) adds demo-hlx6's origins, and every route needs an IMS token
  since [#243](https://github.com/scdemos/demo/pull/243)), Page Insights in [#206](https://github.com/scdemos/demo/issues/206).
  The access worker ([#244](https://github.com/scdemos/demo/pull/244)) doesn't need demo-hlx6's origins: the
  access app works for the whole org, and Clone It links to it on demo.

- [ ] **Customer demos** ([#209](https://github.com/scdemos/demo/issues/209)): the provisioning
  workflow creates code only. The `customer-demo` skill still assumes legacy DA and
  hasn't been tested on Helix 6. Port and test the skill when a customer needs a Helix 6 clone.

---

## Pending: Config and content (our side)

- [ ] **Structured content is JSON-only on Helix 6**
  ([#272](https://github.com/scdemos/demo/issues/272)): since Dec 10 the form editor and the aem-apps
  schema editor read and write only `.json` there. On Dec 11 a converter (sc2json, outside the repo)
  wrote demo-hlx6's 5 schemas and 8 documents as `.json` next to the `.html`, and the 8 documents are
  previewed (7 also published) as `.json`
  ([results](https://github.com/scdemos/demo/issues/272#issuecomment-7617688875)). Frescopa Studio:
  [#273](https://github.com/scdemos/demo/pull/273) merged Dec 11: it reads and saves `.json` on Helix 6
  and `.html` on DA sites, and demo-hlx6 serves it. Slides presenter:
  [#274](https://github.com/scdemos/demo/pull/274) merged Dec 11 (Kunwar). Eric Van Geem and Kunwar are
  requested on the app PR. Frescopa app: [frescopa-app#7](https://github.com/scdemos/frescopa-app/pull/7)
  (open, `appjson`, `?site=scdemos/demo-hlx6`). The
  [runbook](https://github.com/scdemos/demo/issues/272#issuecomment-7606676257) has the merge order, the
  "Manage Schemas" link and taking down the `.html` copies.

- [x] **Keep the copy current** ([#213](https://github.com/scdemos/demo/issues/213)): the AJO guide, two
  videos and three audience fragments are live on demo-hlx6. The showcase links to all 28 guides. Keep
  the static cards: Dynamic Media has a newer preview that hasn't been published. Dec 11: `/en/booking`
  and the trial campaign use the form block, with the two sheets and confirmations copied; both sheets
  have a hidden `_dryrun` = `1` row, so demo-hlx6 submissions go to the contact worker as dry runs and
  nothing goes to Slack (keep the rows on resync). The Benefits challenger is copied, and the Forms
  guide, form and search block docs, Target guide, docs index and reuse page carry legacy's newer text.
  `/en/guides/first-90-days` no longer shows raw `<time>` markup, on both sites. A live compare of the
  shared pages leaves only intended differences. Shared settings, decided Dec 11: demo-hlx6 stays without
  martech. Its `metadata.json` has none of legacy's GA4, GTM, Launch, datastream, Target or AJO columns,
  so martech doesn't run there or in clones, the Target and AJO guide links keep opening legacy, and the
  docs index says a copy starts without them. Closed Dec 11; the next resync gets a new issue. Keep the
  `_dryrun` rows, the demo-hlx6 edits in [#191](https://github.com/scdemos/demo/issues/191),
  [#193](https://github.com/scdemos/demo/issues/193) and
  [#195](https://github.com/scdemos/demo/issues/195) and the eight
  [#200](https://github.com/scdemos/demo/issues/200) paths.

- [ ] **Walkthrough again** ([#202](https://github.com/scdemos/demo/issues/202)): all 28 how-tos linked
  from demo-hlx6 return 200. Dec 11: 21 of the 40 legacy DA links on 18 pages open demo-hlx6 now, the 5
  structured content links included, and the guides' JSON links open demo-hlx6's
  `/en/app/experience.json`. The other 19 stay on legacy on purpose: the shared Access and Clone it apps,
  Target offers and AJO Benefits (martech only runs on legacy), page insights and Media Library until
  [da-nx#944](https://github.com/adobe/da-nx/pull/944) (open).
  [#241](https://github.com/scdemos/demo/pull/241) (draft, `fragpath`) stops the site from treating DA
  authoring links as fragments. The signed-in walkthrough ran Dec 11 with the group-only test account
  (roles restored and read back): with the roles of `*@adobe.com` it reads but can't save or preview,
  with those of `da-demosite-authors` it saves, previews, publishes and opens the site config. The editor
  doesn't tell a view-only user that edits aren't saved, and the collab server saved that edit with the
  next author edit. Open: the 2 Media Library links once
  [da-nx#944](https://github.com/adobe/da-nx/pull/944) (open) merges, and `?site=scdemos/demo-hlx6` on
  the guides' live app links once [frescopa-app#7](https://github.com/scdemos/frescopa-app/pull/7) (open)
  merges. Until then the app shows legacy's content, so the omnichannel walkthrough's last step doesn't
  hold on demo-hlx6.

- [x] **Event template images** ([#201](https://github.com/scdemos/demo/issues/201)): the hero and image
  metadata used demo's host. Dec 11: the JSON-to-HTML `/en/events/` entry has a per-site
  `relativeURLPrefix` on both sites, and [#279](https://github.com/scdemos/demo/pull/279) merged Dec 11
  makes the template use the relative `{{image}}`. After the merge, the 8 event pages load their images
  from the site they're on, on demo and demo-hlx6, preview and live, and their JSON-LD parses. Known
  limit: the worker turns `&quot;` back into `"`, so a double quote in event text would break the
  JSON-LD; today's events have none. Closed Dec 11.

- [ ] **Orphan pages on demo** ([#200](https://github.com/scdemos/demo/issues/200)): `/en/offers/member-week`
  has a DA source on demo again (restored Dec 11 from the published page, then previewed and published).
  demo still serves 7 pages whose source is gone (`/de/fragments/contact-us`, `feedback`, `got-feedback`,
  `tabs-about-us`, the two `/fragments/offers/hero-*` Target offers, `/docs/library/blocks/journey-map`);
  demo-hlx6 kept their October copies live. Ask their last editors (Mark, Kunwar, Jian) whether to
  restore or unpublish them; a Slack draft is ready. Keep these eight paths out of removal.

- [x] **Access roles** ([#190](https://github.com/scdemos/demo/issues/190)): on Dec 11 the group-only
  test account, with its group briefly in the roles of `*@adobe.com` and then of `da-demosite-authors`,
  behaved as the policy checks predicted (details in [#202](https://github.com/scdemos/demo/issues/202)).
  An email wildcard (`*@ben-peter.com` in `view` and `config`) matched the same way. Request Publish
  passed with the same account on Dec 8 ([#183](https://github.com/scdemos/demo/issues/183)). Closed Dec
  11 without a check by a `da-demosite-authors` member: adding one needs a CAS Hub admin, and the test
  group and the wildcard cover the same role mapping.

- [x] **how-to-add-new-users** ([#191](https://github.com/scdemos/demo/issues/191)): the
  [demo-hlx6 guide](https://main--demo-hlx6--scdemos.aem.live/demo-docs/usecases/how-to-add-new-users)
  explains the IMS group roles and links to User Admin. The legacy guide is unchanged. Preserve the
  demo-hlx6 note on each resync; the pages differ on purpose.

- [x] **Broken images and videos** ([#193](https://github.com/scdemos/demo/issues/193)): on
  demo-hlx6 and, since Dec 11, on legacy demo, both membership pages use their hero as the social
  image, the event template no longer has the broken picture under Where, and the GA4 video serves its
  MP4 on live. A later copy from demo keeps the fixes.

- [x] **xmod reskin prompt** ([#195](https://github.com/scdemos/demo/issues/195)): the
  [demo-hlx6 sample](https://main--demo-hlx6--scdemos.aem.live/demo-docs/media/healthdemo-xmod-prompt)
  checks the target site, lists both sets of API routes, keeps TLS verification on and uses the code
  repo for code sync. Preview and live match. The legacy sample is unchanged; keep the updated
  demo-hlx6 copy when resyncing. The unlinked `media/old` copy was not edited.

- [x] **Canvas metadata recheck** ([#196](https://github.com/scdemos/demo/issues/196)): the signed canvas
  read of the gated [guide](https://main--demo-hlx6--scdemos.aem.page/en/guides/first-90-days) returns
  200 since Dec 11, and the auth state toggle switches between the sign-in prompt and the member
  sections. The canvas let `metadata.json` override page-level nav and footer (seen on
  `/drafts/hlx6-tests/g1-authoring/nav-override`), filed as
  [da-universal#358](https://github.com/adobe/da-universal/issues/358) (closed). The fix
  [da-universal#359](https://github.com/adobe/da-universal/pull/359) merged Dec 11 and is deployed: the
  canvas render of `nav-override` now has the page's nav and footer.

- [ ] **Test content** ([#197](https://github.com/scdemos/demo/issues/197)): keep `/drafts/hlx6-tests/`
  (15 folders, 48 files on Dec 11) while open PRs link there.
  [da-nx#944](https://github.com/adobe/da-nx/pull/944) (open) uses the Media Library probe, the `faq-g2`
  `.json` is structured content, and `g1-authoring/nav-override` is the canvas metadata test case of
  [da-universal#359](https://github.com/adobe/da-universal/pull/359) merged Dec 11. `booking213` holds the form
  dry-run pages and `roles202` the role test page. The drafts are outside the query index and Clone It
  skips the folder. The folder goes once those are done, `booking213` and `roles202` with it. List it
  again before removing anything.
