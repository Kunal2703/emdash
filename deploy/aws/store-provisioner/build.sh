#!/usr/bin/env bash
# store-provisioner/build.sh — build+push the provisioner image. Run from repo root
# or anywhere; context is the repo root so the emdash chart is included.
set -euxo pipefail
ACCOUNT_ID="${ACCOUNT_ID:?set ACCOUNT_ID}"
REGION="${REGION:-eu-north-1}"
TAG="${TAG:-v1}"
REPO=emdash-provisioner
ECR="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/$REPO"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
aws ecr create-repository --repository-name "$REPO" --region "$REGION" --image-scanning-configuration scanOnPush=true >/dev/null 2>&1 || true
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
docker build --platform linux/amd64 -f "$ROOT/store-provisioner/Dockerfile" -t "$REPO:$TAG" "$ROOT"
docker tag "$REPO:$TAG" "$ECR:$TAG"
docker push "$ECR:$TAG"
echo "pushed $ECR:$TAG"
