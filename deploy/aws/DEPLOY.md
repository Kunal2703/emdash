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
