import crypto from 'node:crypto';
import { GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { type FieldCipher, KmsEnvelopeCipher } from '../../src/domain/crypto.js';
import type {
  AckTokenRecord,
  AlertEvent,
  BathSession,
  DeviceRegistration,
  StoredContactRecord,
  StoredUserRecord,
  TrustedContact,
  User,
} from '../../src/domain/types.js';
import { OptimisticLockError, type StorageRepository, type StoredPushSubscription } from '../../src/repositories/StorageRepository.js';
import type { AuthService } from '../../src/services/CognitoAuthService.js';
import type { ScheduledEventKind, ScheduledPayload, SchedulerService } from '../../src/services/SchedulerService.js';
import { awsEfficiency } from '../../src/services/AwsEfficiencyTracker.js';

/**
 * Uses the real KmsEnvelopeCipher DEK-caching implementation against an offline mock KMS client
 * so tests and local preview execute the identical AES-256-GCM + DEK cache codepath.
 */
export class MockKmsEnvelopeCipher extends KmsEnvelopeCipher {
  constructor() {
    const key = crypto.randomBytes(32);
    const wrapped = Buffer.from('mock-kms-wrapped-dek-v1');
    const mockKms = {
      send: async (cmd: { input?: Record<string, unknown>; constructor: { name: string } }) => {
        if (
          cmd instanceof GenerateDataKeyCommand ||
          cmd.constructor.name === 'GenerateDataKeyCommand' ||
          Boolean(cmd.input && 'KeySpec' in cmd.input)
        ) {
          return { Plaintext: key, CiphertextBlob: wrapped };
        }
        return { Plaintext: key };
      },
    };
    super({ keyId: 'alias/bathsafe-preview', kmsClient: mockKms as never });
  }
}

/**
 * Simulates Amazon Cognito User Pool AuthN + JWT verification for unit/load tests.
 */
export class MockCognitoAuthService implements AuthService {
  protected readonly tokens = new Map<string, { bathsafeUserId: string; sub: string; email?: string }>();
  protected readonly passwords = new Map<string, { password: string; userId: string }>();
  protected readonly resetCodes = new Map<string, { code: string; expiresAt: number }>();
  public readonly outbox: Array<{ id: string; to: string; subject: string; body: string; code?: string; sentAt: number }> = [];
  private readonly googleClientId = process.env.GOOGLE_CLIENT_ID ?? '';
  private readonly googleClientSecret = process.env.GOOGLE_CLIENT_SECRET ?? '';
  private mailSender: ((to: string, subject: string, text: string) => Promise<void>) | null = null;

  setMailSender(fn: (to: string, subject: string, text: string) => Promise<void>) {
    this.mailSender = fn;
  }

  issueTestToken(userId: string, email?: string): string {
    const tok = `cognito-test-${userId}-${crypto.randomBytes(8).toString('hex')}`;
    this.tokens.set(tok, { bathsafeUserId: userId, sub: userId, email });
    return tok;
  }

  isGoogleEnabled(): boolean {
    return Boolean(this.googleClientId && this.googleClientSecret);
  }

  getGoogleAuthUrl(redirectUri: string): string {
    if (this.googleClientId && this.googleClientSecret) {
      const params = new URLSearchParams({
        client_id: this.googleClientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        access_type: 'offline',
        prompt: 'select_account',
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }
    return `${redirectUri}?code=google-preview:asha.google@gmail.com`;
  }

  async exchangeGoogleCode(
    code: string,
    redirectUri = 'http://localhost:4000/auth/callback'
  ): Promise<{ token: string; email: string; name: string; sub: string }> {
    if (!code.startsWith('google-preview:') && this.googleClientId && this.googleClientSecret) {
      const body = new URLSearchParams({
        code,
        client_id: this.googleClientId,
        client_secret: this.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      });
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!tokenRes.ok) throw new Error('Google OAuth token exchange failed');
      const tokenJson = (await tokenRes.json()) as { id_token?: string };
      if (!tokenJson.id_token) throw new Error('Missing Google id_token');
      const infoRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokenJson.id_token)}`
      );
      if (!infoRes.ok) throw new Error('Google token verification failed');
      const info = (await infoRes.json()) as { aud?: string; email?: string; name?: string; sub?: string };
      if (info.aud !== this.googleClientId || !info.email) throw new Error('Google account mismatch');
      const email = info.email.toLowerCase();
      const sub = `google-${info.sub ?? email}`;
      return {
        token: this.issueTestToken(sub, email),
        email,
        name: info.name ?? email.split('@')[0],
        sub,
      };
    }

    const email = code.startsWith('google-preview:')
      ? code.slice('google-preview:'.length).trim().toLowerCase()
      : 'google.user@gmail.com';
    const sub = `google-${crypto.createHash('sha256').update(email).digest('hex').slice(0, 12)}`;
    const name = email.split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      token: this.issueTestToken(sub, email),
      email,
      name,
      sub,
    };
  }

  async register(opts: { userId: string; email: string; password: string }): Promise<string> {
    this.passwords.set(opts.email.toLowerCase(), { password: opts.password, userId: opts.userId });
    return this.issueTestToken(opts.userId, opts.email);
  }

  async login(email: string, password: string): Promise<string> {
    const rec = this.passwords.get(email.toLowerCase());
    if (!rec || rec.password !== password) throw new Error('Invalid Cognito credentials');
    return this.issueTestToken(rec.userId, email);
  }

  async forgotPassword(email: string): Promise<{ destinationHint: string }> {
    const code = String(crypto.randomInt(100000, 999999));
    const lower = email.toLowerCase();
    this.resetCodes.set(lower, { code, expiresAt: Date.now() + 15 * 60 * 1000 });
    const subject = 'BathSafe Password Reset Code';
    const body = `Your BathSafe verification code is ${code}. It expires in 15 minutes.`;
    this.outbox.unshift({
      id: crypto.randomUUID(),
      to: lower,
      subject,
      body,
      code,
      sentAt: Date.now(),
    });
    if (this.mailSender) {
      await this.mailSender(lower, subject, body);
    }
    return { destinationHint: lower };
  }

  async confirmForgotPassword(email: string, code: string, newPassword: string): Promise<void> {
    const lower = email.toLowerCase();
    const rec = this.resetCodes.get(lower);
    if (!rec || rec.expiresAt < Date.now() || rec.code !== code) {
      throw new Error('Invalid or expired verification code');
    }
    const existing = this.passwords.get(lower);
    if (existing) {
      existing.password = newPassword;
    }
    this.resetCodes.delete(lower);
  }

  async ensureDemoUser(opts: { userId: string; email: string; password: string }): Promise<string> {
    if (!this.passwords.has(opts.email.toLowerCase())) {
      this.passwords.set(opts.email.toLowerCase(), { password: opts.password, userId: opts.userId });
    }
    return this.issueTestToken(opts.userId, opts.email);
  }

  async verifyToken(token: string): Promise<{ bathsafeUserId: string; sub: string; email?: string } | null> {
    return this.tokens.get(token) ?? null;
  }
}

/**
 * Simulates Amazon DynamoDB conditional writes + KMS field encryption for offline tests.
 */
export class InMemoryDynamoTestRepo implements StorageRepository {
  users: Record<string, StoredUserRecord> = {};
  contacts: Record<string, StoredContactRecord[]> = {};
  sessions: Record<string, BathSession> = {};
  ackTokens: Record<string, AckTokenRecord> = {};
  alerts: AlertEvent[] = [];
  devices: Record<string, DeviceRegistration> = {};
  pushSubscriptions: StoredPushSubscription[] = [];
  vapidKeys: { publicKey: string; privateKey: string } | null = null;

  constructor(private readonly cipher: FieldCipher = new MockKmsEnvelopeCipher()) {}

  private async toUser(rec: StoredUserRecord): Promise<User> {
    return {
      id: rec.id,
      name: rec.name,
      email: await this.cipher.decrypt(rec.emailEncrypted),
      phone: await this.cipher.decrypt(rec.phoneEncrypted),
      role: rec.role,
      language: rec.language,
      elderMode: rec.elderMode,
      defaultDurationSec: rec.defaultDurationSec,
      graceDurationSec: rec.graceDurationSec,
      escalationIntervalSec: rec.escalationIntervalSec,
      familyStatusCode: rec.familyStatusCode,
      mlConsent: rec.mlConsent ?? false,
      emergencyNumber: rec.emergencyNumber ?? '112',
      autoCallEmergency: rec.autoCallEmergency ?? true,
      autoStartRoutineTime: rec.autoStartRoutineTime ?? null,
      notifyContactsOnTimerComplete: rec.notifyContactsOnTimerComplete ?? true,
      createdAt: rec.createdAt,
    };
  }

  private async toContact(rec: StoredContactRecord): Promise<TrustedContact> {
    return {
      id: rec.id,
      userId: rec.userId,
      name: rec.name,
      email: await this.cipher.decrypt(rec.emailEncrypted),
      phone: await this.cipher.decrypt(rec.phoneEncrypted),
      priority: rec.priority,
      language: rec.language,
      optedIn: rec.optedIn,
      snsTopicArn: rec.snsTopicArn,
      createdAt: rec.createdAt,
    };
  }

  async createUser(user: User): Promise<void> {
    awsEfficiency.recordDynamo('write');
    this.users[user.id] = {
      id: user.id,
      name: user.name,
      emailEncrypted: await this.cipher.encrypt(user.email),
      emailHash: this.cipher.blindIndex(user.email),
      phoneEncrypted: await this.cipher.encrypt(user.phone),
      role: user.role,
      language: user.language,
      elderMode: user.elderMode,
      defaultDurationSec: user.defaultDurationSec,
      graceDurationSec: user.graceDurationSec,
      escalationIntervalSec: user.escalationIntervalSec,
      familyStatusCode: user.familyStatusCode,
      mlConsent: user.mlConsent ?? false,
      emergencyNumber: user.emergencyNumber ?? '112',
      autoCallEmergency: user.autoCallEmergency ?? true,
      autoStartRoutineTime: user.autoStartRoutineTime ?? null,
      notifyContactsOnTimerComplete: user.notifyContactsOnTimerComplete ?? true,
      createdAt: user.createdAt,
    };
  }

  async getUserById(id: string): Promise<User | null> {
    awsEfficiency.recordDynamo('get');
    const rec = this.users[id];
    return rec ? this.toUser(rec) : null;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    awsEfficiency.recordDynamo('query');
    const hash = this.cipher.blindIndex(email);
    const rec = Object.values(this.users).find((u) => u.emailHash === hash);
    return rec ? this.toUser(rec) : null;
  }

  async getUserByFamilyCode(code: string): Promise<User | null> {
    const rec = Object.values(this.users).find((u) => u.familyStatusCode === code);
    return rec ? this.toUser(rec) : null;
  }

  async updateUserSettings(
    userId: string,
    patch: Partial<
      Pick<
        User,
        | 'email'
        | 'phone'
        | 'language'
        | 'elderMode'
        | 'defaultDurationSec'
        | 'graceDurationSec'
        | 'escalationIntervalSec'
        | 'mlConsent'
        | 'emergencyNumber'
        | 'autoCallEmergency'
        | 'autoStartRoutineTime'
        | 'notifyContactsOnTimerComplete'
      >
    >
  ): Promise<User | null> {
    const rec = this.users[userId];
    if (!rec) return null;
    const { email, phone, ...rest } = patch;
    Object.assign(rec, rest);
    if (typeof email === 'string') {
      const normalized = email.toLowerCase();
      rec.emailEncrypted = await this.cipher.encrypt(normalized);
      rec.emailHash = this.cipher.blindIndex(normalized);
    }
    if (typeof phone === 'string') {
      rec.phoneEncrypted = await this.cipher.encrypt(phone);
    }
    return this.toUser(rec);
  }

  async listContacts(userId: string): Promise<TrustedContact[]> {
    awsEfficiency.recordDynamo('query');
    const items = await Promise.all((this.contacts[userId] ?? []).map((c) => this.toContact(c)));
    return items.sort((a, b) => a.priority - b.priority);
  }

  async upsertContact(contact: TrustedContact): Promise<void> {
    const list = this.contacts[contact.userId] ?? [];
    const stored: StoredContactRecord = {
      id: contact.id,
      userId: contact.userId,
      name: contact.name,
      emailEncrypted: await this.cipher.encrypt(contact.email),
      phoneEncrypted: await this.cipher.encrypt(contact.phone),
      priority: contact.priority,
      language: contact.language,
      optedIn: contact.optedIn,
      snsTopicArn: contact.snsTopicArn,
      createdAt: contact.createdAt,
    };
    const idx = list.findIndex((c) => c.id === contact.id);
    if (idx >= 0) list[idx] = stored;
    else list.push(stored);
    this.contacts[contact.userId] = list;
  }

  async deleteContact(userId: string, contactId: string): Promise<boolean> {
    const list = this.contacts[userId] ?? [];
    const filtered = list.filter((c) => c.id !== contactId);
    if (filtered.length === list.length) return false;
    this.contacts[userId] = filtered;
    return true;
  }

  async reorderContacts(userId: string, orderedIds: string[]): Promise<TrustedContact[]> {
    const list = this.contacts[userId] ?? [];
    const map = new Map(orderedIds.map((id, i) => [id, i + 1]));
    for (const c of list) {
      const p = map.get(c.id);
      if (p !== undefined) c.priority = p;
    }
    list.sort((a, b) => a.priority - b.priority);
    return this.listContacts(userId);
  }

  async markContactOptIn(userId: string, contactId: string): Promise<TrustedContact | null> {
    const list = this.contacts[userId] ?? [];
    const found = list.find((c) => c.id === contactId);
    if (!found) return null;
    found.optedIn = true;
    return this.toContact(found);
  }

  async createSession(session: BathSession): Promise<void> {
    awsEfficiency.recordDynamo('write');
    if (this.sessions[session.id]) throw new OptimisticLockError();
    this.sessions[session.id] = structuredClone(session);
  }

  async getSessionById(sessionId: string): Promise<BathSession | null> {
    awsEfficiency.recordDynamo('get');
    return this.sessions[sessionId] ? structuredClone(this.sessions[sessionId]) : null;
  }

  async getActiveOrLatestSession(userId: string): Promise<BathSession | null> {
    const list = await this.listSessionsForUser(userId, 2);
    if (list.length === 0) return null;
    return list.find((s) => s.state !== 'Closed') ?? list[0];
  }

  async listSessionsForUser(userId: string, limit = 20): Promise<BathSession[]> {
    awsEfficiency.recordDynamo('query');
    return Object.values(this.sessions)
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((s) => structuredClone(s));
  }

  async updateSessionConditional(session: BathSession, expectedVersion: number): Promise<void> {
    awsEfficiency.recordDynamo('write');
    const cur = this.sessions[session.id];
    if (!cur || cur.version !== expectedVersion) throw new OptimisticLockError();
    this.sessions[session.id] = structuredClone(session);
  }

  async createAckToken(token: AckTokenRecord): Promise<void> {
    this.ackTokens[token.tokenHash] = structuredClone(token);
  }

  async getAckTokenByHash(tokenHash: string): Promise<AckTokenRecord | null> {
    return this.ackTokens[tokenHash] ? structuredClone(this.ackTokens[tokenHash]) : null;
  }

  async updateAckToken(token: AckTokenRecord): Promise<void> {
    this.ackTokens[token.tokenHash] = structuredClone(token);
  }

  async appendAlert(alert: AlertEvent): Promise<void> {
    this.alerts.unshift(structuredClone(alert));
  }

  async listAlertsForUser(userId: string, limit = 50): Promise<AlertEvent[]> {
    return this.alerts.filter((a) => a.userId === userId).slice(0, limit);
  }

  async listAlertsForSession(sessionId: string): Promise<AlertEvent[]> {
    return this.alerts.filter((a) => a.sessionId === sessionId);
  }

  async upsertDevice(device: DeviceRegistration): Promise<void> {
    this.devices[device.deviceId] = structuredClone(device);
  }

  async getDevice(deviceId: string): Promise<DeviceRegistration | null> {
    return this.devices[deviceId] ? structuredClone(this.devices[deviceId]) : null;
  }

  async listDevicesForUser(userId: string): Promise<DeviceRegistration[]> {
    return Object.values(this.devices).filter((d) => d.userId === userId);
  }

  async getOrCreateVapidKeys(
    generator: () => { publicKey: string; privateKey: string }
  ): Promise<{ publicKey: string; privateKey: string }> {
    if (!this.vapidKeys) {
      this.vapidKeys = generator();
    }
    return this.vapidKeys;
  }

  async savePushSubscription(sub: StoredPushSubscription): Promise<void> {
    const idx = this.pushSubscriptions.findIndex((p) => p.endpoint === sub.endpoint);
    if (idx >= 0) {
      this.pushSubscriptions[idx] = structuredClone(sub);
    } else {
      this.pushSubscriptions.push(structuredClone(sub));
    }
  }

  async listPushSubscriptions(opts: { userId?: string; phone?: string }): Promise<StoredPushSubscription[]> {
    return this.pushSubscriptions.filter(
      (s) => (opts.userId && s.userId === opts.userId) || (opts.phone && s.phone === opts.phone)
    );
  }

  async removePushSubscription(endpoint: string): Promise<void> {
    this.pushSubscriptions = this.pushSubscriptions.filter((p) => p.endpoint !== endpoint);
  }
}

export class InMemoryEventBridgeDouble implements SchedulerService {
  scheduled: Array<{ payload: ScheduledPayload; runAtMs: number }> = [];
  pruned: Array<{ sessionId: string; scheduleTag: string; kinds?: ScheduledEventKind[] }> = [];

  async schedule(payload: ScheduledPayload, runAtMs: number): Promise<void> {
    this.scheduled.push({ payload, runAtMs });
    awsEfficiency.recordScheduleCreated();
  }

  async cancelForTag(sessionId: string, scheduleTag: string, kinds?: ScheduledEventKind[]): Promise<void> {
    this.pruned.push({ sessionId, scheduleTag, kinds });
    awsEfficiency.recordSchedulePruned();
  }
}
