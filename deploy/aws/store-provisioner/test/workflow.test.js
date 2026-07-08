// store-provisioner/test/workflow.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { provisionStore } = require('../src/workflow');
const { TaskBus } = require('../src/events');

function deps(overrides = {}) {
  const order = [];
  const base = {
    registry: { insert: async () => order.push('insert'), setStatus: async (_s, st) => order.push(`status:${st}`), setUrl: async () => order.push('url') },
    bus: new TaskBus(),
    ensureNamespace: async () => order.push('ns'),
    readMasterDbCreds: async () => ({ host: 'rds', port: 5432, username: 'postgres', password: 'm', dbname: 'postgres' }),
    connectAdmin: async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
    createStoreDb: async () => order.push('createdb'),
    applyStoreSecret: async () => order.push('secret'),
    helmInstallStore: async () => order.push('helm'),
    waitForHttp: async () => ({ ok: true, status: 200 }),
    config: { rdsSecretName: 'sec', s3Bucket: 'b', appRoleArn: 'arn', image: 'ecr/emdash:v3', region: 'eu-north-1', hostSuffix: 'emdash.myscalablesite.com', chartDir: '/charts/emdash' },
    order,
  };
  return { ...base, ...overrides };
}

test('provisionStore runs steps in order and returns the store URL', async () => {
  const d = deps();
  const res = await provisionStore({ name: 'Kunal Demo', taskId: 't1' }, d);
  assert.match(res.slug, /^kunal-demo-[a-z0-9]{6}$/);
  assert.strictEqual(res.url, `https://${res.slug}.emdash.myscalablesite.com`);
  assert.deepStrictEqual(
    d.order.filter((s) => ['insert', 'ns', 'createdb', 'secret', 'helm', 'url', 'status:live'].includes(s)),
    ['insert', 'ns', 'createdb', 'secret', 'helm', 'url', 'status:live']);
  const pcts = d.bus.history('t1').map((e) => e.pct).filter((p) => p != null);
  assert.deepStrictEqual(pcts, [15, 40, 85, 95, 100]);
});

test('provisionStore marks failed and emits error when helm fails', async () => {
  const d = deps({ helmInstallStore: async () => { throw new Error('helm boom'); } });
  await assert.rejects(() => provisionStore({ name: 'X', taskId: 't2' }, d), /helm boom/);
  assert.ok(d.order.includes('status:failed'));
  assert.ok(d.bus.history('t2').some((e) => e.error));
});
