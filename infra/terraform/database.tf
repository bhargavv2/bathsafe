resource "aws_dynamodb_table" "users" {
  name         = "bathsafe-users-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }

  attribute {
    name = "emailHash"
    type = "S"
  }

  attribute {
    name = "familyStatusCode"
    type = "S"
  }

  global_secondary_index {
    name            = "EmailHashIndex"
    hash_key        = "emailHash"
    projection_type = "ALL"
  }

  global_secondary_index {
    name            = "FamilyCodeIndex"
    hash_key        = "familyStatusCode"
    projection_type = "ALL"
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = aws_kms_key.bathsafe.arn
  }

  point_in_time_recovery {
    enabled = true
  }

  lifecycle {
    prevent_destroy = false
  }
}

resource "aws_dynamodb_table" "contacts" {
  name         = "bathsafe-contacts-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "userId"
  range_key    = "id"

  attribute {
    name = "userId"
    type = "S"
  }

  attribute {
    name = "id"
    type = "S"
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = aws_kms_key.bathsafe.arn
  }

  point_in_time_recovery {
    enabled = true
  }
}

resource "aws_dynamodb_table" "sessions" {
  name         = "bathsafe-sessions-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }

  attribute {
    name = "userId"
    type = "S"
  }

  attribute {
    name = "startedAt"
    type = "N"
  }

  global_secondary_index {
    name            = "UserStartedIndex"
    hash_key        = "userId"
    range_key       = "startedAt"
    projection_type = "ALL"
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = aws_kms_key.bathsafe.arn
  }

  point_in_time_recovery {
    enabled = true
  }
}

resource "aws_dynamodb_table" "alerts" {
  name         = "bathsafe-alerts-${var.environment}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  attribute {
    name = "sessionId"
    type = "S"
  }

  attribute {
    name = "userId"
    type = "S"
  }

  global_secondary_index {
    name            = "SessionAlertsIndex"
    hash_key        = "sessionId"
    range_key       = "sk"
    projection_type = "ALL"
  }

  global_secondary_index {
    name            = "UserDevicesIndex"
    hash_key        = "userId"
    range_key       = "pk"
    projection_type = "ALL"
  }

  ttl {
    attribute_name = "ttlEpochSec"
    enabled        = true
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = aws_kms_key.bathsafe.arn
  }

  point_in_time_recovery {
    enabled = true
  }
}
