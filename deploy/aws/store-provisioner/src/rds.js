'use strict';
function assertIdent(id) {
  if (!/^emdash_[a-z0-9_]+$/.test(id)) throw new Error(`unsafe SQL identifier: ${id}`);
  return id;
}
function quoteLiteral(s) { return `'${String(s).replace(/'/g, "''")}'`; }

async function createStoreDb(admin, { db, role, password }) {
  assertIdent(db); assertIdent(role);
  await admin.query(`create role ${role} login password ${quoteLiteral(password)}`);
  await admin.query(`create database ${db} owner ${role}`);
  await admin.query(`revoke all on database ${db} from public`);
}

async function dropStoreDb(admin, { db, role }) {
  assertIdent(db); assertIdent(role);
  await admin.query(`drop database if exists ${db} with (force)`);
  await admin.query(`drop role if exists ${role}`);
}

module.exports = { createStoreDb, dropStoreDb, assertIdent, quoteLiteral };
