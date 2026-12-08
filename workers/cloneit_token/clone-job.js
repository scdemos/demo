// CloneJob: one Durable Object per site name. It runs a clone (clone.js) one slice per alarm, keeps its
// state between slices and answers status calls, so the clone goes on when the caller leaves, and two
// clones of the same name can't run at once.

import { DurableObject } from 'cloudflare:workers';
import {
  newJob, advance, publicView, failJob,
} from './clone.js';
import { platformFor } from './platform.js';
import {
  techFetch, githubClient, provisionStandalone, grantDemoPermissions, templateSite,
} from './index.js';

const RETRIES = 2; // a failed slice runs again 5s, then 15s later before the job fails

export class CloneJob extends DurableObject {
  deps() {
    const { env } = this;
    const gh = githubClient(env);
    const adminFetch = techFetch(env);
    const org = env.ORG || 'scdemos';
    return {
      org,
      template: templateSite(env),
      platform: platformFor({ org, adminFetch }),
      provision: (args) => provisionStandalone(args, env, gh),
      grantPermissions: (args) => grantDemoPermissions(args, env, { adminFetch, gh }),
      sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
      now: () => Date.now(),
      log: (msg) => console.log(JSON.stringify({ clone: this.ctx.id.name, msg })),
    };
  }

  /** Starts a clone unless one is running; returns { job } or { conflict, job }. */
  async start(input) {
    const current = await this.ctx.storage.get('job');
    if (current?.status === 'running') return { conflict: true, job: publicView(current) };
    const job = newJob(input);
    await this.ctx.storage.put('job', job);
    await this.ctx.storage.setAlarm(Date.now());
    return { job: publicView(job) };
  }

  async status() {
    const job = await this.ctx.storage.get('job');
    return job ? publicView(job) : null;
  }

  async alarm() {
    const job = await this.ctx.storage.get('job');
    if (!job || job.status !== 'running') return;
    let delay = null;
    try {
      delay = await advance(job, this.deps());
      job.attempts = 0;
    } catch (err) {
      console.log(JSON.stringify({
        clone: job.site, phase: job.phase, error: err.message, attempts: job.attempts,
      }));
      job.attempts = (job.attempts || 0) + 1;
      // 4xx (e.g. not in the GitHub team, repo isn't a demo) won't change by trying again
      if (err.final || (err.status >= 400 && err.status < 500) || job.attempts > RETRIES) {
        failJob(job, err);
      } else {
        delay = 5000 * 3 ** (job.attempts - 1);
        job.message = `${job.message} (retrying)`;
      }
    }
    await this.ctx.storage.put('job', job);
    if (job.status === 'running' && delay != null) await this.ctx.storage.setAlarm(Date.now() + delay);
  }
}
