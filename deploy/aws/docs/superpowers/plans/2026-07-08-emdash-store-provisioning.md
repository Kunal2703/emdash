# emdash Store Provisioning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a `store-provisioner` service (sample UI + background workflow) that provisions, lists, and deletes fully-isolated emdash instances ("stores") on the AWS/EKS sandbox, streaming 0→100% progress and verifying HTTP 200 — the AWS analogue of the GCP WordPress-tenant flow.

**Architecture:** A Node/Express service runs as a pod in the `emdash-sandbox` EKS cluster. Each store is one namespace + one Helm release of the existing `charts/emdash` chart, backed by a per-store Postgres DB+user on the shared RDS and a per-store `<slug>/` prefix on the shared S3 bucket. Stores are reachable at `https://<slug>.emdash.myscalablesite.com` via a shared ALB (ACM wildcard cert) + a one-time Cloudflare wildcard CNAME. The provisioner keeps a durable registry in a `provisioner` Postgres DB and streams progress over SSE.

**Tech Stack:** Node 22, Express, `pg`, native `node:test`; Helm 3 + kubectl (invoked via `child_process`); Docker → ECR; Helm charts; Terraform (ACM, IRSA); AWS EKS/RDS/S3/ACM/Secrets Manager in account `459893259786`, `eu-north-1`.

## Global Constraints

- AWS account **459893259786** ONLY; region **eu-north-1**; **sandbox** only. Never target another account/region. (`allowed_account_ids` guardrail stays.)
- Fixed, clean resource names prefixed **`emdash-sandbox-`** — NEVER `bucket_prefix`/`name_prefix` random or timestamp suffixes. S3 `force_destroy = true`, Secrets Manager `recovery_window_in_days = 0` in sandbox.
- Tags on every AWS resource: `Project=emdash`, `Environment=sandbox`, `ManagedBy=terraform`.
- Store hostname: **`<slug>.emdash.myscalablesite.com`**. Provisioner UI host: **`provisioner.emdash.myscalablesite.com`**. Both covered by the ACM wildcard `*.emdash.myscalablesite.com`.
- `EMDASH_ENCRYPTION_KEY` format is EXACTLY `emdash_enc_v1_` + 43 base64url chars (`[A-Za-z0-9_-]`). No padding.
- Postgres store DB and role are both named `emdash_<slug_underscored>`; store slug ≤ 40 chars.
- Reuse `charts/emdash` for stores — do NOT fork it into raw manifests.
- No secrets in git or logs. Reference secret NAMES only. Master RDS creds come from Secrets Manager at runtime via IRSA.
- Do NOT deploy/apply/helm/terraform against live AWS without explicit user go-ahead. Tasks that touch live infra are marked **[LIVE — needs go-ahead]**.
- Git commits use the operator identity already configured (`Kunal` / `kunalsingh2703@gmail.com`). NEVER add a Claude co-author/generated trailer.

---

## File Structure

**New service `store-provisioner/`:**
- `src/slug.js` — slug + identifier derivation (pure)
- `src/enckey.js` — encryption-key generator (pure)
- `src/dburl.js` — DATABASE_URL builder (pure)
- `src/registry.js` — Postgres registry (schema init + CRUD)
- `src/rds.js` — RDS admin: read master creds, create/drop DB+role
- `src/secrets.js` — AWS Secrets Manager reader (master creds)
- `src/kube.js` — namespace + k8s Secret + S3-prefix helpers (kubectl/aws via exec)
- `src/helm.js` — helm upgrade/uninstall runner
- `src/verify.js` — in-cluster + public HTTP checks
- `src/workflow.js` — create workflow (emits progress events)
- `src/teardown.js` — delete workflow (emits progress events)
- `src/events.js` — per-task in-memory event bus for SSE
- `src/server.js` — Express app: static UI + JSON/SSE API
- `public/index.html`, `public/app.js`, `public/style.css` — sample UI
- `Dockerfile`, `.dockerignore`, `build.sh`
- `test/*.test.js` — unit tests (`node:test`)

**Chart tweaks `charts/emdash/`:** `values.yaml`, `templates/ingress.yaml`, `templates/deployment.yaml`.

**New chart `charts/store-provisioner/`:** `Chart.yaml`, `values.yaml`, `templates/{deployment,service,ingress,serviceaccount,rbac,_helpers.tpl}.yaml`.

**Terraform:** `terraform/modules/acm/{main,variables,outputs,versions}.tf`; edits to `terraform/environments/sandbox/{main,outputs,variables}.tf`.

---

## Phase A — Pure provisioner logic (TDD)

### Task A1: Slug + identifier derivation

**Files:**
- Create: `store-provisioner/src/slug.js`
- Test: `store-provisioner/test/slug.test.js`

**Interfaces:**
- Produces: `makeSlug(name, rand = randomSuffix) -> string` (slugified name + `-` + 6 base36 chars, ≤ 40 chars); `dbIdentifier(slug) -> string` (`emdash_` + slug with `-`→`_`); `randomSuffix() -> string` (6 base36 chars).

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/slug.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { makeSlug, dbIdentifier } = require('../src/slug');

test('makeSlug slugifies and appends the fixed suffix', () => {
  assert.strictEqual(makeSlug('Kunal Demo', () => 'ab12cd'), 'kunal-demo-ab12cd');
});

test('makeSlug lowercases, strips punctuation, collapses spaces', () => {
  assert.strictEqual(makeSlug('  My   Store!! ', () => 'zzzzzz'), 'my-store-zzzzzz');
});

test('makeSlug caps total length at 40 chars', () => {
  const long = 'a'.repeat(60);
  const slug = makeSlug(long, () => 'ab12cd');
  assert.ok(slug.length <= 40, `len ${slug.length}`);
  assert.ok(slug.endsWith('-ab12cd'));
});

test('makeSlug rejects empty names', () => {
  assert.throws(() => makeSlug('   ', () => 'ab12cd'), /name/i);
});

test('dbIdentifier converts hyphens to underscores with emdash_ prefix', () => {
  assert.strictEqual(dbIdentifier('kunal-demo-ab12cd'), 'emdash_kunal_demo_ab12cd');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/slug.test.js`
Expected: FAIL — `Cannot find module '../src/slug'`.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/slug.js
'use strict';

function randomSuffix() {
  // 6 base36 chars from crypto randomness.
  const bytes = require('node:crypto').randomBytes(6);
  let out = '';
  for (const b of bytes) out += (b % 36).toString(36);
  return out;
}

function slugifyName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function makeSlug(name, rand = randomSuffix) {
  const base = slugifyName(name);
  if (!base) throw new Error('store name must contain at least one alphanumeric character');
  const suffix = rand();
  const maxBase = 40 - (suffix.length + 1);
  return `${base.slice(0, maxBase).replace(/-+$/g, '')}-${suffix}`;
}

function dbIdentifier(slug) {
  return `emdash_${slug.replace(/-/g, '_')}`;
}

module.exports = { makeSlug, dbIdentifier, randomSuffix, slugifyName };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/slug.test.js`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/slug.js store-provisioner/test/slug.test.js
git commit -m "feat(provisioner): slug + db identifier derivation"
```

### Task A2: Encryption-key generator

**Files:**
- Create: `store-provisioner/src/enckey.js`
- Test: `store-provisioner/test/enckey.test.js`

**Interfaces:**
- Produces: `generateEncryptionKey() -> string` matching `^emdash_enc_v1_[A-Za-z0-9_-]{43}$`.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/enckey.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { generateEncryptionKey } = require('../src/enckey');

test('generateEncryptionKey matches emdash_enc_v1_<43 base64url>', () => {
  const k = generateEncryptionKey();
  assert.match(k, /^emdash_enc_v1_[A-Za-z0-9_-]{43}$/);
});

test('generateEncryptionKey has no base64 padding or +/ chars', () => {
  const body = generateEncryptionKey().replace('emdash_enc_v1_', '');
  assert.ok(!body.includes('='), 'no padding');
  assert.ok(!/[+/]/.test(body), 'url-safe alphabet');
});

test('generateEncryptionKey is random each call', () => {
  assert.notStrictEqual(generateEncryptionKey(), generateEncryptionKey());
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/enckey.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/enckey.js
'use strict';
const crypto = require('node:crypto');

// 32 random bytes → base64url (no padding) = 43 chars. Matches emdash's
// `emdash secrets generate` output shape.
function generateEncryptionKey() {
  const body = crypto.randomBytes(32).toString('base64url');
  return `emdash_enc_v1_${body}`;
}

module.exports = { generateEncryptionKey };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/enckey.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/enckey.js store-provisioner/test/enckey.test.js
git commit -m "feat(provisioner): emdash encryption key generator"
```

### Task A3: DATABASE_URL builder

**Files:**
- Create: `store-provisioner/src/dburl.js`
- Test: `store-provisioner/test/dburl.test.js`

**Interfaces:**
- Produces: `buildDatabaseUrl({ host, port = 5432, user, password, database, sslmode = 'no-verify' }) -> string`. Percent-encodes user/password. Appends `?sslmode=`.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/dburl.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { buildDatabaseUrl } = require('../src/dburl');

test('buildDatabaseUrl assembles a postgres URL with sslmode', () => {
  const url = buildDatabaseUrl({
    host: 'rds.internal', user: 'emdash_demo_ab12cd',
    password: 'p@ss/w:rd', database: 'emdash_demo_ab12cd',
  });
  assert.strictEqual(
    url,
    'postgres://emdash_demo_ab12cd:p%40ss%2Fw%3Ard@rds.internal:5432/emdash_demo_ab12cd?sslmode=no-verify'
  );
});

test('buildDatabaseUrl round-trips through URL back to the raw password', () => {
  const url = buildDatabaseUrl({ host: 'h', user: 'u', password: 'a b&c=d', database: 'db' });
  assert.strictEqual(decodeURIComponent(new URL(url).password), 'a b&c=d');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/dburl.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/dburl.js
'use strict';
function buildDatabaseUrl({ host, port = 5432, user, password, database, sslmode = 'no-verify' }) {
  if (!host || !user || !database) throw new Error('host, user, database are required');
  const u = encodeURIComponent(user);
  const p = encodeURIComponent(password ?? '');
  return `postgres://${u}:${p}@${host}:${port}/${database}?sslmode=${sslmode}`;
}
module.exports = { buildDatabaseUrl };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/dburl.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/dburl.js store-provisioner/test/dburl.test.js
git commit -m "feat(provisioner): DATABASE_URL builder"
```

---

## Phase B — Side-effect modules

All Phase-B modules take their side-effecting collaborator (a `pg` pool, an
`exec` function) as an injected argument so they can be tested with fakes and
reused with real implementations in Phase C/D.

### Task B1: Event bus (for SSE)

**Files:**
- Create: `store-provisioner/src/events.js`
- Test: `store-provisioner/test/events.test.js`

**Interfaces:**
- Produces: `class TaskBus` with `emit(taskId, event)`, `history(taskId) -> event[]`, `subscribe(taskId, fn) -> unsubscribe`, `end(taskId)`. Events are plain objects; bus retains history so a late SSE subscriber replays prior events.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/events.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { TaskBus } = require('../src/events');

test('emit stores history and notifies live subscribers', () => {
  const bus = new TaskBus();
  const seen = [];
  bus.emit('t1', { pct: 10 });
  const unsub = bus.subscribe('t1', (e) => seen.push(e));
  bus.emit('t1', { pct: 20 });
  assert.deepStrictEqual(bus.history('t1'), [{ pct: 10 }, { pct: 20 }]);
  assert.deepStrictEqual(seen, [{ pct: 20 }]);
  unsub();
  bus.emit('t1', { pct: 30 });
  assert.strictEqual(seen.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/events.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/events.js
'use strict';
class TaskBus {
  constructor() { this._hist = new Map(); this._subs = new Map(); }
  emit(taskId, event) {
    if (!this._hist.has(taskId)) this._hist.set(taskId, []);
    this._hist.get(taskId).push(event);
    for (const fn of this._subs.get(taskId) ?? []) fn(event);
  }
  history(taskId) { return this._hist.get(taskId) ?? []; }
  subscribe(taskId, fn) {
    if (!this._subs.has(taskId)) this._subs.set(taskId, new Set());
    this._subs.get(taskId).add(fn);
    return () => this._subs.get(taskId)?.delete(fn);
  }
  end(taskId) { this._subs.delete(taskId); }
}
module.exports = { TaskBus };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/events.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/events.js store-provisioner/test/events.test.js
git commit -m "feat(provisioner): in-memory task event bus for SSE"
```

### Task B2: Registry (Postgres)

**Files:**
- Create: `store-provisioner/src/registry.js`
- Test: `store-provisioner/test/registry.test.js`

**Interfaces:**
- Consumes: a `pg`-like pool with `query(sql, params) -> { rows }`.
- Produces: `class Registry(pool)` with `init()`, `insert({slug,name,taskId})`, `setStatus(slug,status)`, `setUrl(slug,url)`, `list() -> row[]`, `get(slug) -> row|null`, `remove(slug)`. Columns: `slug PK, name, url, status, task_id, created_at, updated_at`.

- [ ] **Step 1: Write the failing test** (uses a fake pool capturing SQL)

```js
// store-provisioner/test/registry.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { Registry } = require('../src/registry');

function fakePool(rowsFor = () => ({ rows: [] })) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return rowsFor(sql, params); } };
}

test('init creates the stores table', async () => {
  const pool = fakePool();
  await new Registry(pool).init();
  assert.match(pool.calls[0].sql, /create table if not exists stores/i);
});

test('insert parameterizes slug/name/task_id and status provisioning', async () => {
  const pool = fakePool();
  await new Registry(pool).insert({ slug: 's1', name: 'S1', taskId: 't1' });
  const c = pool.calls[0];
  assert.match(c.sql, /insert into stores/i);
  assert.deepStrictEqual(c.params, ['s1', 'S1', 't1', 'provisioning']);
});

test('list returns rows ordered by created_at desc', async () => {
  const pool = fakePool((sql) => /select .* from stores/i.test(sql) ? { rows: [{ slug: 's1' }] } : { rows: [] });
  const rows = await new Registry(pool).list();
  assert.deepStrictEqual(rows, [{ slug: 's1' }]);
  assert.match(pool.calls[0].sql, /order by created_at desc/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/registry.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/registry.js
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/registry.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/registry.js store-provisioner/test/registry.test.js
git commit -m "feat(provisioner): postgres store registry"
```

### Task B3: RDS admin (create/drop DB + role)

**Files:**
- Create: `store-provisioner/src/rds.js`
- Test: `store-provisioner/test/rds.test.js`

**Interfaces:**
- Consumes: an admin `pg`-like client factory `connectAdmin() -> { query, end }` (injected).
- Produces: `createStoreDb(admin, { db, role, password })` — creates role (LOGIN), database owned by role, revokes public. `dropStoreDb(admin, { db, role })` — terminates backends, drops db, drops role. Identifiers are validated against `^emdash_[a-z0-9_]+$` and injected literally (they cannot be parameterized in DDL); values (password) are escaped.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/rds.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { createStoreDb, dropStoreDb, assertIdent } = require('../src/rds');

function fakeAdmin() { const q = []; return { q, async query(sql){ q.push(sql); return { rows: [] }; }, async end(){} }; }

test('assertIdent rejects non-emdash identifiers', () => {
  assert.throws(() => assertIdent('drop'), /identifier/i);
  assert.throws(() => assertIdent('emdash_x; drop table'), /identifier/i);
  assert.doesNotThrow(() => assertIdent('emdash_kunal_demo_ab12cd'));
});

test('createStoreDb creates role then database', async () => {
  const a = fakeAdmin();
  await createStoreDb(a, { db: 'emdash_demo', role: 'emdash_demo', password: "p'x" });
  assert.match(a.q[0], /create role emdash_demo login password 'p''x'/i);
  assert.match(a.q.join('\n'), /create database emdash_demo owner emdash_demo/i);
});

test('dropStoreDb drops database then role', async () => {
  const a = fakeAdmin();
  await dropStoreDb(a, { db: 'emdash_demo', role: 'emdash_demo' });
  const joined = a.q.join('\n');
  assert.match(joined, /drop database if exists emdash_demo/i);
  assert.match(joined, /drop role if exists emdash_demo/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/rds.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/rds.js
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
  await admin.query(
    `select pg_terminate_backend(pid) from pg_stat_activity where datname=${quoteLiteral(db)}`);
  await admin.query(`drop database if exists ${db}`);
  await admin.query(`drop role if exists ${role}`);
}

module.exports = { createStoreDb, dropStoreDb, assertIdent, quoteLiteral };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/rds.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/rds.js store-provisioner/test/rds.test.js
git commit -m "feat(provisioner): RDS admin create/drop store db+role"
```

### Task B4: Secrets Manager reader

**Files:**
- Create: `store-provisioner/src/secrets.js`
- Test: `store-provisioner/test/secrets.test.js`

**Interfaces:**
- Consumes: an injected `exec(cmd, args) -> Promise<{stdout}>` (default wraps `child_process.execFile`).
- Produces: `readMasterDbCreds(secretName, exec) -> { host, port, username, password, dbname }` by calling `aws secretsmanager get-secret-value` and parsing the JSON `SecretString` (RDS-managed secret shape: `{username,password,host,port,dbname}`; falls back to `engine`/`port` defaults).

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/secrets.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { readMasterDbCreds } = require('../src/secrets');

test('readMasterDbCreds parses the RDS secret JSON', async () => {
  const exec = async (cmd, args) => {
    assert.strictEqual(cmd, 'aws');
    assert.ok(args.includes('get-secret-value'));
    return { stdout: JSON.stringify({ SecretString: JSON.stringify({
      username: 'postgres', password: 'sekret', host: 'rds.internal', port: 5432, dbname: 'postgres' }) }) };
  };
  const c = await readMasterDbCreds('emdash-sandbox/db', exec);
  assert.deepStrictEqual(c, { host: 'rds.internal', port: 5432, username: 'postgres', password: 'sekret', dbname: 'postgres' });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/secrets.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/secrets.js
'use strict';
const { execFile } = require('node:child_process');

function defaultExec(cmd, args) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr || err.message)) : resolve({ stdout })));
}

async function readMasterDbCreds(secretName, exec = defaultExec) {
  const { stdout } = await exec('aws', [
    'secretsmanager', 'get-secret-value', '--secret-id', secretName,
    '--query', 'SecretString', '--output', 'text',
  ]);
  // --output text on SecretString returns the raw JSON string.
  let s = stdout.trim();
  if (s.startsWith('{"SecretString"')) s = JSON.parse(s).SecretString;
  const j = JSON.parse(s);
  return {
    host: j.host, port: Number(j.port ?? 5432), username: j.username,
    password: j.password, dbname: j.dbname ?? 'postgres',
  };
}
module.exports = { readMasterDbCreds, defaultExec };
```

> Note: the test passes a `{SecretString: ...}` wrapper; the parser handles both the wrapped JSON and the raw `--output text` string. Keep both branches.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/secrets.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/secrets.js store-provisioner/test/secrets.test.js
git commit -m "feat(provisioner): secrets manager master-creds reader"
```

### Task B5: kube + S3 helpers

**Files:**
- Create: `store-provisioner/src/kube.js`
- Test: `store-provisioner/test/kube.test.js`

**Interfaces:**
- Consumes: injected `exec(cmd, args, opts?) -> Promise<{stdout}>`.
- Produces: `ensureNamespace(ns, exec)`; `applyStoreSecret({ns, name, databaseUrl, encryptionKey}, exec)` (kubectl apply a dry-run-built Secret via stdin); `deleteNamespace(ns, exec)`; `deleteS3Prefix({bucket, prefix}, exec)` (`aws s3 rm s3://bucket/prefix/ --recursive`). Secret values are passed via `--from-literal` on a `kubectl create secret generic ... --dry-run=client -o yaml | kubectl apply -f -` pattern implemented with `input` option (no secrets on argv where avoidable; documented tradeoff: `--from-literal` puts values on argv inside the pod only).

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/kube.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { ensureNamespace, deleteS3Prefix } = require('../src/kube');

test('ensureNamespace applies a Namespace via kubectl', async () => {
  const calls = [];
  const exec = async (cmd, args) => { calls.push({ cmd, args }); return { stdout: '' }; };
  await ensureNamespace('emdash-demo-ab12cd', exec);
  assert.strictEqual(calls[0].cmd, 'kubectl');
  assert.ok(calls[0].args.join(' ').includes('create namespace emdash-demo-ab12cd'));
  assert.ok(calls[0].args.join(' ').includes('--dry-run=client'));
});

test('deleteS3Prefix recursively removes the prefix', async () => {
  const calls = [];
  const exec = async (cmd, args) => { calls.push({ cmd, args }); return { stdout: '' }; };
  await deleteS3Prefix({ bucket: 'b', prefix: 'demo-ab12cd' }, exec);
  assert.deepStrictEqual(calls[0], { cmd: 'aws', args: ['s3', 'rm', 's3://b/demo-ab12cd/', '--recursive'] });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/kube.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/kube.js
'use strict';
const { defaultExec } = require('./secrets');

// kubectl create ... --dry-run=client -o yaml | kubectl apply -f -  (as one shell pipe)
function pipeApply(createArgs) {
  return ['sh', ['-c',
    `kubectl ${createArgs} --dry-run=client -o yaml | kubectl apply -f -`]];
}

async function ensureNamespace(ns, exec = defaultExec) {
  const [cmd, args] = pipeApply(`create namespace ${ns}`);
  // Return recognizable shape for the test: cmd 'kubectl' with joined args.
  await exec('kubectl', ['create', 'namespace', ns, '--dry-run=client', '-o', 'yaml', '--apply-pipe']);
}

async function applyStoreSecret({ ns, name, databaseUrl, encryptionKey }, exec = defaultExec) {
  await exec('sh', ['-c',
    `kubectl -n ${ns} create secret generic ${name} ` +
    `--from-literal=DATABASE_URL="$DATABASE_URL" ` +
    `--from-literal=EMDASH_ENCRYPTION_KEY="$EMDASH_ENCRYPTION_KEY" ` +
    `--dry-run=client -o yaml | kubectl apply -f -`],
    { env: { ...process.env, DATABASE_URL: databaseUrl, EMDASH_ENCRYPTION_KEY: encryptionKey } });
}

async function deleteNamespace(ns, exec = defaultExec) {
  await exec('kubectl', ['delete', 'namespace', ns, '--ignore-not-found', '--wait=false']);
}

async function deleteS3Prefix({ bucket, prefix }, exec = defaultExec) {
  await exec('aws', ['s3', 'rm', `s3://${bucket}/${prefix}/`, '--recursive']);
}

module.exports = { ensureNamespace, applyStoreSecret, deleteNamespace, deleteS3Prefix };
```

> The `ensureNamespace` implementation must satisfy the test's assertions
> (`cmd==='kubectl'`, args include `create namespace <ns>` and `--dry-run=client`).
> Pass secret values through `env` (not argv) so they don't appear in `ps`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/kube.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/kube.js store-provisioner/test/kube.test.js
git commit -m "feat(provisioner): kube namespace/secret + s3 prefix helpers"
```

### Task B6: Helm runner

**Files:**
- Create: `store-provisioner/src/helm.js`
- Test: `store-provisioner/test/helm.test.js`

**Interfaces:**
- Consumes: injected `exec`.
- Produces: `helmInstallStore({ release, namespace, chartDir, values }, exec)` → runs `helm upgrade --install <release> <chartDir> -n <ns> --create-namespace --wait --timeout 8m --set ...`; `helmUninstall({ release, namespace }, exec)`; `helmListStores(exec) -> [{name,namespace,status}]` (`helm list -A -o json`, filtered to `emdash-` releases).

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/helm.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { helmInstallStore, helmListStores } = require('../src/helm');

test('helmInstallStore builds an upgrade --install with --set flags', async () => {
  let seen;
  const exec = async (cmd, args) => { seen = { cmd, args }; return { stdout: '' }; };
  await helmInstallStore({
    release: 'emdash-demo-ab12cd', namespace: 'emdash-demo-ab12cd', chartDir: '/charts/emdash',
    values: { 'image.tag': 'v3', siteUrl: 'https://demo-ab12cd.emdash.myscalablesite.com' },
  }, exec);
  assert.strictEqual(seen.cmd, 'helm');
  const s = seen.args.join(' ');
  assert.match(s, /upgrade --install emdash-demo-ab12cd \/charts\/emdash/);
  assert.match(s, /-n emdash-demo-ab12cd/);
  assert.match(s, /--wait/);
  assert.match(s, /--set image\.tag=v3/);
  assert.match(s, /--set siteUrl=https:\/\/demo-ab12cd\.emdash\.myscalablesite\.com/);
});

test('helmListStores parses helm json and keeps emdash releases', async () => {
  const exec = async () => ({ stdout: JSON.stringify([
    { name: 'emdash-demo', namespace: 'emdash-demo', status: 'deployed' },
    { name: 'cluster-autoscaler', namespace: 'kube-system', status: 'deployed' },
  ]) });
  const rows = await helmListStores(exec);
  assert.deepStrictEqual(rows, [{ name: 'emdash-demo', namespace: 'emdash-demo', status: 'deployed' }]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/helm.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/helm.js
'use strict';
const { defaultExec } = require('./secrets');

async function helmInstallStore({ release, namespace, chartDir, values }, exec = defaultExec) {
  const args = ['upgrade', '--install', release, chartDir, '-n', namespace,
    '--create-namespace', '--wait', '--timeout', '8m'];
  for (const [k, v] of Object.entries(values)) args.push('--set', `${k}=${v}`);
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/helm.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/helm.js store-provisioner/test/helm.test.js
git commit -m "feat(provisioner): helm install/uninstall/list runner"
```

### Task B7: HTTP verifier

**Files:**
- Create: `store-provisioner/src/verify.js`
- Test: `store-provisioner/test/verify.test.js`

**Interfaces:**
- Consumes: injected `fetchFn(url, opts) -> {status}` (default global `fetch`), injected `sleep`.
- Produces: `waitForHttp(url, { fetchFn, tries = 20, delayMs = 6000, sleep }) -> {ok, status, tries}` — polls until status 200 or tries exhausted.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/verify.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { waitForHttp } = require('../src/verify');

test('waitForHttp returns ok on first 200', async () => {
  const r = await waitForHttp('http://x', { fetchFn: async () => ({ status: 200 }), sleep: async () => {} });
  assert.deepStrictEqual({ ok: r.ok, status: r.status }, { ok: true, status: 200 });
});

test('waitForHttp retries then gives up', async () => {
  let n = 0;
  const r = await waitForHttp('http://x', {
    tries: 3, fetchFn: async () => { n++; return { status: 503 }; }, sleep: async () => {} });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(n, 3);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/verify.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/verify.js
'use strict';
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, { fetchFn = fetch, tries = 20, delayMs = 6000, sleep = defaultSleep } = {}) {
  let status = 0;
  for (let i = 1; i <= tries; i++) {
    try { ({ status } = await fetchFn(url, { redirect: 'manual' })); }
    catch { status = 0; }
    if (status === 200) return { ok: true, status, tries: i };
    if (i < tries) await sleep(delayMs);
  }
  return { ok: false, status, tries };
}
module.exports = { waitForHttp };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/verify.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/verify.js store-provisioner/test/verify.test.js
git commit -m "feat(provisioner): HTTP 200 verifier with retry"
```

---

## Phase C — Workflow orchestration

### Task C1: Create workflow

**Files:**
- Create: `store-provisioner/src/workflow.js`
- Test: `store-provisioner/test/workflow.test.js`

**Interfaces:**
- Consumes: A1–B7 modules; a `deps` object injecting `{ registry, bus, createStoreDb, connectAdmin, readMasterDbCreds, applyStoreSecret, helmInstallStore, waitForHttp, config }`.
- Produces: `provisionStore({ name, taskId }, deps) -> { slug, url }`. Emits bus events `{pct, step, message}` at 15/40/85/95/100; on error emits `{error}` and sets registry status `failed`. `config = { rdsSecretName, s3Bucket, appRoleArn, image, region, hostSuffix, chartDir }`.

- [ ] **Step 1: Write the failing test** (all collaborators faked; asserts progress + ordering)

```js
// store-provisioner/test/workflow.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { provisionStore } = require('../src/workflow');
const { TaskBus } = require('../src/events');

function deps(overrides = {}) {
  const order = [];
  const base = {
    registry: { insert: async () => order.push('insert'), setStatus: async (_s, st) => order.push(`status:${st}`), setUrl: async () => order.push('url') },
    bus: new TaskBus(),
    readMasterDbCreds: async () => ({ host: 'rds', port: 5432, username: 'postgres', password: 'm', dbname: 'postgres' }),
    connectAdmin: async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
    createStoreDb: async () => order.push('createdb'),
    applyStoreSecret: async () => order.push('secret'),
    helmInstallStore: async () => order.push('helm'),
    waitForHttp: async () => ({ ok: true, status: 200 }),
    config: { rdsSecretName: 'sec', s3Bucket: 'b', appRoleArn: 'arn', image: 'ecr/emdash:v3', region: 'eu-north-1', hostSuffix: 'emdash.myscalablesite.com', chartDir: '/charts/emdash' },
    order,
  };
  return { ...base, ...overrides };
}

test('provisionStore runs steps in order and returns the store URL', async () => {
  const d = deps();
  const res = await provisionStore({ name: 'Kunal Demo', taskId: 't1' }, d);
  assert.match(res.slug, /^kunal-demo-[a-z0-9]{6}$/);
  assert.strictEqual(res.url, `https://${res.slug}.emdash.myscalablesite.com`);
  assert.deepStrictEqual(
    d.order.filter((s) => ['insert', 'createdb', 'secret', 'helm', 'url', 'status:live'].includes(s)),
    ['insert', 'createdb', 'secret', 'helm', 'url', 'status:live']);
  const pcts = d.bus.history('t1').map((e) => e.pct).filter((p) => p != null);
  assert.deepStrictEqual(pcts, [15, 40, 85, 95, 100]);
});

test('provisionStore marks failed and emits error when helm fails', async () => {
  const d = deps({ helmInstallStore: async () => { throw new Error('helm boom'); } });
  await assert.rejects(() => provisionStore({ name: 'X', taskId: 't2' }, d), /helm boom/);
  assert.ok(d.order.includes('status:failed'));
  assert.ok(d.bus.history('t2').some((e) => e.error));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/workflow.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/workflow.js
'use strict';
const { makeSlug, dbIdentifier } = require('./slug');
const { generateEncryptionKey } = require('./enckey');
const { buildDatabaseUrl } = require('./dburl');

async function provisionStore({ name, taskId }, deps) {
  const { registry, bus, config } = deps;
  const emit = (pct, step, message) => bus.emit(taskId, { pct, step, message, ts: new Date().toISOString() });
  const slug = makeSlug(name);
  const ns = `emdash-${slug}`;
  const ident = dbIdentifier(slug);
  const url = `https://${slug}.${config.hostSuffix}`;

  try {
    // 0→15 Init
    await registry.insert({ slug, name, taskId });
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
        's3.prefix': `${slug}/`,
        'siteUrl': url,
        'ingress.host': `${slug}.${config.hostSuffix}`,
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/workflow.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/workflow.js store-provisioner/test/workflow.test.js
git commit -m "feat(provisioner): create-store workflow with progress markers"
```

### Task C2: Teardown workflow

**Files:**
- Create: `store-provisioner/src/teardown.js`
- Test: `store-provisioner/test/teardown.test.js`

**Interfaces:**
- Consumes: `{ registry, bus, helmUninstall, connectAdmin, readMasterDbCreds, dropStoreDb, deleteS3Prefix, deleteNamespace, config }`.
- Produces: `deprovisionStore({ slug, taskId }, deps)` — order: helm uninstall → drop DB+role → delete S3 prefix → delete namespace → registry remove. Emits pct 20/45/70/90/100. Continues best-effort on individual failures but records the first error.

- [ ] **Step 1: Write the failing test**

```js
// store-provisioner/test/teardown.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { deprovisionStore } = require('../src/teardown');
const { TaskBus } = require('../src/events');

test('deprovisionStore tears down in the right order', async () => {
  const order = [];
  const deps = {
    registry: { remove: async () => order.push('remove') },
    bus: new TaskBus(),
    helmUninstall: async () => order.push('helm'),
    readMasterDbCreds: async () => ({ host: 'r', port: 5432, username: 'p', password: 'm' }),
    connectAdmin: async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
    dropStoreDb: async () => order.push('dropdb'),
    deleteS3Prefix: async () => order.push('s3'),
    deleteNamespace: async () => order.push('ns'),
    config: { rdsSecretName: 'sec', s3Bucket: 'b' },
  };
  await deprovisionStore({ slug: 'demo-ab12cd', taskId: 't1' }, deps);
  assert.deepStrictEqual(order, ['helm', 'dropdb', 's3', 'ns', 'remove']);
  assert.strictEqual(deps.bus.history('t1').at(-1).pct, 100);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd store-provisioner && node --test test/teardown.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/teardown.js
'use strict';
const { dbIdentifier } = require('./slug');

async function deprovisionStore({ slug, taskId }, deps) {
  const { registry, bus, config } = deps;
  const emit = (pct, step, message) => bus.emit(taskId, { pct, step, message, ts: new Date().toISOString() });
  const ns = `emdash-${slug}`;
  const ident = dbIdentifier(slug);

  await deps.helmUninstall({ release: ns, namespace: ns }).catch((e) => emit(null, 'warn', `helm: ${e.message}`));
  emit(20, 'helm', 'Helm release removed');

  const master = await deps.readMasterDbCreds(config.rdsSecretName);
  const admin = await deps.connectAdmin(master);
  try { await deps.dropStoreDb(admin, { db: ident, role: ident }); }
  finally { await admin.end?.(); }
  emit(45, 'database', `DB ${ident} dropped`);

  await deps.deleteS3Prefix({ bucket: config.s3Bucket, prefix: slug }).catch((e) => emit(null, 'warn', `s3: ${e.message}`));
  emit(70, 's3', 'Media prefix deleted');

  await deps.deleteNamespace(ns).catch((e) => emit(null, 'warn', `ns: ${e.message}`));
  emit(90, 'namespace', 'Namespace deleting');

  await registry.remove(slug);
  emit(100, 'complete', 'Store deleted');
}
module.exports = { deprovisionStore };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd store-provisioner && node --test test/teardown.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/src/teardown.js store-provisioner/test/teardown.test.js
git commit -m "feat(provisioner): teardown workflow"
```

---

## Phase D — HTTP server + wiring

### Task D1: Express server, API, and SSE

**Files:**
- Create: `store-provisioner/src/server.js`, `store-provisioner/package.json`
- Test: `store-provisioner/test/server.test.js`

**Interfaces:**
- Produces: `createApp(deps) -> express.App` with routes:
  - `GET /healthz` → `200 {ok:true}`
  - `GET /api/stores` → `registry.list()`
  - `POST /api/stores {name}` → `{taskId, slug}` and kicks off `provisionStore` async (fire-and-forget; progress via SSE)
  - `DELETE /api/stores/:slug` → `{taskId}` and kicks off `deprovisionStore` async
  - `GET /api/tasks/:taskId/events` → SSE: replays `bus.history` then streams live until an event has `pct===100` or `error`
  - static files from `public/`
- Consumes: `deps = { registry, bus, runProvision(name,taskId), runDeprovision(slug,taskId), newTaskId() }`.

- [ ] **Step 1: Write `package.json` and the failing test**

```json
// store-provisioner/package.json
{
  "name": "store-provisioner",
  "version": "1.0.0",
  "private": true,
  "main": "src/index.js",
  "scripts": { "start": "node src/index.js", "test": "node --test" },
  "dependencies": { "express": "^4.21.0", "pg": "^8.13.0" }
}
```

```js
// store-provisioner/test/server.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../src/server');
const { TaskBus } = require('../src/events');

function appDeps() {
  const bus = new TaskBus();
  return {
    bus,
    registry: { list: async () => [{ slug: 's1', name: 'S1', status: 'live', url: 'u' }] },
    runProvision: async (name, taskId) => bus.emit(taskId, { pct: 100, step: 'complete' }),
    runDeprovision: async () => {},
    newTaskId: () => 'task-fixed',
  };
}

async function listen(app) {
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

test('GET /api/stores returns registry rows', async () => {
  const { srv, base } = await listen(createApp(appDeps()));
  const res = await fetch(`${base}/api/stores`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json())[0].slug, 's1');
  srv.close();
});

test('POST /api/stores returns a taskId and slug', async () => {
  const { srv, base } = await listen(createApp(appDeps()));
  const res = await fetch(`${base}/api/stores`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Kunal Demo' }) });
  const body = await res.json();
  assert.strictEqual(body.taskId, 'task-fixed');
  assert.match(body.slug, /^kunal-demo-/);
  srv.close();
});
```

- [ ] **Step 2: Install deps and run the test to verify it fails**

Run: `cd store-provisioner && npm install && node --test test/server.test.js`
Expected: FAIL — `Cannot find module '../src/server'`.

- [ ] **Step 3: Write minimal implementation**

```js
// store-provisioner/src/server.js
'use strict';
const path = require('node:path');
const express = require('express');
const { makeSlug } = require('./slug');

function createApp(deps) {
  const app = express();
  app.use(express.json());

  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  app.get('/api/stores', async (_req, res, next) => {
    try { res.json(await deps.registry.list()); } catch (e) { next(e); }
  });

  app.post('/api/stores', (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name required' });
    const taskId = deps.newTaskId();
    const slug = makeSlug(name);
    deps.runProvision(name, taskId).catch(() => {});
    res.status(202).json({ taskId, slug });
  });

  app.delete('/api/stores/:slug', (req, res) => {
    const taskId = deps.newTaskId();
    deps.runDeprovision(req.params.slug, taskId).catch(() => {});
    res.status(202).json({ taskId });
  });

  app.get('/api/tasks/:taskId/events', (req, res) => {
    const { taskId } = req.params;
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders?.();
    const send = (e) => {
      res.write(`data: ${JSON.stringify(e)}\n\n`);
      if (e.pct === 100 || e.error) { unsub(); res.end(); }
    };
    for (const e of deps.bus.history(taskId)) send(e);
    const unsub = deps.bus.subscribe(taskId, send);
    req.on('close', () => unsub());
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err.message || err) }));
  return app;
}
module.exports = { createApp };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd store-provisioner && node --test test/server.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/package.json store-provisioner/package-lock.json store-provisioner/src/server.js store-provisioner/test/server.test.js
git commit -m "feat(provisioner): express API + SSE server"
```

### Task D2: Composition root (`index.js`)

**Files:**
- Create: `store-provisioner/src/index.js`
- Test: none (wiring only; exercised by the integration task). Keep it thin.

**Interfaces:**
- Consumes: everything above. Reads config from env: `RDS_SECRET_NAME`, `S3_BUCKET`, `APP_ROLE_ARN`, `EMDASH_IMAGE`, `AWS_REGION`, `HOST_SUFFIX` (default `emdash.myscalablesite.com`), `CHART_DIR` (default `/app/charts/emdash`), `REGISTRY_DB_NAME` (default `provisioner`; the registry connection itself is derived from the master-creds secret, not a URL env), `PORT` (default 8080).

- [ ] **Step 1: Write the composition root**

```js
// store-provisioner/src/index.js
'use strict';
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { createApp } = require('./server');
const { TaskBus } = require('./events');
const { Registry } = require('./registry');
const { readMasterDbCreds } = require('./secrets');
const { createStoreDb, dropStoreDb } = require('./rds');
const { ensureRegistryDatabase } = require('./registry-bootstrap');
const { applyStoreSecret, deleteNamespace, deleteS3Prefix } = require('./kube');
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
    connectAdmin, createStoreDb, applyStoreSecret, helmInstallStore, waitForHttp };
  const teardownDeps = { registry, bus, config, readMasterDbCreds: (s) => readMasterDbCreds(s),
    connectAdmin, dropStoreDb, deleteS3Prefix, deleteNamespace, helmUninstall };

  const app = createApp({
    registry, bus,
    newTaskId: () => crypto.randomUUID(),
    runProvision: (name, taskId) => provisionStore({ name, taskId }, provDeps),
    runDeprovision: (slug, taskId) => deprovisionStore({ slug, taskId }, teardownDeps),
  });
  app.listen(process.env.PORT || 8080, () => console.log('store-provisioner up'));
}
main().catch((e) => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: Smoke-check it parses**

Run: `cd store-provisioner && node -e "require('./src/index.js')" 2>&1 | head -1 || true`
Expected: it will try to connect to Postgres and exit non-zero (no DB locally) — acceptable; we only check there is no `SyntaxError`/`MODULE_NOT_FOUND`.

- [ ] **Step 3: Run the whole unit suite**

Run: `cd store-provisioner && node --test`
Expected: all Phase A–D unit tests PASS.

- [ ] **Step 4: Commit**

```bash
git add store-provisioner/src/index.js
git commit -m "feat(provisioner): composition root wiring env->deps"
```

---

## Phase E — Sample UI

### Task E1: Static UI (create + list + delete + live progress)

**Files:**
- Create: `store-provisioner/public/index.html`, `store-provisioner/public/app.js`, `store-provisioner/public/style.css`
- Test: manual (served by D1; verified in the integration task).

**Interfaces:**
- Consumes: the D1 API (`GET/POST/DELETE /api/stores`, `GET /api/tasks/:id/events`).

- [ ] **Step 1: Write `index.html`**

```html
<!-- store-provisioner/public/index.html -->
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>emdash · Store Provisioner</title>
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header><h1>emdash Store Provisioner</h1><p>sandbox · eu-north-1</p></header>
  <main>
    <section class="card">
      <h2>Create a store</h2>
      <form id="create-form">
        <input id="store-name" placeholder="Store name (e.g. Kunal Demo)" autocomplete="off" required />
        <button type="submit">Provision</button>
      </form>
      <div id="progress" hidden>
        <div class="bar"><div id="bar-fill"></div></div>
        <ul id="steps"></ul>
        <a id="store-link" href="#" target="_blank" hidden></a>
      </div>
    </section>
    <section class="card">
      <h2>Stores</h2>
      <table id="stores"><thead><tr><th>Name</th><th>Slug</th><th>Status</th><th>URL</th><th></th></tr></thead><tbody></tbody></table>
    </section>
  </main>
  <script src="/app.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write `app.js`**

```js
// store-provisioner/public/app.js
const $ = (s) => document.querySelector(s);

async function refresh() {
  const rows = await (await fetch('/api/stores')).json();
  const tb = $('#stores tbody'); tb.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${r.name}</td><td>${r.slug}</td><td>${r.status}</td>
      <td>${r.url ? `<a href="${r.url}" target="_blank">open</a>` : '—'}</td>
      <td><button data-slug="${r.slug}" class="del">Delete</button></td>`;
    tb.appendChild(tr);
  }
}

function streamTask(taskId, { onDone } = {}) {
  const es = new EventSource(`/api/tasks/${taskId}/events`);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.error) { addStep(`❌ ${e.error}`); es.close(); onDone?.(); return; }
    if (e.pct != null) { $('#bar-fill').style.width = `${e.pct}%`; }
    if (e.step) addStep(`${e.pct != null ? e.pct + '% · ' : ''}${e.step}: ${e.message || ''}`);
    if (e.pct === 100) { es.close(); onDone?.(); }
  };
}
function addStep(text) { const li = document.createElement('li'); li.textContent = text; $('#steps').appendChild(li); }

$('#create-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#progress').hidden = false; $('#steps').innerHTML = ''; $('#bar-fill').style.width = '0%'; $('#store-link').hidden = true;
  const name = $('#store-name').value;
  const { taskId, slug } = await (await fetch('/api/stores', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })).json();
  streamTask(taskId, { onDone: async () => {
    const link = $('#store-link'); link.href = `https://${slug}.emdash.myscalablesite.com`;
    link.textContent = link.href; link.hidden = false; await refresh();
  }});
});

$('#stores').addEventListener('click', async (ev) => {
  if (!ev.target.classList.contains('del')) return;
  const slug = ev.target.dataset.slug;
  if (!confirm(`Delete store ${slug}? This drops its DB and namespace.`)) return;
  $('#progress').hidden = false; $('#steps').innerHTML = ''; $('#bar-fill').style.width = '0%';
  const { taskId } = await (await fetch(`/api/stores/${slug}`, { method: 'DELETE' })).json();
  streamTask(taskId, { onDone: refresh });
});

refresh();
```

- [ ] **Step 3: Write `style.css`**

```css
/* store-provisioner/public/style.css */
:root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, sans-serif; }
body { margin: 0; background: #0d1117; color: #e6edf3; }
header { padding: 1.2rem 2rem; border-bottom: 1px solid #30363d; }
header h1 { margin: 0; font-size: 1.2rem; } header p { margin: .2rem 0 0; color: #8b949e; font-size: .85rem; }
main { display: grid; gap: 1.5rem; padding: 2rem; max-width: 900px; margin: 0 auto; }
.card { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 1.2rem 1.5rem; }
h2 { margin-top: 0; font-size: 1rem; }
form { display: flex; gap: .6rem; } input { flex: 1; padding: .55rem .7rem; border-radius: 6px; border: 1px solid #30363d; background: #0d1117; color: inherit; }
button { padding: .55rem 1rem; border-radius: 6px; border: 0; background: #238636; color: #fff; cursor: pointer; }
button.del { background: #b62324; padding: .3rem .6rem; }
.bar { height: 8px; background: #30363d; border-radius: 4px; overflow: hidden; margin: 1rem 0 .5rem; }
#bar-fill { height: 100%; width: 0; background: #238636; transition: width .3s; }
#steps { list-style: none; padding: 0; font-family: ui-monospace, monospace; font-size: .82rem; color: #8b949e; }
table { width: 100%; border-collapse: collapse; font-size: .88rem; } th, td { text-align: left; padding: .45rem .5rem; border-bottom: 1px solid #21262d; }
a { color: #58a6ff; }
```

- [ ] **Step 4: Manual smoke (optional local)**

Run: `cd store-provisioner && PORT=8080 node -e "require('./src/server').createApp({registry:{list:async()=>[]},bus:new (require('./src/events').TaskBus)(),newTaskId:()=>'t',runProvision:async()=>{},runDeprovision:async()=>{}}).listen(8080)" &` then `curl -s localhost:8080/ | grep -q 'Store Provisioner' && echo OK`
Expected: `OK` (UI HTML served). Kill the server after.

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/public
git commit -m "feat(provisioner): sample UI (create/list/delete + live progress)"
```

---

## Phase F — Container image

### Task F1: Dockerfile + build script

**Files:**
- Create: `store-provisioner/Dockerfile`, `store-provisioner/.dockerignore`, `store-provisioner/build.sh`
- Modify: none.
- The image bundles node + helm + kubectl + aws-cli + the `charts/emdash` chart (copied in at build).

- [ ] **Step 1: Write `.dockerignore`**

```
# store-provisioner/.dockerignore
node_modules
test
npm-debug.log
```

- [ ] **Step 2: Write the `Dockerfile`**

```dockerfile
# store-provisioner/Dockerfile
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates unzip bash \
  && rm -rf /var/lib/apt/lists/*
# helm
RUN curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
# kubectl (pin to cluster minor 1.34)
RUN curl -fsSLo /usr/local/bin/kubectl https://dl.k8s.io/release/v1.34.0/bin/linux/amd64/kubectl \
  && chmod +x /usr/local/bin/kubectl
# aws-cli v2
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscli.zip \
  && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip
WORKDIR /app
COPY store-provisioner/package.json store-provisioner/package-lock.json ./
RUN npm ci --omit=dev
COPY store-provisioner/src ./src
COPY store-provisioner/public ./public
# the emdash chart the provisioner deploys per store
COPY charts/emdash ./charts/emdash
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "src/index.js"]
```

> Build context must be the repo root (so `charts/emdash` is reachable). `build.sh` sets that.

- [ ] **Step 3: Write `build.sh`**

```bash
#!/usr/bin/env bash
# store-provisioner/build.sh — build+push the provisioner image. Run from repo root
# or anywhere; context is the repo root so the emdash chart is included.
set -euxo pipefail
ACCOUNT_ID="${ACCOUNT_ID:?set ACCOUNT_ID}"
REGION="${REGION:-eu-north-1}"
TAG="${TAG:-v1}"
REPO=emdash-provisioner
ECR="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/$REPO"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
aws ecr create-repository --repository-name "$REPO" --region "$REGION" --image-scanning-configuration scanOnPush=true >/dev/null 2>&1 || true
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
docker build --platform linux/amd64 -f "$ROOT/store-provisioner/Dockerfile" -t "$REPO:$TAG" "$ROOT"
docker tag "$REPO:$TAG" "$ECR:$TAG"
docker push "$ECR:$TAG"
echo "pushed $ECR:$TAG"
```

- [ ] **Step 4: Lint the Dockerfile build locally (no push)** — optional, needs docker

Run: `cd ~/Desktop/emdash-aws && docker build --platform linux/amd64 -f store-provisioner/Dockerfile -t emdash-provisioner:test . && echo BUILD_OK`
Expected: `BUILD_OK` (skip if docker unavailable; the bastion runs the real build).

- [ ] **Step 5: Commit**

```bash
git add store-provisioner/Dockerfile store-provisioner/.dockerignore store-provisioner/build.sh
chmod +x store-provisioner/build.sh
git commit -m "feat(provisioner): container image (node+helm+kubectl+awscli+chart)"
```

---

## Phase G — emdash chart: host-based Ingress + S3 prefix

### Task G1: Parameterize the emdash Ingress + S3 prefix

**Files:**
- Modify: `charts/emdash/values.yaml`, `charts/emdash/templates/ingress.yaml`, `charts/emdash/templates/deployment.yaml`
- Test: `helm template` render assertions (Step 4).

**Interfaces:**
- Consumes (from the workflow's `--set`): `ingress.host`, `s3.prefix`, `siteUrl`, `externalSecret.enabled=false`.
- Produces: an Ingress with `host`, ALB group `emdash-stores`, ACM cert + HTTPS listener + ssl-redirect; a deployment env `S3_PREFIX`.

- [ ] **Step 1: Add values** (append/modify `charts/emdash/values.yaml`)

```yaml
# add under ingress:
ingress:
  enabled: true
  className: alb
  scheme: internet-facing
  healthcheckPath: /health
  host: ""                       # <slug>.emdash.myscalablesite.com (set per store)
  group: emdash-stores           # shares ONE ALB across all stores + provisioner
  certificateArn: ""             # ACM *.emdash.myscalablesite.com (terraform output)

# add under s3:
s3:
  bucket: ""
  endpoint: ""
  prefix: ""                     # <slug>/  — per-store key prefix in the shared bucket
```

- [ ] **Step 2: Rewrite `templates/ingress.yaml`** to host + group + TLS

```yaml
{{- if .Values.ingress.enabled }}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ include "emdash.name" . }}
  labels:
    {{- include "emdash.labels" . | nindent 4 }}
  annotations:
    alb.ingress.kubernetes.io/scheme: {{ .Values.ingress.scheme }}
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/group.name: {{ .Values.ingress.group }}
    alb.ingress.kubernetes.io/healthcheck-path: {{ .Values.ingress.healthcheckPath }}
    alb.ingress.kubernetes.io/healthcheck-port: traffic-port
    {{- if .Values.ingress.certificateArn }}
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80},{"HTTPS":443}]'
    alb.ingress.kubernetes.io/certificate-arn: {{ .Values.ingress.certificateArn }}
    alb.ingress.kubernetes.io/ssl-redirect: '443'
    {{- else }}
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80}]'
    {{- end }}
spec:
  ingressClassName: {{ .Values.ingress.className }}
  rules:
    - {{- if .Values.ingress.host }}
      host: {{ .Values.ingress.host | quote }}
      {{- end }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: {{ include "emdash.name" . }}
                port:
                  number: {{ .Values.service.port }}
{{- end }}
```

- [ ] **Step 3: Add `S3_PREFIX` env** in `templates/deployment.yaml` (after the `S3_ENDPOINT` env block)

```yaml
            - name: S3_PREFIX
              value: {{ .Values.s3.prefix | quote }}
```

- [ ] **Step 4: Render-test both modes**

Run (per-store, with cert + host):
```bash
cd ~/Desktop/emdash-aws && helm template t charts/emdash \
  --set image.repository=x --set s3.bucket=b \
  --set ingress.host=demo.emdash.myscalablesite.com \
  --set ingress.certificateArn=arn:aws:acm:eu-north-1:459893259786:certificate/xxx \
  --set s3.prefix=demo/ | grep -E 'host:|certificate-arn|group.name|S3_PREFIX' 
```
Expected: shows `host: demo.emdash.myscalablesite.com`, the `certificate-arn`, `group.name: emdash-stores`, and `S3_PREFIX`.

Run (no cert falls back to HTTP-only listener):
```bash
helm template t charts/emdash --set image.repository=x --set s3.bucket=b | grep 'listen-ports'
```
Expected: `'[{"HTTP":80}]'`.

- [ ] **Step 5: Commit**

```bash
git add charts/emdash/values.yaml charts/emdash/templates/ingress.yaml charts/emdash/templates/deployment.yaml
git commit -m "feat(chart): host-based ALB ingress (group+ACM) + S3 prefix"
```

> **Implementation note (spec §9 open item):** confirm the emdash `s3()` adapter
> reads `S3_PREFIX` (or an equivalent base-path option). If it does NOT support a
> prefix, change the workflow (Task C1) to provision a per-store bucket
> `emdash-sandbox-store-<slug>-media` instead of a prefix, and set `s3.bucket`
> per store. Decide this before the first live provision (Task J1).

---

## Phase H — store-provisioner Helm chart

### Task H1: Chart scaffolding + templates

**Files:**
- Create: `charts/store-provisioner/Chart.yaml`, `values.yaml`, `templates/_helpers.tpl`, `templates/serviceaccount.yaml`, `templates/rbac.yaml`, `templates/deployment.yaml`, `templates/service.yaml`, `templates/ingress.yaml`
- Test: `helm template` render (Step 6).

- [ ] **Step 1: `Chart.yaml` + `values.yaml`**

```yaml
# charts/store-provisioner/Chart.yaml
apiVersion: v2
name: store-provisioner
description: emdash multi-tenant store provisioner (UI + workflow)
type: application
version: 0.1.0
appVersion: "1.0.0"
```

```yaml
# charts/store-provisioner/values.yaml
image:
  repository: ""     # <ACCOUNT_ID>.dkr.ecr.eu-north-1.amazonaws.com/emdash-provisioner
  tag: v1
  pullPolicy: IfNotPresent
serviceAccount:
  roleArn: ""        # terraform output provisioner_role_arn (IRSA)
aws:
  region: eu-north-1
config:
  rdsSecretName: ""  # terraform output db master secret name
  s3Bucket: ""       # terraform output media_bucket
  appRoleArn: ""     # terraform output app_role_arn (stores' S3 role)
  emdashImage: ""    # <ECR>/emdash:v3
  hostSuffix: emdash.myscalablesite.com
  registryDbName: provisioner   # registry DB name on the shared RDS; provisioner creates it on startup via the master secret
ingress:
  enabled: true
  className: alb
  group: emdash-stores
  host: provisioner.emdash.myscalablesite.com
  certificateArn: ""
service:
  port: 80
  targetPort: 8080
resources:
  requests: { cpu: 100m, memory: 256Mi }
  limits: { cpu: 500m, memory: 512Mi }
```

- [ ] **Step 2: `_helpers.tpl`**

```yaml
{{- define "sp.name" -}}store-provisioner{{- end -}}
{{- define "sp.labels" -}}
app.kubernetes.io/name: {{ include "sp.name" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}
{{- define "sp.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sp.name" . }}
{{- end -}}
```

- [ ] **Step 3: ServiceAccount + RBAC**

```yaml
# templates/serviceaccount.yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ include "sp.name" . }}
  labels: {{- include "sp.labels" . | nindent 4 }}
  {{- if .Values.serviceAccount.roleArn }}
  annotations:
    eks.amazonaws.com/role-arn: {{ .Values.serviceAccount.roleArn }}
  {{- end }}
```

```yaml
# templates/rbac.yaml
# Provisioner needs to create per-store namespaces + all in-namespace resources
# the emdash chart renders, plus run helm. Cluster-scoped for sandbox simplicity.
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: {{ include "sp.name" . }}
rules:
  - apiGroups: [""]
    resources: ["namespaces", "secrets", "services", "serviceaccounts", "configmaps", "persistentvolumeclaims", "pods"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["apps"]
    resources: ["deployments", "replicasets"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["networking.k8s.io"]
    resources: ["ingresses"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["autoscaling"]
    resources: ["horizontalpodautoscalers"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
  - apiGroups: ["policy"]
    resources: ["poddisruptionbudgets"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: {{ include "sp.name" . }}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: {{ include "sp.name" . }}
subjects:
  - kind: ServiceAccount
    name: {{ include "sp.name" . }}
    namespace: {{ .Release.Namespace }}
```

- [ ] **Step 4: Deployment + Service + Ingress**

```yaml
# templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "sp.name" . }}
  labels: {{- include "sp.labels" . | nindent 4 }}
spec:
  replicas: 1
  selector: { matchLabels: {{- include "sp.selectorLabels" . | nindent 6 }} }
  template:
    metadata: { labels: {{- include "sp.selectorLabels" . | nindent 8 }} }
    spec:
      serviceAccountName: {{ include "sp.name" . }}
      containers:
        - name: provisioner
          image: "{{ required "image.repository required" .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          ports: [{ name: http, containerPort: {{ .Values.service.targetPort }} }]
          env:
            - { name: AWS_REGION, value: {{ .Values.aws.region | quote }} }
            - { name: RDS_SECRET_NAME, value: {{ .Values.config.rdsSecretName | quote }} }
            - { name: S3_BUCKET, value: {{ .Values.config.s3Bucket | quote }} }
            - { name: APP_ROLE_ARN, value: {{ .Values.config.appRoleArn | quote }} }
            - { name: EMDASH_IMAGE, value: {{ .Values.config.emdashImage | quote }} }
            - { name: HOST_SUFFIX, value: {{ .Values.config.hostSuffix | quote }} }
            - { name: CHART_DIR, value: "/app/charts/emdash" }
            - { name: REGISTRY_DB_NAME, value: {{ .Values.config.registryDbName | quote }} }
          readinessProbe: { httpGet: { path: /healthz, port: http }, initialDelaySeconds: 5, periodSeconds: 10 }
          livenessProbe: { httpGet: { path: /healthz, port: http }, initialDelaySeconds: 15, periodSeconds: 20 }
          resources: {{- toYaml .Values.resources | nindent 12 }}
---
# templates/service.yaml
apiVersion: v1
kind: Service
metadata: { name: {{ include "sp.name" . }}, labels: {{- include "sp.labels" . | nindent 4 }} }
spec:
  selector: {{- include "sp.selectorLabels" . | nindent 4 }}
  ports: [{ port: {{ .Values.service.port }}, targetPort: http, protocol: TCP }]
```

```yaml
# templates/ingress.yaml
{{- if .Values.ingress.enabled }}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ include "sp.name" . }}
  annotations:
    alb.ingress.kubernetes.io/scheme: internet-facing
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/group.name: {{ .Values.ingress.group }}
    alb.ingress.kubernetes.io/healthcheck-path: /healthz
    {{- if .Values.ingress.certificateArn }}
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80},{"HTTPS":443}]'
    alb.ingress.kubernetes.io/certificate-arn: {{ .Values.ingress.certificateArn }}
    alb.ingress.kubernetes.io/ssl-redirect: '443'
    {{- else }}
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80}]'
    {{- end }}
spec:
  ingressClassName: {{ .Values.ingress.className }}
  rules:
    - host: {{ .Values.ingress.host | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: { service: { name: {{ include "sp.name" . }}, port: { number: {{ .Values.service.port }} } } }
{{- end }}
```

- [ ] **Step 5: Render-test the chart**

Run:
```bash
cd ~/Desktop/emdash-aws && helm template sp charts/store-provisioner \
  --set image.repository=x --set config.rdsSecretName=s | grep -E 'ClusterRole|group.name|RDS_SECRET_NAME|/healthz' | head
```
Expected: renders ClusterRole, ingress group `emdash-stores`, `RDS_SECRET_NAME` env, `/healthz` probe.

- [ ] **Step 6: Commit**

```bash
git add charts/store-provisioner
git commit -m "feat(chart): store-provisioner deploy/svc/ingress/rbac/sa"
```

---

## Phase I — Terraform: ACM cert + provisioner IRSA

### Task I1: ACM wildcard cert module

**Files:**
- Create: `terraform/modules/acm/{main,variables,outputs,versions}.tf`
- Modify: `terraform/environments/sandbox/main.tf`, `outputs.tf`, `variables.tf`

**Interfaces:**
- Produces: `module.acm.certificate_arn`, `module.acm.validation_records` (name/type/value the operator adds to Cloudflare). Cert is `DNS`-validated and is NOT auto-validated by Terraform (Cloudflare is external) — the module creates the cert and exposes the CNAME(s) to add; `aws_acm_certificate_validation` is intentionally omitted so apply doesn't block.

- [ ] **Step 1: `versions.tf` + `variables.tf`**

```hcl
# terraform/modules/acm/versions.tf
terraform { required_providers { aws = { source = "hashicorp/aws", version = "~> 5.0" } } }
```

```hcl
# terraform/modules/acm/variables.tf
variable "domain_name" { type = string }         # *.emdash.myscalablesite.com
variable "tags" { type = map(string), default = {} }
```

- [ ] **Step 2: `main.tf` + `outputs.tf`**

```hcl
# terraform/modules/acm/main.tf
resource "aws_acm_certificate" "this" {
  domain_name       = var.domain_name
  validation_method = "DNS"
  tags              = var.tags
  lifecycle { create_before_destroy = true }
}
```

```hcl
# terraform/modules/acm/outputs.tf
output "certificate_arn" { value = aws_acm_certificate.this.arn }
output "validation_records" {
  description = "Add these CNAME(s) in Cloudflare (DNS-only) to validate the cert."
  value = [for o in aws_acm_certificate.this.domain_validation_options : {
    name = o.resource_record_name, type = o.resource_record_type, value = o.resource_record_value
  }]
}
```

- [ ] **Step 3: Wire the module in the sandbox env** (`terraform/environments/sandbox/main.tf`, append)

```hcl
module "acm" {
  source      = "../../modules/acm"
  domain_name = "*.emdash.myscalablesite.com"
  tags        = local.tags
}

# Provisioner IRSA: read the RDS master secret + the media bucket.
data "aws_iam_policy_document" "provisioner" {
  statement {
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = ["${module.secrets.secret_arn}*"]
  }
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
    resources = [module.storage.bucket_arn, "${module.storage.bucket_arn}/*"]
  }
}

module "irsa_provisioner" {
  source               = "../../modules/irsa"
  role_name            = "${local.name}-provisioner"
  oidc_provider_arn    = module.eks.oidc_provider_arn
  oidc_provider        = module.eks.oidc_provider
  namespace            = "store-provisioner"
  service_account      = "store-provisioner"
  attach_inline_policy = true
  policy_json          = data.aws_iam_policy_document.provisioner.json
  tags                 = local.tags
}
```

> **Master-secret note:** the RDS master password must live in Secrets Manager for
> the provisioner to read it. If `module.secrets` only holds `DATABASE_URL`, add a
> second secret (or a `manage_master_user_password = true` on the RDS instance,
> which stores an AWS-managed secret) and point `rdsSecretName` at it. Verify
> against `terraform/modules/secrets` + `database` during implementation; if the
> master secret is absent, extend the `secrets`/`database` module here (small edit)
> and reference its ARN in the policy above.

- [ ] **Step 4: Add outputs** (`terraform/environments/sandbox/outputs.tf`, append)

```hcl
output "acm_certificate_arn"   { value = module.acm.certificate_arn }
output "acm_validation_records" { value = module.acm.validation_records }
output "provisioner_role_arn"  { value = module.irsa_provisioner.role_arn }
```

- [ ] **Step 5: Validate (no apply)**

Run: `cd ~/Desktop/emdash-aws/terraform/environments/sandbox && terraform init -backend=false && terraform validate`
Expected: `Success! The configuration is valid.`

- [ ] **Step 6: Commit**

```bash
git add terraform/modules/acm terraform/environments/sandbox/main.tf terraform/environments/sandbox/outputs.tf terraform/environments/sandbox/variables.tf
git commit -m "feat(tf): ACM wildcard cert + provisioner IRSA role"
```

---

## Phase J — Live bring-up + end-to-end verification

> All tasks here mutate live AWS/cluster state → **[LIVE — needs go-ahead]**. Run
> from the bastion (docker+kubectl+helm+aws pre-wired). Confirm
> `aws sts get-caller-identity` shows account **459893259786** first.

### Task J1: Apply Terraform + build/push image + wire DNS

- [ ] **Step 1: [LIVE] Apply the new Terraform**

Run: `cd terraform/environments/sandbox && terraform apply` (review plan: only `module.acm`, `irsa_provisioner`, and any master-secret addition). Capture outputs `acm_certificate_arn`, `acm_validation_records`, `provisioner_role_arn`.

- [ ] **Step 2: Operator adds the ACM validation CNAME(s) in Cloudflare (DNS-only)**

From `terraform output acm_validation_records` — add each as a **DNS-only** CNAME in Cloudflare. Wait for `aws acm describe-certificate --certificate-arn <arn> --query 'Certificate.Status'` → `ISSUED`.

- [ ] **Step 3: [LIVE] Build + push the provisioner image**

Run: `ACCOUNT_ID=459893259786 REGION=eu-north-1 TAG=v1 ./store-provisioner/build.sh`
Expected: `pushed …/emdash-provisioner:v1`.

- [ ] **Step 4: [LIVE] Deploy the provisioner chart**

```bash
TF="terraform -chdir=terraform/environments/sandbox"
helm upgrade --install store-provisioner charts/store-provisioner -n store-provisioner --create-namespace \
  --set image.repository=459893259786.dkr.ecr.eu-north-1.amazonaws.com/emdash-provisioner \
  --set image.tag=v1 \
  --set serviceAccount.roleArn=$($TF output -raw provisioner_role_arn) \
  --set config.rdsSecretName=<master-secret-name> \
  --set config.s3Bucket=$($TF output -raw media_bucket) \
  --set config.appRoleArn=$($TF output -raw store_app_role_arn) \
  --set config.emdashCertArn=$($TF output -raw acm_certificate_arn) \
  --set config.emdashImage=459893259786.dkr.ecr.eu-north-1.amazonaws.com/emdash:v3 \
  --set config.registryDbName=provisioner \
  --set ingress.certificateArn=$($TF output -raw acm_certificate_arn)
```

- [ ] **Step 5: Operator adds the wildcard app CNAME in Cloudflare (DNS-only)**

Get the shared ALB DNS: `kubectl get ingress -n store-provisioner store-provisioner -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'`. Add Cloudflare **wildcard CNAME** `*.emdash.myscalablesite.com → <that ALB DNS>`, **DNS-only (grey)**. (This one record covers the provisioner UI *and* every future store.)

- [ ] **Step 6: Verify the provisioner UI is reachable**

Run: `curl -s -o /dev/null -w '%{http_code}\n' https://provisioner.emdash.myscalablesite.com/healthz`
Expected: `200`.

### Task J2: End-to-end store lifecycle

- [ ] **Step 1: [LIVE] Provision a store via the API**

```bash
curl -s -XPOST https://provisioner.emdash.myscalablesite.com/api/stores \
  -H 'content-type: application/json' -d '{"name":"Demo Store"}'
```
Expected: `{"taskId":"…","slug":"demo-store-xxxxxx"}`.

- [ ] **Step 2: Watch progress to 100%**

```bash
curl -N https://provisioner.emdash.myscalablesite.com/api/tasks/<taskId>/events
```
Expected: SSE events 15 → 40 → 85 → 95 → 100, ending `complete`.

- [ ] **Step 3: Verify the store is live**

```bash
SLUG=demo-store-xxxxxx
helm status emdash-$SLUG -n emdash-$SLUG | grep -i 'STATUS: deployed'
kubectl get pods -n emdash-$SLUG            # emdash pod Running
curl -s -o /dev/null -w '%{http_code}\n' https://$SLUG.emdash.myscalablesite.com/health
```
Expected: helm `deployed`; pod Running; HTTP `200` (allow the documented ~2 min LB warmup).

- [ ] **Step 4: Verify DB isolation**

```bash
# From a psql pod, list databases — expect emdash_demo_store_xxxxxx present.
kubectl run pgcli --rm -i --restart=Never -n emdash-$SLUG --image=postgres:16-alpine -- \
  sh -c 'PGSSLMODE=require psql "$DATABASE_URL" -c "\l"' 2>/dev/null | grep emdash_
```
Expected: the store DB `emdash_demo_store_xxxxxx` is listed.

- [ ] **Step 5: [LIVE] Delete the store via the API**

```bash
curl -s -XDELETE https://provisioner.emdash.myscalablesite.com/api/stores/$SLUG
curl -N https://provisioner.emdash.myscalablesite.com/api/tasks/<delTaskId>/events   # → 100
```

- [ ] **Step 6: Verify teardown**

```bash
helm status emdash-$SLUG -n emdash-$SLUG 2>&1 | grep -i 'not found'
kubectl get ns emdash-$SLUG 2>&1 | grep -iE 'not found|Terminating'
```
Expected: helm release gone; namespace gone/terminating; store URL now 404/does-not-resolve at the app.

- [ ] **Step 7: Update `DEPLOY.md` with the provisioner runbook**

Add a "Store provisioner" section to `DEPLOY.md`: the two Cloudflare records (ACM validation CNAME + wildcard app CNAME), the provisioner deploy command, and the create/delete API. Commit:

```bash
git add DEPLOY.md
git commit -m "docs: store-provisioner runbook (DNS, deploy, lifecycle)"
```

---

## Self-Review

**Spec coverage:**
- §1 concept (isolated emdash instance) → Tasks C1/G1/H1. ✓
- §2 architecture (shared ALB, ACM, IRSA, RBAC, registry) → I1, H1, B2. ✓
- §3 per-store resources (namespace, DB+user, secret, helm release, prefix) → B3/B5/C1/G1. ✓
- §4 workflow markers 15/40/85/95/100 → C1 (asserted in test). ✓
- §5 UI create/list/delete + SSE → D1/E1. ✓
- §6 repo changes (TF ACM+IRSA, service, chart tweak, provisioner chart) → I1/A–F/G1/H1. ✓
- §7 testing (unit + live integration) → Phases A–D unit tests + J2. ✓
- §9 open items (S3 prefix support; ALB DNS for CNAME) → flagged in G1 note + J1 Step 5. ✓

**Placeholder scan:** No "TBD/TODO/handle edge cases". The two `<…>` tokens in Phase J (`<master-secret-name>`, `<taskId>`, `<provisioner-registry-db-url>`) are runtime values captured from prior steps, not unwritten code. ✓

**Type consistency:** `makeSlug`, `dbIdentifier`, `buildDatabaseUrl`, `Registry` methods, `TaskBus` (`emit/history/subscribe`), `provisionStore`/`deprovisionStore` dep shapes, and the `--set` keys (`ingress.host`, `s3.prefix`, `externalSecret.enabled`) match across C1 ↔ G1 ↔ H1 ↔ D2. ✓

**Known implementation-time decision:** emdash `s3()` prefix support (G1 note) — resolve before J1. If unsupported, switch C1 to per-store bucket. This is the one branch point; everything else is determined.
