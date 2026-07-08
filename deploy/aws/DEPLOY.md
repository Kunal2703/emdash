# Deploy — emdash on EKS (sandbox, HTTP via ALB DNS)

End state: emdash reachable at `http://<alb-dns-name>/`, admin at
`/_emdash/admin`, on EKS 1.34 in eu-north-1, backed by RDS + S3.

```
export AWS_REGION=eu-north-1
export ACCOUNT_ID=<your-aws-account-id>
export ECR=$ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/emdash
```

Prereqs: `aws` CLI (creds configured), `terraform`, `docker`, `kubectl`, `helm`,
`node>=22`, `pnpm`.

---

## 1 · Build & push the image

```bash
pnpm create emdash@latest emdash-site && cd emdash-site
cp ../app/astro.config.mjs ./astro.config.mjs
mkdir -p src/pages && cp ../app/src/pages/health.ts ./src/pages/health.ts
cp ../app/Dockerfile ./Dockerfile && cp ../app/.dockerignore ./.dockerignore
pnpm add pg @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
npx emdash secrets generate     # save this — it's emdash_encryption_key

aws ecr create-repository --repository-name emdash --region $AWS_REGION || true
aws ecr get-login-password --region $AWS_REGION | docker login --username AWS --password-stdin $ECR
docker build --platform linux/amd64 -t emdash:sandbox .
docker tag emdash:sandbox $ECR:sandbox && docker push $ECR:sandbox
```

## 2 · Provision AWS (Terraform)

```bash
cd terraform/environments/sandbox
cp terraform.tfvars.example terraform.tfvars   # set emdash_encryption_key
terraform init
terraform apply                                # ~15 min (EKS + RDS)

terraform output                               # note the values for step 3/4
eval "$(terraform output -raw configure_kubectl)"   # kubectl → the new cluster
```

## 3 · Install platform controllers (Helm)

Fill the placeholders in `platform/values/*.yaml` from `terraform output`
(`vpc_id`, `lb_controller_role_arn`, `cluster_autoscaler_role_arn`,
`external_secrets_role_arn`), then:

```bash
cd ../../../platform
helm repo add eks https://aws.github.io/eks-charts
helm repo add autoscaler https://kubernetes.github.io/autoscaler
helm repo add external-secrets https://charts.external-secrets.io
helm repo update
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller -n kube-system -f values/aws-load-balancer-controller.yaml
helm upgrade --install cluster-autoscaler autoscaler/cluster-autoscaler -n kube-system -f values/cluster-autoscaler.yaml
helm upgrade --install external-secrets external-secrets/external-secrets -n external-secrets --create-namespace --set installCRDs=true -f values/external-secrets.yaml
kubectl apply -f cluster-secret-store.yaml
```

## 4 · Deploy emdash (Helm)

```bash
cd ..
kubectl create namespace emdash
TF="terraform -chdir=terraform/environments/sandbox"

helm upgrade --install emdash charts/emdash -n emdash \
  --set image.repository=$ECR \
  --set image.tag=sandbox \
  --set aws.region=$AWS_REGION \
  --set serviceAccount.roleArn=$($TF output -raw app_role_arn) \
  --set s3.bucket=$($TF output -raw media_bucket) \
  --set externalSecret.remoteSecretName=$($TF output -raw secret_name)
```

## 5 · Open it

```bash
kubectl get ingress -n emdash -w      # wait for ADDRESS (the ALB DNS name)
```

Open `http://<ADDRESS>/` — the public site. First request runs migrations + seed.
`http://<ADDRESS>/health` returns `OK`.

> **Admin login caveat:** `/_emdash/admin` uses a `Secure` cookie; over plain HTTP
> the browser may drop it. Reachability + the public site work now; add TLS
> before relying on admin login.

## Teardown

```bash
helm uninstall emdash -n emdash
# uninstall the platform charts, then:
cd terraform/environments/sandbox && terraform destroy
```
