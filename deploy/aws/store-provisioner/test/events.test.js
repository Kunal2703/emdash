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
