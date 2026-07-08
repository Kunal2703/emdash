// store-provisioner/test/index-bootstrap.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { ensureRegistryDatabase } = require('../src/registry-bootstrap');

function fakeAdmin(exists) { const q=[]; return { q, async query(sql,p){ q.push({sql,p}); return { rows: exists ? [{ '?column?':1 }] : [] }; } }; }

test('creates the registry db when absent', async () => {
  const a = fakeAdmin(false);
  await ensureRegistryDatabase(a, 'provisioner');
  assert.match(a.q[0].sql, /select 1 from pg_database/i);
  assert.deepStrictEqual(a.q[0].p, ['provisioner']);
  assert.match(a.q.map(x=>x.sql).join('\n'), /create database provisioner/i);
});

test('skips create when the db already exists', async () => {
  const a = fakeAdmin(true);
  await ensureRegistryDatabase(a, 'provisioner');
  assert.ok(!a.q.map(x=>x.sql).join('\n').match(/create database/i));
});

test('rejects an unsafe registry db name', async () => {
  await assert.rejects(() => ensureRegistryDatabase(fakeAdmin(false), 'x; drop'), /identifier|invalid/i);
});
