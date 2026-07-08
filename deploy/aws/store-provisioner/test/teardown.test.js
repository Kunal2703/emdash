// store-provisioner/test/teardown.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { deprovisionStore } = require('../src/teardown');
const { TaskBus } = require('../src/events');

test('deprovisionStore tears down in the right order', async () => {
  const order = [];
  const deps = {
    registry: { remove: async () => order.push('remove') },
    bus: new TaskBus(),
    helmUninstall: async () => order.push('helm'),
    readMasterDbCreds: async () => ({ host: 'r', port: 5432, username: 'p', password: 'm' }),
    connectAdmin: async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
    dropStoreDb: async () => order.push('dropdb'),
    deleteS3Prefix: async () => order.push('s3'),
    deleteNamespace: async () => order.push('ns'),
    config: { rdsSecretName: 'sec', s3Bucket: 'b' },
  };
  await deprovisionStore({ slug: 'demo-ab12cd', taskId: 't1' }, deps);
  assert.deepStrictEqual(order, ['helm', 'dropdb', 's3', 'ns', 'remove']);
  assert.strictEqual(deps.bus.history('t1').at(-1).pct, 100);
  const pcts = deps.bus.history('t1').map((e) => e.pct).filter((p) => p != null);
  assert.deepStrictEqual(pcts, [20, 45, 70, 90, 100]);
});

test('deprovisionStore continues best-effort when DB drop fails and marks delete_failed', async () => {
  const order = [];
  const deps = {
    registry: { remove: async () => order.push('remove'), setStatus: async (_s, st) => order.push(`status:${st}`) },
    bus: new TaskBus(),
    helmUninstall: async () => order.push('helm'),
    readMasterDbCreds: async () => ({ host: 'r', port: 5432, username: 'p', password: 'm' }),
    connectAdmin: async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
    dropStoreDb: async () => { throw new Error('db boom'); },
    deleteS3Prefix: async () => order.push('s3'),
    deleteNamespace: async () => order.push('ns'),
    config: { rdsSecretName: 'sec', s3Bucket: 'b' },
  };
  await deprovisionStore({ slug: 'demo-ab12cd', taskId: 't2' }, deps);
  assert.ok(order.includes('s3') && order.includes('ns'), 'S3 + namespace cleanup still ran');
  assert.ok(!order.includes('remove'), 'registry row NOT removed on partial failure');
  assert.ok(order.includes('status:delete_failed'), 'store marked delete_failed');
  const last = deps.bus.history('t2').at(-1);
  assert.strictEqual(last.pct, 100);
  assert.match(last.message, /errors/i);
});
