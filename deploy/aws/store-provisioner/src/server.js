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
    deps.runProvision(name, taskId, slug).catch(() => {});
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
    let unsub = null;
    const send = (e) => {
      res.write(`data: ${JSON.stringify(e)}\n\n`);
      if (e.pct === 100 || e.error) { if (unsub) unsub(); res.end(); }
    };
    for (const e of deps.bus.history(taskId)) {
      send(e);
      if (res.writableEnded) return;   // terminal event already replayed — do not subscribe
    }
    unsub = deps.bus.subscribe(taskId, send);
    req.on('close', () => { if (unsub) unsub(); });
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err.message || err) }));
  return app;
}
module.exports = { createApp };
