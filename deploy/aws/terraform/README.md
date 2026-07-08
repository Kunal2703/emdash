# emdash — Terraform (modules + environments)

Reusable modules composed by per-environment roots. Each environment has its own
state and `terraform.tfvars`. Only **sandbox** exists today; a `production/` root
is added later from the same modules (see the sandbox↔prod deltas below).

```
terraform/
├── modules/                reusable, env-agnostic
│   ├── network/            VPC · public/app(/20)/data subnets · NAT · S3 endpoint · EKS tags
│   ├── eks/                cluster 1.34 · ASG managed node group · OIDC · add-ons
│   ├── database/           RDS Postgres · subnet group · SG (5432 ← node SG)
│   ├── storage/            S3 media bucket · CORS · block-public-access · SSE-KMS
│   ├── secrets/            Secrets Manager (DATABASE_URL + key)
│   └── irsa/               generic IAM-role-for-service-account
└── environments/
    └── sandbox/            t3.medium · single-AZ RDS · 2 AZs · public API · HTTP-only
```

> The in-cluster layer (LB controller, autoscaler, External Secrets, and the
> emdash app) is **Helm**, not Terraform — see `../platform/` and `../charts/`.
> It's a separate step because the `helm`/`kubernetes` providers must be
> configured from the EKS cluster outputs.

## Sandbox now, production later

When production is needed, copy `environments/sandbox` → `environments/production`
and override the tfvars:

| | sandbox (now) | production (later) |
|---|---|---|
| AZs | 2 | 3 |
| Nodes | `t3.medium`, ASG 2–4 | `m5.large`, ASG 3–8 |
| RDS | `db.t4g.micro` single-AZ | `db.r6g.large` Multi-AZ |
| DB TLS | `no-verify` | `verify-full` |
| EKS API | public | private |
| Edge | ALB DNS over HTTP | Route 53 + ACM + WAF (HTTPS) |

Same modules, different `terraform.tfvars` — no forked infra code.

## Usage

```bash
cd environments/sandbox
cp terraform.tfvars.example terraform.tfvars   # set emdash_encryption_key
terraform init && terraform apply
terraform output configure_kubectl
```

Uncomment the S3 backend in `backend.tf` for shared/remote state.
