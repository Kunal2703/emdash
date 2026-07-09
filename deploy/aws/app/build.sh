#!/usr/bin/env bash
# Reproducible emdash image build (run on a box with docker + node22 + pnpm, e.g.
# the bastion). Scaffolds a Node-platform emdash blog site, overlays this dir's
# Postgres+S3 config, and builds + pushes to ECR.
#
# Usage: ACCOUNT_ID=459893259786 REGION=eu-north-1 TAG=v3 ./build.sh
set -euxo pipefail
ACCOUNT_ID="${ACCOUNT_ID:?set ACCOUNT_ID}"
REGION="${REGION:-eu-north-1}"
TAG="${TAG:-v3}"
ECR="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/emdash"
HERE="$(cd "$(dirname "$0")" && pwd)"

WORK="${WORK:-$HOME/emdash-site}"
rm -rf "$WORK"
# Non-interactive scaffold: Node platform, blog template.
pnpm create emdash@latest "$WORK" --platform node --template blog --pm pnpm --yes --no-install
cd "$WORK"

# Overlay our config (keeps the scaffold's react/fonts/audit-log intact).
cp "$HERE/astro.config.mjs" ./astro.config.mjs
mkdir -p src/pages && cp "$HERE/src/pages/health.ts" ./src/pages/health.ts
cp "$HERE/Dockerfile" ./Dockerfile
cp "$HERE/.dockerignore" ./.dockerignore
cp "$HERE/entrypoint.sh" ./entrypoint.sh
cp "$HERE/cluster.mjs" ./cluster.mjs
cp "$HERE/pnpm-workspace.yaml" ./pnpm-workspace.yaml

# Add the Postgres + S3 runtime deps (installed inside the image build).
node -e "const p=require('./package.json');p.dependencies=Object.assign(p.dependencies||{},{pg:'^8.13.0','@aws-sdk/client-s3':'^3.700.0','@aws-sdk/s3-request-presigner':'^3.700.0'});require('fs').writeFileSync('package.json',JSON.stringify(p,null,2));"

# Build + push (linux/amd64 for the EKS nodes).
aws ecr create-repository --repository-name emdash --region "$REGION" --image-scanning-configuration scanOnPush=true >/dev/null 2>&1 || true
aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
docker build --platform linux/amd64 -t "emdash:$TAG" .
docker tag "emdash:$TAG" "$ECR:$TAG"
docker push "$ECR:$TAG"
echo "pushed $ECR:$TAG"
