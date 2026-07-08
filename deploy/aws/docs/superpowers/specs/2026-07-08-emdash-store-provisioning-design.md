# emdash multi-tenant store provisioning on AWS — Design

- **Date:** 2026-07-08
- **Repo:** `emdash-aws` (AWS/EKS, account 459893259786, eu-north-1, sandbox)
- **Status:** approved design, pre-implementation
- **Reference:** the GCP `wc-hosting-portal` provisioning flow — creating a store in
  the dashboard spins up a whole isolated per-tenant WordPress environment in the
  background, streaming progress markers 0→100% and ending with an HTTP-200
  verification (`kunal-demo-provisioning-2026-07-08.pdf`). This design reproduces
  that concept for emdash on AWS.

## 1. Concept

emdash is **not** itself multi-tenant. "A store" is therefore **one fully
isolated emdash instance** — its own namespace, Helm release, pods, Postgres
database, S3 prefix, and public URL. We achieve multi-tenancy at the
infrastructure layer by provisioning N isolated emdash deployments on the shared
EKS cluster, exactly as each WordPress tenant in the GCP reference is a separate
install.

Because emdash has no dashboard, a small **`store-provisioner`** service (Node /
Express) runs as a pod inside the cluster. It serves a **sample UI** and runs the
background provisioning **workflow**, streaming progress over SSE and finishing
with an HTTP-200 verification — the live equivalent of the PDF report.

**Scope guardrail (unchanged):** everything is created ONLY in AWS account
`459893259786`, region `eu-north-1`, sandbox. Fixed, clean resource names
(`emdash-sandbox-*`, no random/timestamp suffixes). No GCP changes. The only
non-AWS touch is a one-time Cloudflare wildcard DNS record the operator adds
by hand.

## 2. Architecture

```
Browser ──HTTPS──> Cloudflare (DNS-only wildcard CNAME  *.emdash → shared-ALB-DNS)
                        │
                        ▼
   Shared internet-facing ALB
   - ACM wildcard cert  *.emdash.myscalablesite.com  (HTTPS:443, TLS on AWS)
   - AWS Load Balancer Controller
   - Ingress group "emdash-stores"  · host-based routing
        │                        │                          │
        ▼                        ▼                          ▼
  store-provisioner        emdash-<slugA> (ns)        emdash-<slugB> (ns)
  (UI + workflow + SSE)    emdash pods                emdash pods
        │                        │                          │
        │                        ▼                          ▼
        │             Shared RDS Postgres:  DB emdash_<slug> + user emdash_<slug>
        │             Shared S3 bucket:     key prefix <slug>/
        │
        ├─ IRSA role emdash-sandbox-provisioner:
        │    read RDS master creds (Secrets Manager), S3, (optional) SecretsManager write
        ├─ In-cluster RBAC (ClusterRole/Binding): create ns, secret, deployment,
        │    service, ingress, hpa, pdb, serviceaccount; run Helm
        └─ Registry: a `provisioner` Postgres DB on the shared RDS
             (stores + status + timeline; the emdash analogue of the dashboard Site row)
```

Two request paths share the one ALB, distinguished only by hostname:
`provisioner.emdash.myscalablesite.com` (the sample UI/API) and
`<slug>.emdash.myscalablesite.com` (each store).

### Why these choices (decided during brainstorming)

| Decision | Choice | Rationale |
|---|---|---|
| Backing-service isolation | Shared RDS (DB+user per store) + shared S3 (prefix per store) | Closest to the GCP model; cheapest; ~1–2 min provision |
| Store hostname | `<slug>.emdash.myscalablesite.com` | Per-store HTTPS; satisfies emdash WebAuthn `siteUrl`/rpId |
| TLS | ACM wildcard cert on the ALB (not Cloudflare Universal SSL) | Universal SSL only covers apex + single-level `*.myscalablesite.com`; a two-level host needs its own cert. ACM wildcard is free and keeps TLS on AWS. |
| DNS | Cloudflare wildcard **CNAME** `*.emdash → ALB-DNS`, DNS-only (grey) | Same "wildcard, DNS-only" shape as the GCP reference; CNAME (not A) because an ALB has no static IP |
| Provisioner host | Pod in the EKS cluster, own Service + Ingress | Mirrors provisioner-as-a-service; self-contained; on AWS infra |
| Deploy mechanism | Reuse `charts/emdash`, parameterized per store | One working source of truth, no drift |
| Store registry | Small `provisioner` Postgres DB | Durable status + timeline history (the reference's Site row) |

### ALB / static-IP note

An ALB exposes a DNS name, not a stable IP, so the wildcard is a **CNAME**, not
the A-record-to-IP the GCP reference uses. If a wildcard **A record to a fixed
IP** is later required (e.g. to match the GCP config byte-for-byte), the shared
ALB would be replaced by an NLB with static Elastic IPs (or fronted by AWS Global
Accelerator). Out of scope for the sandbox demo; CNAME is the standard ALB
pattern.

## 3. Per-store resources the workflow creates

1. **Namespace** `emdash-<slug>`.
2. **Postgres DB `emdash_<slug>` + role `emdash_<slug>`** on the shared RDS. The
   provisioner connects as the RDS master user (creds read from Secrets Manager
   via IRSA), runs `CREATE DATABASE` / `CREATE ROLE ... LOGIN` / `GRANT`, and
   builds the store's `DATABASE_URL`.
3. **K8s Secret** in the store namespace containing `DATABASE_URL` (scoped to that
   DB) and a freshly generated `EMDASH_ENCRYPTION_KEY` (format
   `emdash_enc_v1_<43 base64url chars>`). The provisioner writes this Secret
   directly, so per-store `externalSecret.enabled=false` (the shared cluster-wide
   ESO path is not used per store).
4. **Helm release `emdash-<slug>`** from `charts/emdash`, parameterized:
   `namespace=emdash-<slug>`, `image.repository/tag`, `aws.region`,
   `serviceAccount.roleArn` (per-store `StringLike emdash-*` store role),
   `s3.bucket` (shared media bucket — see note below),
   `siteUrl=https://<slug>.emdash.myscalablesite.com`, `ingress.certificateArn`
   (ACM wildcard), host-based Ingress joined to ingress group `emdash-stores`.
5. Reachable at `https://<slug>.emdash.myscalablesite.com` through the shared ALB
   + wildcard — **no per-store DNS mutation** (the wildcard already resolves).

### Slug generation

`slug = slugify(name) + "-" + <6 base36 random chars>`. Postgres identifiers cap
at 63 chars (far more headroom than the GCP MySQL 32-char cap), but we keep the
store slug ≤ 40 chars for tidy hostnames. On collision, regenerate the suffix.

### S3 media (RESOLVED 2026-07-08: shared bucket, no per-store isolation)

**Decision:** all stores share the ONE media bucket with **no per-store
isolation** (demo-only, user-chosen). Rationale: emdash's `s3()` adapter supports
only `endpoint / bucket / accessKeyId / secretAccessKey / region / publicUrl` —
**there is no key-prefix / basePath option and no `S3_PREFIX` env var** (verified
against the emdash docs: `docs.emdashcms.com/deployment/storage/` +
`/reference/configuration/`). So the originally-planned shared-bucket + per-store
`<slug>/` prefix is impossible to enforce through emdash config. The inert
`S3_PREFIX` plumbing was removed. Store pods use the per-store `StringLike`
store IRSA role (bucket-wide access to the shared media bucket). The
per-store-bucket alternative (`emdash-sandbox-store-<slug>`) was considered and
declined for the demo; it remains the path to real media isolation if needed
later.

## 4. Provisioning workflow (progress markers)

Mirrors the reference's `provision_customer_workflow` markers. Each step emits an
SSE event `{ pct, step, message, ts }`; failures emit `{ error }` and mark the
registry row `failed` (leaving no half-provisioned store — best-effort cleanup on
failure).

| % | Step | What happens |
|---|---|---|
| 0→15 | **Init** | Validate + slugify name; generate `EMDASH_ENCRYPTION_KEY`; create namespace; insert registry row (status=`provisioning`, task id, start ts) |
| 15→40 | **Database** | `CREATE DATABASE`/role/grant on shared RDS; assemble `DATABASE_URL`; create the store's k8s Secret |
| 40→85 | **Helm deploy** | `helm upgrade --install emdash-<slug> charts/emdash --namespace emdash-<slug> --wait`; wait for pods Ready |
| 85→95 | **Verify** | In-cluster HTTP 200 against the pod `/health`, then public-URL HTTP check on `https://<slug>.emdash.myscalablesite.com` |
| 100 | **Complete** | Stamp URL + timeline; registry status=`live`; SSE `done` |

## 5. Sample UI (create + list + delete)

Single-page app served by the provisioner. Plain, functional (not a design
exercise) — enough to demo the flow.

- **Create:** form (store name) → POST kicks off the workflow → live progress
  panel subscribes to the SSE stream (step list + % bar, styled after the PDF
  report) → on completion shows the store URL with a link.
- **List:** table of stores — name, slug, URL, status, created-at — sourced from
  the registry, reconciled against `helm list -A` and namespace state.
- **Delete:** per-row deprovision. Teardown order: `helm uninstall emdash-<slug>`
  → drop Postgres DB + role → delete S3 objects under `<slug>/` → delete namespace
  → remove registry row. Streams its own progress; confirms before running.

## 6. Changes to the repo

**Terraform (`terraform/`):**
- ACM wildcard certificate `*.emdash.myscalablesite.com` (DNS-validated; emits the
  validation CNAME the operator adds to Cloudflare).
- `emdash-sandbox-provisioner` IRSA role: read RDS master secret + S3.
- In-cluster RBAC for the provisioner SA (ClusterRole + ClusterRoleBinding, or a
  scoped set of namespaced Roles created at provision time).
- (RDS master creds already exist in Secrets Manager.)

**New service (`store-provisioner/`):**
- Node/Express app: UI, `POST /api/stores` (create + SSE), `GET /api/stores`
  (list), `DELETE /api/stores/:slug` (deprovision), `GET /api/stores/:slug/events`
  (SSE). Dockerfile → ECR repo `emdash-provisioner`.
- Helm chart `charts/store-provisioner/` (Deployment, Service, host-based Ingress
  in group `emdash-stores`, ServiceAccount w/ IRSA + RBAC).

**Chart tweak (`charts/emdash/`):**
- Host-based Ingress (`ingress.host`), ingress group annotation, ACM cert +
  `HTTPS:443` + `ssl-redirect` listener annotations.
- `s3.prefix` value plumbed to the app (`S3_PREFIX` env or adapter config).
- `externalSecret.enabled` already toggleable; per-store secret supplied by the
  provisioner.

**One-time manual (operator, in Cloudflare — not AWS):**
- Wildcard CNAME `*.emdash.myscalablesite.com → <shared-ALB-DNS>`, **DNS-only (grey
  cloud)**.
- The ACM DNS-validation CNAME emitted by Terraform.

## 7. Testing

- **Unit:** slug generation (format, length cap, collision retry); `DATABASE_URL`
  builder; encryption-key format (`emdash_enc_v1_` + 43 base64url chars); teardown
  ordering.
- **Integration (live sandbox cluster):** provision a `demo` store end-to-end;
  assert `helm status` deployed, pods Ready, public URL HTTP 200; then delete it
  and assert the namespace, DB, role, S3 prefix, and registry row are gone.

## 8. Out of scope (YAGNI)

- Production environment (multi-AZ RDS, remote TF backend) — future, same modules.
- Per-store IRSA / per-store S3 bucket hardening (unless the adapter forces it).
- Auth on the sample UI (sandbox demo; the UI itself is unauthenticated — acceptable
  for the sandbox, called out as a known gap).
- Remote Terraform state (tracked as an existing sandbox gap, not introduced here).

## 9. Open items

1. ~~emdash `s3()` adapter key-prefix support~~ — **RESOLVED 2026-07-08:** no
   prefix support; shared media bucket, no per-store isolation (§3).
2. Exact shared-ALB DNS name to hand the operator for the Cloudflare CNAME (known
   only after the first store/provisioner Ingress creates the ALB) — resolved at
   Phase J Step 6 (live bring-up, on hold pending user go-ahead).
