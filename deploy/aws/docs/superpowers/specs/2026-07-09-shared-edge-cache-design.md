# Shared edge cache tier (`edge` namespace) — design

**Date:** 2026-07-09
**Status:** approved, building
**Supersedes:** the per-namespace `nginx-cache` (in ns `emdash`) from
`2026-07-09-nginx-cache-tier-design.md`.

## Problem

The first cache tier lives in the `emdash` namespace and fronts only the app.
Stores are separate namespaces/releases, so per-namespace nginx would mean one
nginx (and one fragmented cache) per tenant. We want **one common nginx tier, in
its own namespace, fronting the app AND every store** — including stores created
dynamically by the provisioner.

## Goals

1. A single shared `nginx-edge` Deployment in a dedicated `edge` namespace.
2. Host-based routing to the right per-tenant Service in its own namespace, with
   **no config change / reload when stores are added or removed**.
3. Same cache + load-management behavior as the proven tier (assets 30d, public
   HTML 60s, cookie bypass, dogpile lock, serve-stale).
4. Behind the existing ALB (unchanged L4/TLS front door).

## Routing model (facts confirmed on-cluster)

| Host | Upstream Service |
|---|---|
| `emdash.myscalablesite.com` (apex, app) | `emdash.emdash.svc.cluster.local:80` |
| `<slug>.emdash.myscalablesite.com` (store) | `emdash.emdash-<slug>.svc.cluster.local:80` |

- Cluster DNS (kube-dns) ClusterIP: `172.20.0.10`.
- Store namespace = `emdash-<slug>`; Service name = `emdash`; port 80.
- No NetworkPolicies enforced → cross-namespace traffic is allowed.

## Dynamic routing (the key mechanism)

nginx derives the upstream from the `Host` header at **request time** using the
cluster DNS resolver — so new stores route immediately with no reload:

```nginx
resolver 172.20.0.10 valid=30s;   # kube-dns

# app (apex)
server {
  server_name emdash.myscalablesite.com;
  set $upstream_host emdash.emdash.svc.cluster.local;
  include /etc/nginx/edge-locations.conf;   # shared cache rules, proxy to $upstream_host
}
# stores (wildcard, slug captured from Host)
server {
  server_name ~^(?<slug>[^.]+)\.emdash\.myscalablesite\.com$;
  set $upstream_host emdash.emdash-$slug.svc.cluster.local;
  include /etc/nginx/edge-locations.conf;
}
# ALB health checks (Host = target IP → default_server)
server { listen 8080 default_server; location = /healthz { return 200 "ok\n"; } location / { return 444; } }
```

`edge-locations.conf` (shared) holds the cache rules, proxying to
`http://$upstream_host:80`. Using a variable in `proxy_pass` requires the
`resolver` (present) and trades away the static upstream-keepalive pool — an
acceptable cost for dynamic routing.

## ALB ingress

One Ingress on `nginx-edge` with two host rules → the nginx-edge Service:

- `*.emdash.myscalablesite.com` (wildcard — ACM `*.emdash` cert covers it) → all stores.
- `emdash.myscalablesite.com` (apex — Cloudflare-fronted) → the app.

`group.name: emdash-stores`, `group.order: 90` — lower than the app/store
ingresses (100), so the edge rules win and intercept every host. This means the
edge tier takes over **without** first deleting per-store ingresses.

## Components (new chart `deploy/aws/charts/edge-cache`, ns `edge`)

Deployment (`nginx:1.27-alpine`, 2 replicas, `emptyDir` cache) + ConfigMap
(`nginx.conf` + `edge-locations.conf`) + Service + Ingress (2 hosts) + PDB.
Cache: `keys_zone edge:100m`, `max_size 2g`.

## Rollout (sandbox, via bastion)

1. Chart + PR + merge.
2. `helm install edge-cache -n edge --create-namespace` with cert ARN.
3. Verify internally: from an edge pod, `Host: emdash.myscalablesite.com` and
   `Host: kunal-7td3ls.emdash.myscalablesite.com` both return 200 with
   `X-Cache-Status` MISS→HIT.
4. Ingress at `group.order: 90` intercepts both hosts on the ALB.
5. Verify via ALB: app + a store both served through edge (X-Cache-Status).
6. Clean up: `helm uninstall nginx-cache -n emdash` (retire the per-ns tier).

**Rollback:** `helm uninstall edge-cache -n edge` → the app/store ingresses
(order 100) resume ownership; re-install nginx-cache if needed.

## Validation

Re-run the k6 journey against the **app** and separately against a **store**
host through edge; report cache hit-rate + origin CPU on both.

## Follow-ups (not in this iteration)

- **Provisioner:** stop creating per-store ALB ingresses (the edge wildcard now
  covers them) and delete the now-shadowed existing store ingresses — a cleanup,
  since edge already intercepts them by priority.
- Optional shared cache across edge replicas if hit-rate at scale needs it.

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Variable `proxy_pass` needs resolver; typo → 502 | resolver pinned to kube-dns IP; validated by internal MISS→HIT before ALB cutover |
| Wildcard cert doesn't cover apex | apex stays Cloudflare-fronted (Full), unchanged |
| Two ingresses claim a host (edge + store) | edge `group.order 90` wins; old rules shadowed, then cleaned up |
| Cross-namespace blocked later by netpols | none enforced today; add `edge → emdash-*` allow-rule if introduced |
| Dynamic upstream for a non-existent slug | resolver fails → 502 for that bogus host only; real stores resolve |
