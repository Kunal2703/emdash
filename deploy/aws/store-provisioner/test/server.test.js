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

test('SSE replays history and ends on a terminal event without crashing', async () => {
  const deps = appDeps();
  deps.bus.emit('done-task', { pct: 100, step: 'complete' });
  const { srv, base } = await listen(createApp(deps));
  const res = await fetch(`${base}/api/tasks/done-task/events`);
  const body = await res.text();
  assert.match(body, /"pct":100/);
  srv.close();
});

test('POST provisions the same slug it returns to the client', async () => {
  const deps = appDeps();
  let provisionedSlug = null;
  deps.runProvision = async (_name, _taskId, slug) => { provisionedSlug = slug; };
  const { srv, base } = await listen(createApp(deps));
  const res = await fetch(`${base}/api/stores`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Kunal Demo' }) });
  const body = await res.json();
  assert.strictEqual(body.slug, provisionedSlug);
  srv.close();
});

test('DELETE fires deprovision for the slug and returns a taskId', async () => {
  const deps = appDeps();
  let deleted = null;
  deps.runDeprovision = async (slug) => { deleted = slug; };
  const { srv, base } = await listen(createApp(deps));
  const res = await fetch(`${base}/api/stores/demo-ab12cd`, { method: 'DELETE' });
  assert.strictEqual(res.status, 202);
  assert.strictEqual((await res.json()).taskId, 'task-fixed');
  assert.strictEqual(deleted, 'demo-ab12cd');
  srv.close();
});
