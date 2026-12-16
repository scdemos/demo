# EMA: the migration engine for a customer demo

EMA is the `adobe-aem-ema` MCP server (some harnesses also list it as `ema-*`). It's a chat agent that
migrates pages into the **loaded** site's repository and workspace. In this skill EMA does the heavy
migration (page analysis, content import, block mapping, first pass of styling) on the CloneIt site
`scdemos/<slug>`, on top of the base demo's block library. The agent running this skill stays in
charge: it briefs EMA, reviews what EMA makes, brings the code home, syncs content, and runs the gates.
The parity gate (`parity.mjs`) decides when the demo is done, not EMA's report.

Used by SKILL.md phase 5 (EMA migration). Scripts: `scripts/ema-message-check.mjs`,
`scripts/ema-pull.mjs`.

## Guardrails (every EMA call)

1. **Chat on this site, never auto-migration.** `submit_auto_migration` always creates a new site
   and repo. It can't reuse the CloneIt repo, its DA content or the block library. Use
   `send_chat_message` on the demo site only.
2. **Right site, every time.** Before every EMA action, call `get_current_site`. If it isn't
   `scdemos/<slug>`:
   - nothing loaded: `switch_site` to `https://main--<slug>--scdemos.aem.page` and check again;
   - another site loaded: someone may be running it (EMA's session is shared with the EMA app).
     Ask the SC once before `switch_site`, unless run.json records that they said EMA is free.
   Never `switch_site` away from a run that's in progress.
3. **One turn at a time.** While an EMA turn runs (`check_chat_status` says working or waiting),
   don't send. Write each next message to `ema/NN-<topic>.held.md`. When the turn has ended:
   1. Re-read the held messages against what EMA has done since, and drop what it already fixed.
   2. Check the next one with `node $S/ema-message-check.mjs --next` (fails on replay triggers,
      publish requests, other sites).
   3. Send only that one, then rename it to `.sent.md`.
   Answer EMA's multiple-choice questions with `answer_chat_question`, never with a new message
   (a new message queues behind the paused turn).
4. **Replay words.** EMA drops (when busy) or reruns (when idle and `catalog/` exists) any message
   that pairs repeat, redo, rerun, restart, "run again" or "do again" with analysis, analyze, page
   analysis, templating, template discovery, tuning, name templates, block cataloging, catalog blocks
   or block identification. Negating it doesn't help: "don't repeat the analysis" triggers it too.
   Name the concrete change instead. `ema-message-check.mjs` catches it.
5. **EMA never publishes, syncs or pushes.** You review first, then sync with `push_content_to_da`,
   push with git, and preview or publish through `site-tab.js`. If EMA publishes, works on the wrong
   site or overloads the source site, stop sending and tell the SC. `cancel_chat` drops every queued
   message, so use it only with the SC's OK.
6. **"Turn complete, no new assistant text" doesn't mean EMA is stuck.** Check `list_changed_files`
   and `list_changed_content` first.
7. **Watch while it works.** Every 2 minutes, run `check_chat_status` with the latest chatId, then
   `list_changed_content` and `list_changed_files`. Review new pages as they appear (below), so the
   fixes are ready when the turn ends. Give the SC one line per check.
8. **Answer EMA's questions yourself** with the option that keeps real pages, real slugs and real
   copy (fidelity rules F1–F5). Ask the SC only when no option fits those rules.

## The first message (new session)

Send it with `new_session: true`. Fill in `<CUSTOMER URL>`, `<slug>` and the scope from phase 3
(`run.json` `scope`). Check it with `ema-message-check.mjs` first.

```text
Migrate <CUSTOMER URL> into this site (scdemos/<slug>) as a customer demo that looks as close as possible to the real site. The site already has a block library; build on it. The base demo pages are backed up in DA under /drafts/demo-backup and unpublished. Ignore any base pages still in your local workspace, overwrite at the original slugs, and write the nav and footer to /fragments/nav and /fragments/footer.

Scope (real pages only, same slugs as the original): <one URL per line from run.json scope>. Don't invent pages. If the site root redirects to a locale, add that redirect to redirects.json.

Rules:
1. Look and feel like the real site. Theme the site by changing only the BRAND TOKENS block at the top of styles/styles.css (don't rename tokens), with the customer's real colours sampled from the live site. Use the customer's fonts in styles/fonts.css: their web font files if they serve them, otherwise the closest open font with a size-adjust fallback. Save the customer's logo as an SVG (their own if they have one) for /icons/logo.svg in the DA site's /icons folder, not in git (I upload it), and their favicon as favicon.ico in the repo root. In the nav's brand section the home link holds :logo: (no text when the logo is a wordmark); never leave that section empty. Match CTA shape, colour and text case, heading weight and case, link colour, and header background.
2. Reuse the existing blocks. Read a block's JS before using it. When the look differs, add a generically named variant or section style to the existing block. No customer-named blocks. Add a new block only when the content model or interaction really differs. Keep every variant opt-in, so the base look stays the same when it isn't used. Don't hard-code colours in block CSS: use the tokens (color-mix(in srgb, var(--token) N%, transparent) for alpha).
3. Real content only: headings, copy, stats, CTAs and images from the original. No filler text.
4. Real media: bring every image, video poster and icon from the original into the site's own media, so the DA sync uploads it. No img src may point at the customer's hosts, and no base demo image may stay on a migrated page. Request each file in its real format (CDNs often send AVIF or WebP under .jpg names), keep the alt text, and use the original's crops. Brochure PDFs and links to pages outside the scope may stay on the customer's domain.
5. Match the header and footer: utility bar, the full menu tree (every level), logo, search, CTAs, footer columns, legal band. Mobile menu too.
6. Match the layout section by section: alignment, full-bleed bands, tone, columns, carousels, tabs, accordions, at 1440 and 390 px.
7. A section that appears on 2 or more pages becomes /fragments/<generic-name>, placed with a fragment block.
8. Metadata: each page table gets Title (from <title>), Description (og:description, else the meta description, else the first lead paragraph trimmed to about 160 characters) and Image (the page's own hero image). Settings that are the same on every page go in metadata.json, not on each page.
9. Forms: the sheet link in row 1 is site-relative (/forms/<name>.json). Row 2 of every form block is https://demo.bbird.live/contact-us/. A real submission posts to a live Slack channel: never submit one. A thank-you screen becomes a confirmation fragment.
10. The 404 page: rewrite /fragments/404 from the customer's own not-found page (open a URL that can't exist on their site): their heading, text, links (to demo pages) and illustration (as an image in the first section, which replaces the generic "404" graphic). No base copy may stay in it.
11. Don't edit scripts/aem.js, head.html or package-lock.json. Don't change scripts/shared.js or scripts/scripts.js to make your local /content preview work. No new runtime dependencies. npm run lint must pass. Mobile-first CSS with breakpoints at 600, 900 and 1200 px.
12. Before you finish, check every page at 1440 and 390 px: blocks load, no broken images, no script errors, no sideways scrolling, one H1.
13. Don't publish, don't sync to DA, and don't commit or push. I review, sync and push.

When you're done, list the pages (original URL to local path), the blocks, variants, section styles and fragments you added or changed, the brand values you set (colours, fonts, logo), anything you changed outside these rules and why, and anything you couldn't reproduce.
```

## Review while EMA builds

As soon as pages appear, read the home page, a form page and a legal page with `download_content`
(and the changed code with `download_files`). Look for:

- img src pointing at the customer's hosts, or base demo images left on a migrated page;
- form sheet links pointing at the customer's domain;
- metadata tables that only have a Title, or the same rows repeated on every page;
- metadata keys, variants or section styles that content uses but no code defines (grep `blocks/`
  and `styles/`);
- base colour or font literals in CSS (the base's values are in `demo-manifest.json`
  `brandSlots.baseValues`), and the base fonts still loaded;
- changes to `scripts/shared.js`, `scripts/scripts.js`, `scripts/aem.js` or `head.html`;
- the header logo still being the base's (replace `/icons/logo.svg` in DA with `putIcon`), an
  `icons/*.svg` committed to git, or the nav's brand
  section empty or missing `:logo:` (the header then shows a menu link as the brand);
- `/fragments/404` still holding the base's copy (it survives the backup).

Write the fixes into the next held message as a numbered list, one concrete change per item with the
page and the block, and send it when the turn ends. Loop until EMA's report and your checks are clean.
Two or three rounds is normal. If the same point comes back twice, fix it yourself in phase 6.

## Bring the work home

1. **Code.** Run `list_changed_files`. Download only site code with `download_files` (at most 20
   paths per call): `blocks/`, `styles/`, `fonts/`, `templates/`, plus `scripts/` only
   with a reason. Icons EMA made (`icons/*.svg`) go to the DA `/icons/` folder with `site-tab.js`
   `putIcon`, not into git. Pass each result (or its spill file) to
   `node $S/ema-pull.mjs <output> [--dry-run]`. It splits the files back out, checks every byte
   count, refuses protected files, skips EMA's working files (`tools/importer/`, `.migration/`,
   `content/`), and warns on `scripts.js`/`shared.js`.
   Then:
   1. `git add -N` the new files.
   2. Revert preview-only hacks.
   3. `npm run lint`.
   4. `doctor.mjs --only code` (base literals, protected files).
   5. Review (phase 6), then commit and push.
   6. Write `ema/NN-sync-from-main.held.md`, so EMA updates from origin/main before its next change.
2. **Content.**
   1. Run `push_content_to_da` with the `.html` paths from `list_changed_content`. It only takes
      `.html`; it uploads images into per-page `.<page>/` folders and rewrites their src.
   2. Run `site-tab.js` `auditImages` on every synced page: no hosts other than
      `content.da.live/<org>/<slug>/`, every image loads.
   3. Write the JSON sheets with `site-tab.js`. Use `writeSheet` for `/forms/<name>.json` and
      `redirects.json`. Use `mergeMetadata` for the site-wide values: it **merges** into the `**/**`
      row and never replaces `metadata.json`, so the noindex rows, nav and footer paths and martech
      settings stay. Set `site-name`, `site-description` and `ajo-surface-host`
      (`main--<slug>--scdemos.aem.live`), and clear what `leftovers` reports.
   4. Bulk preview every page, fragment and sheet with `site-tab.js` `bulk`.
