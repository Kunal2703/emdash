'use strict';
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { createApp } = require('./server');
const { TaskBus } = require('./events');
const { Registry } = require('./registry');
const { readMasterDbCreds } = require('./secrets');
const { createStoreDb, dropStoreDb } = require('./rds');
const { ensureRegistryDatabase } = require('./registry-bootstrap');
const { ensureNamespace, applyStoreSecret, deleteNamespace, deleteS3Prefix } = require('./kube');
const { helmInstallStore, helmUninstall } = require('./helm');
const { waitForHttp } = require('./verify');
const { provisionStore } = require('./workflow');
const { deprovisionStore } = require('./teardown');

const config = {
  rdsSecretName: process.env.RDS_SECRET_NAME,
  s3Bucket: process.env.S3_BUCKET,
  appRoleArn: process.env.APP_ROLE_ARN,
  image: process.env.EMDASH_IMAGE,
  region: process.env.AWS_REGION || 'eu-north-1',
  hostSuffix: process.env.HOST_SUFFIX || 'emdash.myscalablesite.com',
  chartDir: process.env.CHART_DIR || '/app/charts/emdash',
  certificateArn: process.env.EMDASH_CERT_ARN || '',
  registryDbName: process.env.REGISTRY_DB_NAME || 'provisioner',
};

async function connectAdmin(master) {
  const pool = new Pool({ host: master.host, port: master.port, user: master.username,
    password: master.password, database: master.dbname || 'postgres', ssl: { rejectUnauthorized: false } });
  return { query: (sql, p) => pool.query(sql, p), end: () => pool.end() };
}

async function main() {
  const master = await readMasterDbCreds(config.rdsSecretName);

  const admin = await connectAdmin(master);
  try {
    await ensureRegistryDatabase(admin, config.registryDbName);
  } finally {
    await admin.end();
  }

  const registryPool = new Pool({
    host: master.host, port: master.port, user: master.username,
    password: master.password, database: config.registryDbName,
    ssl: { rejectUnauthorized: false },
  });
  const registry = new Registry(registryPool);
  await registry.init();
  const bus = new TaskBus();

  const provDeps = { registry, bus, config, readMasterDbCreds: (s) => readMasterDbCreds(s),
    connectAdmin, ensureNamespace, createStoreDb, applyStoreSecret, helmInstallStore, waitForHttp };
  const teardownDeps = { registry, bus, config, readMasterDbCreds: (s) => readMasterDbCreds(s),
    connectAdmin, dropStoreDb, deleteS3Prefix, deleteNamespace, helmUninstall };

  const app = createApp({
    registry, bus,
    newTaskId: () => crypto.randomUUID(),
    runProvision: (name, taskId, slug) => provisionStore({ name, slug, taskId }, provDeps),
    runDeprovision: (slug, taskId) => deprovisionStore({ slug, taskId }, teardownDeps),
  });
  app.listen(process.env.PORT || 8080, () => console.log('store-provisioner up'));
}
main().catch((e) => { console.error(e); process.exit(1); });
