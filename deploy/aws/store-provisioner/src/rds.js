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
  // On RDS the master user is NOT a superuser and does NOT own the store DB (the
  // per-store role owns it), so it cannot DROP the database directly ("must be owner").
  // Grant the owner role to the current (master) user first. Guarded with an existence
  // check so it's an idempotent no-op when the role is already gone (retry-safe).
  await admin.query(
    `do $$ begin if exists (select 1 from pg_roles where rolname = ${quoteLiteral(role)}) `
    + `then execute format('grant %I to current_user', ${quoteLiteral(role)}); end if; end $$;`);
  await admin.query(`drop database if exists ${db} with (force)`);
  await admin.query(`drop role if exists ${role}`);
}

module.exports = { createStoreDb, dropStoreDb, assertIdent, quoteLiteral };
