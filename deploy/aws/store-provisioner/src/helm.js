'use strict';
const { defaultExec } = require('./secrets');

async function helmInstallStore({ release, namespace, chartDir, values }, exec = defaultExec) {
  const args = ['upgrade', '--install', release, chartDir, '-n', namespace,
    '--create-namespace', '--wait', '--timeout', '8m'];
  for (const [k, v] of Object.entries(values)) args.push('--set', `${k}=${String(v).replace(/,/g, '\\,')}`);
  await exec('helm', args);
}

async function helmUninstall({ release, namespace }, exec = defaultExec) {
  await exec('helm', ['uninstall', release, '-n', namespace, '--wait']);
}

async function helmListStores(exec = defaultExec) {
  const { stdout } = await exec('helm', ['list', '-A', '-o', 'json']);
  return JSON.parse(stdout || '[]').filter((r) => r.name.startsWith('emdash-'));
}

module.exports = { helmInstallStore, helmUninstall, helmListStores };
