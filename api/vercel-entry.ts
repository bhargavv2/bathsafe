import { KmsEnvelopeCipher } from '../backend/src/domain/crypto.js';
import { DynamoRepository } from '../backend/src/repositories/DynamoRepository.js';
import { createApp } from '../backend/src/handlers/app.js';
import { BathSafeService } from '../backend/src/services/BathSafeService.js';
import { CognitoAuthService, type AuthService } from '../backend/src/services/CognitoAuthService.js';
import { BathSafeNotificationService } from '../backend/src/services/NotificationService.js';
import { EventBridgeSchedulerService, type ScheduledEventKind, type ScheduledPayload, type SchedulerService } from '../backend/src/services/SchedulerService.js';
import { createWebPushSender } from '../backend/src/services/WebPushHelper.js';
import {
  PersistentKmsEnvelopeCipher,
  PersistentLocalAuthService,
  PersistentLocalRepository,
} from '../backend/tests/helpers/FilePersistentStore.js';

class VercelInProcessScheduler implements SchedulerService {
  private timers = new Map<string, { handle: NodeJS.Timeout; scheduleTag: string }>();
  private handler: ((payload: ScheduledPayload) => Promise<void>) | null = null;

  setHandler(fn: (payload: ScheduledPayload) => Promise<void>) {
    this.handler = fn;
  }

  async schedule(payload: ScheduledPayload, runAtMs: number): Promise<void> {
    const key = `${payload.sessionId}:${payload.kind}`;
    const prev = this.timers.get(key);
    if (prev) clearTimeout(prev.handle);
    const delay = Math.max(50, runAtMs - Date.now());
    const handle = setTimeout(() => {
      this.timers.delete(key);
      if (this.handler) void this.handler(payload);
    }, delay);
    this.timers.set(key, { handle, scheduleTag: payload.scheduleTag });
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
      }
    }
  }
}

function createVercelApp() {
  const publicUrl =
    process.env.BATHSAFE_PUBLIC_URL ??
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://app.bathsafe.example.com');

  const hasAwsInfra = Boolean(
    process.env.USERS_TABLE &&
      process.env.CONTACTS_TABLE &&
      process.env.SESSIONS_TABLE &&
      process.env.ALERTS_TABLE &&
      process.env.KMS_KEY_ID &&
      process.env.COGNITO_USER_POOL_ID &&
      process.env.COGNITO_CLIENT_ID
  );

  if (hasAwsInfra) {
    const cipher = new KmsEnvelopeCipher({ keyId: process.env.KMS_KEY_ID! });
    const repo = new DynamoRepository(
      {
        usersTable: process.env.USERS_TABLE!,
        contactsTable: process.env.CONTACTS_TABLE!,
        sessionsTable: process.env.SESSIONS_TABLE!,
        alertsTable: process.env.ALERTS_TABLE!,
      },
      cipher
    );
    const scheduler = new EventBridgeSchedulerService({
      targetLambdaArn: process.env.SCHEDULER_TARGET_LAMBDA_ARN!,
      roleArn: process.env.SCHEDULER_ROLE_ARN!,
      dlqArn: process.env.SCHEDULER_DLQ_ARN,
      groupName: process.env.SCHEDULER_GROUP_NAME ?? 'default',
    });
    const notifier = new BathSafeNotificationService(repo, {
      pushSender: createWebPushSender(repo),
    });
    const auth: AuthService = new CognitoAuthService({
      userPoolId: process.env.COGNITO_USER_POOL_ID!,
      clientId: process.env.COGNITO_CLIENT_ID!,
    });
    const service = new BathSafeService(repo, scheduler, notifier, auth, publicUrl);
    return createApp(service, { auth });
  }

  // Standalone Vercel mode backed cleanly by /tmp persistent encrypted storage + real Google OAuth/SMTP/Twilio/WebPush
  const dataDir = '/tmp/bathsafe-data';
  const cipher = new PersistentKmsEnvelopeCipher(dataDir);
  const repo = new PersistentLocalRepository(dataDir, cipher);
  const scheduler = new VercelInProcessScheduler();
  const auth = new PersistentLocalAuthService(dataDir);
  const notifier = new BathSafeNotificationService(repo, {
    pushSender: createWebPushSender(repo),
  });
  auth.setMailSender(async (to, subject, body) => {
    await notifier.dispatchDirectEmail(to, subject, body);
  });
  const service = new BathSafeService(repo, scheduler, notifier, auth, publicUrl);
  scheduler.setHandler((p) => service.handleScheduledEvent(p));
  return createApp(service, { auth });
}

export default createVercelApp();
