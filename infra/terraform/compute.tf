locals {
  backend_dir = abspath("${path.module}/../../backend")
}

resource "null_resource" "build_lambda_bundle" {
  triggers = {
    src_hash = sha256(join("", [
      for f in fileset("${local.backend_dir}/src", "**") : filesha256("${local.backend_dir}/src/${f}")
    ]))
    pkg_hash = filesha256("${local.backend_dir}/package.json")
  }

  provisioner "local-exec" {
    working_dir = local.backend_dir
    command     = "npm run build:lambda"
  }
}

data "archive_file" "lambda_zip" {
  depends_on  = [null_resource.build_lambda_bundle]
  type        = "zip"
  source_dir  = "${local.backend_dir}/lambda-dist"
  output_path = "${path.module}/lambda_bundle.zip"
}

resource "aws_iam_role" "lambda_exec" {
  name = "bathsafe-lambda-exec-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "lambda.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy_attachment" "lambda_xray" {
  role       = aws_iam_role.lambda_exec.name
  policy_arn = "arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess"
}

resource "aws_iam_role_policy" "lambda_services" {
  name = "bathsafe-lambda-services-${var.environment}"
  role = aws_iam_role.lambda_exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query",
        ]
        Resource = [
          aws_dynamodb_table.users.arn,
          "${aws_dynamodb_table.users.arn}/index/*",
          aws_dynamodb_table.contacts.arn,
          aws_dynamodb_table.sessions.arn,
          "${aws_dynamodb_table.sessions.arn}/index/*",
          aws_dynamodb_table.alerts.arn,
          "${aws_dynamodb_table.alerts.arn}/index/*",
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "kms:Decrypt",
          "kms:Encrypt",
          "kms:GenerateDataKey*",
        ]
        Resource = [aws_kms_key.bathsafe.arn]
      },
      {
        Effect = "Allow"
        Action = [
          "scheduler:CreateSchedule",
          "scheduler:DeleteSchedule",
        ]
        Resource = ["*"]
      },
      {
        Effect   = "Allow"
        Action   = ["iam:PassRole"]
        Resource = [aws_iam_role.scheduler_exec.arn]
      },
      {
        Effect = "Allow"
        Action = [
          "sns:CreateTopic",
          "sns:Subscribe",
          "sns:ListSubscriptionsByTopic",
          "sns:Publish",
          "ses:SendEmail",
          "polly:SynthesizeSpeech",
          "sms-voice:SendVoiceMessage",
          "translate:TranslateText",
          "cognito-idp:SignUp",
          "cognito-idp:AdminConfirmSignUp",
          "cognito-idp:AdminCreateUser",
          "cognito-idp:AdminSetUserPassword",
          "cognito-idp:InitiateAuth",
        ]
        Resource = ["*"]
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "api_logs" {
  name              = "/aws/lambda/bathsafe-api-${var.environment}"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.bathsafe.arn
}

resource "aws_cloudwatch_log_group" "scheduler_logs" {
  name              = "/aws/lambda/bathsafe-scheduler-${var.environment}"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.bathsafe.arn
}

locals {
  common_lambda_env = {
    NODE_ENV                      = "production"
    USERS_TABLE                   = aws_dynamodb_table.users.name
    CONTACTS_TABLE                = aws_dynamodb_table.contacts.name
    SESSIONS_TABLE                = aws_dynamodb_table.sessions.name
    ALERTS_TABLE                  = aws_dynamodb_table.alerts.name
    KMS_KEY_ID                    = aws_kms_key.bathsafe.key_id
    COGNITO_USER_POOL_ID          = aws_cognito_user_pool.bathsafe.id
    COGNITO_CLIENT_ID             = aws_cognito_user_pool_client.web.id
    COGNITO_DOMAIN                = local.enable_google_oauth ? "https://${aws_cognito_user_pool_domain.bathsafe[0].domain}.auth.${data.aws_region.current.name}.amazoncognito.com" : ""
    BATHSAFE_SES_FROM_EMAIL       = var.ses_from_email
    BATHSAFE_VOICE_ORIGINATION_ID = var.voice_origination_id
    BATHSAFE_USE_AWS_SNS          = "true"
    BATHSAFE_USE_AWS_VOICE        = "true"
    BATHSAFE_PUBLIC_URL           = "https://${aws_cloudfront_distribution.bathsafe.domain_name}"
    SCHEDULER_DLQ_ARN                  = aws_sqs_queue.scheduler_dlq.arn
    SCHEDULER_GROUP_NAME               = aws_scheduler_schedule_group.timers.name
    SCHEDULER_ROLE_ARN                 = aws_iam_role.scheduler_exec.arn
    AWS_NODEJS_CONNECTION_REUSE_ENABLED = "1"
    NODE_OPTIONS                       = "--enable-source-maps"
  }
}

resource "aws_lambda_function" "scheduler" {
  function_name    = "bathsafe-scheduler-${var.environment}"
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.schedulerHandler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = 256
  timeout          = 15
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256

  tracing_config {
    mode = "Active"
  }

  environment {
    variables = merge(local.common_lambda_env, {
      SCHEDULER_TARGET_LAMBDA_ARN = "arn:aws:lambda:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:function:bathsafe-scheduler-${var.environment}"
    })
  }

  depends_on = [aws_cloudwatch_log_group.scheduler_logs]
}

resource "aws_lambda_function" "api" {
  function_name    = "bathsafe-api-${var.environment}"
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.apiHandler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = 512
  timeout          = 15
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256

  tracing_config {
    mode = "Active"
  }

  environment {
    variables = merge(local.common_lambda_env, {
      SCHEDULER_TARGET_LAMBDA_ARN = aws_lambda_function.scheduler.arn
    })
  }

  depends_on = [aws_cloudwatch_log_group.api_logs]
}

resource "aws_lambda_function" "iot_co" {
  function_name    = "bathsafe-iot-co-${var.environment}"
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.iotCoHandler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = 256
  timeout          = 15
  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256

  tracing_config {
    mode = "Active"
  }

  environment {
    variables = merge(local.common_lambda_env, {
      SCHEDULER_TARGET_LAMBDA_ARN = aws_lambda_function.scheduler.arn
    })
  }

  depends_on = [aws_cloudwatch_log_group.iot_logs]
}

resource "aws_cloudwatch_log_group" "iot_logs" {
  name              = "/aws/lambda/bathsafe-iot-co-${var.environment}"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.bathsafe.arn
}

resource "aws_cloudwatch_metric_alarm" "api_errors" {
  alarm_name          = "bathsafe-api-errors-${var.environment}"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  alarm_actions       = [aws_sns_topic.ops_alerts.arn]

  dimensions = {
    FunctionName = aws_lambda_function.api.function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "dlq_depth" {
  alarm_name          = "bathsafe-dlq-depth-${var.environment}"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  alarm_actions       = [aws_sns_topic.ops_alerts.arn]

  dimensions = {
    QueueName = aws_sqs_queue.scheduler_dlq.name
  }
}
