// Standard B — multiple Node workers per pod (cluster mode).
//
// Node is single-threaded, so one worker saturates one core. We fork
// WEB_CONCURRENCY workers, each running the Astro standalone server; they all
// listen on the same PORT and the primary hands each new connection to a worker
// (round-robin). A crashed worker is respawned.
//
// WEB_CONCURRENCY is AUTHORITATIVE — the operator sets the desired worker count.
// We deliberately do NOT clamp it to os.availableParallelism(): on Node 22 that
// reflects the pod's cgroup CPU quota, so a pod with a sub-core CPU *limit* would
// be clamped to a single worker even when we want several workers to share the
// node's cores (the testing-phase config). WEB_CONCURRENCY unset or 1 → single
// process (no fork), identical to running the server entry directly.
import cluster from "node:cluster";

const workers = Math.max(1, Number(process.env.WEB_CONCURRENCY) || 1);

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
