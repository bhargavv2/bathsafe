# Security, Encryption, Injection Defense & 1,000-User Scalability

## 1. Encryption of Data at Rest and in Transit
- **Database Storage Encryption (DynamoDB + KMS)**:
  - All 4 DynamoDB tables (`UsersTable`, `ContactsTable`, `SessionsTable`, `AlertsTable`), SQS DLQ, SNS Ops Topic, S3 UI bucket, and AWS Backup Vault are encrypted at rest using a **Customer-Managed AWS KMS Key (`BathSafeKmsKey`)** with **automatic annual key rotation enabled**.
- **Application-Layer Field Encryption (AES-256-GCM)**:
  - Sensitive PII (`email`, `phone`) is additionally encrypted at the application layer in `backend/src/domain/crypto.ts` using **AES-256-GCM** (`v1:<iv>:<authTag>:<ciphertext>`) before writing to DynamoDB or local storage.
  - Email lookup uses a **keyed HMAC-SHA256 blind index (`emailHash`)**, so plaintext email addresses never appear in indexes.
- **Credential & Token Hashing**:
  - Passwords use `crypto.scryptSync` with per-user 16-byte random salts and `crypto.timingSafeEqual`.
  - Acknowledgement links use 256-bit random tokens (`crypto.randomBytes(32)`) stored **only as SHA-256 hashes** with a 6-hour DynamoDB TTL.
- **Encryption in Transit**:
  - TLS 1.2/1.3 enforced across CloudFront, API Gateway, DynamoDB, SES, SNS, and Arduino HTTPS webhooks.

## 2. Authentication & Authorization
- **User AuthN**: Amazon Cognito (production) / HS256 JWT with timing-safe HMAC verification (standalone).
- **Strict Ownership AuthZ (Zero IDOR)**: Every protected route extracts `userId` strictly from the verified JWT `sub` claim (`req.authUserId`), never from request bodies or query parameters. Sessions and contacts enforce `session.userId === req.authUserId`.
- **Hardware / Arduino AuthN**: `/api/co-alarm/device` validates `X-Device-Id`, `X-Timestamp` (rejects replays older than ±5 minutes), and `X-Signature` (`HMAC-SHA256(secret, deviceId:timestamp:rawBody)`).

## 3. SQL Injection, NoSQL Injection & XSS Defense
- **No SQL concatenated queries**: DynamoDB `DynamoDBDocumentClient` uses parameterized `ExpressionAttributeNames` and `ExpressionAttributeValues`.
- **Strict Schema Validation**: Every request body and path parameter is validated via `zod` `.strict()` schemas (`backend/src/domain/schemas.ts`), rejecting unexpected prototype keys, MongoDB/NoSQL operators (`$ne`, `$gt`, `$where`, `$regex`), and SQL injection fragments (`; DROP TABLE`, `--`, `UNION SELECT`, `<script>`).
- **Security Headers**: `helmet` enforces CSP, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, and HSTS.

## 4. DDoS Protection & 1,000+ Concurrent Users
- **Edge & API Throttling**:
  - `AWS::WAFv2::WebACL` blocks IP floods (>500 req / 5 min) and SQLi/common attacks at the edge.
  - API Gateway HTTP API is configured with `ThrottlingRateLimit: 1000` req/sec and `ThrottlingBurstLimit: 2000`.
  - Express standalone mode enforces `express-rate-limit` (300 req/min general, 40 req/min auth) + strict `64kb` JSON payload cap.
- **Stateless Horizontal Scaling**:
  - High-cardinality partition keys (`userId` / `sessionId` UUIDs) eliminate DynamoDB hot partitions.
  - `PAY_PER_REQUEST` DynamoDB + arm64 AWS Lambda scale seamlessly past 1,000 concurrent bathers.
- **Verified**: Automated load test (`backend/tests/load-test.ts`) simulates **1,000 concurrent users** starting, extending, and completing sessions concurrently and verifies p95 latency and zero data-race failures.
