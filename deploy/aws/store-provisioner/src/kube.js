'use strict';
const { defaultExec } = require('./secrets');

function assertName(v) {
  if (!/^[a-z0-9-]{1,63}$/.test(v)) throw new Error(`invalid k8s name: ${v}`);
  return v;
}

async function ensureNamespace(ns, exec = defaultExec) {
  assertName(ns);
  await exec('sh', ['-c',
    `kubectl create namespace ${ns} --dry-run=client -o yaml | kubectl apply -f -`]);
}

async function applyStoreSecret({ ns, name, databaseUrl, encryptionKey }, exec = defaultExec) {
  assertName(ns); assertName(name);
  const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
  const manifest = JSON.stringify({
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque',
    metadata: { name, namespace: ns },
    data: { DATABASE_URL: b64(databaseUrl), EMDASH_ENCRYPTION_KEY: b64(encryptionKey) },
  });
  await exec('kubectl', ['apply', '-f', '-'], { input: manifest });
}

async function deleteNamespace(ns, exec = defaultExec) {
  assertName(ns);
  await exec('kubectl', ['delete', 'namespace', ns, '--ignore-not-found', '--wait=false']);
}

async function deleteS3Prefix({ bucket, prefix }, exec = defaultExec) {
  await exec('aws', ['s3', 'rm', `s3://${bucket}/${prefix}/`, '--recursive']);
}

module.exports = { ensureNamespace, applyStoreSecret, deleteNamespace, deleteS3Prefix };
