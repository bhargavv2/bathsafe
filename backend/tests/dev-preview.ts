import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import nodemailer from 'nodemailer';
import { createApp } from '../src/handlers/app.js';
import { BathSafeService } from '../src/services/BathSafeService.js';
import { BathSafeNotificationService } from '../src/services/NotificationService.js';
import { awsEfficiency } from '../src/services/AwsEfficiencyTracker.js';
import type { ScheduledEventKind, ScheduledPayload, SchedulerService } from '../src/services/SchedulerService.js';
import { createWebPushSender } from '../src/services/WebPushHelper.js';
import {
  PersistentKmsEnvelopeCipher,
  PersistentLocalAuthService,
  PersistentLocalRepository,
} from './helpers/FilePersistentStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnvPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(rootEnvPath);
}

class LivePreviewScheduler implements SchedulerService {
  private timers = new Map<string, { handle: NodeJS.Timeout; scheduleTag: string }>();
  private handler: ((payload: ScheduledPayload) => Promise<void>) | null = null;

  setHandler(fn: (payload: ScheduledPayload) => Promise<void>) {
    this.handler = fn;
  }

  async schedule(payload: ScheduledPayload, runAtMs: number): Promise<void> {
    // Key by sessionId + kind so grace_reminder never cancels grace_expired
    const key = `${payload.sessionId}:${payload.kind}`;
    const prev = this.timers.get(key);
    if (prev) clearTimeout(prev.handle);
    const delay = Math.max(50, runAtMs - Date.now());
    const handle = setTimeout(() => {
      this.timers.delete(key);
      if (this.handler) void this.handler(payload);
    }, delay);
    this.timers.set(key, { handle, scheduleTag: payload.scheduleTag });
    awsEfficiency.recordScheduleCreated();
  }

  async cancelForTag(
    sessionId: string,
    scheduleTag: string,
    kinds: ScheduledEventKind[] = ['timer_expired', 'grace_reminder', 'grace_expired', 'escalation_step']
  ): Promise<void> {
    for (const kind of kinds) {
      const key = `${sessionId}:${kind}`;
      const existing = this.timers.get(key);
      if (existing && existing.scheduleTag === scheduleTag) {
        clearTimeout(existing.handle);
        this.timers.delete(key);
        awsEfficiency.recordSchedulePruned();
      }
    }
  }
}

const frontendDist = path.resolve(__dirname, '../../frontend/dist');
const dataDir = path.resolve(__dirname, '../data');
const port = Number(process.env.PORT ?? 4000);

const cipher = new PersistentKmsEnvelopeCipher(dataDir);
const repo = new PersistentLocalRepository(dataDir, cipher);
const scheduler = new LivePreviewScheduler();
const auth = new PersistentLocalAuthService(dataDir);

const sseClients = new Map<string, Set<express.Response>>();

function emitRealtimeEvent(userId: string, eventName: string, payload: unknown) {
  const clients = sseClients.get(userId);
  if (!clients || clients.size === 0) return;
  const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(serialized);
    } catch {
      clients.delete(res);
    }
  }
}

interface LiveGatewayConfig {
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  twilioSid: string;
  twilioToken: string;
  twilioFrom: string;
}

const gatewayConfig: LiveGatewayConfig = {
  smtpHost: process.env.SMTP_HOST ?? 'smtp.gmail.com',
  smtpPort: Number(process.env.SMTP_PORT ?? 465),
  smtpUser: process.env.SMTP_USER ?? '',
  smtpPass: process.env.SMTP_PASS ?? '',
  twilioSid: process.env.TWILIO_ACCOUNT_SID ?? '',
  twilioToken: process.env.TWILIO_AUTH_TOKEN ?? '',
  twilioFrom: process.env.TWILIO_FROM_NUMBER ?? '',
};

let smtpTransporter: nodemailer.Transporter | null = null;
function rebuildSmtp() {
  if (gatewayConfig.smtpUser && gatewayConfig.smtpPass) {
    smtpTransporter = nodemailer.createTransport({
      host: gatewayConfig.smtpHost,
      port: gatewayConfig.smtpPort,
      secure: gatewayConfig.smtpPort === 465,
      auth: { user: gatewayConfig.smtpUser, pass: gatewayConfig.smtpPass },
    });
    auth.setMailSender(async (to, subject, text) => {
      await smtpTransporter!.sendMail({ from: gatewayConfig.smtpUser, to, subject, text });
    });
  } else {
    smtpTransporter = null;
  }
}
rebuildSmtp();

interface OutboxSms {
  id: string;
  to: string;
  body: string;
  deliveredLive: boolean;
  sentAt: number;
}
const smsOutbox: OutboxSms[] = [];

async function sendRealMailIfConfigured(to: string, subject: string, body: string) {
  if (!smtpTransporter || !to.includes('@') || to.endsWith('@bathsafe.local')) return false;
  try {
    await smtpTransporter.sendMail({
      from: gatewayConfig.smtpUser,
      to,
      subject,
      text: body,
    });
    console.log(`[RealSMTP] Sent email -> ${to}`);
    return true;
  } catch (err) {
    console.error(`[RealSMTP] Failed sending to ${to}:`, err);
    return false;
  }
}

async function sendRealSmsIfConfigured(toPhone: string, body: string) {
  if (!gatewayConfig.twilioSid || !gatewayConfig.twilioToken || !gatewayConfig.twilioFrom) return false;
  if (!toPhone.startsWith('+')) return false;
  try {
    const params = new URLSearchParams({
      To: toPhone,
      From: gatewayConfig.twilioFrom,
      Body: body.slice(0, 320),
    });
    const authHeader = Buffer.from(`${gatewayConfig.twilioSid}:${gatewayConfig.twilioToken}`).toString('base64');
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${gatewayConfig.twilioSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }
    );
    console.log(`[RealSMS] Twilio SMS -> ${toPhone} HTTP ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error(`[RealSMS] Twilio SMS failed -> ${toPhone}:`, err);
    return false;
  }
}

async function placeRealVoiceCallIfConfigured(toPhone: string, script: string) {
  if (!gatewayConfig.twilioSid || !gatewayConfig.twilioToken || !gatewayConfig.twilioFrom) return false;
  if (!toPhone.startsWith('+')) return false;
  try {
    const twiml = `<Response><Say voice="Polly.Aditi">${script.replace(/[<>&]/g, ' ')}</Say></Response>`;
    const params = new URLSearchParams({
      To: toPhone,
      From: gatewayConfig.twilioFrom,
      Twiml: twiml,
    });
    const authHeader = Buffer.from(`${gatewayConfig.twilioSid}:${gatewayConfig.twilioToken}`).toString('base64');
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${gatewayConfig.twilioSid}/Calls.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }
    );
    console.log(`[RealVoice] Twilio call -> ${toPhone} HTTP ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error(`[RealVoice] Twilio call failed -> ${toPhone}:`, err);
    return false;
  }
}

function persistGatewayEnv() {
  const existingLines = fs.existsSync(rootEnvPath)
    ? fs.readFileSync(rootEnvPath, 'utf8').split(/\r?\n/)
    : [];
  const kv = new Map<string, string>();
  for (const line of existingLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) kv.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  kv.set('SMTP_HOST', gatewayConfig.smtpHost);
  kv.set('SMTP_PORT', String(gatewayConfig.smtpPort));
  if (gatewayConfig.smtpUser) kv.set('SMTP_USER', gatewayConfig.smtpUser);
  if (gatewayConfig.smtpPass) kv.set('SMTP_PASS', gatewayConfig.smtpPass);
  if (gatewayConfig.twilioSid) kv.set('TWILIO_ACCOUNT_SID', gatewayConfig.twilioSid);
  if (gatewayConfig.twilioToken) kv.set('TWILIO_AUTH_TOKEN', gatewayConfig.twilioToken);
  if (gatewayConfig.twilioFrom) kv.set('TWILIO_FROM_NUMBER', gatewayConfig.twilioFrom);
  const content = Array.from(kv.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('\n') + '\n';
  fs.writeFileSync(rootEnvPath, content, { encoding: 'utf8', mode: 0o600 });
}

const topicEmailMap = new Map<string, string>();

const mockAws = {
  sns: {
    send: async (cmd: {
      input?: { Name?: string; TopicArn?: string; Endpoint?: string; PhoneNumber?: string; Subject?: string; Message?: string };
    }) => {
      if (cmd?.input?.Name) {
        return { TopicArn: `arn:aws:sns:ap-south-1:070372662332:${cmd.input.Name}` };
      }
      if (cmd?.input?.TopicArn && cmd?.input?.Endpoint) {
        topicEmailMap.set(cmd.input.TopicArn, cmd.input.Endpoint);
        return { SubscriptionArn: 'confirmed-preview' };
      }
      if (cmd?.input?.PhoneNumber && cmd?.input?.Message) {
        const toPhone = cmd.input.PhoneNumber;
        const smsText = cmd.input.Message;
        const deliveredLive = await sendRealSmsIfConfigured(toPhone, smsText);
        smsOutbox.unshift({
          id: crypto.randomUUID(),
          to: toPhone,
          body: smsText,
          deliveredLive,
          sentAt: Date.now(),
        });
        console.log(`[PhoneSMS] -> ${toPhone}: ${smsText} (live=${deliveredLive})`);
        return { MessageId: deliveredLive ? 'sns-sms-live' : 'sns-sms-preview' };
      }
      if (cmd?.input?.Message) {
        const emailTarget = topicEmailMap.get(cmd.input.TopicArn ?? '') ?? cmd.input.TopicArn ?? 'SNS Contact';
        const subject = cmd.input.Subject ?? 'BathSafe SNS Alert';
        auth.outbox.unshift({
          id: crypto.randomUUID(),
          to: emailTarget,
          subject,
          body: cmd.input.Message,
          sentAt: Date.now(),
        });
        await sendRealMailIfConfigured(emailTarget, subject, cmd.input.Message);
      }
      return { MessageId: 'sns-preview' };
    },
  } as never,
  ses: {
    send: async (cmd: {
      input?: {
        Destination?: { ToAddresses?: string[] };
        Content?: { Simple?: { Subject?: { Data?: string }; Body?: { Text?: { Data?: string } } } };
      };
    }) => {
      const to = cmd?.input?.Destination?.ToAddresses?.[0] ?? 'contact@example.com';
      const subject = cmd?.input?.Content?.Simple?.Subject?.Data ?? 'BathSafe Alert';
      const body = cmd?.input?.Content?.Simple?.Body?.Text?.Data ?? '';
      auth.outbox.unshift({ id: crypto.randomUUID(), to, subject, body, sentAt: Date.now() });
      await sendRealMailIfConfigured(to, subject, body);
      return { MessageId: 'ses-preview' };
    },
  } as never,
  polly: { send: async () => ({}) } as never,
  voice: {
    send: async (cmd: { input?: { DestinationPhoneNumber?: string; MessageBody?: string } }) => {
      const phone = cmd?.input?.DestinationPhoneNumber ?? '';
      const rawMsg = (cmd?.input?.MessageBody ?? '').replace(/<[^>]+>/g, '');
      const placed = await placeRealVoiceCallIfConfigured(phone, rawMsg);
      if (!placed && !gatewayConfig.twilioSid) {
        throw new Error('Preview voice sandbox (configure Twilio/AWS Voice for live PSTN call)');
      }
      return { MessageId: 'voice-live' };
    },
  } as never,
  translate: {
    send: async (c: { input: { Text: string; TargetLanguageCode: string } }) => ({
      TranslatedText: `[${c.input.TargetLanguageCode}] ${c.input.Text}`,
    }),
  } as never,
  pushSender: createWebPushSender(repo, (uid, opts) => {
    emitRealtimeEvent(uid, 'push_alert', {
      title: opts.title,
      body: opts.body,
      url: opts.url ?? '/',
      tag: opts.tag ?? 'bathsafe-alert',
      urgent: Boolean(opts.urgent),
      createdAt: Date.now(),
    });
  }),
};

const notifier = new BathSafeNotificationService(repo, mockAws);
const service = new BathSafeService(repo, scheduler, notifier, auth, `http://localhost:${port}`);
scheduler.setHandler((p) => service.handleScheduledEvent(p));

const app = createApp(service, { auth });

app.get('/api/events/stream', async (req, res) => {
  const tok = typeof req.query.token === 'string' ? req.query.token : '';
  const verified = tok ? await auth.verifyToken(tok) : null;
  if (!verified) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ userId: verified.bathsafeUserId })}\n\n`);

  const set = sseClients.get(verified.bathsafeUserId) ?? new Set<express.Response>();
  set.add(res);
  sseClients.set(verified.bathsafeUserId, set);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    set.delete(res);
  });
});

app.get('/api/dev/outbox', (_req, res) => {
  res.json({ emails: auth.outbox, sms: smsOutbox });
});

app.get('/api/dev/gateway-status', (_req, res) => {
  const voiceConfigured = Boolean(gatewayConfig.twilioSid && gatewayConfig.twilioToken && gatewayConfig.twilioFrom);
  res.json({
    smtpConfigured: Boolean(smtpTransporter),
    smtpUser: gatewayConfig.smtpUser || null,
    voiceConfigured,
    smsConfigured: voiceConfigured,
    twilioFrom: gatewayConfig.twilioFrom || null,
    googleOAuthConfigured: auth.isGoogleEnabled(),
  });
});

app.post('/api/dev/gateway-config', (req, res) => {
  const b = (req.body ?? {}) as Partial<LiveGatewayConfig>;
  if (typeof b.smtpHost === 'string' && b.smtpHost) gatewayConfig.smtpHost = b.smtpHost;
  if (typeof b.smtpPort === 'number' && b.smtpPort) gatewayConfig.smtpPort = b.smtpPort;
  if (typeof b.smtpUser === 'string') gatewayConfig.smtpUser = b.smtpUser.trim();
  if (typeof b.smtpPass === 'string' && b.smtpPass) gatewayConfig.smtpPass = b.smtpPass.trim();
  if (typeof b.twilioSid === 'string') gatewayConfig.twilioSid = b.twilioSid.trim();
  if (typeof b.twilioToken === 'string' && b.twilioToken) gatewayConfig.twilioToken = b.twilioToken.trim();
  if (typeof b.twilioFrom === 'string') gatewayConfig.twilioFrom = b.twilioFrom.trim();
  rebuildSmtp();
  persistGatewayEnv();
  const voiceConfigured = Boolean(gatewayConfig.twilioSid && gatewayConfig.twilioToken && gatewayConfig.twilioFrom);
  res.json({
    smtpConfigured: Boolean(smtpTransporter),
    voiceConfigured,
    smsConfigured: voiceConfigured,
  });
});

if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

void service.ensureDemoUser().then((demo) => {
  console.log(`[BathSafe Preview] Demo Elder ready: ${demo.user.name} | Family Code: ${demo.user.familyStatusCode}`);
  console.log(`[BathSafe Preview] Google OAuth live: ${auth.isGoogleEnabled()} | SMTP live: ${Boolean(smtpTransporter)} | Voice Call live: ${Boolean(gatewayConfig.twilioSid)}`);
});

function getLanIp(): string {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

app.listen(port, '0.0.0.0', 1024, () => {
  const lanIp = getLanIp();
  console.log(`[BathSafe Preview] Local URL: http://localhost:${port}`);
  console.log(`[BathSafe Preview] Multi-Device Wi-Fi URL: http://${lanIp}:${port}`);
});
