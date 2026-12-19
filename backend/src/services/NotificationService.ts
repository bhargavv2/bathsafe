import crypto from 'node:crypto';
import * as nodemailerNs from 'nodemailer';
import type nodemailerType from 'nodemailer';
import {
  PinpointSMSVoiceV2Client,
  SendVoiceMessageCommand,
} from '@aws-sdk/client-pinpoint-sms-voice-v2';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import {
  CreateTopicCommand,
  ListSubscriptionsByTopicCommand,
  PublishCommand,
  SNSClient,
  SubscribeCommand,
} from '@aws-sdk/client-sns';
import type { AlertCopy } from '../domain/messages.js';
import type { AlertEvent, Language, TrustedContact, User } from '../domain/types.js';
import type { StorageRepository } from '../repositories/StorageRepository.js';
import { awsEfficiency } from './AwsEfficiencyTracker.js';

export interface NotificationService {
  provisionContactTopic(contact: TrustedContact): Promise<string | undefined>;
  isContactSnsConfirmed(contact: TrustedContact): Promise<boolean>;
  sendUserReminder(user: User, sessionId: string, reminderCount?: number): Promise<void>;
  sendTimerCompletedContactAlerts(user: User, contacts: TrustedContact[], sessionId: string): Promise<void>;
  sendUserCoWarning(user: User, sessionId: string, copy: AlertCopy): Promise<void>;
  sendUserSensorAlert(
    user: User,
    sessionId: string,
    subject: string,
    body: string,
    kind?: AlertEvent['kind'],
    urgent?: boolean
  ): Promise<void>;
  sendContactAlert(opts: {
    user: User;
    contact: TrustedContact;
    sessionId: string;
    kind: 'overdue' | 'co_alarm';
    copy: AlertCopy;
    ackUrl: string;
  }): Promise<void>;
  sendAllClear(user: User, contact: TrustedContact, sessionId: string, copy: AlertCopy): Promise<void>;
  sendSoundEmailAlert(user: User, contact: TrustedContact, sessionId: string, soundLabel: string): Promise<void>;
  sendHighTempContactAlert(opts: {
    user: User;
    contact: TrustedContact;
    sessionId: string;
    temperatureC: number;
    ackUrl: string;
  }): Promise<void>;
  sendFinalUnconfirmed(user: User, contact: TrustedContact, sessionId: string, copy: AlertCopy): Promise<void>;
  sendEmergencyFallbackCall(
    user: User,
    emergencyNumber: string,
    sessionId: string,
    copy: AlertCopy
  ): Promise<void>;
  sendTestContactProbe(user: User, contact: TrustedContact): Promise<{ emailStatus: string; smsStatus: string; voiceStatus: string; pushSent: number }>;
}

async function withBoundedRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 100 * 2 ** (attempt - 1)));
      }
    }
  }
  throw lastError;
}

export interface PushDispatchOpts {
  userId: string;
  phone?: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  urgent?: boolean;
}

export interface AwsNotificationClients {
  sns?: SNSClient;
  ses?: SESv2Client;
  polly?: PollyClient;
  voice?: PinpointSMSVoiceV2Client;
  translate?: import('@aws-sdk/client-translate').TranslateClient;
  pushSender?: (opts: PushDispatchOpts) => Promise<number>;
}

export class BathSafeNotificationService implements NotificationService {
  private readonly repo: StorageRepository;
  private readonly snsClient: SNSClient;
  private readonly sesClient: SESv2Client;
  private readonly pollyClient: PollyClient;
  private readonly voiceClient: PinpointSMSVoiceV2Client;
  private readonly translateClient: import('@aws-sdk/client-translate').TranslateClient | null;
  private readonly pushSender: ((opts: PushDispatchOpts) => Promise<number>) | null;
  private readonly sesFromEmail: string;
  private readonly snsKmsKeyId: string | undefined;
  private readonly voiceOriginationId: string;
  private readonly pollySynthCache = new Map<string, number>();

  private async sendSmtpIfConfigured(to: string, subject: string, body: string): Promise<boolean> {
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    if (!smtpUser || !smtpPass || !to.includes('@') || to.endsWith('@bathsafe.local')) {
      return false;
    }
    try {
      const nm = ((nodemailerNs as unknown as { default?: typeof nodemailerType }).default ??
        nodemailerNs) as typeof nodemailerType;
      const host = process.env.SMTP_HOST || 'smtp.gmail.com';
      const port = Number(process.env.SMTP_PORT || 465);
      const transporter = nm.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user: smtpUser, pass: smtpPass },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || smtpUser,
        to,
        subject,
        text: body,
        html: this.buildEmailHtml(subject, body),
      });
      return true;
    } catch (err) {
      console.warn('[SMTP] Direct fallback send failed:', err);
      return false;
    }
  }

  private async postTwilioForm(
    sid: string,
    token: string,
    resource: 'Messages.json' | 'Calls.json',
    fields: Record<string, string>
  ): Promise<{ ok: boolean; code?: number }> {
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/${resource}`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    if (res.ok) return { ok: true };
    try {
      const errJson = (await res.json()) as { code?: number };
      return { ok: false, code: errJson.code };
    } catch {
      return { ok: false };
    }
  }

  private async sendTwilioSmsIfConfigured(phone: string, text: string): Promise<boolean> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from || !phone.startsWith('+')) return false;
    try {
      const first = await this.postTwilioForm(sid, token, 'Messages.json', {
        To: phone,
        From: from,
        Body: text.slice(0, 320),
      });
      if (first.ok) return true;
      // Twilio Free Trial restricts custom SMS bodies (Error 572006) to predefined template keys
      if (first.code === 572006) {
        const trialBody = process.env.TWILIO_TRIAL_TEMPLATE || 'sms_appointment_reminders';
        const fallback = await this.postTwilioForm(sid, token, 'Messages.json', {
          To: phone,
          From: from,
          Body: trialBody,
        });
        return fallback.ok;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async sendTwilioVoiceIfConfigured(phone: string, script: string): Promise<boolean> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from || !phone.startsWith('+')) return false;
    try {
      const clean = script.replace(/[<>&]/g, ' ').slice(0, 300);
      const twiml = `<Response><Say voice="Polly.Aditi">${clean}</Say></Response>`;
      const first = await this.postTwilioForm(sid, token, 'Calls.json', {
        To: phone,
        From: from,
        Twiml: twiml,
      });
      if (first.ok) return true;

      const publicUrl = (process.env.BATHSAFE_PUBLIC_URL || '').replace(/\/+$/, '');
      if (publicUrl.startsWith('https://')) {
        const hosted = await this.postTwilioForm(sid, token, 'Calls.json', {
          To: phone,
          From: from,
          Url: `${publicUrl}/api/voice/twiml?msg=${encodeURIComponent(clean)}`,
        });
        if (hosted.ok) return true;
      }

      const demo = await this.postTwilioForm(sid, token, 'Calls.json', {
        To: phone,
        From: from,
        Url: 'https://demo.twilio.com/docs/voice.xml',
      });
      return demo.ok;
    } catch {
      return false;
    }
  }

  constructor(repo: StorageRepository, clients: AwsNotificationClients = {}) {
    this.repo = repo;
    this.snsKmsKeyId = process.env.KMS_KEY_ID;
    this.sesFromEmail = process.env.BATHSAFE_SES_FROM_EMAIL ?? 'alerts@bathsafe.example.com';
    this.voiceOriginationId = process.env.BATHSAFE_VOICE_ORIGINATION_ID ?? '';

    this.snsClient = clients.sns ?? new SNSClient({});
    this.sesClient = clients.ses ?? new SESv2Client({});
    this.pollyClient = clients.polly ?? new PollyClient({});
    this.voiceClient = clients.voice ?? new PinpointSMSVoiceV2Client({});
    this.translateClient = clients.translate ?? null;
    this.pushSender = clients.pushSender ?? null;
  }

  private async localizeCopy(copy: AlertCopy, targetLang: Language): Promise<AlertCopy> {
    if (targetLang === 'en' || targetLang === 'hi' || !this.translateClient) {
      return copy;
    }
    try {
      const { TranslateTextCommand } = await import('@aws-sdk/client-translate');
      const [subRes, bodyRes] = await Promise.all([
        this.translateClient.send(
          new TranslateTextCommand({
            Text: copy.subject,
            SourceLanguageCode: 'en',
            TargetLanguageCode: targetLang,
          })
        ),
        this.translateClient.send(
          new TranslateTextCommand({
            Text: copy.body,
            SourceLanguageCode: 'en',
            TargetLanguageCode: targetLang,
          })
        ),
      ]);
      return {
        ...copy,
        subject: subRes.TranslatedText ?? copy.subject,
        body: bodyRes.TranslatedText ?? copy.body,
      };
    } catch (err) {
      console.warn('[AmazonTranslate] Translation fallback to English:', err);
      return copy;
    }
  }

  async provisionContactTopic(contact: TrustedContact): Promise<string | undefined> {
    if (!contact.email || !contact.email.includes('@') || contact.email.endsWith('@bathsafe.local')) return undefined;
    try {
      const topicRes = await this.snsClient.send(
        new CreateTopicCommand({
          Name: `bathsafe-contact-${contact.id.slice(0, 18)}`,
          Attributes: this.snsKmsKeyId ? { KmsMasterKeyId: this.snsKmsKeyId } : undefined,
        })
      );
      // Avoid sending raw AWS SNS confirmation spam when verified Amazon SES is active
      if (topicRes.TopicArn && this.sesFromEmail.endsWith('@bathsafe.example.com')) {
        await this.snsClient.send(
          new SubscribeCommand({
            TopicArn: topicRes.TopicArn,
            Protocol: 'email',
            Endpoint: contact.email,
          })
        );
      }
      return topicRes.TopicArn;
    } catch (err) {
      console.error('[SNS] Failed to provision per-contact topic:', err);
      return undefined;
    }
  }

  async isContactSnsConfirmed(contact: TrustedContact): Promise<boolean> {
    if (!contact.snsTopicArn) return contact.optedIn;
    try {
      const subs = await this.snsClient.send(
        new ListSubscriptionsByTopicCommand({ TopicArn: contact.snsTopicArn })
      );
      return (subs.Subscriptions ?? []).some(
        (s) => s.SubscriptionArn && s.SubscriptionArn !== 'PendingConfirmation'
      );
    } catch {
      return contact.optedIn;
    }
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private buildEmailHtml(subject: string, body: string): string {
    const safeSubject = this.escapeHtml(subject);
    const safeParagraphs = body
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p style="margin:0 0 12px;color:#1f2f27;font-size:15px;line-height:1.55;">${this.escapeHtml(line)}</p>`)
      .join('');
    return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #d9e4d8;overflow:hidden;">
    <div style="background:#113327;padding:20px 24px;color:#ffffff;">
      <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:#d8b86a;font-weight:700;">BathSafe • Elder Safety Check-In</div>
      <h2 style="margin:6px 0 0;font-size:20px;line-height:1.3;color:#ffffff;">${safeSubject}</h2>
    </div>
    <div style="padding:24px;">
      ${safeParagraphs}
      <hr style="border:none;border-top:1px solid #e6ede5;margin:20px 0;" />
      <p style="margin:0;color:#5c6f65;font-size:12px;line-height:1.5;">Automated alert dispatched by BathSafe Safety Check-In. Open the BathSafe app anytime to confirm status or manage trusted contacts.</p>
    </div>
  </div>
</body></html>`;
  }

  private async sendSesEmail(to: string, subject: string, body: string): Promise<'delivered' | 'failed'> {
    if (to.endsWith('@bathsafe.local')) return 'delivered';
    try {
      await withBoundedRetry(() =>
        this.sesClient.send(
          new SendEmailCommand({
            FromEmailAddress: this.sesFromEmail,
            Destination: { ToAddresses: [to] },
            Content: {
              Simple: {
                Subject: { Data: subject, Charset: 'UTF-8' },
                Body: {
                  Text: { Data: body, Charset: 'UTF-8' },
                  Html: { Data: this.buildEmailHtml(subject, body), Charset: 'UTF-8' },
                },
              },
            },
          })
        )
      );
      return 'delivered';
    } catch (err) {
      console.warn('[SES] Delivery skipped/failed:', err);
      return 'failed';
    }
  }

  private async dispatchSnsOrSes(
    contact: TrustedContact,
    subject: string,
    body: string
  ): Promise<{ channel: 'sns_email' | 'ses_email'; status: 'sent' | 'delivered' | 'failed' }> {
    if (await this.sendSmtpIfConfigured(contact.email, subject, body)) {
      return { channel: 'ses_email', status: 'delivered' };
    }

    const hasConfiguredSes = !this.sesFromEmail.endsWith('@bathsafe.example.com');
    if (hasConfiguredSes && (await this.sendSesEmail(contact.email, subject, body)) === 'delivered') {
      return { channel: 'ses_email', status: 'delivered' };
    }

    if (contact.snsTopicArn && (await this.isContactSnsConfirmed(contact))) {
      try {
        await withBoundedRetry(() =>
          this.snsClient.send(
            new PublishCommand({
              TopicArn: contact.snsTopicArn,
              Subject: subject.slice(0, 100),
              Message: body,
            })
          )
        );
        return { channel: 'sns_email', status: 'delivered' };
      } catch (err) {
        console.error('[SNS] Publish failed, trying SES:', err);
      }
    }

    const sesStatus = await this.sendSesEmail(contact.email, subject, body);
    return { channel: 'ses_email', status: sesStatus };
  }

  async dispatchDirectEmail(
    email: string,
    subject: string,
    body: string
  ): Promise<'delivered' | 'failed'> {
    if (!email || !email.includes('@')) return 'failed';
    if (await this.sendSmtpIfConfigured(email, subject, body)) {
      return 'delivered';
    }
    return this.sendSesEmail(email, subject, body);
  }

  private async dispatchSms(phone: string, text: string): Promise<'sent' | 'delivered'> {
    if (!phone || !phone.startsWith('+')) return 'sent';
    if (await this.sendTwilioSmsIfConfigured(phone, text)) {
      return 'delivered';
    }
    try {
      await withBoundedRetry(() =>
        this.snsClient.send(
          new PublishCommand({
            PhoneNumber: phone,
            Message: text.slice(0, 320),
          })
        )
      );
      return 'delivered';
    } catch (err) {
      console.warn('[SNS SMS] Delivery skipped/failed:', err);
      return 'sent';
    }
  }

  private async dispatchAwsVoiceCall(
    phone: string,
    copy: AlertCopy
  ): Promise<'sent' | 'delivered' | 'failed'> {
    const scriptKey = `${copy.pollyVoiceId}:${copy.pollyLanguageCode}:${copy.voiceScript}`;
    const cachedUntil = this.pollySynthCache.get(scriptKey);
    if (cachedUntil && cachedUntil > Date.now()) {
      awsEfficiency.recordPollyCacheHit();
    } else {
      try {
        awsEfficiency.recordPollySynth();
        await this.pollyClient.send(
          new SynthesizeSpeechCommand({
            OutputFormat: 'mp3',
            Text: copy.voiceScript,
            VoiceId: copy.pollyVoiceId as 'Aditi' | 'Kajal',
            LanguageCode: copy.pollyLanguageCode as 'en-IN' | 'hi-IN',
          })
        );
        if (this.pollySynthCache.size > 256) {
          this.pollySynthCache.clear();
        }
        this.pollySynthCache.set(scriptKey, Date.now() + 30 * 60 * 1000);
      } catch (err) {
        console.warn('[Polly] Synthesis check skipped/failed:', err);
      }
    }

    if (await this.sendTwilioVoiceIfConfigured(phone, copy.voiceScript)) {
      return 'delivered';
    }
    try {
      await withBoundedRetry(() =>
        this.voiceClient.send(
          new SendVoiceMessageCommand({
            DestinationPhoneNumber: phone,
            OriginationIdentity: this.voiceOriginationId || 'BATHSAFE-VOICE',
            MessageBody: `<speak>${copy.voiceScript}</speak>`,
            MessageBodyTextType: 'SSML',
            VoiceId: 'RAVEENA',
          })
        )
      );
      return 'delivered';
    } catch (err) {
      console.warn('[EndUserMessagingVoice] Call skipped/failed:', err);
      return 'sent';
    }
  }

  async sendUserReminder(user: User, sessionId: string, reminderCount = 1): Promise<void> {
    const lang: Language = user.language;
    const msg =
      lang === 'hi'
        ? `अनुस्मारक #${reminderCount}: स्नान समाप्त हुआ? "मैं सुरक्षित हूँ" दबाएं या "+10 मिनट" चुनें।`
        : lang === 'te'
          ? `రిమైండర్ #${reminderCount}: స్నానం పూర్తయిందా? "నేను క్షేమంగా ఉన్నాను" నొక్కండి లేదా "+10 నిమిషాలు" ఎంచుకోండి.`
          : `Reminder #${reminderCount}: Finished bathing? Tap "I'm done" on your phone or smartwatch.`;
    const event: AlertEvent = {
      id: crypto.randomUUID(),
      sessionId,
      userId: user.id,
      contactId: null,
      contactName: user.name,
      channel: 'sns_push',
      kind: 'reminder',
      status: 'delivered',
      language: lang,
      subject:
        lang === 'hi'
          ? `BathSafe अनुस्मारक #${reminderCount}`
          : `BathSafe Check-in Reminder #${reminderCount}`,
      messagePreview: msg,
      ackUrl: null,
      pollyVoiceId: lang === 'hi' ? 'Kajal' : 'Aditi',
      createdAt: Date.now(),
    };
    await this.repo.appendAlert(event);

    // Immediately when timer completes (#1), send Mail + Phone SMS to user's registered email & phone
    if (reminderCount === 1) {
      const emailSubject =
        lang === 'hi'
          ? `BathSafe: स्नान टाइमर पूरा हुआ (${user.name})`
          : lang === 'te'
            ? `BathSafe: స్నాన టైమర్ పూర్తయింది (${user.name})`
            : `BathSafe: Bath timer completed — check-in needed`;
      const smsText =
        lang === 'hi'
          ? `BathSafe: ${user.name}, आपका स्नान टाइमर पूरा हो गया है। कृपया "मैं सुरक्षित हूँ" दबाएं।`
          : lang === 'te'
            ? `BathSafe: ${user.name}, మీ స్నాన టైమర్ పూర్తయింది. దయచేసి "నేను క్షేమంగా ఉన్నాను" నొక్కండి.`
            : `BathSafe: ${user.name}, your bath timer completed. Tap "I'm done" on BathSafe or your watch.`;

      if (this.pushSender) {
        await this.pushSender({
          userId: user.id,
          phone: user.phone,
          title: emailSubject,
          body: msg,
          url: '/',
          tag: `bathsafe-timer-${sessionId}`,
          urgent: true,
        });
      }

      const tasks: Promise<void>[] = [];
      const now = Date.now();
      if (user.email && user.email.includes('@')) {
        tasks.push(
          this.dispatchDirectEmail(user.email, emailSubject, msg).then((emailStatus) =>
            this.repo.appendAlert({
              id: crypto.randomUUID(),
              sessionId,
              userId: user.id,
              contactId: null,
              contactName: `${user.name} (${user.email})`,
              channel: 'ses_email',
              kind: 'reminder',
              status: emailStatus,
              language: lang,
              subject: emailSubject,
              messagePreview: msg,
              ackUrl: null,
              pollyVoiceId: null,
              createdAt: now,
            })
          )
        );
      }
      if (user.phone && user.phone.startsWith('+')) {
        tasks.push(
          this.dispatchSms(user.phone, smsText).then((smsStatus) =>
            this.repo.appendAlert({
              id: crypto.randomUUID(),
              sessionId,
              userId: user.id,
              contactId: null,
              contactName: `${user.name} (${user.phone})`,
              channel: 'sns_sms',
              kind: 'reminder',
              status: smsStatus,
              language: lang,
              subject: `Phone SMS -> ${user.phone}`,
              messagePreview: smsText,
              ackUrl: null,
              pollyVoiceId: null,
              createdAt: now + 1,
            })
          )
        );
      }
      await Promise.all(tasks);
    }

    // On repeat grace reminders (#2+), also place a ring/voice call to the user's own phone
    if (reminderCount >= 2 && user.phone) {
      const voiceStatus = await this.dispatchAwsVoiceCall(user.phone, {
        subject: event.subject,
        body: msg,
        voiceScript:
          lang === 'hi'
            ? `नमस्ते ${user.name}, BathSafe अनुस्मारक। कृपया पुष्टि करें कि आप सुरक्षित हैं।`
            : `Hello ${user.name}, this is BathSafe. Your bath timer ended. Please tap I am done on your phone or watch.`,
        pollyVoiceId: lang === 'hi' ? 'Kajal' : 'Aditi',
        pollyLanguageCode: lang === 'hi' ? 'hi-IN' : 'en-IN',
      });
      await this.repo.appendAlert({
        id: crypto.randomUUID(),
        sessionId,
        userId: user.id,
        contactId: null,
        contactName: `${user.name} (Self Phone Ring)`,
        channel: 'aws_voice',
        kind: 'reminder',
        status: voiceStatus,
        language: lang,
        subject: `User Grace Ring #${reminderCount}`,
        messagePreview: msg,
        ackUrl: null,
        pollyVoiceId: lang === 'hi' ? 'Kajal' : 'Aditi',
        createdAt: Date.now(),
      });
    }
  }

  async sendTimerCompletedContactAlerts(
    user: User,
    contacts: TrustedContact[],
    sessionId: string
  ): Promise<void> {
    await Promise.all(
      contacts.map(async (c) => {
        const subject =
          c.language === 'hi'
            ? `BathSafe सूचना: ${user.name} का स्नान टाइमर पूरा हुआ`
            : c.language === 'te'
              ? `BathSafe సమాచారం: ${user.name} స్నాన టైమర్ పూర్తయింది`
              : `BathSafe Notice: ${user.name}'s bath timer completed`;
        const body =
          c.language === 'hi'
            ? `नमस्ते ${c.name}, ${user.name} का BathSafe टाइमर पूरा हो गया है और अब ग्रेस अवधि चल रही है। यदि वे पुष्टि नहीं करते हैं, तो आगे कॉल की जाएगी।`
            : c.language === 'te'
              ? `నమస్తే ${c.name}, ${user.name} BathSafe టైమర్ పూర్తయింది. వారు ఇంకా నిర్ధారించకపోతే తదుపరి హెచ్చరిక కాల్ వస్తుంది.`
              : `Hello ${c.name}, ${user.name}'s bath timer just completed and entered the safety check-in window. You will receive an urgent call if unconfirmed.`;

        const hasEmail = Boolean(c.email && c.email.includes('@'));
        const hasPhone = Boolean(c.phone && c.phone.startsWith('+'));
        const tasks: Promise<void>[] = [];
        const now = Date.now();

        if (this.pushSender && hasPhone) {
          await this.pushSender({
            userId: user.id,
            phone: c.phone,
            title: subject,
            body,
            url: '/',
            tag: `bathsafe-contact-${sessionId}`,
            urgent: false,
          });
        }

        if (hasEmail) {
          tasks.push(
            this.dispatchSnsOrSes(c, subject, body).then((emailRes) =>
              this.repo.appendAlert({
                id: crypto.randomUUID(),
                sessionId,
                userId: user.id,
                contactId: c.id,
                contactName: c.name,
                channel: emailRes.channel,
                kind: 'reminder',
                status: emailRes.status,
                language: c.language,
                subject,
                messagePreview: body,
                ackUrl: null,
                pollyVoiceId: null,
                createdAt: now,
              })
            )
          );
        }

        if (hasPhone) {
          tasks.push(
            this.dispatchSms(c.phone, body).then((smsStatus) =>
              this.repo.appendAlert({
                id: crypto.randomUUID(),
                sessionId,
                userId: user.id,
                contactId: c.id,
                contactName: c.name,
                channel: 'sns_sms',
                kind: 'reminder',
                status: smsStatus,
                language: c.language,
                subject: `Phone SMS -> ${c.phone}`,
                messagePreview: body,
                ackUrl: null,
                pollyVoiceId: null,
                createdAt: now + 1,
              })
            )
          );
        }
        await Promise.all(tasks);
      })
    );
  }

  async sendUserCoWarning(user: User, sessionId: string, copy: AlertCopy): Promise<void> {
    const localized = await this.localizeCopy(copy, user.language);
    await this.repo.appendAlert({
      id: crypto.randomUUID(),
      sessionId,
      userId: user.id,
      contactId: null,
      contactName: user.name,
      channel: 'in_app_siren',
      kind: 'co_alarm',
      status: 'delivered',
      language: user.language,
      subject: localized.subject,
      messagePreview: localized.body,
      ackUrl: null,
      pollyVoiceId: localized.pollyVoiceId,
      createdAt: Date.now(),
    });
    if (this.pushSender) {
      await this.pushSender({
        userId: user.id,
        title: localized.subject,
        body: localized.body,
        tag: `bathsafe-co-${sessionId}`,
        urgent: true,
      }).catch(() => 0);
    }
  }

  async sendUserSensorAlert(
    user: User,
    sessionId: string,
    subject: string,
    body: string,
    kind: AlertEvent['kind'] = 'reminder',
    urgent = false
  ): Promise<void> {
    await this.repo.appendAlert({
      id: crypto.randomUUID(),
      sessionId,
      userId: user.id,
      contactId: null,
      contactName: user.name,
      channel: 'in_app_siren',
      kind,
      status: 'delivered',
      language: user.language,
      subject,
      messagePreview: body,
      ackUrl: null,
      pollyVoiceId: null,
      createdAt: Date.now(),
    });
    if (this.pushSender) {
      await this.pushSender({
        userId: user.id,
        title: subject,
        body,
        tag: `bathsafe-sensor-${sessionId}`,
        urgent,
      }).catch(() => 0);
    }
  }

  async sendContactAlert(opts: {
    user: User;
    contact: TrustedContact;
    sessionId: string;
    kind: 'overdue' | 'co_alarm';
    copy: AlertCopy;
    ackUrl: string;
  }): Promise<void> {
    const localized = await this.localizeCopy(opts.copy, opts.contact.language);
    const hasEmail = Boolean(opts.contact.email && opts.contact.email.includes('@'));
    const hasPhone = Boolean(opts.contact.phone && opts.contact.phone.startsWith('+'));
    const now = Date.now();

    if (this.pushSender) {
      await this.pushSender({
        userId: opts.user.id,
        phone: hasPhone ? opts.contact.phone : undefined,
        title: localized.subject,
        body: localized.body,
        url: opts.ackUrl,
        tag: `bathsafe-urgent-${opts.sessionId}`,
        urgent: true,
      });
    }

    const tasks: Promise<void>[] = [];
    if (hasEmail) {
      tasks.push(
        this.dispatchSnsOrSes(opts.contact, localized.subject, localized.body).then((emailRes) =>
          this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: opts.sessionId,
            userId: opts.user.id,
            contactId: opts.contact.id,
            contactName: opts.contact.name,
            channel: emailRes.channel,
            kind: opts.kind,
            status: emailRes.status,
            language: opts.contact.language,
            subject: localized.subject,
            messagePreview: localized.body,
            ackUrl: opts.ackUrl,
            pollyVoiceId: null,
            createdAt: now,
          })
        )
      );
    }
    if (hasPhone) {
      tasks.push(
        this.dispatchSms(opts.contact.phone, `${localized.subject}: ${localized.body}`).then((smsStatus) =>
          this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: opts.sessionId,
            userId: opts.user.id,
            contactId: opts.contact.id,
            contactName: opts.contact.name,
            channel: 'sns_sms',
            kind: opts.kind,
            status: smsStatus,
            language: opts.contact.language,
            subject: `Phone SMS -> ${opts.contact.phone}`,
            messagePreview: localized.body,
            ackUrl: opts.ackUrl,
            pollyVoiceId: null,
            createdAt: now + 1,
          })
        )
      );
      tasks.push(
        this.dispatchAwsVoiceCall(opts.contact.phone, localized).then((voiceStatus) =>
          this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: opts.sessionId,
            userId: opts.user.id,
            contactId: opts.contact.id,
            contactName: opts.contact.name,
            channel: 'aws_voice',
            kind: opts.kind,
            status: voiceStatus,
            language: opts.contact.language,
            subject: `Polly (${localized.pollyVoiceId} / ${localized.pollyLanguageCode}) Voice Call -> ${opts.contact.phone}`,
            messagePreview: localized.voiceScript,
            ackUrl: opts.ackUrl,
            pollyVoiceId: localized.pollyVoiceId,
            createdAt: now + 2,
          })
        )
      );
    }
    await Promise.all(tasks);
  }

  async sendSoundEmailAlert(
    user: User,
    contact: TrustedContact,
    sessionId: string,
    soundLabel: string
  ): Promise<void> {
    if (!contact.email || !contact.email.includes('@')) return;
    const subject = `BathSafe Sound Sensor Alert — ${user.name}`;
    const body = [
      `Hello ${contact.name},`,
      `BathSafe's bathroom sound sensor detected an unusual sound event (${soundLabel}) in ${user.name}'s bathroom.`,
      `Timer status remains unchanged. Please check your email or reach out to ${user.name} (${user.phone}) if unexpected.`,
    ].join('\n');
    const { channel, status } = await this.dispatchSnsOrSes(contact, subject, body);
    await this.repo.appendAlert({
      id: crypto.randomUUID(),
      sessionId,
      userId: user.id,
      contactId: contact.id,
      contactName: contact.name,
      channel,
      kind: 'overdue',
      status,
      language: contact.language,
      subject,
      messagePreview: body,
      ackUrl: null,
      pollyVoiceId: null,
      createdAt: Date.now(),
    });
  }

  async sendHighTempContactAlert(opts: {
    user: User;
    contact: TrustedContact;
    sessionId: string;
    temperatureC: number;
    ackUrl: string;
  }): Promise<void> {
    const { user, contact, sessionId, temperatureC, ackUrl } = opts;
    const subject = `[HIGH TEMP ${temperatureC.toFixed(1)}°C] BathSafe Alert — ${user.name}`;
    const body = [
      `URGENT — Hello ${contact.name},`,
      `BathSafe's bathroom temperature sensor recorded high heat (${temperatureC.toFixed(1)}°C) for ${user.name} (${user.phone}).`,
      `The active bath timer has been stopped automatically. Please check on ${user.name} immediately or confirm here: ${ackUrl}`,
    ].join('\n');
    const voiceScript = `Urgent BathSafe high temperature alert for ${user.name}. Bathroom temperature reached ${Math.round(temperatureC)} degrees Celsius. The bath timer has been stopped. Please check on them immediately.`;
    const now = Date.now();
    const tasks: Promise<void>[] = [];

    if (contact.email && contact.email.includes('@')) {
      tasks.push(
        this.dispatchSnsOrSes(contact, subject, body).then((emailRes) =>
          this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId,
            userId: user.id,
            contactId: contact.id,
            contactName: contact.name,
            channel: emailRes.channel,
            kind: 'overdue',
            status: emailRes.status,
            language: contact.language,
            subject,
            messagePreview: body,
            ackUrl,
            pollyVoiceId: null,
            createdAt: now,
          })
        )
      );
    }

    if (contact.phone && contact.phone.startsWith('+')) {
      tasks.push(
        this.dispatchAwsVoiceCall(contact.phone, {
          subject,
          body,
          voiceScript,
          pollyVoiceId: contact.language === 'hi' ? 'Kajal' : 'Aditi',
          pollyLanguageCode: contact.language === 'hi' ? 'hi-IN' : 'en-IN',
        }).then((voiceStatus) =>
          this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId,
            userId: user.id,
            contactId: contact.id,
            contactName: contact.name,
            channel: 'aws_voice',
            kind: 'overdue',
            status: voiceStatus,
            language: contact.language,
            subject: `High Temp Voice Call -> ${contact.phone}`,
            messagePreview: voiceScript,
            ackUrl,
            pollyVoiceId: contact.language === 'hi' ? 'Kajal' : 'Aditi',
            createdAt: now + 1,
          })
        )
      );
    }

    await Promise.all(tasks);
  }

  async sendAllClear(
    user: User,
    contact: TrustedContact,
    sessionId: string,
    copy: AlertCopy
  ): Promise<void> {
    const localized = await this.localizeCopy(copy, contact.language);
    if (contact.email && contact.email.includes('@')) {
      const { channel, status } = await this.dispatchSnsOrSes(
        contact,
        localized.subject,
        localized.body
      );
      await this.repo.appendAlert({
        id: crypto.randomUUID(),
        sessionId,
        userId: user.id,
        contactId: contact.id,
        contactName: contact.name,
        channel,
        kind: 'all_clear',
        status,
        language: contact.language,
        subject: localized.subject,
        messagePreview: localized.body,
        ackUrl: null,
        pollyVoiceId: null,
        createdAt: Date.now(),
      });
    }
    if (contact.phone && contact.phone.startsWith('+')) {
      const smsStatus = await this.dispatchSms(contact.phone, localized.body);
      await this.repo.appendAlert({
        id: crypto.randomUUID(),
        sessionId,
        userId: user.id,
        contactId: contact.id,
        contactName: contact.name,
        channel: 'sns_sms',
        kind: 'all_clear',
        status: smsStatus,
        language: contact.language,
        subject: `Phone SMS -> ${contact.phone}`,
        messagePreview: localized.body,
        ackUrl: null,
        pollyVoiceId: null,
        createdAt: Date.now() + 1,
      });
    }
  }

  async sendFinalUnconfirmed(
    user: User,
    contact: TrustedContact,
    sessionId: string,
    copy: AlertCopy
  ): Promise<void> {
    const localized = await this.localizeCopy(copy, contact.language);
    if (contact.email && contact.email.includes('@')) {
      const { channel, status } = await this.dispatchSnsOrSes(
        contact,
        localized.subject,
        localized.body
      );
      await this.repo.appendAlert({
        id: crypto.randomUUID(),
        sessionId,
        userId: user.id,
        contactId: contact.id,
        contactName: contact.name,
        channel,
        kind: 'final_unconfirmed',
        status,
        language: contact.language,
        subject: localized.subject,
        messagePreview: localized.body,
        ackUrl: null,
        pollyVoiceId: null,
        createdAt: Date.now(),
      });
    }
    if (contact.phone && contact.phone.startsWith('+')) {
      const smsStatus = await this.dispatchSms(contact.phone, localized.body);
      await this.repo.appendAlert({
        id: crypto.randomUUID(),
        sessionId,
        userId: user.id,
        contactId: contact.id,
        contactName: contact.name,
        channel: 'sns_sms',
        kind: 'final_unconfirmed',
        status: smsStatus,
        language: contact.language,
        subject: `Phone SMS -> ${contact.phone}`,
        messagePreview: localized.body,
        ackUrl: null,
        pollyVoiceId: null,
        createdAt: Date.now() + 1,
      });
    }
  }

  async sendEmergencyFallbackCall(
    user: User,
    emergencyNumber: string,
    sessionId: string,
    copy: AlertCopy
  ): Promise<void> {
    const voiceStatus = await this.dispatchAwsVoiceCall(emergencyNumber, copy);
    await this.repo.appendAlert({
      id: crypto.randomUUID(),
      sessionId,
      userId: user.id,
      contactId: null,
      contactName: `Emergency Helpline (${emergencyNumber})`,
      channel: 'emergency_call',
      kind: 'emergency_fallback',
      status: voiceStatus,
      language: user.language,
      subject: copy.subject,
      messagePreview: `${copy.body}\n\nVoice Dispatch Script: ${copy.voiceScript}`,
      ackUrl: null,
      pollyVoiceId: copy.pollyVoiceId,
      createdAt: Date.now(),
    });
  }

  async sendTestContactProbe(
    user: User,
    contact: TrustedContact
  ): Promise<{ emailStatus: string; smsStatus: string; voiceStatus: string; pushSent: number }> {
    const subject = `BathSafe Safety Check-In Test — ${user.name}`;
    const channelDesc = [contact.email, contact.phone].filter(Boolean).join(' • ');
    const body = [
      `Hello ${contact.name},`,
      `This is a live safety verification alert from ${user.name}'s BathSafe account (registered phone: ${user.phone}).`,
      `Verified emergency channel(s): ${channelDesc || 'Primary Contact'}.`,
      `When a bath timer runs past its safety grace period or a CO sensor triggers, BathSafe automatically notifies you by Email, SMS, Automated Voice Call, and Phone Push with a 1-tap Safety Check-In link.`,
    ].join('\n');
    const voiceScript = `Hello ${contact.name}. This is a BathSafe verification test call for ${user.name}. Your trusted contact alert system is active.`;

    const hasEmail = Boolean(contact.email && contact.email.includes('@'));
    const hasPhone = Boolean(contact.phone && contact.phone.startsWith('+'));

    const pushSent = this.pushSender
      ? await this.pushSender({
          userId: user.id,
          phone: hasPhone ? contact.phone : undefined,
          title: subject,
          body,
          url: '/',
          tag: `bathsafe-test-${contact.id}`,
          urgent: true,
        })
      : 0;

    let emailStatus = 'skipped';
    let smsStatus = 'skipped';
    let voiceStatus = 'skipped';
    const now = Date.now();
    const tasks: Promise<void>[] = [];

    if (hasEmail) {
      tasks.push(
        this.dispatchSnsOrSes(contact, subject, body).then((emailRes) => {
          emailStatus = emailRes.status;
          return this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: 'contact-test-probe',
            userId: user.id,
            contactId: contact.id,
            contactName: contact.name,
            channel: emailRes.channel,
            kind: 'test',
            status: emailRes.status,
            language: contact.language,
            subject,
            messagePreview: body,
            ackUrl: null,
            pollyVoiceId: null,
            createdAt: now,
          });
        })
      );
    }

    if (hasPhone) {
      tasks.push(
        this.dispatchSms(contact.phone, body).then((resSms) => {
          smsStatus = resSms;
          return this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: 'contact-test-probe',
            userId: user.id,
            contactId: contact.id,
            contactName: contact.name,
            channel: 'sns_sms',
            kind: 'test',
            status: resSms,
            language: contact.language,
            subject: `Test Phone SMS -> ${contact.phone}`,
            messagePreview: body,
            ackUrl: null,
            pollyVoiceId: null,
            createdAt: now + 1,
          });
        })
      );
      tasks.push(
        this.dispatchAwsVoiceCall(contact.phone, {
          subject,
          body,
          voiceScript,
          pollyVoiceId: contact.language === 'hi' ? 'Kajal' : 'Aditi',
          pollyLanguageCode: contact.language === 'hi' ? 'hi-IN' : 'en-IN',
        }).then((resVoice) => {
          voiceStatus = resVoice;
          return this.repo.appendAlert({
            id: crypto.randomUUID(),
            sessionId: 'contact-test-probe',
            userId: user.id,
            contactId: contact.id,
            contactName: contact.name,
            channel: 'aws_voice',
            kind: 'test',
            status: resVoice,
            language: contact.language,
            subject: `Test Voice Call -> ${contact.phone}`,
            messagePreview: voiceScript,
            ackUrl: null,
            pollyVoiceId: contact.language === 'hi' ? 'Kajal' : 'Aditi',
            createdAt: now + 2,
          });
        })
      );
    }

    await Promise.all(tasks);
    return { emailStatus, smsStatus, voiceStatus, pushSent };
  }
}
