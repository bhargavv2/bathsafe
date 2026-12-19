resource "aws_backup_vault" "dr" {
  name        = "bathsafe-dr-vault-${var.environment}"
  kms_key_arn = aws_kms_key.bathsafe.arn
}

resource "aws_iam_role" "backup" {
  name = "bathsafe-backup-role-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "backup.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_plan" "daily" {
  name = "bathsafe-daily-dr-${var.environment}"

  rule {
    rule_name         = "DailySnapshot35DayRetention"
    target_vault_name = aws_backup_vault.dr.name
    schedule          = "cron(0 2 * * ? *)"
    start_window      = 60
    completion_window = 180

    lifecycle {
      delete_after = 35
    }
  }
}

resource "aws_backup_selection" "dynamodb_tables" {
  name         = "BathSafeDynamoTables"
  iam_role_arn = aws_iam_role.backup.arn
  plan_id      = aws_backup_plan.daily.id

  resources = [
    aws_dynamodb_table.users.arn,
    aws_dynamodb_table.contacts.arn,
    aws_dynamodb_table.sessions.arn,
    aws_dynamodb_table.alerts.arn,
  ]
}
