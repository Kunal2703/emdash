# Deploy — emdash on EKS (sandbox, eu-north-1)

End state: emdash on EKS 1.34 in eu-north-1 (account 459893259786), backed by
RDS + S3, reached via an HTTP ALB (optionally fronted by Cloudflare for HTTPS on
a real domain). This runbook is the tested, working path — every gotcha we hit
is captured as a step so a fresh build reproduces a working app.

```
export AWS_REGION=eu-north-1
export ACCOUNT_ID=459893259786
export ECR=$ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/emdash
```

Do the build/deploy from a Linux box with docker + kubectl + helm + node22 + pnpm
(the **bastion** module gives you exactly that, with cluster access pre-wired).

---

## 1 · Provision AWS (Terraform)

```bash
cd terraform/environments/sandbox
cp terraform.tfvars.example terraform.tfvars   # set emdash_encryption_key
terraform init && terraform apply              # ~15 min (EKS + RDS)
eval "$(terraform output -raw configure_kubectl)"
terraform output                               # note the ARNs/bucket/secret for later
```

> **Encryption key format.** `emdash_encryption_key` must be
> `emdash_enc_v1_<43 base64url chars>` (not a raw openssl string, or the app warns
> and plugin-secret encryption fails). Generate inside a scaffolded site with
> `npx emdash secrets generate`, or `printf 'emdash_enc_v1_%s' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"`.

Creates: VPC (3-tier), EKS 1.34 + ASG node group, RDS Postgres, S3, Secrets
Manager, all IRSA roles, the bastion, and access entries. Grants the `kunal` IAM
user cluster-admin (edit `console_admin_principal_arns` for others).

## 2 · Build the image → ECR

On the bastion (or any docker+node box):

```bash
ACCOUNT_ID=$ACCOUNT_ID REGION=$AWS_REGION TAG=v3 ./app/build.sh
```

`app/build.sh` scaffolds a Node-platform emdash blog, overlays `app/`
(`astro.config.mjs` + `entrypoint.sh` + `Dockerfile` + `pnpm-workspace.yaml`,
adds `pg` + `@aws-sdk/*`), and pushes `$ECR:v3`. Gotchas it handles:
- **pnpm 11 build-script gate** → `pnpm-workspace.yaml` allows esbuild/better-sqlite3.
- **Fonts** → `astro.config.mjs` keeps the template's `fonts:` block (else `<Font>` crashes the render → truncated response → Cloudflare 502).
- **DB at runtime** → `entrypoint.sh` derives `PG*` from `DATABASE_URL` (emdash bakes the connection string at build time, so pg needs the env fallback).

## 3 · Install platform controllers (Helm)

Fill `platform/values/*.yaml` placeholders from `terraform output`, then follow
`platform/README.md`. **All five** are needed — note `metrics-server` (without it
the HPA never autoscales):

```
aws-load-balancer-controller · cluster-autoscaler · external-secrets ·
metrics-server · + kubectl apply cluster-secret-store.yaml
```

## 4 · Deploy emdash (Helm)

```bash
kubectl create namespace emdash
TF="terraform -chdir=terraform/environments/sandbox"
helm upgrade --install emdash charts/emdash -n emdash \
  --set image.repository=$ECR \
  --set image.tag=v3 \
  --set aws.region=$AWS_REGION \
  --set serviceAccount.roleArn=$($TF output -raw app_role_arn) \
  --set s3.bucket=$($TF output -raw media_bucket) \
  --set externalSecret.remoteSecretName=$($TF output -raw secret_name) \
  --set siteUrl=https://emdash.myscalablesite.com
```

> **`siteUrl` is required for admin passkey login.** It sets emdash's WebAuthn
> siteUrl/rpId to the https origin; without it emdash derives `http://` from the
> request (behind Cloudflare) and rejects the passkey with "Invalid origin".

## 5 · Reach it

```bash
kubectl get ingress -n emdash -w      # wait for ADDRESS (the ALB DNS name)
```

The ALB is HTTP-only. Two ways to open it:
- **Direct (testing):** `http://<alb-dns>/` — but browsers that force HTTPS will fail; use plain http.
- **HTTPS via your domain (Cloudflare):** CNAME `emdash → <alb-dns>` (proxied), and add a **Configuration Rule**: Hostname = your host → **SSL: Flexible** (origin is HTTP-only; a zone-wide Flexible would affect other sites). Then `https://emdash.yourdomain.com/`.

First request runs migrations + seed automatically. Open `/_emdash/admin` and
complete the setup wizard (passkey).

---

## Verify the data landed

```bash
# RDS is private (data tier). Query from inside the cluster:
kubectl run pgcli --rm -i --restart=Never -n emdash --image=postgres:16-alpine \
  --overrides='{"spec":{"containers":[{"name":"pgcli","image":"postgres:16-alpine","stdin":true,
   "command":["sh","-c","URL=$(echo \"$DATABASE_URL\"|sed \"s/[?&]sslmode=[^&]*//\");PGSSLMODE=require psql \"$URL\" -c \"\\dt\""],
   "env":[{"name":"DATABASE_URL","valueFrom":{"secretKeyRef":{"name":"emdash","key":"DATABASE_URL"}}}]}]}}'
```

## Teardown

```bash
helm uninstall emdash -n emdash
cd terraform/environments/sandbox && terraform destroy   # sandbox only
```

## Known gotchas (all handled above)

| Symptom | Cause | Fix (in this repo) |
|---|---|---|
| pod → `localhost:5432` | emdash bakes DB conn string at build | `entrypoint.sh` derives `PG*` |
| pnpm install exits 1 | pnpm 11 build-script gate | `pnpm-workspace.yaml` |
| `/` truncates → CF 502 | dropped `fonts:` config | full `astro.config.mjs` |
| admin login "Invalid origin" | http rpId behind CF | `--set siteUrl=https://…` |
| HPA `cpu:<unknown>`, never scales | metrics-server missing | install metrics-server |
| kubectl "must be logged in" | no EKS access entry | Terraform grants creator/bastion/kunal |
| CF 522 / 502 on domain | zone SSL not Flexible for the host | per-host Configuration Rule → Flexible |

---

# Deployed multi-tenant topology — store provisioning (2026-07)

The `store-provisioner` service turns "create a store" into a full isolated emdash
instance (own namespace + Helm release + per-store Postgres DB/role on the shared
RDS + host on the shared ALB). One EKS cluster, **one shared ALB**, one RDS, one S3.

## Hostnames & TLS
- **Stores + provisioner** live under the 2-level wildcard `*.emdash.myscalablesite.com`:
  - Cloudflare `*.emdash` = **CNAME → the shared ALB, DNS-only (grey)**.
  - The **ALB terminates TLS** with an **ACM wildcard cert** `*.emdash.myscalablesite.com`
    (same shape as the GCP `*.sandbox` gateway — LB-terminated, Cloudflare is pure DNS).
  - Provisioner UI: `https://dash.emdash.myscalablesite.com/`  ·  each store: `https://<slug>.emdash.myscalablesite.com/`
- **The apex app** `emdash.myscalablesite.com` is NOT under `*.emdash`, so the wildcard
  ACM cert can't cover it, and the zone **CAA** allows Amazon only for wildcards
  (`issuewild`), not specific hosts (`issue`). So the apex uses **Cloudflare TLS**:
  `emdash` = **Proxied (orange), SSL mode Full** (Cloudflare's Google/LE cert is CAA-allowed).
  Its ingress joins the same ALB group.

## Single shared ALB (ingress group `emdash-stores`)
Every ingress sets `alb.ingress.kubernetes.io/group.name: emdash-stores` → one ALB for
app + provisioner + all stores. The HTTPS:443 listener carries the ACM cert (contributed
by any ingress with `ingress.certificateArn`). Each ingress uses an explicit `host`, so
routing is host-based (`charts/emdash` also has `ingress.groupOrder` for a catch-all case).

## Deploy (from deploy/aws; TF = `terraform -chdir=terraform/environments/sandbox`, ECR=<acct>.dkr.ecr.eu-north-1.amazonaws.com)
1. `$TF apply` — creates the ACM wildcard cert (DNS-validated: add the emitted CNAME in
   Cloudflare), the `emdash-sandbox-provisioner` + `emdash-sandbox-store-app` IRSA roles,
   and the `emdash-sandbox-db-master` secret. Outputs: `acm_certificate_arn`,
   `provisioner_role_arn`, `store_app_role_arn`, `db_master_secret_name`, `media_bucket`.
2. Build the provisioner image (bastion): `ACCOUNT_ID=… REGION=eu-north-1 TAG=v3 ./store-provisioner/build.sh`
3. Deploy the provisioner (host defaults to `dash.emdash.myscalablesite.com`):
   ```
   helm upgrade --install store-provisioner charts/store-provisioner -n store-provisioner --create-namespace \
     --set image.repository=$ECR/emdash-provisioner --set image.tag=v3 \
     --set serviceAccount.roleArn=$($TF output -raw provisioner_role_arn) \
     --set config.rdsSecretName=$($TF output -raw db_master_secret_name) \
     --set config.s3Bucket=$($TF output -raw media_bucket) \
     --set config.appRoleArn=$($TF output -raw store_app_role_arn) \
     --set config.emdashImage=$ECR/emdash:v3 --set config.registryDbName=provisioner \
     --set ingress.certificateArn=$($TF output -raw acm_certificate_arn) \
     --set config.emdashCertArn=$($TF output -raw acm_certificate_arn)
   ```
   The provisioner self-creates the `provisioner` registry DB on the shared RDS at startup
   (via the master secret) — no manual `CREATE DATABASE` needed.
4. Deploy the apex app onto the SAME ALB group (then set Cloudflare `emdash`=Proxied+Full):
   ```
   helm upgrade --install emdash charts/emdash -n emdash \
     --set image.repository=$ECR/emdash --set image.tag=v3 --set siteUrl=https://emdash.myscalablesite.com \
     --set serviceAccount.roleArn=$($TF output -raw app_role_arn) --set s3.bucket=$($TF output -raw media_bucket) \
     --set externalSecret.remoteSecretName=$($TF output -raw secret_name) \
     --set ingress.host=emdash.myscalablesite.com --set ingress.group=emdash-stores \
     --set ingress.certificateArn=$($TF output -raw acm_certificate_arn)
   ```

## Store lifecycle
Create/list/delete via the UI at `dash.emdash…` or its API (`POST/GET/DELETE /api/stores`).
Teardown drops the store's Helm release, Postgres DB **and its owning role** (via
`GRANT <role> TO CURRENT_USER` first, since the RDS master isn't a superuser), S3 prefix,
namespace, and registry row. `helm uninstall --ignore-not-found` keeps retries idempotent.

## ⚠️ Terraform state (reconcile before running terraform from THIS repo)
The 7 resources above were first applied from a separate working copy whose **local**
state is authoritative for them. Before `terraform apply` here, adopt that state (or
`terraform import` the 7) and ideally wire the **S3 remote backend** (`backend.tf`) so
state can't diverge again.
