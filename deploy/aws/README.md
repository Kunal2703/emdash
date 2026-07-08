# emdash-aws

Infrastructure to run [emdash](https://github.com/emdash-cms/emdash) (an
Astro/TypeScript CMS) on **AWS EKS** in **eu-north-1 (Stockholm)**.

Current scope: a **sandbox** environment for testing, reached over **HTTP at the
ALB's own DNS name** — no Route 53 / CloudFront / WAF / ACM yet. Production is a
future environment built from the same modules.

## What runs where

- **Terraform** (`terraform/`) builds the AWS half: a three-tier VPC, an EKS 1.34
  cluster with an ASG-backed node group, RDS PostgreSQL, an S3 media bucket,
  Secrets Manager, and the IRSA roles.
- **Helm** (`platform/` + `charts/`) builds the in-cluster half: the AWS Load
  Balancer Controller, Cluster Autoscaler, External Secrets Operator, and the
  **emdash** app chart.
- **App image** (`app/`) — the emdash site configured for the `postgres()` +
  `s3()` adapters, built into a container and pushed to ECR.

```
emdash-aws/
├── app/                     emdash site config + Dockerfile (build → ECR)
├── terraform/
│   ├── modules/             network · eks · database · storage · secrets · irsa
│   └── environments/
│       └── sandbox/         the only env for now (prod added later)
├── platform/                Helm values for the in-cluster controllers + ClusterSecretStore
├── charts/emdash/           the emdash Helm chart (Deployment, Service, HTTP ALB Ingress, HPA, PDB)
└── DEPLOY.md                step-by-step runbook
```

## Naming convention

Everything is prefixed **`emdash-sandbox-<component>`** and tagged
`Project=emdash`, `Environment=sandbox`, `ManagedBy=terraform`. Cluster:
`emdash-sandbox`. Kubernetes namespace / ServiceAccount: `emdash`. ECR repo:
`emdash` (tag `sandbox`).

## Quick start

See **[DEPLOY.md](DEPLOY.md)**. In short: build & push the image → `terraform
apply` the sandbox → install the platform controllers → install the emdash chart
→ `kubectl get ingress -n emdash` → open the ALB DNS in a browser.

## Known caveat (HTTP sandbox)

emdash issues its admin session as a `Secure` cookie. Over plain HTTP the browser
may refuse it, so the public site renders but **`/_emdash/admin` login may fail**
until TLS is added. Fine for reachability testing; revisit when we wire HTTPS.
