// store-provisioner/test/enckey.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { generateEncryptionKey } = require('../src/enckey');

test('generateEncryptionKey matches emdash_enc_v1_<43 base64url>', () => {
  const k = generateEncryptionKey();
  assert.match(k, /^emdash_enc_v1_[A-Za-z0-9_-]{43}$/);
});

test('generateEncryptionKey has no base64 padding or +/ chars', () => {
  const body = generateEncryptionKey().replace('emdash_enc_v1_', '');
  assert.ok(!body.includes('='), 'no padding');
  assert.ok(!/[+/]/.test(body), 'url-safe alphabet');
});

test('generateEncryptionKey is random each call', () => {
  assert.notStrictEqual(generateEncryptionKey(), generateEncryptionKey());
});
