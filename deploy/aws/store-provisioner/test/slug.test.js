// store-provisioner/test/slug.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { makeSlug, dbIdentifier } = require('../src/slug');

test('makeSlug slugifies and appends the fixed suffix', () => {
  assert.strictEqual(makeSlug('Kunal Demo', () => 'ab12cd'), 'kunal-demo-ab12cd');
});

test('makeSlug lowercases, strips punctuation, collapses spaces', () => {
  assert.strictEqual(makeSlug('  My   Store!! ', () => 'zzzzzz'), 'my-store-zzzzzz');
});

test('makeSlug caps total length at 40 chars', () => {
  const long = 'a'.repeat(60);
  const slug = makeSlug(long, () => 'ab12cd');
  assert.ok(slug.length <= 40, `len ${slug.length}`);
  assert.ok(slug.endsWith('-ab12cd'));
});

test('makeSlug rejects empty names', () => {
  assert.throws(() => makeSlug('   ', () => 'ab12cd'), /name/i);
});

test('dbIdentifier converts hyphens to underscores with emdash_ prefix', () => {
  assert.strictEqual(dbIdentifier('kunal-demo-ab12cd'), 'emdash_kunal_demo_ab12cd');
});

test('dbIdentifier rejects invalid slugs (uppercase, punctuation, over-length)', () => {
  assert.throws(() => dbIdentifier('Kunal-Demo'), /invalid slug/);
  assert.throws(() => dbIdentifier('demo; drop table'), /invalid slug/);
  assert.throws(() => dbIdentifier('a'.repeat(41)), /invalid slug/);
  assert.doesNotThrow(() => dbIdentifier('kunal-demo-ab12cd'));
});
