// CloneJob: one Durable Object per site name. It runs a clone (clone.js) or a delete (admin.js) one slice
// per alarm, keeps its state between slices and answers status calls, so the job goes on when the caller
// leaves, and two jobs for the same name can't run at once.

import { DurableObject } from 'cloudflare:workers';
import {
  newJob, advance, publicView, failJob, ownerToRecord,
} from './clone.js';
import { platformFor } from './platform.js';
import { newDeleteJob, advanceDelete } from './admin.js';
import { orgConfigQueue } from './org-config.js';
import { fromResult } from './queue-result.js';
import {
  techFetch, githubClient, provisionStandalone, grantDemoPermissions,
} from './index.js';

const RETRIES = 2; // a failed slice runs again 5s, then 15s later before the job fails

export class CloneJob extends DurableObject {
  /** What a clone slice works with; the template is the one the job was started from. */
  deps(job) {
    const { env } = this;
    const gh = githubClient(env);
    const adminFetch = techFetch(env);
    const org = env.ORG || 'scdemos';
    // jobs started before templates came from the sheet were all clones of demo
    const template = job.template || 'demo';
    // the template's platform and code repo, as the job was started (jobs from before: helix5, the template's repo)
    const { platform, templateRepo } = job;
    return {
      org,
      template,
      skip: job.skip || [],
      platform: platformFor({ org, adminFetch, platform }),
      provision: (args) => provisionStandalone({ ...args, template, templateRepo }, env, gh),
      // through the org's queue, so a delete removing other rows at the same time can't undo this (or vice versa)
      grantPermissions: (args) => (env.ORG_CONFIG
        ? orgConfigQueue(env).grant({ ...args, template, platform }).then(fromResult)
        : grantDemoPermissions({ ...args, template, platform }, env, { adminFetch, gh })),
      sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
      now: () => Date.now(),
      log: (msg) => console.log(JSON.stringify({ clone: this.ctx.id.name, msg })),
    };
  }

  deleteDeps() {
    const { env } = this;
    return {
      env, gh: githubClient(env), adminFetch: techFetch(env), now: () => Date.now(),
    };
  }

  /** Starts `job` unless a clone or delete is running; returns { job } or { conflict, job }. */
  async begin(job) {
    const current = await this.ctx.storage.get('job');
    if (current?.status === 'running') return { conflict: true, job: publicView(current) };
    await this.ctx.storage.put('job', job);
    await this.ctx.storage.setAlarm(Date.now());
    return { job: publicView(job) };
  }

  async start(input) {
    return this.begin(newJob(input));
  }

  /** { email, repoId } of who asked for the demo of this name (recorded once their clone created its repo), or null. */
  async owner() {
    return (await this.ctx.storage.get('owner')) || null;
  }

  async startDelete(input) {
    return this.begin(newDeleteJob(input));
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
      delay = job.action === 'delete' ? await advanceDelete(job, this.deleteDeps()) : await advance(job, this.deps(job));
      job.attempts = 0;
    } catch (err) {
      console.log(JSON.stringify({
        clone: job.site, action: job.action || 'clone', phase: job.phase, error: err.message, attempts: job.attempts,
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
    // who may delete the demo, kept by the worker: recorded once a clone created its repo, dropped once deleted
    const owner = ownerToRecord(job);
    if (owner && !job.ownerRecorded) {
      await this.ctx.storage.put('owner', owner);
      job.ownerRecorded = true;
    }
    if (job.action === 'delete' && job.status === 'done') await this.ctx.storage.delete('owner');
    await this.ctx.storage.put('job', job);
    if (job.status === 'running' && delay != null) await this.ctx.storage.setAlarm(Date.now() + delay);
  }
}
