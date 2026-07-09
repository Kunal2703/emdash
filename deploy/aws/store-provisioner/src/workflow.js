// store-provisioner/src/workflow.js
'use strict';
const { makeSlug, dbIdentifier } = require('./slug');
const { generateEncryptionKey } = require('./enckey');
const { buildDatabaseUrl } = require('./dburl');

async function provisionStore({ name, slug: providedSlug, taskId }, deps) {
  const { registry, bus, config } = deps;
  const emit = (pct, step, message) => bus.emit(taskId, { pct, step, message, ts: new Date().toISOString() });
  const slug = providedSlug || makeSlug(name);
  const ns = `emdash-${slug}`;
  const ident = dbIdentifier(slug);
  const url = `https://${slug}.${config.hostSuffix}`;

  try {
    // 0→15 Init
    await registry.insert({ slug, name, taskId });
    await deps.ensureNamespace(ns);         // namespace must exist before the secret is applied into it
    const encryptionKey = generateEncryptionKey();
    emit(15, 'init', `Namespace ${ns} + keys ready`);

    // 15→40 Database
    const master = await deps.readMasterDbCreds(config.rdsSecretName);
    const admin = await deps.connectAdmin(master);
    const password = generateEncryptionKey().slice(-32); // random store db password
    try {
      await deps.createStoreDb(admin, { db: ident, role: ident, password });
    } finally { await admin.end?.(); }
    const databaseUrl = buildDatabaseUrl({ host: master.host, port: master.port, user: ident, password, database: ident });
    await deps.applyStoreSecret({ ns, name: 'emdash', databaseUrl, encryptionKey });
    emit(40, 'database', `DB ${ident} + secret created`);

    // 40→85 Helm deploy
    await deps.helmInstallStore({
      release: ns, namespace: ns, chartDir: config.chartDir,
      values: {
        'image.repository': config.image.split(':')[0],
        'image.tag': config.image.split(':')[1],
        'aws.region': config.region,
        'serviceAccount.roleArn': config.appRoleArn,
        's3.bucket': config.s3Bucket,
        'siteUrl': url,
        // Stores no longer own an ALB ingress — the shared edge-cache tier
        // (ns edge) fronts every store via its wildcard *.<hostSuffix> ingress
        // and routes by Host. The store is reachable at `url` through edge.
        'ingress.enabled': 'false',
        'externalSecret.enabled': 'false',
      },
    });
    emit(85, 'deploy', 'Helm release deployed, pods Ready');

    // 85→95 Verify
    const check = await deps.waitForHttp(url);
    emit(95, 'verify', `Public URL HTTP ${check.status}`);

    // 100 Complete
    await registry.setUrl(slug, url);
    await registry.setStatus(slug, 'live');
    emit(100, 'complete', 'Store live');
    return { slug, url };
  } catch (err) {
    await registry.setStatus(slug, 'failed').catch(() => {});
    bus.emit(taskId, { error: String(err.message || err), ts: new Date().toISOString() });
    throw err;
  }
}
module.exports = { provisionStore };
