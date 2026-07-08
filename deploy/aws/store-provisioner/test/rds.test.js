// store-provisioner/test/rds.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { createStoreDb, dropStoreDb, assertIdent } = require('../src/rds');

function fakeAdmin() { const q = []; return { q, async query(sql){ q.push(sql); return { rows: [] }; }, async end(){} }; }

test('assertIdent rejects non-emdash identifiers', () => {
  assert.throws(() => assertIdent('drop'), /identifier/i);
  assert.throws(() => assertIdent('emdash_x; drop table'), /identifier/i);
  assert.doesNotThrow(() => assertIdent('emdash_kunal_demo_ab12cd'));
});

test('createStoreDb creates role then database', async () => {
  const a = fakeAdmin();
  await createStoreDb(a, { db: 'emdash_demo', role: 'emdash_demo', password: "p'x" });
  assert.match(a.q[0], /create role emdash_demo login password 'p''x'/i);
  assert.match(a.q.join('\n'), /create database emdash_demo owner emdash_demo/i);
});

test('dropStoreDb grants owner role, then force-drops db, then drops role', async () => {
  const a = fakeAdmin();
  await dropStoreDb(a, { db: 'emdash_demo', role: 'emdash_demo' });
  const grantIdx = a.q.findIndex((s) => /grant %i to current_user/i.test(s) && /pg_roles/i.test(s));
  const dbIdx = a.q.findIndex((s) => /drop database if exists emdash_demo with \(force\)/i.test(s));
  const roleIdx = a.q.findIndex((s) => /drop role if exists emdash_demo/i.test(s));
  assert.ok(grantIdx >= 0, 'grants owner role to current_user (RDS ownership)');
  assert.ok(grantIdx < dbIdx, 'grant before drop database');
  assert.ok(dbIdx >= 0 && roleIdx >= 0, 'drop db + role present');
  assert.ok(dbIdx < roleIdx, 'database dropped before role');
});
