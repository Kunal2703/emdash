// Standard B — multiple Node workers per pod (cluster mode).
//
// Node is single-threaded, so one worker saturates exactly one core. We fork
// WEB_CONCURRENCY workers, each running the Astro standalone server; they all
// listen on the same PORT and the primary hands each new connection to a worker
// (round-robin). Set WEB_CONCURRENCY = the pod's whole-core CPU limit.
//
// WEB_CONCURRENCY unset or 1 → single-process mode (no fork), identical to the
// old `node ./dist/server/entry.mjs` path.
import cluster from "node:cluster";
import os from "node:os";

const requested = Number(process.env.WEB_CONCURRENCY) || 1;
// Never fork more workers than cores the container may actually use — Node 22's
// availableParallelism() honours the cgroup CPU quota on Linux, so this caps us
// at the pod's CPU limit even on a large node.
const workers = Math.max(1, Math.min(requested, os.availableParallelism()));

if (cluster.isPrimary && workers > 1) {
  console.log(`[cluster] primary ${process.pid} forking ${workers} workers`);
  for (let i = 0; i < workers; i++) cluster.fork();
  cluster.on("exit", (worker, code, signal) => {
    console.log(
      `[cluster] worker ${worker.process.pid} exited (${signal || code}) — respawning`,
    );
    cluster.fork(); // keep the pool full so a crashed worker self-heals
  });
} else {
  // Worker process (or single-process mode): run the real server.
  await import("./dist/server/entry.mjs");
}
