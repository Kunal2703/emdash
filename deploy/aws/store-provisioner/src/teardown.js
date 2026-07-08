// store-provisioner/src/teardown.js
'use strict';
const { dbIdentifier } = require('./slug');

async function deprovisionStore({ slug, taskId }, deps) {
  const { registry, bus, config } = deps;
  const emit = (pct, step, message) => bus.emit(taskId, { pct, step, message, ts: new Date().toISOString() });
  const ns = `emdash-${slug}`;
  const ident = dbIdentifier(slug);
  let firstError = null;

  const step = async (fn, pct, name, doneMsg) => {
    try { await fn(); }
    catch (e) { firstError = firstError || e; emit(null, 'warn', `${name}: ${e.message}`); }
    emit(pct, name, doneMsg);
  };

  await step(() => deps.helmUninstall({ release: ns, namespace: ns }), 20, 'helm', 'Helm release removed');

  await step(async () => {
    const master = await deps.readMasterDbCreds(config.rdsSecretName);
    const admin = await deps.connectAdmin(master);
    try { await deps.dropStoreDb(admin, { db: ident, role: ident }); }
    finally { await admin.end?.(); }
  }, 45, 'database', `DB ${ident} dropped`);

  await step(() => deps.deleteS3Prefix({ bucket: config.s3Bucket, prefix: slug }), 70, 's3', 'Media prefix deleted');

  await step(() => deps.deleteNamespace(ns), 90, 'namespace', 'Namespace deleting');

  if (firstError) {
    await registry.setStatus(slug, 'delete_failed').catch(() => {});
    emit(100, 'complete', `Deprovision finished with errors: ${firstError.message}`);
  } else {
    await registry.remove(slug);
    emit(100, 'complete', 'Store deleted');
  }
}
module.exports = { deprovisionStore };
