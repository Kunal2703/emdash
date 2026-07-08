const { test } = require('node:test');
const assert = require('node:assert');
const { ensureNamespace, applyStoreSecret, deleteS3Prefix } = require('../src/kube');

test('ensureNamespace applies a Namespace via a create|apply pipe', async () => {
  const calls = [];
  const exec = async (cmd, args) => { calls.push({ cmd, args }); return { stdout: '' }; };
  await ensureNamespace('emdash-demo-ab12cd', exec);
  assert.strictEqual(calls[0].cmd, 'sh');
  const script = calls[0].args.join(' ');
  assert.ok(script.includes('create namespace emdash-demo-ab12cd'));
  assert.ok(script.includes('kubectl apply -f -'));
});

test('applyStoreSecret sends secret values via stdin, never on argv', async () => {
  const calls = [];
  const exec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { stdout: '' }; };
  await applyStoreSecret({ ns: 'emdash-demo', name: 'emdash',
    databaseUrl: 'postgres://u:secretpw@h/db', encryptionKey: 'emdash_enc_v1_SECRETKEY' }, exec);
  const c = calls[0];
  assert.strictEqual(c.cmd, 'kubectl');
  assert.deepStrictEqual(c.args, ['apply', '-f', '-']);
  const argv = [c.cmd, ...c.args].join(' ');
  assert.ok(!argv.includes('secretpw'), 'db password not on argv');
  assert.ok(!argv.includes('emdash_enc_v1_SECRETKEY'), 'enc key not on argv');
  const manifest = JSON.parse(c.opts.input);
  assert.strictEqual(Buffer.from(manifest.data.DATABASE_URL, 'base64').toString(), 'postgres://u:secretpw@h/db');
  assert.strictEqual(Buffer.from(manifest.data.EMDASH_ENCRYPTION_KEY, 'base64').toString(), 'emdash_enc_v1_SECRETKEY');
  assert.strictEqual(manifest.metadata.namespace, 'emdash-demo');
});

test('deleteS3Prefix recursively removes the prefix', async () => {
  const calls = [];
  const exec = async (cmd, args) => { calls.push({ cmd, args }); return { stdout: '' }; };
  await deleteS3Prefix({ bucket: 'b', prefix: 'demo-ab12cd' }, exec);
  assert.deepStrictEqual(calls[0], { cmd: 'aws', args: ['s3', 'rm', 's3://b/demo-ab12cd/', '--recursive'] });
});
