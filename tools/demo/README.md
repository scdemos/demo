# Demo presenter (`/tools/demo`)

Full-screen slide walkthrough driven by **JSON** from Document Authoring structured content (or any URL that returns that shape).

**Use:** Open **`/tools/demo/demo.html`**, paste a JSON URL (or a site-relative path like `demo-slides`). State is stored in **`localStorage`** (`tools-demo-walkthrough-v1`). **Change URL** clears deck, step, storage, and **`?url=`** in the address bar.

**Deep link:** `demo.html?url=…` — full URL or short path; the query string stays in the bar for sharing. Examples:

- a DA site's slides through the structured content worker: `?url=https%3A%2F%2Fda-sc.adobeaem.workers.dev%2Fpreview%2Fscdemos%2Fdemo%2Fdrafts%2Fdemo-slides%2Fdemo`
- a Helix 6 site's slides, which it delivers as JSON: the encoded `https://main--{site}--{org}.aem.page/{path}.json` (when the presenter runs on another host, the site must send `access-control-allow-origin`, set in its headers config)
- `?url=demo-slides` (resolves to `{origin}/demo-slides`)

**DA shortcuts** (when the slides URL, after redirects, points to a DA document): **pencil** → `da.live/form#/…` (edit structured content). **+** / setup **New** → `da.live/#/…` parent folder in browse (e.g. `…/docs/demo-slides`) to create documents. Works for Helix 6 JSON URLs (`{ref}--{site}--{org}.aem.page|live/{path}.json`), structured content worker `/preview/` and `/live/` URLs, and paths listed in **`DA_EDIT_BY_PATHNAME`** in `demo.js`. On a Helix 6 site, DA's form editor opens only the `.json` document: slides still kept as `.html` there need converting to JSON first.

**Schema:** [`demo-walkthrough.schema.json`](demo-walkthrough.schema.json). Wrapped `{ "data": { … } }` is supported.

**Docs:** [Structured content in DA](https://docs.da.live/developers/guides/structured-content)
