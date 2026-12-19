resource "aws_scheduler_schedule_group" "timers" {
  name = "bathsafe-timers-${var.environment}"
}

resource "aws_sqs_queue" "scheduler_dlq" {
  name                      = "bathsafe-scheduler-dlq-${var.environment}"
  kms_master_key_id         = aws_kms_key.bathsafe.id
  message_retention_seconds = 1209600 # 14 days
}

resource "aws_sns_topic" "ops_alerts" {
  name              = "bathsafe-ops-alerts-${var.environment}"
  kms_master_key_id = aws_kms_key.bathsafe.id
}

resource "aws_sns_topic_subscription" "ops_email" {
  topic_arn = aws_sns_topic.ops_alerts.arn
  protocol  = "email"
  endpoint  = var.ops_alert_email
}

resource "aws_iam_role" "scheduler_exec" {
  name = "bathsafe-scheduler-exec-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "scheduler.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy" "scheduler_exec" {
  name = "bathsafe-scheduler-target"
  role = aws_iam_role.scheduler_exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = aws_lambda_function.scheduler.arn
      },
      {
        Effect   = "Allow"
        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.scheduler_dlq.arn
      }
    ]
  })
}
