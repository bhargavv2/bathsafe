output "cloudfront_url" {
  description = "Public HTTPS URL for BathSafe UI + /api/*"
  value       = "https://${aws_cloudfront_distribution.bathsafe.domain_name}"
}

output "arduino_webhook_url" {
  description = "Arduino / ESP32 CO Alert HTTPS Webhook Endpoint"
  value       = "https://${aws_cloudfront_distribution.bathsafe.domain_name}/api/co-alarm/device"
}

output "api_gateway_url" {
  description = "Direct API Gateway HTTP API v2 invoke URL"
  value       = aws_apigatewayv2_stage.bathsafe.invoke_url
}

output "waf_web_acl_arn" {
  description = "CloudFront-scoped Edge WAFv2 WebACL ARN"
  value       = aws_wafv2_web_acl.bathsafe.arn
}

output "cognito_user_pool_id" {
  description = "Amazon Cognito User Pool ID"
  value       = aws_cognito_user_pool.bathsafe.id
}

output "cognito_client_id" {
  description = "Amazon Cognito App Client ID"
  value       = aws_cognito_user_pool_client.web.id
}

output "kms_key_arn" {
  description = "Customer-Managed KMS Key ARN"
  value       = aws_kms_key.bathsafe.arn
}

output "frontend_bucket" {
  description = "S3 Bucket hosting BathSafe frontend"
  value       = aws_s3_bucket.frontend.id
}
