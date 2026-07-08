'use strict';
// DDL identifiers can't be parameterized, so validate before interpolating.
function assertDbName(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsafe registry db identifier: ${name}`);
  return name;
}

// admin: an already-connected client/pool wrapper exposing async query(sql, params).
async function ensureRegistryDatabase(admin, dbName) {
  assertDbName(dbName);
  const { rows } = await admin.query('select 1 from pg_database where datname=$1', [dbName]);
  if (rows.length === 0) {
    await admin.query(`create database ${dbName}`);
  }
}

module.exports = { ensureRegistryDatabase, assertDbName };
