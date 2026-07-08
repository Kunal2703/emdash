// store-provisioner/test/dburl.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { buildDatabaseUrl } = require('../src/dburl');

test('buildDatabaseUrl assembles a postgres URL with sslmode', () => {
  const url = buildDatabaseUrl({
    host: 'rds.internal', user: 'emdash_demo_ab12cd',
    password: 'p@ss/w:rd', database: 'emdash_demo_ab12cd',
  });
  assert.strictEqual(
    url,
    'postgres://emdash_demo_ab12cd:p%40ss%2Fw%3Ard@rds.internal:5432/emdash_demo_ab12cd?sslmode=no-verify'
  );
});

test('buildDatabaseUrl round-trips through URL back to the raw password', () => {
  const url = buildDatabaseUrl({ host: 'h', user: 'u', password: 'a b&c=d', database: 'db' });
  assert.strictEqual(decodeURIComponent(new URL(url).password), 'a b&c=d');
});
