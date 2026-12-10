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
  it('work on the platform and template repo the job was started with', async () => {
    const d = job({ template: 'demo-hlx6', platform: 'hlx6', templateRepo: 'demo' });
    expect(d.platform.name).toBe('hlx6');
    await d.provision({ site: 'acme' });
    expect(provisionStandalone.mock.lastCall[0]).toMatchObject({ site: 'acme', template: 'demo-hlx6', templateRepo: 'demo' });
    await d.grantPermissions({ site: 'acme', email: 'sc@adobe.com' });
    expect(grantDemoPermissions.mock.lastCall[0]).toMatchObject({ site: 'acme', template: 'demo-hlx6', platform: 'hlx6' });
  });
  it('treat jobs from before platforms as helix5 clones', () => {
    expect(job({}).platform.name).toBe('helix5');
  });
});
