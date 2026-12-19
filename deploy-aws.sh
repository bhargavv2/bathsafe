#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_NAME="${BATHSAFE_STACK_NAME:-bathsafe-prod}"
REGION="${AWS_REGION:-ap-south-1}"

echo "==> [1/5] Building BathSafe Backend..."
cd "$ROOT_DIR/backend"
npm run build

echo "==> [2/5] Building BathSafe Frontend..."
cd "$ROOT_DIR/frontend"
npm run build

echo "==> [3/5] Validating & Building AWS SAM Stack..."
cd "$ROOT_DIR/infra"
sam validate --template-file template.yaml --region "$REGION"
sam build --template-file template.yaml

echo "==> [4/5] Deploying CloudFormation/SAM Stack ($STACK_NAME in $REGION)..."
sam deploy \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset

BUCKET_NAME="$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='FrontendBucketName'].OutputValue" --output text)"
DIST_ID="$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='CloudFrontDistributionId'].OutputValue" --output text)"
APP_URL="$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='CloudFrontUrl'].OutputValue" --output text)"

echo "==> [5/5] Uploading Frontend to S3 ($BUCKET_NAME) and Invalidating CloudFront ($DIST_ID)..."
aws s3 sync "$ROOT_DIR/frontend/dist" "s3://$BUCKET_NAME/" --delete --region "$REGION"
aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths "/*" >/dev/null

echo "============================================================"
echo "BathSafe deployed to AWS!"
echo "Public HTTPS App & API URL : $APP_URL"
echo "Arduino Webhook Endpoint   : $APP_URL/api/co-alarm/device"
echo "============================================================"
