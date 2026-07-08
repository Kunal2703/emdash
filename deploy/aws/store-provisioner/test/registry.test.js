// store-provisioner/test/registry.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { Registry } = require('../src/registry');

function fakePool(rowsFor = () => ({ rows: [] })) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return rowsFor(sql, params); } };
}

test('init creates the stores table', async () => {
  const pool = fakePool();
  await new Registry(pool).init();
  assert.match(pool.calls[0].sql, /create table if not exists stores/i);
});

test('insert parameterizes slug/name/task_id and status provisioning', async () => {
  const pool = fakePool();
  await new Registry(pool).insert({ slug: 's1', name: 'S1', taskId: 't1' });
  const c = pool.calls[0];
  assert.match(c.sql, /insert into stores/i);
  assert.deepStrictEqual(c.params, ['s1', 'S1', 't1', 'provisioning']);
});

test('list returns rows ordered by created_at desc', async () => {
  const pool = fakePool((sql) => /select .* from stores/i.test(sql) ? { rows: [{ slug: 's1' }] } : { rows: [] });
  const rows = await new Registry(pool).list();
  assert.deepStrictEqual(rows, [{ slug: 's1' }]);
  assert.match(pool.calls[0].sql, /order by created_at desc/i);
});
