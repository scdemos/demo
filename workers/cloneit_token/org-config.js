// OrgConfig: one Durable Object for the whole org that makes every worker change to the org's DA config (its
// permissions sheet) one after another. DA has no conditional write for config, so two jobs writing at once
// (a clone granting its requester while a delete removes another demo's rows) could each write back the
// other's old copy. Edits made by hand in DA can still overlap, and so can a branch Preview's jobs (Previews get
// their own Durable Objects but write the same sheet); production's jobs no longer overlap each other.

import { DurableObject } from 'cloudflare:workers';
import {
  techFetch, githubClient, grantDemoPermissions, grantBrowse, takeBackAccess,
} from './index.js';
import { removePermissions } from './admin.js';
import { asResult } from './queue-result.js';
import { applyShare, assertNoJobRunning } from './share.js';
import { platformFor } from './platform.js';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

export class OrgConfig extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.tail = Promise.resolve();
  }

  /**
   * Runs `fn` after every change started before it, whether those succeeded or failed. Returns its result as
   * data (queue-result.js), since RPC would drop an error's status.
   */
  serial(fn) {
    const run = this.tail.then(() => asResult(fn));
    this.tail = run;
    return run;
  }

  /** Adds a demo's requester rows (grantDemoPermissions). */
  grant(args) {
    const { env } = this;
    return this.serial(() => grantDemoPermissions(args, env, { adminFetch: techFetch(env), gh: githubClient(env) }));
  }

  /** Removes a demo's rows (removePermissions). */
  remove(site) {
    const { env } = this;
    return this.serial(() => removePermissions(env, site, techFetch(env), sleep));
  }

  /** Lets someone outside Adobe read the live templates (grantBrowse). */
  browse(args) {
    const { env } = this;
    return this.serial(() => grantBrowse(args, env, techFetch(env), sleep));
  }

  /** Takes back the template access of someone who left the partners sheet (takeBackAccess). */
  takeBack(args) {
    const { env } = this;
    return this.serial(() => takeBackAccess(args, env, techFetch(env), sleep));
  }

  /** Sets one person's share of a demo (applyShare): its permissions rows, site roles and GitHub access. */
  share(args) {
    const { env } = this;
    const org = env.ORG || 'scdemos';
    const adminFetch = techFetch(env);
    return this.serial(async () => {
      // a delete that started since the route checked: its permissions step may have run already
      await assertNoJobRunning(env, args.site);
      return applyShare(args, {
        org, adminFetch, gh: githubClient(env), platform: platformFor({ org, adminFetch }),
      }, sleep);
    });
  }
}

/** The org's queue for config changes. */
export const orgConfigQueue = (env) => env.ORG_CONFIG.getByName(env.ORG || 'scdemos');
