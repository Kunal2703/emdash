const { test } = require('node:test');
const assert = require('node:assert');
const { helmInstallStore, helmUninstall, helmListStores } = require('../src/helm');

test('helmInstallStore builds an upgrade --install with --set flags', async () => {
  let seen;
  const exec = async (cmd, args) => { seen = { cmd, args }; return { stdout: '' }; };
  await helmInstallStore({
    release: 'emdash-demo-ab12cd', namespace: 'emdash-demo-ab12cd', chartDir: '/charts/emdash',
    values: { 'image.tag': 'v3', siteUrl: 'https://demo-ab12cd.emdash.myscalablesite.com' },
  }, exec);
  assert.strictEqual(seen.cmd, 'helm');
  const s = seen.args.join(' ');
  assert.match(s, /upgrade --install emdash-demo-ab12cd \/charts\/emdash/);
  assert.match(s, /-n emdash-demo-ab12cd/);
  assert.match(s, /--wait/);
  assert.match(s, /--set image\.tag=v3/);
  assert.match(s, /--set siteUrl=https:\/\/demo-ab12cd\.emdash\.myscalablesite\.com/);
});

test('helmListStores parses helm json and keeps emdash releases', async () => {
  const exec = async () => ({ stdout: JSON.stringify([
    { name: 'emdash-demo', namespace: 'emdash-demo', status: 'deployed' },
    { name: 'cluster-autoscaler', namespace: 'kube-system', status: 'deployed' },
  ]) });
  const rows = await helmListStores(exec);
  assert.deepStrictEqual(rows, [{ name: 'emdash-demo', namespace: 'emdash-demo', status: 'deployed' }]);
});

test('helmInstallStore comma-escapes --set values', async () => {
  let seen;
  const exec = async (_cmd, args) => { seen = args; return { stdout: '' }; };
  await helmInstallStore({ release: 'r', namespace: 'n', chartDir: '/c', values: { x: 'a,b,c' } }, exec);
  assert.ok(seen.join(' ').includes('--set x=a\\,b\\,c'), seen.join(' '));
});

test('helmUninstall passes --ignore-not-found (retry-safe on missing release)', async () => {
  let seen;
  const exec = async (_cmd, args) => { seen = args; return { stdout: '' }; };
  await helmUninstall({ release: 'emdash-demo', namespace: 'emdash-demo' }, exec);
  assert.ok(seen.includes('uninstall'), seen.join(' '));
  assert.ok(seen.includes('--ignore-not-found'), seen.join(' '));
});
