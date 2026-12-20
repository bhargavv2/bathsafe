<p align="center">
  <img src="frontend/public/bathsafe-logo.jpg" alt="BathSafe Logo" width="110" style="border-radius: 22px;" />
</p>

<h1 align="center">BathSafe — Someone notices if you don't come out</h1>

<p align="center">
  <strong>Zero-phone, elder-accessible bathroom safety check-in, carbon monoxide (CO) hazard override, and multi-channel AWS Serverless + Vercel PWA platform.</strong>
</p>

<p align="center">
  <img alt="AWS Serverless" src="https://img.shields.io/badge/AWS-Serverless%20(ap--southeast--2)-113327?style=flat-square" />
  <img alt="Frontend" src="https://img.shields.io/badge/React%2019-PWA%20%2B%20Web%20Push-0b241b?style=flat-square" />
  <img alt="IaC" src="https://img.shields.io/badge/Terraform-68%20Resources-4c5a52?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/Tests-11%2F11%20Backend%20%2B%205%2F5%20Pi-1b5e20?style=flat-square" />
  <img alt="Load" src="https://img.shields.io/badge/1%2C000%20Concurrent%20Users-4%2C436%20req%2Fs-113327?style=flat-square" />
</p>

<p align="center">
  <img src="docs/images/bathsafe-aws-architecture.png" alt="BathSafe Serverless Cloud & Smart Sensor Architecture Diagram" width="100%" />
</p>

> **Safety Notice:** BathSafe is a safety check-in and alerting aid. It does **not** physically sense gas, detect unconsciousness, or dispatch emergency services (`112`) autonomously. A silent or absent hardware sensor never proves absence of CO hazard or medical distress.

---

## Table of Contents

1. [Problem & Key Capabilities](#1-problem--key-capabilities)
2. [AWS Serverless Cloud & Hardware Architecture](#2-aws-serverless-cloud--hardware-architecture)
3. [End-to-End Safety Check-In, Sensors & Escalation Workflow](#3-end-to-end-safety-check-in-sensors--escalation-workflow)
4. [AWS Efficiency & FinOps Benchmark](#4-aws-efficiency--finops-benchmark)
5. [Security, Encryption & Disaster Recovery](#5-security-encryption--disaster-recovery)
6. [ESP32, Arduino Prototype & Raspberry Pi Gateway](#6-esp32-arduino-prototype--raspberry-pi-gateway)
7. [Deploy to Vercel](#7-deploy-to-vercel)
8. [Deploy to AWS (`ap-southeast-2`)](#8-deploy-to-aws-ap-southeast-2)
9. [Local Development, Benchmarks & Project Structure](#9-local-development-benchmarks--project-structure)

---

## 1. Problem & Key Capabilities

Elders and solo bathers rarely carry phones into the bathroom. If someone slips, faints, or encounters gas buildup behind a locked door, nobody knows in time. BathSafe runs **server-side timers** in the cloud and supports **zero-phone arming**:

- **Hands-Free Start & Multi-Sensor Safety Automation:** Starts, completes, or escalates automatically using **CO Detector** (stops active timer immediately + alerts contacts **one by one**), **Door & Motion Sensor** (`entered` auto-starts bath timer; `exited` / empty automatically marks **"I'm out"**), **Sound Sensor** (sends **Email alert only** to trusted contacts without interrupting timers), **Temperature Sensor** (high-temp alert stops timer immediately + sends **Email + Automated Voice Call**), **BLE Smartwatch**, or **Daily Routine**.
- **Low-Latency Single-Request Dashboard (`~0.01ms` Cached Auth):** Uses aggregated `GET /api/bootstrap` and adaptive `GET /api/live` endpoints paired with an in-memory SHA-256 verified token cache (eliminating repeated OAuth `/tokeninfo` round-trips and multi-call waterfalls).
- **Immediate Timer-Completion Notifications:** The moment a bath countdown reaches `00:00`, BathSafe triggers in-app sirens + spoken EN/HI/TE prompts AND immediately dispatches **Branded HTML Email** (`Gmail SMTP` / `SESv2` / `SNS`), **Phone SMS & Automated Voice Calls** (`Twilio` / `SNS` / `Polly`), and **Lock-Screen Push Notifications** (`web-push` + PWA Service Worker `sw.js`).
- **2-Step Safe Acknowledgement & Emergency Fallback:** Alert links open `/ack/:token` cleanly without auto-acking on `GET`, requiring deliberate `POST` confirmation (`I am checking on them` → `Confirmed Safe`); unanswered escalations every 3 minutes reach `SafetyUnconfirmed` + `EmergencyEscalation` (`112` guidance).
- **Elder-First Trilingual Consumer UI:** High-contrast **English / हिन्दी / తెలుగు** localization (verified safety UI + Amazon Translate; Voice calls use `en-IN` / `hi-IN` Polly voices with full Telugu UI & emails), global **M / L / XL / XXL** font scaling, 3-bar **Menu & Search** drawer, and **84px** Elder Mode controls with a fixed Quick-Assist Dock (`Read Screen Aloud`, `Call Contact #1`, `112`).

---

## 2. AWS Serverless Cloud & Hardware Architecture

| Layer | AWS / Cloud Component | Purpose |
|---|---|---|
| **Global Edge & Frontend** | S3 + CloudFront (`HTTP/3`, OAC) + Edge WAFv2 (`us-east-1`) + Vercel PWA | Serves the React 19 PWA (`index.html` no-cache + immutable assets), enforces 500 req/5 min per-IP rate limiting + OWASP/SQLi Managed Rules, and routes `/api/*`. |
| **API & Authentication** | API Gateway HTTP API v2 + Cognito User Pool + Token Cache | Native Cognito JWT Authorizer + Google OAuth 2.0 (Universal Accounts) with bounded SHA-256 verification cache (`5m` TTL) + Email Forgot-Password OTP. |
| **Compute** | AWS Lambda (`ARM64` Graviton2, Node.js 22) | Right-sized `512 MB` API handler (`serverless-http`), `256 MB` EventBridge scheduler handler, and `256 MB` IoT CO handler compiled into a minified ESM bundle. |
| **Cloud Timers** | EventBridge Scheduler + Encrypted SQS DLQ | One-shot `at(...)` timers (`ActionAfterCompletion: DELETE`) with `DeleteScheduleCommand` pruning on extend/complete and DLQ + CloudWatch Alarm monitoring. |
| **Database & Cryptography** | 4 DynamoDB Tables (`PAY_PER_REQUEST`, PITR) + KMS CMK | `users`, `contacts`, `sessions`, `alerts` tables queried strictly by PK/GSI (`0` Scans), plus AES-256-GCM DEK-cached envelope encryption and HMAC-SHA256 blind indexes. |
| **Real-Time Alerts** | Gmail SMTP, SESv2, SNS, Twilio SMS & Voice, Polly, Translate, Web Push | Multi-language HTML emails, real SMS & automated `Polly.Aditi`/`Kajal` voice calls, and VAPID lock-screen push subscriptions encrypted in DynamoDB. |
| **Hardware Telemetry** | AWS IoT Core SQL Rule + Signed HMAC Webhooks | Broker rule filters harmless room air (`WHERE ppmReading >= 70`) at edge; 3s heartbeat sync exchanges live CO ppm, sound dB, door-to-human occupancy, and buzzer commands. |

---

## 3. End-to-End Safety Check-In, Sensors & Escalation Workflow

<p align="center">
  <img src="docs/images/bathsafe-safety-workflow.png" alt="BathSafe End-to-End Safety Check-In & Alert Escalation Workflow Diagram" width="100%" />
</p>

### Automated Per-Sensor Action Matrix

| Sensor | Trigger Condition | Automated Timer Action | Alert Dispatch Behavior |
|---|---|---|---|
| **CO Detector** | `ppmReading >= coThresholdPpm` / CO trigger | **Stops active/grace timer immediately** (`CoAlarm`) | Sends warning + notifies trusted contacts **one by one** by priority (`#1 → #2 → 112`) |
| **Door / Motion Sensor** | Entry (`entered`) / Exit (`exited`, empty) | **Inside:** Auto-starts bath timer · **Empty:** Auto-marks **"I'm out"** (`Closed`) | Sends normal `All-Clear` only if overdue alerts were already sent |
| **Sound Sensor** | Sharp sound spike (`soundDb >= soundThresholdDb`) | No timer start/stop change | Dispatches **Email-only** acoustic alert to trusted contacts |
| **Temperature Sensor** | High temp (`temperatureC >= tempThresholdC`) | **Stops active/grace timer immediately** (`Closed`) | Dispatches **Email + Automated Voice Call** to emergency contacts |

```mermaid
stateDiagram-v2
    [*] --> Active: Start Bath / Door Entry / Watch / Alexa
    Active --> Closed: "I'm Done" / CompleteBathIntent
    Active --> Active: "+10 min" (Reschedule & Prune Old Timer)
    Active --> Grace: timer_expired (Email + SMS + Push + Siren)
    Grace --> Closed: Tap "I'm Done" during Grace
    Grace --> Alerting: grace_expired (Call/SMS/Email/Push Priority #1)
    Alerting --> Alerting: escalation_step (Next Priority Contact)
    Alerting --> SafetyConfirmed: Contact Opens Single-Use /ack/:token
    Alerting --> Closed: User Confirms Safe (Sends All-Clear)
    Alerting --> EmergencyEscalation: All Contacts Unanswered (Fallback Call 112)
    Active --> CoAlarm: CO >= 70 ppm (Instant Bypass)
    Grace --> CoAlarm: CO >= 70 ppm (Instant Bypass)
    [*] --> CoAlarm: Hardware CO Hazard Detected
    CoAlarm --> Closed: End Alert & Send All-Clear
```

---

## 4. AWS Efficiency & FinOps Benchmark

Measured for **1,000 active elders (~30,000 baths/month)**:

| Layer | Naive Always-On Hosting | Naive Est. | BathSafe Optimized Architecture | BathSafe Est. |
|---|---|---|---|---|
| **API Edge & AuthZ** | REST API v1 + Lambda Authorizer | `$24.50` | HTTP API v2 (`$1.00/M`) + Native Cognito JWT Authorizer | **`$3.00`** |
| **Compute & Timers** | Always-on ECS Fargate + 1-min polling | `$48.00` | ARM64 Lambda + One-Shot EventBridge with `DeleteSchedule` | **`$1.40`** |
| **Database & Queries** | RDS Multi-AZ + Table Scans | `$52.00` | DynamoDB On-Demand (`0` Scans, `Limit: 2`, 6h TTL tokens) | **`$2.25`** |
| **PII Cryptography** | Uncached KMS per attribute read/write | `$18.00` | Single-flight KMS DEK Cache (5m / 250 ops, LRU 512) | **`$0.45`** |
| **IoT & Static Edge** | Lambda per MQTT ping + Direct S3 | `$21.00` | IoT Core SQL Filter (`ppm >= 70`) + CloudFront HTTP/3 OAC | **`$1.15`** |
| **Total Monthly Cost** | | **`$163.50/mo`** | **95% Net Cloud Cost Reduction** | **`$8.25/mo`** |

---

## 5. Security, Encryption & Disaster Recovery

- **Data Encryption & Blind Indexing ([`crypto.ts`](backend/src/domain/crypto.ts)):** Customer-managed KMS key with annual key rotation encrypts all 4 DynamoDB tables, S3, SQS DLQ, SNS topics, CloudWatch Logs, and AWS Backup Vault. PII attributes (`emailEncrypted`, `phoneEncrypted`) use AES-256-GCM envelope encryption with bound `EncryptionContext`, while email lookups use HMAC-SHA256 blind indexes (`emailHash`).
- **Zero-IDOR & Replay Protection ([`app.ts`](backend/src/handlers/app.ts), [`schemas.ts`](backend/src/domain/schemas.ts)):** All user routes enforce `req.authUserId` ownership. Hardware routes require `X-Device-Id`, `X-Timestamp` (`±300s`), and constant-time HMAC-SHA256 `X-Signature`. Zod `.strict()` rejects `$ne/$gt/$where`, SQL patterns, and `<script>` payloads. Acknowledgement tokens (`/ack/:token`) store 256-bit SHA-256 hashes (6h TTL) and never mutate state on `GET`.
- **Disaster Recovery ([`DISASTER_RECOVERY.md`](docs/DISASTER_RECOVERY.md)):** **`RPO < 1s`** via 35-day DynamoDB Point-in-Time Recovery (PITR); **`RTO < 15m`** via daily KMS-encrypted AWS Backup snapshots (`02:00 UTC`), SQS DLQ + CloudWatch alarms, and full Terraform/SAM cross-region rebuild.

---

## 6. ESP32, Arduino Prototype & Raspberry Pi Gateway

<p align="center">
  <img width="4160" height="3120" alt="WhatsApp Image 2026-12-20 at 15 29 20" src="https://github.com/user-attachments/assets/42191c16-5002-4e00-a980-68a21b1d446a" />
</p>

All hardware sketches, sensor verification tests, and gateway bridges live in [`arduino/`](arduino/) and [`raspberry-pi/`](raspberry-pi/), with 1-click copy-paste setup tabs (`WiFi Multi-Sensor Code`, `Bench Prototype Sketch`, `Pi Gateway Bridge`, `6 Sensor Tests`, `USB Serial Hub`, `USB Bridge Command`) inside the BathSafe dashboard:

- **Bench Prototype ([`arduino/bathsafe_prototype/`](arduino/bathsafe_prototype/)):** Modular Arduino Uno R3 sketch combining PIR Motion (`D2`), HC-SR04 Ultrasonic (`D6`/`D7`), Sound Threshold (`D5`), DHT11 Temperature & Humidity (`D9`), Simulated CO Demo (`CoDemo.h`), Buzzer (`D8`), and LED (`D13`), verified automatically in CI via [`.github/workflows/uno.yml`](.github/workflows/uno.yml).
- **Standalone Bench Tests ([`arduino/tests/`](arduino/tests/)):** Individual sketches (`PIR_Motion`, `Ultrasonic`, `Sound_DO`, `DHT11_Climate`, `CO_Demo`, `Indicators`) for rapid sensor bring-up before upload.
- **Raspberry Pi USB Gateway ([`raspberry-pi/bridge.py`](raspberry-pi/bridge.py)):** Streams Uno USB serial readings to signed HMAC `POST /api/devices/heartbeat` (`piVersion: 1`) with event deduplication, high-temp triggering, and bidirectional buzzer/alarm control.

| Component | ESP32 WiFi Pin | Uno Prototype / Hub Pin | Automated Action in BathSafe |
|---|---|---|---|
| **Door / Ultrasonic** | `GPIO 5` → GND | `D6`/`D7` (`HC-SR04`) or `D3` | Auto-starts timer on entry; automatically marks **"I'm out"** on exit/empty. |
| **Motion / Occupancy** | `GPIO 18` (Digital) | `D2` (`PIR`) or `D4` | Confirms real occupancy with ultrasonic/door crossing. |
| **Sound Detector** | `GPIO 35` (ADC) | `D5` (`Sound DO`) or `A1` | Dispatches **Email alert only** to trusted contacts on noise spike. |
| **Temperature / DHT11** | `GPIO 32` (ADC) | `D9` (`DHT11`) | High temperature stops active timer immediately + sends **Email & Voice Call**. |
| **CO Sensor / Demo** | `GPIO 34` (ADC) | `A0` or `CO_TEST` Serial | Stops active timer immediately + notifies contacts **one by one** by priority. |
| **Piezo Buzzer & LEDs** | `GPIO 25`, `26`/`27` | `D8` / `D13` (or `D10`, `D8`/`D9`) | Local room siren with remote ring/silence/reset from the BathSafe web UI. |

---

## 7. Deploy to Vercel

[`vercel.json`](vercel.json) and [`api/index.mjs`](api/index.mjs) deploy both the React PWA (`frontend/dist`) and Express Serverless API (`/api/*`) cleanly from GitHub:

1. Import **`bhargavv2/bathsafe`** in **Vercel** (`vercel.com/new`).
2. Under **Configure Project / Build and Deployment**:
   - **Root Directory:** click **Edit** and clear `frontend` so it points to repository root **`.`** *(do **not** leave it set to `frontend`, or `/api` will be excluded)*
   - **Application / Framework Preset:** select **`Other`** *(not Vite; [`vercel.json`](vercel.json) runs `node vercel-build.mjs` to build both `frontend/dist` and `/api`)*
3. Add Environment Variables from [`.env.example`](.env.example):
   - **App URL:** `BATHSAFE_PUBLIC_URL=https://<your-project>.vercel.app`
   - **Google OAuth (All Google Accounts):** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` *(add `https://<your-project>.vercel.app/auth/callback` in Google Cloud Console)*
   - **Real Gmail/SMTP Emails:** `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER`, `SMTP_PASS`
   - **Optional SMS / Voice:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
   - **Optional AWS DynamoDB/Cognito Persistence:** `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `USERS_TABLE`, `CONTACTS_TABLE`, `SESSIONS_TABLE`, `ALERTS_TABLE`, `KMS_KEY_ID`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`
4. Click **Deploy**.

---

## 8. Deploy to AWS (`ap-southeast-2`)

```bash
cd infra/terraform
terraform init
terraform apply
# Or one-command script:
./deploy-terraform.sh
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/SECURITY_AND_SCALING.md`](docs/SECURITY_AND_SCALING.md), and [`docs/GOOGLE_OAUTH_AND_EMAIL_SETUP.md`](docs/GOOGLE_OAUTH_AND_EMAIL_SETUP.md) for detailed cloud notes.

---

## 9. Local Development, Benchmarks & Project Structure

```bash
# Run frontend + backend preview locally (http://localhost:4000)
cd frontend && npm ci && npm run build
cd ../backend && npm ci && npx tsx tests/dev-preview.ts

# Run unit, encryption, injection, OAuth & Mail/SMS tests (11/11 passing)
cd backend && npm run typecheck && npm test

# Run Raspberry Pi gateway unit tests (5/5 passing)
cd raspberry-pi && python3 -B -m unittest -v && cd ..

# Run 1,000-user concurrency load benchmark (3,000 HTTP requests)
cd backend && npm run test:load

# Test Raspberry Pi USB gateway or Arduino serial bridge
python3 raspberry-pi/bridge.py --dry-run
node arduino/serial_bridge.mjs --simulate-door entered
node arduino/serial_bridge.mjs --simulate
```

### Observed Benchmarks
- **Backend Unit & Sensor Suite (`npm test`):** `11 / 11 passed`
- **Raspberry Pi Gateway Suite (`unittest`):** `5 / 5 passed`
- **1,000-User Load Test (`npm run test:load`):** `1,000` concurrent users (`3,000` requests) in `676.3 ms` · **`4,436 req/sec`** · `p50 52.0 ms` / `p95 96.2 ms` / `p99 131.4 ms` · **`0` failed**
- **Terraform IaC (`terraform validate`):** `Success! The configuration is valid.` (`68` resources deployed in `ap-southeast-2`)

<details>
<summary><strong>Full Repository Tree</strong></summary>

```text
bathsafe/
├── api/                         # Vercel Serverless entry (api/index.mjs -> api/vercel-entry.ts)
├── arduino/
│   ├── bathsafe_prototype/      # Modular Arduino Uno bench prototype (PIR, HC-SR04, Sound DO, DHT11)
│   ├── tests/                   # 6 standalone sensor bring-up test sketches
│   └── serial_bridge.mjs        # Bidirectional Node USB serial-to-HMAC bridge
├── raspberry-pi/
│   ├── bridge.py                # Raspberry Pi USB gateway streaming signed Pi telemetry & events
│   └── test_bridge.py           # Python unit tests for parser, signing & piVersion contract
├── backend/
│   ├── src/
│   │   ├── domain/              # Pure state machine, KMS envelope cipher, Zod schemas, messages
│   │   ├── handlers/            # Express API router, AWS Lambda (HTTP/Scheduler/IoT), Alexa
│   │   ├── repositories/        # DynamoRepository (zero-scan) + StorageRepository interface
│   │   └── services/            # BathSafeService, CognitoAuthService, NotificationService, WebPushHelper
│   └── tests/                   # Vitest security & sensor suite, 1,000-user load test, local persistent preview
├── docs/
│   ├── images/                  # Architecture, escalation workflow, and hardware prototype images
│   ├── ARCHITECTURE.md
│   ├── DISASTER_RECOVERY.md
│   ├── GOOGLE_OAUTH_AND_EMAIL_SETUP.md
│   └── SECURITY_AND_SCALING.md
├── frontend/                    # React 19 + Vite + TypeScript PWA (EN/HI/TE, BLE, Elder Mode, sw.js)
├── infra/
│   ├── terraform/               # Modular AWS Terraform (CloudFront, WAFv2, API GW v2, Cognito, DynamoDB, KMS, Backup)
│   └── template.yaml            # AWS SAM template
├── .github/workflows/
│   ├── ci.yml                   # Automated CI (frontend build, backend test & typecheck, terraform validate)
│   └── uno.yml                  # Arduino Uno CLI compile & Raspberry Pi test workflow
├── .env.example
├── package.json
└── vercel.json
```

</details>
