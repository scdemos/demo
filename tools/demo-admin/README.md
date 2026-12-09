# Demo Admin

Backs up and resets the template sites CloneIt clones from, and deletes CloneIt demos.

```
https://da.live/app/scdemos/demo/tools/demo-admin/demo-admin
```

## Who can use it

Demo admins only: people with `write` on `/` in the scdemos DA permissions sheet
(`da.live/config#/scdemos/`, tab `permissions`). Demo Admin asks DA what you may do with the org
(`GET /list/scdemos`, the `x-da-actions` header). Anyone else sees "demo admins only". The worker checks
the same thing again for test templates and for deleting someone else's demo.

## Tabs

- **Template sites**: pick a template, then **Backup** (an incremental copy of its DA content, including the `.da` folder but not the
  top-level `drafts` folder) or **Reset** (puts that content back to its last backup; `drafts` is left as it is). Backups are kept in
  `scdemos/demo-registry/backup/<template>`.
- **CloneIt demos**: every CloneIt demo, found as the scdemos GitHub repos tagged `customer-demo` (template
  sites are never listed), with a filter by name or requester. **Delete** unpublishes and unpreviews the demo's pages, removes its DA permission rows and content,
  then deletes its site config and GitHub repo. You type the demo's name to confirm. Whatever was already deleted by
  hand is skipped. A demo whose GitHub repo is gone is still listed (from the demo registry), marked
  "(repo already deleted)", so Delete can remove what's left of it.

When a backup, reset or delete finishes, Demo Admin adds it to the
[operations log](https://da.live/sheet#/scdemos/demo-registry/demo-admin-operations). Keep the tab open until
then: a delete goes on in the worker if you close it, but isn't logged.

## Testing a new template

A template whose row in the [template sheet](../../workers/cloneit_token/README.md#templates) has
`status` `test` only shows up when you add `?templates=test`:

```
https://da.live/app/scdemos/demo/tools/demo-admin/demo-admin?templates=test
```

It's listed as "Title (site, test)" in the template choice, so you can back it up and reset it before it goes
live. To try a full clone, open [CloneIt](../cloneit/README.md#testing-a-new-template) with the same parameter,
then delete the test demo in the **CloneIt demos** tab.

## Trying a branch

Add `?ref=<branch>` to load Demo Admin's code from that branch, and `&worker=<branch>` to call that branch's
worker preview (see [Branch Previews](../../workers/cloneit_token/README.md#branch-previews)).
