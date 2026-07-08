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
