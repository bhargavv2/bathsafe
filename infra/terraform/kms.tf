data "aws_iam_policy_document" "kms_policy" {
  statement {
    sid       = "EnableRootAccountPermissions"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid    = "AllowAwsServicesUseOfCmk"
    effect = "Allow"
    actions = [
      "kms:Encrypt*",
      "kms:Decrypt*",
      "kms:ReEncrypt*",
      "kms:GenerateDataKey*",
      "kms:Describe*",
    ]
    resources = ["*"]

    principals {
      type = "Service"
      identifiers = [
        "dynamodb.amazonaws.com",
        "sns.amazonaws.com",
        "sqs.amazonaws.com",
        "logs.${data.aws_region.current.name}.amazonaws.com",
        "s3.amazonaws.com",
        "cloudfront.amazonaws.com",
      ]
    }
  }
}

resource "aws_kms_key" "bathsafe" {
  description             = "BathSafe Customer-Managed KMS Key (${var.environment})"
  deletion_window_in_days = 14
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.kms_policy.json
}

resource "aws_kms_alias" "bathsafe" {
  name          = "alias/bathsafe-${var.environment}"
  target_key_id = aws_kms_key.bathsafe.key_id
}
