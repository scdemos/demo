import { describe, it, expect, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));
vi.mock('../index.js', async (importOriginal) => ({
  ...(await importOriginal()),
  provisionStandalone: vi.fn(async (args) => ({ args })),
  grantDemoPermissions: vi.fn(async (args) => ({ args })),
}));

const { CloneJob } = await import('../clone-job.js');
const { provisionStandalone, grantDemoPermissions } = await import('../index.js');

const job = (over) => new CloneJob({ id: { name: 'acme' } }, { ORG: 'scdemos' }).deps({ site: 'acme', ...over });

describe('CloneJob slices', () => {
  it('work on the template the job was started from', async () => {
    const d = job({ template: 'demo2' });
    expect(d.template).toBe('demo2');
    await d.provision({ site: 'acme' });
    expect(provisionStandalone.mock.lastCall[0]).toMatchObject({ site: 'acme', template: 'demo2' });
    await d.grantPermissions({ site: 'acme', email: 'sc@adobe.com' });
    expect(grantDemoPermissions.mock.lastCall[0]).toMatchObject({ site: 'acme', template: 'demo2' });
  });
  it('treat jobs from before templates as clones of demo', () => {
    expect(job({}).template).toBe('demo');
  });
});
