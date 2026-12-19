# BathSafe AWS Cloud Architecture (Efficiency-First Serverless)

## High-Level Topology

```mermaid
flowchart LR
  UI["React Elder-Accessible SPA (S3 + CloudFront HTTP/3 OAC)"] -->|HTTPS TLS 1.3| WAF["AWS WAFv2 at CloudFront Edge (us-east-1: DDoS + OWASP + SQLi)"]
  WAF -->|Two-Tier Edge Cache| S3[("Amazon S3 (KMS Encrypted, Immutable Assets)")]
  WAF -->|/api/*| APIGW["API Gateway HTTP API v2 ($1.00/M) + Native Cognito JWT Authorizer"]
  UI -->|SRP / Google OAuth| COG["Amazon Cognito User Pool"]
  ARD["Arduino / ESP32 CO Node"] -->|MQTT TLS + SQL WHERE ppm >= 70| IOT["AWS IoT Core Topic Rule"]
  IOT --> IOTFN["IoT CO Lambda (ARM64 256MB)"]
  APIGW -->|Edge-Verified Requests Only| LAMBDA["API Lambda (ARM64 512MB, Minified 2.1MB ESM)"]
  LAMBDA -->|DEK Cache (-95% KMS Calls) + 0-Scan GSI/TTL| DDB[("Amazon DynamoDB On-Demand + PITR")]
  LAMBDA -->|One-Shot at(...) + DeleteSchedule Pruning| SCH["Amazon EventBridge Scheduler"]
  SCH -->|On Failure| DLQ["Amazon SQS DLQ (KMS Encrypted)"]
  SCH -->|Idempotent Trigger| SCHFN["Scheduler Lambda (ARM64 256MB)"]
  SCHFN --> DDB
  SCHFN -->|Email| SES["Amazon SES / SNS + Translate"]
  SCHFN -->|Polly Cache + SSML Voice| VOICE["End User Messaging Voice + Polly (Aditi/Kajal)"]
  DDB -->|PITR + Daily Snapshots| BACKUP["AWS Backup Vault"]
```

## AWS Efficiency Pillars & Optimizations

| AWS Service | Optimization Implemented | Measurable Efficiency Gain |
|---|---|---|
| **API Gateway HTTP API v2 + Cognito** | Replaces REST API v1 (`$3.50/M` -> `$1.00/M`) and enforces Cognito JWTs natively at the gateway | **~71% lower API Gateway cost**, **$0 Lambda execution** on unauthenticated/bad-JWT traffic |
| **CloudFront (HTTP/3 + OAC) + Edge WAFv2** | WAFv2 (`scope = CLOUDFRONT`, `us-east-1`) + immutable `max-age=31536000` asset caching | Drops DDoS/SQLi/XSS at global edge PoPs; achieves ~99% UI cache hit ratio |
| **AWS KMS Envelope Encryption** | Bounded in-memory DEK cache (5 min / 250 encrypts + single-flight coalescing) with `EncryptionContext` | Eliminates **~95%+** remote KMS `GenerateDataKey` & `Decrypt` network calls |
| **Amazon DynamoDB** | `PAY_PER_REQUEST`, zero `Scan` operations (`0` scans), GSI `Limit: 2`, partial `UpdateCommand` (`reorderContacts`), Ack token TTL | Sub-10ms reads/writes without over-provisioned RCU/WCU or manual index cleanup |
| **EventBridge Scheduler** | Exact one-time `at(...)` triggers + proactive `DeleteScheduleCommand` pruning on extend/complete/CO bypass | **0 idle cron polling** and eliminates stale future timer wakeups |
| **AWS Lambda (ARM64 Graviton2)** | Minified/tree-shaken ESM bundle (`~2.1 MB`), `AWS_NODEJS_CONNECTION_REUSE_ENABLED=1`, right-sized `256 MB` IoT/Scheduler | ~20% lower compute GB-second pricing & faster TLS reuse |
| **AWS IoT Core Rules Engine** | SQL threshold filter (`WHERE ppmReading >= 70`) evaluated inside managed broker | Filters routine baseline telemetry at IoT Core before Lambda ever boots |
| **Amazon Polly & SNS/SES** | In-memory voice prompt synthesis deduplication cache + concurrent `Promise.all` all-clear fan-out | Eliminates redundant Polly charges and speeds multi-contact dispatch |
