# Demo Admin

Backs up and resets the template sites CloneIt clones from, and deletes CloneIt demos.

```
https://da.live/app/scdemos/demo/tools/demo-admin/demo-admin
```

## Who can use it

Demo admins only: people with `write` on `/` in the scdemos DA permissions sheet
(`da.live/config#/scdemos/`, tab `permissions`). Anyone else sees "demo admins only". The check is DA's answer
to what you may do with the org (`GET /list/scdemos`, the `x-da-actions` header): the worker makes it to list the
demo clones, for test templates and for sharing or deleting someone else's demo, and Demo Admin makes it when
you open **Backup and reset**, which works with your own token.

The tabs show right away. The dashboard and the demo clones load side by side, and **Backup and reset** loads
when you open it.

## Tabs

- **Dashboard**: what's happening on the demo platform. When someone was taken off the partners sheet but can still read
  a template through CloneIt, they're listed under **Left the partners list**. **Remove access** takes back that access, one
  person at a time; demos they made or were given stay. See
  [Taking a partner's access back](../../workers/API.md#taking-a-partners-access-back).
- **Template sites**: pick a template, then **Backup** (an incremental copy of its content, including the `.da` folder but not the
  top-level `drafts` folder) or **Reset** (puts that content back to its last backup; `drafts` is left as it is). Where the backup
  is depends on where the template's content is:
  - DA templates: `scdemos/demo-registry/backup/<template>`.
  - Helix 6 templates (content in the Source Bus): the Helix 6 site `scdemos/demo-backup`, folder `<template>`. See
    [Helix 6 templates](#helix-6-templates).

  One place for both doesn't work: DA answers a copy into a Helix 6 site with 410, and the Source Bus refuses DA pages, whose
  images link to `content.da.live`. Demo Admin checks a template's platform each time you pick it, so when a template such as
  `demo` moves to Helix 6, its next backup goes to `demo-backup` without a code change. That first backup copies everything, and
  the old backup in `demo-registry` isn't used anymore. Once no DA template is left, `demo-registry/backup` can go.
- **Demo clones**: every CloneIt demo, found as the scdemos GitHub repos tagged `customer-demo` (template
  sites are never listed), with a filter by name or requester. **Delete** unpublishes and unpreviews the demo's pages, removes its DA permission rows and content,
  then deletes its site config and GitHub repo. You type the demo's name to confirm. Whatever was already deleted by
  hand is skipped. A demo whose GitHub repo is gone is still listed (from the demo registry), marked
  "(repo already deleted)", so Delete can remove what's left of it.

When a backup, reset, delete or access removal finishes, Demo Admin adds it to the
[operations log](https://da.live/sheet#/scdemos/demo-registry/demo-admin-operations). Keep the tab open until
then: a delete goes on in the worker if you close it, but isn't logged.

## Helix 6 templates

When the Admin API's ping says a template is on Helix 6 (header `x-api-upgrade-available`), Demo Admin uses the
[Helix 6 API](https://www.aem.live/docs/api.html) instead of DA and the Admin API:

- The backup is in the Helix 6 site `scdemos/demo-backup`, folder `<template>`. Only demo admins have a role there.
- The Source Bus can't copy to another site, so Demo Admin reads each file and writes it as it is (`PUT`). Pages
  keep their `./media_` images, which stay in the template's media bus, so they show again after a reset. A page
  with an image linked by its full address can't be written that way, and the backup stops at that page.
- The Helix 6 API allows 10 calls a second per site. Demo Admin makes at most 2.5 calls a second per site, so the
  template's authors and other tools have the rest. A call the limit refuses waits for its `retry-after` (a minute)
  and is tried again; a timeout, server error or network error is tried again after 2 s, three tries at most. The
  first backup of demo-hlx6 (335 files) took 12 minutes on Dec 10, and later ones copy only what changed.
- Deleted files go to the site's `.trash`, which backup and reset leave alone.
- There's no full backup or full reset: they exist for files DA leaves out of its listings, and the Source Bus lists
  every file.

## Testing a new template

A template whose row in the [template sheet](../../workers/cloneit_token/README.md#templates) has
`status` `test` only shows up when you add `?templates=test`:

```
https://da.live/app/scdemos/demo/tools/demo-admin/demo-admin?templates=test
```

It's listed as "Title (site, test)" in the template choice, so you can back it up and reset it before it goes
live. To try a full clone, open [CloneIt](../cloneit/README.md#testing-a-new-template) with the same parameter,
then delete the test demo in the **Demo clones** tab.

## Trying a branch

Add `?ref=<branch>` to load Demo Admin's code from that branch, and `&worker=<branch>` to call that branch's
worker preview (see [Branch Previews](../../workers/cloneit_token/README.md#branch-previews)).
