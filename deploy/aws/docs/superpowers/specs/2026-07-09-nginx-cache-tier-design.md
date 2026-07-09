# nginx cache tier for the emdash app — design

**Date:** 2026-07-09
**Status:** SUPERSEDED by the shared edge tier
(`2026-07-09-shared-edge-cache-design.md`). The per-namespace `nginx-cache` chart
was removed; this doc is kept as history of the first iteration.
**Scope:** AWS/EKS sandbox (eu-north-1), emdash app (`emdash` release, ns `emdash`)

## Problem

The emdash app pods (Astro standalone Node server, 2 cluster workers per pod)
serve every request — including the heavy, most-hit public pages (homepage,
post detail, posts list, tags, pages) — uncached, straight from the origin.
The load test (2026-07-09, 100→400 VUs) confirmed:

- HPA scaled the app 1→3 pods and hit `maxReplicas: 3` at just 400 VUs.
- The origin sent no `cache-control`; every page view is full SSR work.
- Under concentrated load a single pod's 2 workers saturated the 1-core CPU
  limit (CFS throttling → multi-second latencies).

We want a dedicated nginx tier in front of the app to (1) absorb high load and
(2) cache repeatable responses so most traffic never reaches the Node origin.

## Goals

1. Cache static assets and public HTML so cache-hits are served by nginx (~1–2ms)
   without touching the app.
2. Reduce origin (app-pod) request volume and CPU under load.
3. Add reverse-proxy load-management (keepalive pooling, dogpile protection,
   serve-stale-on-error).
4. Prove the effect: cache hit-rate + origin request reduction + latency, via a
   re-run of the existing k6 journey.

## Non-goals

- Shared/distributed cache across nginx replicas (per-replica cache is fine now).
- Caching authenticated / admin / API responses.
- Replacing the ALB or Cloudflare. TLS still terminates at the ALB (and
  Cloudflare for the proxied apex). nginx runs HTTP-only inside the cluster.
- Changing the app image or the cluster-worker config.

## Architecture

```
Cloudflare / ALB (TLS terminates here)
      │  host: emdash.myscalablesite.com
      ▼
nginx-cache Deployment  ── proxy_cache + upstream keepalive + cache-lock + serve-stale
      │  (cache MISS / bypass only)
      ▼
emdash Service :80 → emdash app pods (2 workers each)   ← unchanged, no longer public
```

The ALB's public route for `emdash.myscalablesite.com` moves from the app
Service to the nginx Service. nginx proxies cache-misses to the in-cluster
`emdash.emdash.svc.cluster.local:80` upstream.

### Ingress cutover

Only one Ingress may own the host on the shared ALB (`group.name: emdash-stores`).
The rollout does both halves together:

- new `nginx-cache` chart owns the public Ingress (host, ALB group, `group.order: 100`,
  cert ARN, scheme, healthcheck) → backend = nginx Service.
- emdash app chart sets `ingress.enabled: false`.

**Rollback:** re-enable the emdash app Ingress (`ingress.enabled=true` with the
pinned ingress `--set` values) and remove/scale-down the nginx-cache release.

## Components (new chart `deploy/aws/charts/nginx-cache`)

| Object | Purpose |
|---|---|
| Deployment | `nginx:1.27-alpine`, 2 replicas, mounts the ConfigMap + an `emptyDir` cache volume at `/var/cache/nginx`. Listens on :8080. |
| ConfigMap | `nginx.conf` (the cache/proxy rules). Mounted read-only. |
| Service | ClusterIP `:80` → pod `:8080`. |
| Ingress | The public one — host + ALB annotations + cert — backend = this Service. |
| PDB | `minAvailable: 1` so nginx stays available during disruptions. |

## nginx.conf — cache & proxy rules

```nginx
proxy_cache_path /var/cache/nginx levels=1:2 keys_zone=emdash:50m
                 max_size=1g inactive=10m use_temp_path=off;
proxy_cache_key  $scheme$host$request_uri;   # cookies deliberately excluded

# bypass cache if a session/auth cookie is present
map $http_cookie $has_auth_cookie {
  default 0;
  ~*(session|token|connect\.sid|emdash_) 1;
}

upstream emdash_origin {
  server emdash.emdash.svc.cluster.local:80;
  keepalive 32;                     # reuse connections to Node
}

server {
  listen 8080;
  gzip on;
  gzip_types text/plain text/css application/javascript application/json
             image/svg+xml application/rss+xml;

  # health endpoint for the ALB target group
  location = /healthz { return 200 "ok\n"; add_header Content-Type text/plain; }

  # immutable fingerprinted assets — long TTL
  location /_astro/ {
    proxy_pass http://emdash_origin;
    proxy_http_version 1.1; proxy_set_header Connection "";
    proxy_cache emdash;
    proxy_cache_valid 200 30d;
    add_header Cache-Control "public, max-age=2592000, immutable";
    add_header X-Cache-Status $upstream_cache_status;
  }

  # never cache admin/api/dynamic control paths
  location ~ ^/(admin|api)(/|$) {
    proxy_pass http://emdash_origin;
    proxy_http_version 1.1; proxy_set_header Connection "";
  }

  # public HTML — short TTL, bypass on auth cookie or non-GET
  location / {
    proxy_pass http://emdash_origin;
    proxy_http_version 1.1; proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;

    proxy_cache emdash;
    proxy_cache_valid 200 301 302 60s;
    proxy_cache_methods GET HEAD;
    proxy_no_cache      $has_auth_cookie;
    proxy_cache_bypass  $has_auth_cookie;

    proxy_cache_lock on;                       # dogpile / thundering-herd protection
    proxy_cache_use_stale updating error timeout http_500 http_502 http_503 http_504;
    proxy_cache_background_update on;

    add_header X-Cache-Status $upstream_cache_status;
  }
}
```

Notes:
- `X-Cache-Status` header exposes HIT/MISS/BYPASS/EXPIRED for measurement.
- `proxy_cache_lock` collapses a burst of misses for one URL into a single origin
  fetch. `proxy_cache_use_stale` + `background_update` serve stale content while
  the origin is slow/erroring — the load-shield behavior.
- The `Host` header forwarded to the origin stays `emdash.myscalablesite.com`
  (the app derives its WebAuthn/site URL from it).

## Load-management (beyond caching)

- **upstream keepalive (32)** — avoids per-request TCP/HTTP setup to Node.
- **proxy_cache_lock** — one origin request per key on a miss storm.
- **proxy_cache_use_stale / background_update** — resilience when origin is
  saturated.
- **request buffering + gzip** — frees the Node event loop from slow clients.
- **(optional, off by default) `limit_req`** — a commented rate-limit zone,
  easy to switch on.

## Resources (testing profile)

- nginx: `requests cpu 100m / mem 128Mi`, `limits cpu 500m / mem 256Mi`.
- 2 replicas + PDB `minAvailable: 1`.
- Cache: `emptyDir` (node disk), `max_size 1g`, `keys_zone 50m`.
- App pod resources unchanged (250m/512Mi req, 1000m/1Gi lim, 2 workers).

## Rollout (sandbox, via bastion)

1. Author chart + `nginx.conf`; commit; open PR to `Kunal2703/emdash`.
2. `helm upgrade --install nginx-cache deploy/aws/charts/nginx-cache -n emdash`
   with the ingress `--set` values (host, group, order, cert) — same pinning
   discipline as the app (reuse-values drops un-pinned ingress defaults).
3. Verify nginx→emdash internally (`kubectl exec` curl the nginx Service, check
   `X-Cache-Status: MISS` then `HIT`).
4. Cut over: apply nginx Ingress, set emdash app `ingress.enabled=false` (one
   ALB host owner). Confirm the ALB rule now targets the nginx target group and
   the public host still serves 200.
5. Validate with the k6 journey; collect hit-rate + origin CPU + latency.

**Rollback:** re-enable the emdash app Ingress with pinned values; scale/uninstall
nginx-cache. Single ALB host owner returns to the app.

## Validation / success criteria

Re-run the existing realistic k6 journey (100→400 VUs) against the public host
and report:

- **Cache hit-rate** from `X-Cache-Status` (expect the bulk of homepage / posts /
  tags / pages / assets to HIT after warm-up).
- **Origin offload** — app-pod CPU (`kubectl top`) should drop sharply vs the
  pre-nginx run for the same load; HPA should scale the app far less (or not).
- **Latency** — cache HITs served in ~1–2ms; overall p95 should fall.
- **Correctness** — a request carrying a session cookie returns `X-Cache-Status:
  BYPASS`; `/admin`, `/api` never cached.

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Caching HTML serves a logged-in/admin view to another user | cookie-bypass map; `/admin` + `/api` never cached; blog content is anonymous |
| Content edits appear stale up to 60s | 60s TTL is tunable; acceptable for a content blog |
| Per-replica cache (2 nginx = 2 caches) | acceptable; shared cache is a later option if hit-rate needs it |
| ALB host-ingress cutover briefly races | done in one rollout with a scripted rollback ready |
| nginx becomes a new tier / partial SPOF | 2 replicas + PDB + `use_stale` resilience |
