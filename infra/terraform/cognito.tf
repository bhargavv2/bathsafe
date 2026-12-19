locals {
  enable_google_oauth = var.google_client_id != "" && var.google_client_secret != "" && var.cognito_domain_prefix != ""
}

resource "aws_cognito_user_pool" "bathsafe" {
  name                     = "bathsafe-users-${var.environment}"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  password_policy {
    minimum_length    = 8
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  schema {
    name                = "bathsafeUserId"
    attribute_data_type = "String"
    mutable             = false
    string_attribute_constraints {
      min_length = 1
      max_length = 64
    }
  }

  user_attribute_update_settings {
    attributes_require_verification_before_update = ["email"]
  }
}

resource "aws_cognito_user_pool_domain" "bathsafe" {
  count        = local.enable_google_oauth ? 1 : 0
  domain       = var.cognito_domain_prefix
  user_pool_id = aws_cognito_user_pool.bathsafe.id
}

resource "aws_cognito_identity_provider" "google" {
  count         = local.enable_google_oauth ? 1 : 0
  user_pool_id  = aws_cognito_user_pool.bathsafe.id
  provider_name = "Google"
  provider_type = "Google"

  provider_details = {
    authorize_scopes = "openid email profile"
    client_id        = var.google_client_id
    client_secret    = var.google_client_secret
  }

  attribute_mapping = {
    email    = "email"
    name     = "name"
    username = "sub"
  }
}

resource "aws_cognito_user_pool_client" "web" {
  name                          = "bathsafe-web-${var.environment}"
  user_pool_id                  = aws_cognito_user_pool.bathsafe.id
  generate_secret               = false
  prevent_user_existence_errors = "ENABLED"

  supported_identity_providers = local.enable_google_oauth ? ["COGNITO", "Google"] : ["COGNITO"]

  allowed_oauth_flows_user_pool_client = local.enable_google_oauth
  allowed_oauth_flows                  = local.enable_google_oauth ? ["code"] : []
  allowed_oauth_scopes                 = local.enable_google_oauth ? ["openid", "email", "profile"] : []
  callback_urls                        = local.enable_google_oauth ? ["https://${aws_cloudfront_distribution.bathsafe.domain_name}/auth/callback"] : []
  logout_urls                          = local.enable_google_oauth ? ["https://${aws_cloudfront_distribution.bathsafe.domain_name}/"] : []

  explicit_auth_flows = [
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  depends_on = [aws_cognito_identity_provider.google]
}
