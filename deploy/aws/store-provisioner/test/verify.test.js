const { test } = require('node:test');
const assert = require('node:assert');
const { waitForHttp } = require('../src/verify');

test('waitForHttp returns ok on first 200', async () => {
  const r = await waitForHttp('http://x', { fetchFn: async () => ({ status: 200 }), sleep: async () => {} });
  assert.deepStrictEqual({ ok: r.ok, status: r.status }, { ok: true, status: 200 });
});

test('waitForHttp retries then gives up', async () => {
  let n = 0;
  const r = await waitForHttp('http://x', {
    tries: 3, fetchFn: async () => { n++; return { status: 503 }; }, sleep: async () => {} });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(n, 3);
});
