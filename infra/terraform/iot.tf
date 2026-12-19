# ============================================================
# AWS IoT Core Ingestion for Hardware CO Sensors (MQTT / TLS)
# ============================================================
resource "aws_iot_policy" "co_sensor" {
  name = "bathsafe-co-sensor-policy-${var.environment}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["iot:Connect"]
        Resource = ["arn:aws:iot:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:client/*"]
      },
      {
        Effect   = "Allow"
        Action   = ["iot:Publish"]
        Resource = ["arn:aws:iot:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:topic/bathsafe/co-alarm/*"]
      }
    ]
  })
}

resource "aws_iot_topic_rule" "co_alarm" {
  name        = "bathsafe_co_alarm_${var.environment}"
  description = "Pre-filters MQTT telemetry in AWS IoT Core SQL and invokes Lambda only when CO >= 70 ppm"
  enabled     = true
  sql         = "SELECT deviceId, ppmReading, timestamp() AS iotTs FROM 'bathsafe/co-alarm/+' WHERE ppmReading >= 70"
  sql_version = "2016-03-23"

  lambda {
    function_arn = aws_lambda_function.iot_co.arn
  }
}

resource "aws_lambda_permission" "iot_invoke" {
  statement_id  = "AllowExecutionFromAwsIot"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.iot_co.function_name
  principal     = "iot.amazonaws.com"
  source_arn    = aws_iot_topic_rule.co_alarm.arn
}
