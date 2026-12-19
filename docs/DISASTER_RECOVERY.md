# BathSafe Disaster Recovery (DR) & Incident Runbook

## 1. Recovery Objectives
- **RPO (Recovery Point Objective)**: `< 1 second` via DynamoDB Point-in-Time Recovery (PITR) continuous backups (35-day rolling window).
- **RTO (Recovery Time Objective)**: `< 15 minutes` for table restore / infrastructure redeployment via SAM (`infra/template.yaml`).

## 2. Built-in DR Controls
1. **DynamoDB Point-in-Time Recovery (PITR)**: Enabled on `UsersTable`, `ContactsTable`, `SessionsTable`, and `AlertsTable`. `DeletionPolicy: Retain` protects tables from accidental stack deletion.
2. **AWS Backup Daily Snapshots**: `BathSafeBackupPlan` creates KMS-encrypted daily snapshots retained for 35 days in `BathSafeBackupVault`.
3. **EventBridge Scheduler Dead-Letter Queue (SQS DLQ)**: If `BathSafeSchedulerFunction` fails after 3 retries, the timer payload is preserved in `SchedulerDlq` (14-day retention) and triggers `SchedulerDlqDepthAlarm` via SNS (`OpsAlertsTopic`).
4. **Multi-Region Failover Path**: To achieve active-active multi-region DR (`ap-south-1` primary -> `ap-southeast-1` secondary), convert DynamoDB tables to Global Tables and deploy `infra/template.yaml` in the secondary region behind Route 53 latency/failover health checks targeting `/api/health`.

## 3. Recovery Procedures

### Scenario A: Accidental Data Deletion or Corruption
1. Identify the exact UTC timestamp before corruption.
2. Restore the affected table using PITR (`aws dynamodb restore-table-to-point-in-time --source-table-name bathsafe-sessions-prod --target-table-name bathsafe-sessions-restored --restore-date-time <ISO-TIMESTAMP>`).
3. Validate restored records and swap table alias / env var (`SESSIONS_TABLE`).

### Scenario B: Region Outage (`ap-south-1` degraded)
1. Deploy SAM stack in standby region (`sam deploy --region ap-southeast-1 --parameter-overrides EnvironmentName=prod`).
2. Restore latest cross-region AWS Backup snapshot (or promote DynamoDB Global Table replica).
3. Update Route 53 / Amplify DNS to point to the healthy region's API Gateway endpoint; verify `/api/health` returns `200 OK`.

### Scenario C: Missed Timer Events in SQS DLQ
1. Inspect messages in `bathsafe-scheduler-dlq-prod`.
2. Fix the underlying Lambda configuration or downstream permission issue.
3. Replay DLQ messages using AWS SQS StartMessageMoveTask back into `BathSafeSchedulerFunction`; idempotent conditional writes ensure already-closed sessions are safely skipped.
