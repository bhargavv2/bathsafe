variable "aws_region" {
  description = "Primary AWS region for BathSafe deployment"
  type        = string
  default     = "ap-southeast-2"
}

variable "environment" {
  description = "Deployment environment (dev, staging, prod)"
  type        = string
  default     = "prod"

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of dev, staging, or prod."
  }
}

variable "ses_from_email" {
  description = "Verified Amazon SES sender email address"
  type        = string
  default     = "alerts@bathsafe.example.com"
}

variable "ops_alert_email" {
  description = "Operations email address for CloudWatch / DLQ alarms"
  type        = string
  default     = "ops@bathsafe.example.com"
}

variable "voice_origination_id" {
  description = "Optional AWS End User Messaging Voice origination phone/pool ID"
  type        = string
  default     = ""
}

variable "waf_rate_limit" {
  description = "WAFv2 per-IP 5-minute request rate limit for DDoS mitigation"
  type        = number
  default     = 500
}

variable "google_client_id" {
  description = "Google OAuth 2.0 Client ID for Cognito federated Sign-In (optional)"
  type        = string
  default     = ""
}

variable "google_client_secret" {
  description = "Google OAuth 2.0 Client Secret for Cognito federated Sign-In (optional)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "cognito_domain_prefix" {
  description = "Globally unique Cognito Hosted UI domain prefix for OAuth callbacks"
  type        = string
  default     = ""
}
