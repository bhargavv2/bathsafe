import crypto from 'node:crypto';
import type http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { KmsEnvelopeCipher, signDeviceRequest } from '../src/domain/crypto.js';
import { createApp } from '../src/handlers/app.js';
import { BathSafeService } from '../src/services/BathSafeService.js';
import { awsEfficiency } from '../src/services/AwsEfficiencyTracker.js';
import { BathSafeNotificationService } from '../src/services/NotificationService.js';
import {
  InMemoryDynamoTestRepo,
  InMemoryEventBridgeDouble,
  MockCognitoAuthService,
  MockKmsEnvelopeCipher,
} from './helpers/awsTestDoubles.js';

interface TestHarness {
  baseUrl: string;
  repo: InMemoryDynamoTestRepo;
  service: BathSafeService;
  scheduler: InMemoryEventBridgeDouble;
  auth: MockCognitoAuthService;
  close: () => Promise<void>;
}

function createMockAwsClients() {
  const mockSns = {
    send: async (cmd: { input?: { Name?: string } }) => {
      if (cmd?.input?.Name) {
        return { TopicArn: `arn:aws:sns:ap-south-1:070372662332:${cmd.input.Name}` };
      }
      return { MessageId: 'sns-msg-id' };
    },
  };
  const mockSes = { send: async () => ({ MessageId: 'ses-msg-id' }) };
  const mockPolly = { send: async () => ({ AudioStream: Buffer.from('mp3') }) };
  const mockVoice = { send: async () => ({ MessageId: 'voice-msg-id' }) };
  const mockTranslate = {
    send: async (cmd: { input: { Text: string; TargetLanguageCode: string } }) => ({
      TranslatedText: `[${cmd.input.TargetLanguageCode}] ${cmd.input.Text}`,
    }),
  };
  return {
    sns: mockSns as never,
    ses: mockSes as never,
    polly: mockPolly as never,
    voice: mockVoice as never,
    translate: mockTranslate as never,
  };
}

async function createHarness(opts?: { rateLimitMax?: number }): Promise<TestHarness> {
  const repo = new InMemoryDynamoTestRepo(new MockKmsEnvelopeCipher());
  const scheduler = new InMemoryEventBridgeDouble();
  const notifier = new BathSafeNotificationService(repo, createMockAwsClients());
  const auth = new MockCognitoAuthService();
  const service = new BathSafeService(repo, scheduler, notifier, auth, 'https://app.bathsafe.example.com');

  const app = createApp(service, {
    auth,
    rateLimitMax: opts?.rateLimitMax ?? 5000,
    authRateLimitMax: opts?.rateLimitMax ?? 5000,
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    repo,
    service,
    scheduler,
    auth,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('BathSafe Pure-AWS Security, KMS, IoT Core, Translate & State Machine Tests', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('encrypts PII with AWS KMS Envelope Encryption and detects ciphertext tampering', async () => {
    const plaintextKey = crypto.randomBytes(32);
    const mockKms = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === 'GenerateDataKeyCommand') {
          return { Plaintext: plaintextKey, CiphertextBlob: Buffer.from('kms-wrapped-dek') };
        }
        return { Plaintext: plaintextKey };
      },
    };
    const kmsCipher = new KmsEnvelopeCipher({ keyId: 'alias/bathsafe-prod', kmsClient: mockKms as never });

    const encrypted = await kmsCipher.encrypt('elder.confidential@example.com');
    expect(encrypted.startsWith('kms1:')).toBe(true);
    expect(encrypted).not.toContain('elder.confidential@example.com');
    expect(await kmsCipher.decrypt(encrypted)).toBe('elder.confidential@example.com');

    const tampered = encrypted.slice(0, -2) + 'xx';
    await expect(kmsCipher.decrypt(tampered)).rejects.toThrow();
  });

  it('caches KMS DEKs cleanly to eliminate >80% redundant KMS calls and reports zero-scan AWS efficiency', async () => {
    awsEfficiency.reset();
    let generateCalls = 0;
    let decryptCalls = 0;
    const plaintextKey = crypto.randomBytes(32);
    const wrappedDek = Buffer.from('kms-wrapped-dek-cached');
    const mockKms = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === 'GenerateDataKeyCommand') {
          generateCalls += 1;
          return { Plaintext: plaintextKey, CiphertextBlob: wrappedDek };
        }
        decryptCalls += 1;
        return { Plaintext: plaintextKey };
      },
    };
    const writer = new KmsEnvelopeCipher({ keyId: 'alias/bathsafe-prod', kmsClient: mockKms as never });
    const ciphertexts = await Promise.all([
      writer.encrypt('p1@example.com'),
      writer.encrypt('p2@example.com'),
      writer.encrypt('p3@example.com'),
      writer.encrypt('p4@example.com'),
      writer.encrypt('p5@example.com'),
    ]);
    expect(generateCalls).toBe(1);
    expect(decryptCalls).toBe(0);

    // Separate cold reader verifies Decrypt cache (5 decrypts -> 1 KMS Decrypt call)
    const coldReader = new KmsEnvelopeCipher({ keyId: 'alias/bathsafe-prod', kmsClient: mockKms as never });
    const plains = await Promise.all(ciphertexts.map((c) => coldReader.decrypt(c)));
    expect(plains).toEqual(['p1@example.com', 'p2@example.com', 'p3@example.com', 'p4@example.com', 'p5@example.com']);
    expect(decryptCalls).toBe(1);

    const h = await createHarness();
    cleanups.push(h.close);
    const reg = await h.service.registerUser({
      name: 'Kiran',
      email: 'kiran@example.com',
      phone: '+919800001234',
      password: 'Password!123',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const sess = await h.service.startSession(reg.user.id, { durationSec: 900, isDemo: false });
    await h.service.extendSession(reg.user.id, sess.id, 300);
    await h.service.completeSession(reg.user.id, sess.id);
    expect(h.scheduler.pruned.length).toBe(2);

    const effRes = await fetch(`${h.baseUrl}/api/aws-efficiency`);
    expect(effRes.status).toBe(200);
    const effJson = (await effRes.json()) as {
      runtime: { dynamoScanCalls: number; schedulesPruned: number; kmsDekCacheHits: number };
      costBenchmark1000Elders: { savingsPct: number };
    };
    expect(effJson.runtime.dynamoScanCalls).toBe(0);
    expect(effJson.runtime.schedulesPruned).toBeGreaterThanOrEqual(2);
    expect(effJson.runtime.kmsDekCacheHits).toBeGreaterThanOrEqual(4);
    expect(effJson.costBenchmark1000Elders.savingsPct).toBeGreaterThanOrEqual(80);
  });

  it('prevents stale EventBridge Scheduler triggers after user extends or completes a session', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    const reg = await h.service.registerUser({
      name: 'Ramesh',
      email: 'ramesh@example.com',
      phone: '+919800000001',
      password: 'StrongPassword!99',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const c = await h.service.addContact(reg.user.id, {
      name: 'Son',
      email: 'son@example.com',
      phone: '+919800000002',
      language: 'ta', // Exercises Amazon Translate + SNS topic provisioning
    });
    expect(c.snsTopicArn).toContain('arn:aws:sns:');
    await h.service.confirmContactOptIn(reg.user.id, c.id);

    const session = await h.service.startSession(reg.user.id, { durationSec: 15, isDemo: true });
    const oldTag = session.scheduleTag;

    const extended = await h.service.extendSession(reg.user.id, session.id, 600);
    expect(extended.state).toBe('Active');

    await h.service.handleScheduledEvent({
      sessionId: session.id,
      kind: 'timer_expired',
      scheduleTag: oldTag,
    });
    expect((await h.service.getActiveOrLatestSession(reg.user.id))?.state).toBe('Active');

    const closed = await h.service.completeSession(reg.user.id, session.id);
    expect(closed.state).toBe('Closed');
    await h.service.handleScheduledEvent({
      sessionId: session.id,
      kind: 'timer_expired',
      scheduleTag: extended.scheduleTag,
    });
    expect((await h.service.getActiveOrLatestSession(reg.user.id))?.state).toBe('Closed');
  });

  it('runs escalation with Amazon Translate + SNS + Polly -> SafetyUnconfirmed -> All-Clear', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    const reg = await h.service.registerUser({
      name: 'Meena',
      email: 'meena@example.com',
      phone: '+919800000010',
      password: 'StrongPassword!99',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const c1 = await h.service.addContact(reg.user.id, {
      name: 'Contact 1',
      email: 'c1@example.com',
      phone: '+919800000011',
      language: 'ta',
    });
    const c2 = await h.service.addContact(reg.user.id, {
      name: 'Contact 2',
      email: 'c2@example.com',
      phone: '+919800000012',
      language: 'hi',
    });
    await h.service.confirmContactOptIn(reg.user.id, c1.id);
    await h.service.confirmContactOptIn(reg.user.id, c2.id);

    const s1 = await h.service.startSession(reg.user.id, { durationSec: 15, isDemo: true });
    await h.service.handleScheduledEvent({ sessionId: s1.id, kind: 'timer_expired', scheduleTag: s1.scheduleTag });

    const sGrace = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(sGrace.state).toBe('Grace');

    await h.service.handleScheduledEvent({ sessionId: s1.id, kind: 'grace_expired', scheduleTag: sGrace.scheduleTag });
    const sEsc0 = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(sEsc0.state).toBe('Alerting');

    const alertsAfterC1 = await h.service.listAlerts(reg.user.id);
    expect(alertsAfterC1.some((a) => a.messagePreview.startsWith('[ta]'))).toBe(true);

    const ackUrl = alertsAfterC1.find((a) => a.ackUrl)?.ackUrl;
    const rawToken = ackUrl!.split('/ack/')[1];
    const getInfo = await h.service.getAckInfo(rawToken);
    expect(getInfo.actionTaken).toBe('none');

    await h.service.handleScheduledEvent({ sessionId: s1.id, kind: 'escalation_step', scheduleTag: sEsc0.scheduleTag });
    const sEsc1 = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    await h.service.handleScheduledEvent({ sessionId: s1.id, kind: 'escalation_step', scheduleTag: sEsc1.scheduleTag });
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('EmergencyEscalation');

    await h.service.completeSession(reg.user.id, s1.id);
    const finalAlerts = await h.service.listAlerts(reg.user.id);
    expect(finalAlerts.some((a) => a.channel === 'emergency_call')).toBe(true);
    expect(finalAlerts.filter((a) => a.kind === 'all_clear' && a.channel.includes('email')).length).toBe(2);
    expect(finalAlerts.filter((a) => a.kind === 'all_clear' && a.channel === 'sns_sms').length).toBe(2);
  });

  it('enforces Cognito AuthN/AuthZ, blocks SQLi/NoSQLi/XSS, verifies Arduino HMAC & AWS IoT Core trigger', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    expect((await fetch(`${h.baseUrl}/api/me`)).status).toBe(401);
    expect(
      (await fetch(`${h.baseUrl}/api/me`, { headers: { Authorization: 'Bearer invalid.jwt.sig' } })).status
    ).toBe(401);

    for (const payload of ["'; DROP TABLE users; --", '{"$ne": ""}', '<script>alert(1)</script>']) {
      const res = await fetch(`${h.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: payload,
          email: 'attacker@example.com',
          phone: '+919876543210',
          password: 'Password!123',
        }),
      });
      expect(res.status).toBe(400);
    }

    const userA = await h.service.registerUser({
      name: 'User A',
      email: 'a@example.com',
      phone: '+919811111111',
      password: 'Password!123',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const userB = await h.service.registerUser({
      name: 'User B',
      email: 'b@example.com',
      phone: '+919822222222',
      password: 'Password!123',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const sessionA = await h.service.startSession(userA.user.id, { durationSec: 900, isDemo: false });
    const idorAttempt = await fetch(`${h.baseUrl}/api/sessions/${sessionA.id}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    expect(idorAttempt.status).toBe(404);

    // Arduino HMAC webhook + AWS IoT Core trigger
    const dev = await h.service.registerDevice(userA.user.id, 'esp32-test', 'Test Node');
    const bodyStr = JSON.stringify({
      deviceId: dev.deviceId,
      ppmReading: 240,
      triggerSource: 'test_button',
      simulated: true,
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const validSig = signDeviceRequest(dev.deviceId, nowSec, bodyStr, dev.secret);
    const validRes = await fetch(`${h.baseUrl}/api/co-alarm/device`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Id': dev.deviceId,
        'X-Timestamp': String(nowSec),
        'X-Signature': validSig,
      },
      body: bodyStr,
    });
    expect(validRes.status).toBe(201);

    const iotSession = await h.service.handleIotCoreCoEvent({ deviceId: dev.deviceId, ppmReading: 260 });
    expect(iotSession.state).toBe('CoAlarm');
    expect(iotSession.coSource).toBe('aws_iot_core');

    // Hardware Door Sensor HMAC webhook + App -> Hardware Control & Heartbeat sync
    const doorBody = JSON.stringify({
      deviceId: dev.deviceId,
      event: 'entered',
      ppmReading: 12,
      autoStartDurationSec: 30,
      simulated: true,
    });
    const doorSig = signDeviceRequest(dev.deviceId, nowSec, doorBody, dev.secret);
    const doorWebhookRes = await fetch(`${h.baseUrl}/api/door-sensor/device`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Id': dev.deviceId,
        'X-Timestamp': String(nowSec),
        'X-Signature': doorSig,
      },
      body: doorBody,
    });
    expect(doorWebhookRes.status).toBe(200);

    const ctrlRes = await fetch(`${h.baseUrl}/api/devices/${dev.deviceId}/control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        doorArmed: false,
        coThresholdPpm: 95,
        command: 'test_siren',
      }),
    });
    expect(ctrlRes.status).toBe(200);

    const hbBody = JSON.stringify({
      deviceId: dev.deviceId,
      ppmReading: 14,
      doorState: 'closed',
    });
    const hbSig = signDeviceRequest(dev.deviceId, nowSec, hbBody, dev.secret);
    const hbRes = await fetch(`${h.baseUrl}/api/devices/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Id': dev.deviceId,
        'X-Timestamp': String(nowSec),
        'X-Signature': hbSig,
      },
      body: hbBody,
    });
    expect(hbRes.status).toBe(200);
    const hbJson = (await hbRes.json()) as {
      doorArmed: boolean;
      coThresholdPpm: number;
      command: string;
    };
    expect(hbJson.doorArmed).toBe(false);
    expect(hbJson.coThresholdPpm).toBe(95);
    expect(hbJson.command).toBe('test_siren');
  });

  it('enforces DDoS rate limiting on burst floods', async () => {
    const h = await createHarness({ rateLimitMax: 5 });
    cleanups.push(h.close);

    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      statuses.push((await fetch(`${h.baseUrl}/api/health`)).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('supports Forgot Password email OTP reset and Google OAuth federated login', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    await h.service.registerUser({
      name: 'Sita',
      email: 'sita@example.com',
      phone: '+919876543211',
      password: 'OldPassword!1',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });

    const fpRes = await fetch(`${h.baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sita@example.com' }),
    });
    expect(fpRes.status).toBe(200);
    const otp = h.auth.outbox.find((m) => m.to === 'sita@example.com')?.code;
    expect(otp).toBeTruthy();

    const resetRes = await fetch(`${h.baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sita@example.com', code: otp, newPassword: 'NewPassword!99' }),
    });
    expect(resetRes.status).toBe(200);

    const loginRes = await fetch(`${h.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sita@example.com', password: 'NewPassword!99' }),
    });
    expect(loginRes.status).toBe(200);

    const googleRes = await fetch(`${h.baseUrl}/api/auth/google/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'google-preview:elder.google@gmail.com',
        redirectUri: 'http://localhost:4000/auth/callback',
      }),
    });
    expect(googleRes.status).toBe(200);
    const googleJson = (await googleRes.json()) as { token: string; user: { email: string } };
    expect(googleJson.user.email).toBe('elder.google@gmail.com');
    expect(googleJson.token).toBeTruthy();
  });

  it('supports zero-phone Door Sensor auto-start, repeating Grace reminders, Smartwatch & Alexa', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    const reg = await h.service.registerUser({
      name: 'Mohan',
      email: 'mohan@example.com',
      phone: '+919876543299',
      password: 'StrongPassword!99',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });

    // 1. Bathroom door entry auto-starts session without touching phone
    const doorRes = await fetch(`${h.baseUrl}/api/integrations/door-sensor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ deviceId: 'bathroom-door-01', event: 'entered', autoStartDurationSec: 20 }),
    });
    expect(doorRes.status).toBe(200);
    const doorJson = (await doorRes.json()) as { session: { id: string; triggerSource: string } };
    expect(doorJson.session.triggerSource).toBe('door_sensor');

    // 2. Timer expires -> Grace, then repeating grace_reminder triggers reminder #2 + user phone ring
    const sActive = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    await h.service.handleScheduledEvent({
      sessionId: sActive.id,
      kind: 'timer_expired',
      scheduleTag: sActive.scheduleTag,
    });
    const sGrace = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(sGrace.state).toBe('Grace');

    await h.service.handleScheduledEvent({
      sessionId: sGrace.id,
      kind: 'grace_reminder',
      scheduleTag: sGrace.scheduleTag,
    });
    const alertsAfterRepeat = await h.service.listAlerts(reg.user.id);
    expect(alertsAfterRepeat.some((a) => a.subject.includes('Reminder #2'))).toBe(true);
    expect(alertsAfterRepeat.some((a) => a.channel === 'aws_voice')).toBe(true);

    // 3. Smartwatch wrist tap closes the session safely
    const watchRes = await fetch(`${h.baseUrl}/api/integrations/watch-action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ action: 'done' }),
    });
    expect(watchRes.status).toBe(200);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Closed');

    // 4. Alexa voice intent starts a new bath session
    const alexaRes = await fetch(`${h.baseUrl}/api/integrations/alexa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ intent: 'StartBathIntent', durationSec: 900 }),
    });
    expect(alexaRes.status).toBe(200);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Active');
  });

  it('sends Email and Phone SMS notifications immediately when bath timer completes for added mail and phone', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    // 1. Login via demo, update user's own email + phone in settings, and add a real contact
    const demo = await h.service.ensureDemoUser();
    const patchRes = await fetch(`${h.baseUrl}/api/me/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${demo.token}`,
      },
      body: JSON.stringify({
        email: 'elder.real@example.com',
        phone: '+919988776655',
        notifyContactsOnTimerComplete: true,
      }),
    });
    expect(patchRes.status).toBe(200);
    const updatedUser = ((await patchRes.json()) as { user: { email: string; phone: string } }).user;
    expect(updatedUser.email).toBe('elder.real@example.com');
    expect(updatedUser.phone).toBe('+919988776655');

    // Newly added contact auto-activates (optedIn=true) and moves to Priority 1 ahead of @bathsafe.local demo stubs
    const addRes = await fetch(`${h.baseUrl}/api/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${demo.token}`,
      },
      body: JSON.stringify({
        name: 'Family Real',
        email: 'family.real@example.com',
        phone: '+919112233445',
        language: 'te',
      }),
    });
    expect(addRes.status).toBe(201);
    const added = ((await addRes.json()) as { contact: { optedIn: boolean; email: string; phone: string } }).contact;
    expect(added.optedIn).toBe(true);
    const orderedContacts = await h.service.listContacts(demo.user.id);
    expect(orderedContacts[0].email).toBe('family.real@example.com');

    // 2. Start bath timer & trigger completion (timer_expired) -> sends Mail + Phone SMS immediately
    const sess = await h.service.startSession(demo.user.id, { durationSec: 15, isDemo: true });
    await h.service.handleScheduledEvent({
      sessionId: sess.id,
      kind: 'timer_expired',
      scheduleTag: sess.scheduleTag,
    });

    const alerts = await h.service.listAlerts(demo.user.id);
    expect(alerts.some((a) => a.channel === 'ses_email' && a.contactName?.includes('elder.real@example.com'))).toBe(true);
    expect(alerts.some((a) => a.channel === 'sns_sms' && a.subject.includes('+919988776655'))).toBe(true);
    expect(alerts.some((a) => (a.channel === 'sns_email' || a.channel === 'ses_email') && a.contactName === 'Family Real')).toBe(true);
    expect(alerts.some((a) => a.channel === 'sns_sms' && a.subject.includes('+919112233445'))).toBe(true);
  });

  it('supports name+email only, name+phone only, and normalizes any local phone format', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    const reg = await h.service.registerUser({
      name: 'Sita',
      email: 'sita@example.com',
      phone: '9848012345',
      password: 'StrongPassword!99',
      role: 'elder',
      language: 'te',
      elderMode: true,
    });
    expect(reg.user.phone).toBe('+919848012345');

    // Mail-only contact
    const mailOnlyRes = await fetch(`${h.baseUrl}/api/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ name: 'Mail Relative', email: 'relative@gmail.com' }),
    });
    expect(mailOnlyRes.status).toBe(201);
    const mailContact = ((await mailOnlyRes.json()) as { contact: { id: string; email: string; phone: string } }).contact;
    expect(mailContact.email).toBe('relative@gmail.com');
    expect(mailContact.phone).toBe('');

    const mailTest = await h.service.sendTestAlertToContact(reg.user.id, mailContact.id);
    expect(mailTest.emailStatus).toBe('delivered');
    expect(mailTest.smsStatus).toBe('skipped');

    // Phone-only contact with raw 10-digit format
    const phoneOnlyRes = await fetch(`${h.baseUrl}/api/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ name: 'Phone Neighbour', phone: '98765 43210' }),
    });
    expect(phoneOnlyRes.status).toBe(201);
    const phoneContact = ((await phoneOnlyRes.json()) as { contact: { id: string; email: string; phone: string } }).contact;
    expect(phoneContact.email).toBe('');
    expect(phoneContact.phone).toBe('+919876543210');

    const phoneTest = await h.service.sendTestAlertToContact(reg.user.id, phoneContact.id);
    expect(phoneTest.emailStatus).toBe('skipped');
    expect(phoneTest.smsStatus).toBe('delivered');
  });

  it('executes per-sensor automation rules: CO 1-by-1 + stop timer, Door/Motion auto-start/exit, Sound email-only, Temp stop timer + mail & call, and Pi heartbeat', async () => {
    const h = await createHarness();
    cleanups.push(h.close);

    const reg = await h.service.registerUser({
      name: 'Raghav',
      email: 'raghav@example.com',
      phone: '+919876500001',
      password: 'StrongPassword!99',
      role: 'elder',
      language: 'en',
      elderMode: true,
    });
    const c1 = await h.service.addContact(reg.user.id, {
      name: 'Primary Son',
      email: 'son1@example.com',
      phone: '+919876500011',
      language: 'en',
      notifyFirst: true,
    });
    const c2 = await h.service.addContact(reg.user.id, {
      name: 'Backup Daughter',
      email: 'daughter2@example.com',
      phone: '+919876500022',
      language: 'en',
    });

    const devs = await h.service.listDevices(reg.user.id);
    const { deviceId, secret } = devs.length > 0
      ? await h.service.rotateDeviceSecret(reg.user.id, devs[0].deviceId)
      : await h.service.registerDevice(reg.user.id, 'pi-bath-hub-01', 'Bathroom Multi-Sensor Hub');

    const signAndPost = async (path: string, bodyObj: Record<string, unknown>) => {
      const crypto = await import('node:crypto');
      const raw = JSON.stringify(bodyObj);
      const ts = Math.floor(Date.now() / 1000);
      const sig = crypto.createHmac('sha256', secret).update(`${deviceId}:${ts}:${raw}`).digest('hex');
      return fetch(`${h.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
          'X-Timestamp': String(ts),
          'X-Signature': sig,
        },
        body: raw,
      });
    };

    // 1. Door/Motion inside -> auto-starts bath timer; Door/Motion empty -> auto-marks "I'm out" (Closed)
    const enterRes = await signAndPost('/api/door-sensor/device', {
      deviceId,
      event: 'entered',
      humanPresent: true,
      autoStartDurationSec: 900,
    });
    expect(enterRes.status).toBe(200);
    const enteredSession = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(enteredSession.state).toBe('Active');
    expect(enteredSession.triggerSource).toBe('door_sensor');

    // 2. Sound sensor alert -> sends ONLY Email to contacts without stopping active timer
    const alertsBeforeSound = (await h.service.listAlerts(reg.user.id)).length;
    const soundRes = await fetch(`${h.baseUrl}/api/sound-sensor/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ soundDb: 96, deviceId }),
    });
    expect(soundRes.status).toBe(201);
    const stillActiveAfterSound = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(stillActiveAfterSound.state).toBe('Active');
    const soundAlerts = (await h.service.listAlerts(reg.user.id)).slice(0, (await h.service.listAlerts(reg.user.id)).length - alertsBeforeSound);
    expect(soundAlerts.some((a) => a.channel === 'ses_email' || a.channel === 'sns_email')).toBe(true);
    expect(soundAlerts.some((a) => a.channel === 'sns_sms' || a.channel === 'aws_voice')).toBe(false);

    // 3. Door/Motion empty -> automatically marks "I'm out" (Closed)
    const exitRes = await signAndPost('/api/door-sensor/device', {
      deviceId,
      event: 'exited',
      humanPresent: false,
    });
    expect(exitRes.status).toBe(200);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Closed');

    // 4. High Temperature alert -> stops active timer AND sends Email + Voice Call to emergency contacts
    await h.service.startSession(reg.user.id, { durationSec: 900, isDemo: false });
    const alertsBeforeTemp = (await h.service.listAlerts(reg.user.id)).length;
    const tempRes = await signAndPost('/api/temp-sensor/device', {
      deviceId,
      temperatureC: 48.5,
      humidityPct: 72,
    });
    expect(tempRes.status).toBe(200);
    const tempJson = (await tempRes.json()) as { triggered: boolean; stoppedTimer: boolean };
    expect(tempJson.triggered).toBe(true);
    expect(tempJson.stoppedTimer).toBe(true);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Closed');
    const tempAlerts = (await h.service.listAlerts(reg.user.id)).slice(0, (await h.service.listAlerts(reg.user.id)).length - alertsBeforeTemp);
    expect(tempAlerts.some((a) => a.channel === 'ses_email' || a.channel === 'sns_email')).toBe(true);
    expect(tempAlerts.some((a) => a.channel === 'aws_voice')).toBe(true);

    // 5. CO Detector -> stops active timer & notifies contacts ONE BY ONE (Priority #1 then #2 on escalation_step)
    const sPreCo = await h.service.startSession(reg.user.id, { durationSec: 900, isDemo: false });
    expect(sPreCo.state).toBe('Active');
    const coRes = await signAndPost('/api/co-alarm/device', {
      deviceId,
      ppmReading: 195,
      triggerSource: 'mq_sensor',
      simulated: false,
    });
    expect(coRes.status).toBe(201);
    const sCo = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(sCo.state).toBe('CoAlarm');
    expect(sCo.graceEndsAt).toBeNull();
    expect(sCo.alertedContactIds).toEqual([c1.id]);
    expect(sCo.nextEscalationAt).not.toBeNull();

    // Advance escalation step -> now Priority #2 (c2) gets alerted
    await h.service.handleScheduledEvent({
      sessionId: sCo.id,
      kind: 'escalation_step',
      scheduleTag: sCo.scheduleTag,
    });
    const sCoNext = (await h.service.getActiveOrLatestSession(reg.user.id))!;
    expect(sCoNext.alertedContactIds).toEqual([c1.id, c2.id]);
    await h.service.completeSession(reg.user.id, sCoNext.id);

    // 6. Raspberry Pi /api/devices/heartbeat -> returns piVersion: 1 & dedupes event.id
    const evId = '0123456789abcdef0123456789abcdef';
    const hbRes = await signAndPost('/api/devices/heartbeat', {
      deviceId,
      pi: {
        temperatureC: 31.2,
        humidityPct: 58,
        distanceCm: 24,
        motion: true,
        event: { id: evId, kind: 'entered' },
      },
    });
    expect(hbRes.status).toBe(200);
    const hbJson = (await hbRes.json()) as { piVersion?: number };
    expect(hbJson.piVersion).toBe(1);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Active');

    // Replay same event.id after closing -> must be deduplicated cleanly
    await h.service.completeSession(reg.user.id, (await h.service.getActiveOrLatestSession(reg.user.id))!.id);
    const dupRes = await signAndPost('/api/devices/heartbeat', {
      deviceId,
      pi: {
        temperatureC: 31.2,
        humidityPct: 58,
        distanceCm: 24,
        motion: true,
        event: { id: evId, kind: 'entered' },
      },
    });
    expect(dupRes.status).toBe(200);
    expect((await h.service.getActiveOrLatestSession(reg.user.id))!.state).toBe('Closed');
  });
});
