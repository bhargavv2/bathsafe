locals {
  frontend_dir = abspath("${path.module}/../../frontend")
}

# ============================================================
# API Gateway HTTP API (v2) — 71% lower cost & native Cognito JWT Authorizer
# ============================================================
resource "aws_cloudwatch_log_group" "http_api_logs" {
  name              = "/aws/apigateway/bathsafe-http-${var.environment}"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.bathsafe.arn
}

resource "aws_apigatewayv2_api" "bathsafe" {
  name          = "bathsafe-http-api-${var.environment}"
  description   = "BathSafe low-latency HTTP API v2 with edge Cognito JWT enforcement"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
    allow_headers = ["Authorization", "Content-Type", "X-Device-Id", "X-Timestamp", "X-Signature"]
    max_age       = 3600
  }
}

resource "aws_apigatewayv2_authorizer" "cognito_jwt" {
  api_id           = aws_apigatewayv2_api.bathsafe.id
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  name             = "bathsafe-cognito-jwt-${var.environment}"

  jwt_configuration {
    audience = [aws_cognito_user_pool_client.web.id]
    issuer   = "https://${aws_cognito_user_pool.bathsafe.endpoint}"
  }
}

resource "aws_apigatewayv2_integration" "lambda_proxy" {
  api_id                 = aws_apigatewayv2_api.bathsafe.id
  integration_type       = "AWS_PROXY"
  integration_method     = "POST"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

# Public endpoints (no JWT required before Lambda)
locals {
  public_routes = toset([
    "GET /api/health",
    "GET /api/aws-efficiency",
    "GET /api/auth/{proxy+}",
    "POST /api/auth/{proxy+}",
    "GET /api/ack/{proxy+}",
    "POST /api/ack/{proxy+}",
    "GET /api/family-status/{proxy+}",
    "POST /api/co-alarm/device",
    "POST /api/sound-sensor/device",
    "POST /api/temp-sensor/device",
    "GET /api/voice/twiml",
    "POST /api/voice/twiml",
    "POST /api/door-sensor/device",
    "POST /api/devices/heartbeat",
    "GET /api/push/{proxy+}",
  ])

  protected_routes = toset([
    "GET /api/bootstrap",
    "GET /api/live",
    "GET /api/me",
    "GET /api/me/{proxy+}",
    "PATCH /api/me/{proxy+}",
    "GET /api/contacts",
    "POST /api/contacts",
    "PUT /api/contacts/{proxy+}",
    "POST /api/contacts/{proxy+}",
    "DELETE /api/contacts/{proxy+}",
    "GET /api/sessions/{proxy+}",
    "POST /api/sessions",
    "POST /api/sessions/{proxy+}",
    "GET /api/alerts",
    "GET /api/devices",
    "POST /api/devices",
    "POST /api/devices/{proxy+}",
    "POST /api/co-alarm/simulate",
    "POST /api/sound-sensor/simulate",
    "POST /api/temp-sensor/simulate",
    "POST /api/integrations/{proxy+}",
    "POST /api/push/{proxy+}",
  ])
}

resource "aws_apigatewayv2_route" "public" {
  for_each  = local.public_routes
  api_id    = aws_apigatewayv2_api.bathsafe.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.lambda_proxy.id}"
}

resource "aws_apigatewayv2_route" "protected" {
  for_each           = local.protected_routes
  api_id             = aws_apigatewayv2_api.bathsafe.id
  route_key          = each.value
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito_jwt.id
  target             = "integrations/${aws_apigatewayv2_integration.lambda_proxy.id}"
}

resource "aws_apigatewayv2_stage" "bathsafe" {
  api_id      = aws_apigatewayv2_api.bathsafe.id
  name        = var.environment
  auto_deploy = true

  default_route_settings {
    detailed_metrics_enabled = true
    throttling_burst_limit   = 2000
    throttling_rate_limit    = 1000
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.http_api_logs.arn
    format = jsonencode({
      requestId        = "$context.requestId"
      sourceIp         = "$context.identity.sourceIp"
      httpMethod       = "$context.httpMethod"
      routeKey         = "$context.routeKey"
      status           = "$context.status"
      responseLatency  = "$context.responseLatency"
      integrationError = "$context.integrationErrorMessage"
    })
  }
}

resource "aws_lambda_permission" "apigw_invoke" {
  statement_id  = "AllowExecutionFromAPIGatewayV2"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.bathsafe.execution_arn}/*/*"
}

# ============================================================
# CloudFront-Scoped AWS WAFv2 WebACL (DDoS + OWASP + SQLi at Global Edge PoPs)
# ============================================================
resource "aws_wafv2_web_acl" "bathsafe" {
  provider    = aws.us_east_1
  name        = "bathsafe-edge-waf-${var.environment}"
  scope       = "CLOUDFRONT"
  description = "CloudFront edge DDoS rate limit, OWASP common rules, and SQLi protection"

  default_action {
    allow {}
  }

  rule {
    name     = "RateLimitDdosProtection"
    priority = 1
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = var.waf_rate_limit
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "RateLimitDdos"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "AWSManagedCommonRules"
    priority = 2
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "CommonRules"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "AWSManagedSQLiRules"
    priority = 3
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesSQLiRuleSet"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "SQLiRules"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "BathSafeEdgeWafMetrics"
    sampled_requests_enabled   = true
  }
}

# ============================================================
# S3 Frontend Bucket (KMS) + CloudFront Distribution (OAC + HTTP/3 + Edge WAF)
# ============================================================
resource "aws_s3_bucket" "frontend" {
  bucket        = "bathsafe-frontend-${data.aws_caller_identity.current.account_id}-${var.environment}"
  force_destroy = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "frontend" {
  bucket = aws_s3_bucket.frontend.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.bathsafe.arn
    }
  }
}

resource "aws_s3_bucket_public_access_block" "frontend" {
  bucket                  = aws_s3_bucket.frontend.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_origin_access_control" "frontend" {
  name                              = "bathsafe-oac-${var.environment}"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "bathsafe" {
  enabled             = true
  default_root_object = "index.html"
  price_class         = "PriceClass_200"
  http_version        = "http2and3"
  web_acl_id          = aws_wafv2_web_acl.bathsafe.arn

  origin {
    domain_name              = aws_s3_bucket.frontend.bucket_regional_domain_name
    origin_id                = "S3FrontendOrigin"
    origin_access_control_id = aws_cloudfront_origin_access_control.frontend.id
  }

  origin {
    domain_name = "${aws_apigatewayv2_api.bathsafe.id}.execute-api.${data.aws_region.current.name}.amazonaws.com"
    origin_path = "/${var.environment}"
    origin_id   = "ApiGatewayOrigin"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    target_origin_id       = "S3FrontendOrigin"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized (Brotli + Gzip)
  }

  ordered_cache_behavior {
    path_pattern             = "/api/*"
    target_origin_id         = "ApiGatewayOrigin"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    origin_request_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
  }

  custom_error_response {
    error_code         = 403
    response_code      = 200
    response_page_path = "/index.html"
  }

  custom_error_response {
    error_code         = 404
    response_code      = 200
    response_page_path = "/index.html"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

resource "aws_s3_bucket_policy" "frontend_oac" {
  bucket = aws_s3_bucket.frontend.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowCloudFrontServicePrincipalReadOnly"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.frontend.arn}/*"
        Condition = {
          StringEquals = {
            "AWS:SourceArn" = aws_cloudfront_distribution.bathsafe.arn
          }
        }
      }
    ]
  })
}

# Automated Frontend Build + Two-Tier Cache-Control S3 Sync + CloudFront Invalidation
resource "null_resource" "build_and_upload_frontend" {
  depends_on = [
    aws_s3_bucket_policy.frontend_oac,
    aws_cloudfront_distribution.bathsafe,
  ]

  triggers = {
    src_hash = sha256(join("", [
      for f in fileset("${local.frontend_dir}/src", "**") : filesha256("${local.frontend_dir}/src/${f}")
    ]))
    bucket_id = aws_s3_bucket.frontend.id
    dist_id   = aws_cloudfront_distribution.bathsafe.id
  }

  provisioner "local-exec" {
    working_dir = local.frontend_dir
    command     = <<-EOT
      npm run build && \
      aws s3 sync dist/assets s3://${aws_s3_bucket.frontend.id}/assets/ --delete --cache-control "public, max-age=31536000, immutable" --region ${var.aws_region} && \
      aws s3 sync dist s3://${aws_s3_bucket.frontend.id}/ --exclude "assets/*" --delete --cache-control "no-cache, no-store, must-revalidate" --region ${var.aws_region} && \
      aws cloudfront create-invalidation --distribution-id ${aws_cloudfront_distribution.bathsafe.id} --paths "/index.html" "/"
    EOT
  }
}
