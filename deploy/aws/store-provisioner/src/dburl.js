'use strict';
function buildDatabaseUrl({ host, port = 5432, user, password, database, sslmode = 'no-verify' }) {
  if (!host || !user || !database) throw new Error('host, user, database are required');
  const u = encodeURIComponent(user);
  const p = encodeURIComponent(password ?? '');
  return `postgres://${u}:${p}@${host}:${port}/${database}?sslmode=${sslmode}`;
}
module.exports = { buildDatabaseUrl };
