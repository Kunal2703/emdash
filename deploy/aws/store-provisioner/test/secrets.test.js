const { test } = require('node:test');
const assert = require('node:assert');
const { readMasterDbCreds, defaultExec } = require('../src/secrets');

test('readMasterDbCreds parses the RDS secret JSON', async () => {
  const exec = async (cmd, args) => {
    assert.strictEqual(cmd, 'aws');
    assert.ok(args.includes('get-secret-value'));
    return { stdout: JSON.stringify({ SecretString: JSON.stringify({
      username: 'postgres', password: 'sekret', host: 'rds.internal', port: 5432, dbname: 'postgres' }) }) };
  };
  const c = await readMasterDbCreds('emdash-sandbox/db', exec);
  assert.deepStrictEqual(c, { host: 'rds.internal', port: 5432, username: 'postgres', password: 'sekret', dbname: 'postgres' });
});

test('defaultExec writes input to the child stdin and returns its stdout', async () => {
  const { stdout } = await defaultExec('cat', [], { input: 'hello-stdin' });
  assert.strictEqual(stdout, 'hello-stdin');
});

test('defaultExec rejects (does not crash) when the child exits before reading stdin', async () => {
  await assert.rejects(() => defaultExec('false', [], { input: 'x'.repeat(200000) }));
});
