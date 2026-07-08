'use strict';
class Registry {
  constructor(pool) { this.pool = pool; }
  async init() {
    await this.pool.query(`create table if not exists stores (
      slug text primary key, name text not null, url text,
      status text not null, task_id text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now())`, []);
  }
  async insert({ slug, name, taskId }) {
    await this.pool.query(
      `insert into stores (slug, name, task_id, status) values ($1,$2,$3,$4)`,
      [slug, name, taskId, 'provisioning']);
  }
  async setStatus(slug, status) {
    await this.pool.query(`update stores set status=$2, updated_at=now() where slug=$1`, [slug, status]);
  }
  async setUrl(slug, url) {
    await this.pool.query(`update stores set url=$2, updated_at=now() where slug=$1`, [slug, url]);
  }
  async list() {
    const { rows } = await this.pool.query(`select * from stores order by created_at desc`, []);
    return rows;
  }
  async get(slug) {
    const { rows } = await this.pool.query(`select * from stores where slug=$1`, [slug]);
    return rows[0] ?? null;
  }
  async remove(slug) { await this.pool.query(`delete from stores where slug=$1`, [slug]); }
}
module.exports = { Registry };
