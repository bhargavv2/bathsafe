#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TF_DIR="$ROOT_DIR/infra/terraform"

echo "==> [1/3] Running Backend Tests & Building Lambda Bundle..."
cd "$ROOT_DIR/backend"
npm test
npm run build:lambda

echo "==> [2/3] Initializing & Validating Terraform..."
cd "$TF_DIR"
terraform init
terraform validate

echo "==> [3/3] Applying Terraform Infrastructure + Frontend S3/CloudFront Sync..."
terraform apply -auto-approve

echo "============================================================"
terraform output
echo "============================================================"
