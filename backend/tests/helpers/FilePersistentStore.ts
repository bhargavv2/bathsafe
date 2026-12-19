import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as webpushNs from 'web-push';
import type webpushType from 'web-push';
const webpush = ((webpushNs as unknown as { default?: typeof webpushType }).default ??
  webpushNs) as typeof webpushType;
import { GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { KmsEnvelopeCipher } from '../../src/domain/crypto.js';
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
import { InMemoryDynamoTestRepo, MockCognitoAuthService } from './awsTestDoubles.js';

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  phone: string;
  endpoint: string;
  subscription: webpushType.PushSubscription;
  createdAt: number;
}

interface DbSnapshot {
  users: Record<string, StoredUserRecord>;
  contacts: Record<string, StoredContactRecord[]>;
  sessions: Record<string, BathSession>;
  ackTokens: Record<string, AckTokenRecord>;
  alerts: AlertEvent[];
  devices: Record<string, DeviceRegistration>;
  pushSubscriptions: PushSubscriptionRecord[];
}

interface AuthSnapshot {
  jwtSecret: string;
  passwords: Array<{ email: string; passwordHash: string; salt: string; userId: string }>;
}

/**
 * Provides a persistent 256-bit data encryption key stored cleanly on disk so encrypted
 * per-user emails and phone numbers remain readable across server restarts.
 */
export class PersistentKmsEnvelopeCipher extends KmsEnvelopeCipher {
  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const keyPath = path.join(dataDir, 'local-master.key');
    let key: Buffer;
    if (fs.existsSync(keyPath)) {
      key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
    } else {
      key = crypto.randomBytes(32);
      fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    }
    const wrapped = Buffer.from('persistent-kms-wrapped-dek-v1');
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
    super({ keyId: 'alias/bathsafe-local-persistent', kmsClient: mockKms as never });
  }
}

/**
 * Persistent multi-user Dynamo-compatible repository backed by atomic JSON writes on disk.
 * Ensures each device & login keeps its own strictly isolated persistent data.
 */
export class PersistentLocalRepository extends InMemoryDynamoTestRepo {
  private readonly dbPath: string;
  private readonly dataDir: string;
  private writeTimer: NodeJS.Timeout | null = null;

  constructor(dataDir: string, cipher: PersistentKmsEnvelopeCipher) {
    super(cipher);
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'bathsafe-db.json');
    this.loadFromDisk();
  }

  private loadFromDisk() {
    if (!fs.existsSync(this.dbPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.dbPath, 'utf8')) as Partial<DbSnapshot>;
      if (raw.users) Object.assign(this.users, raw.users);
      if (raw.contacts) Object.assign(this.contacts, raw.contacts);
      if (raw.sessions) Object.assign(this.sessions, raw.sessions);
      if (raw.ackTokens) Object.assign(this.ackTokens, raw.ackTokens);
      if (raw.alerts) this.alerts.push(...raw.alerts);
      if (raw.devices) Object.assign(this.devices, raw.devices);
      if (raw.pushSubscriptions) this.pushSubscriptions = raw.pushSubscriptions;
    } catch (err) {
      console.warn('[PersistentStore] Failed to load DB snapshot, starting clean:', err);
    }
  }

  public flushSync() {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    const snapshot: DbSnapshot = {
      users: this.users,
      contacts: this.contacts,
      sessions: this.sessions,
      ackTokens: this.ackTokens,
      alerts: this.alerts,
      devices: this.devices,
      pushSubscriptions: this.pushSubscriptions,
    };
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.dbPath);
  }

  private scheduleSave() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flushSync();
    }, 80);
  }

  override async createUser(user: User): Promise<void> {
    await super.createUser(user);
    this.flushSync();
  }

  override async updateUserSettings(userId: string, patch: Parameters<InMemoryDynamoTestRepo['updateUserSettings']>[1]): Promise<User | null> {
    const out = await super.updateUserSettings(userId, patch);
    this.flushSync();
    return out;
  }

  override async upsertContact(contact: TrustedContact): Promise<void> {
    await super.upsertContact(contact);
    this.flushSync();
  }

  override async deleteContact(userId: string, contactId: string): Promise<boolean> {
    const out = await super.deleteContact(userId, contactId);
    this.flushSync();
    return out;
  }

  override async reorderContacts(userId: string, orderedIds: string[]): Promise<TrustedContact[]> {
    const out = await super.reorderContacts(userId, orderedIds);
    this.flushSync();
    return out;
  }

  override async markContactOptIn(userId: string, contactId: string): Promise<TrustedContact | null> {
    const out = await super.markContactOptIn(userId, contactId);
    this.flushSync();
    return out;
  }

  override async createSession(session: BathSession): Promise<void> {
    await super.createSession(session);
    this.flushSync();
  }

  override async updateSessionConditional(session: BathSession, expectedVersion: number): Promise<void> {
    await super.updateSessionConditional(session, expectedVersion);
    this.scheduleSave();
  }

  override async createAckToken(rec: AckTokenRecord): Promise<void> {
    await super.createAckToken(rec);
    this.scheduleSave();
  }

  override async updateAckToken(rec: AckTokenRecord): Promise<void> {
    await super.updateAckToken(rec);
    this.scheduleSave();
  }

  override async appendAlert(alert: AlertEvent): Promise<void> {
    await super.appendAlert(alert);
    this.scheduleSave();
  }

  override async upsertDevice(device: DeviceRegistration): Promise<void> {
    await super.upsertDevice(device);
    this.flushSync();
  }

  override async getOrCreateVapidKeys(
    generator: () => { publicKey: string; privateKey: string }
  ): Promise<{ publicKey: string; privateKey: string }> {
    const keys = loadOrCreateVapidKeys(this.dataDir);
    this.vapidKeys = keys;
    return keys || generator();
  }

  override async savePushSubscription(sub: PushSubscriptionRecord): Promise<void> {
    await super.savePushSubscription(sub);
    this.flushSync();
  }

  override async removePushSubscription(endpoint: string): Promise<void> {
    await super.removePushSubscription(endpoint);
    this.scheduleSave();
  }
}

/**
 * Persistent auth service issuing deterministic HMAC-SHA256 tokens valid across
 * server restarts and storing scrypt-hashed per-user passwords on disk.
 */
export class PersistentLocalAuthService extends MockCognitoAuthService {
  private readonly authPath: string;
  private jwtSecret: string = '';
  private hashedPasswords = new Map<string, { passwordHash: string; salt: string; userId: string }>();

  constructor(dataDir: string) {
    super();
    fs.mkdirSync(dataDir, { recursive: true });
    this.authPath = path.join(dataDir, 'bathsafe-auth.json');
    this.loadAuth();
  }

  private loadAuth() {
    if (fs.existsSync(this.authPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.authPath, 'utf8')) as AuthSnapshot;
        this.jwtSecret = raw.jwtSecret || crypto.randomBytes(32).toString('hex');
        for (const p of raw.passwords ?? []) {
          this.hashedPasswords.set(p.email.toLowerCase(), {
            passwordHash: p.passwordHash,
            salt: p.salt,
            userId: p.userId,
          });
        }
        return;
      } catch (err) {
        console.warn('[PersistentAuth] Failed loading auth store:', err);
      }
    }
    this.jwtSecret = crypto.randomBytes(32).toString('hex');
    this.saveAuth();
  }

  private saveAuth() {
    const snapshot: AuthSnapshot = {
      jwtSecret: this.jwtSecret,
      passwords: Array.from(this.hashedPasswords.entries()).map(([email, v]) => ({
        email,
        ...v,
      })),
    };
    fs.writeFileSync(this.authPath, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  private signJwt(userId: string, email?: string): string {
    const payload = Buffer.from(
      JSON.stringify({
        bathsafeUserId: userId,
        sub: userId,
        email,
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
      })
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', this.jwtSecret).update(payload).digest('base64url');
    return `bs1.${payload}.${sig}`;
  }

  override issueTestToken(userId: string, email?: string): string {
    return this.signJwt(userId, email);
  }

  override async verifyToken(token: string): Promise<{ bathsafeUserId: string; sub: string; email?: string } | null> {
    if (token.startsWith('bs1.')) {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [, payloadB64, sig] = parts;
      const expected = crypto.createHmac('sha256', this.jwtSecret).update(payloadB64).digest('base64url');
      if (sig.length !== expected.length) return null;
      if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
      const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        bathsafeUserId: string;
        sub: string;
        email?: string;
        exp: number;
      };
      if (data.exp < Date.now()) return null;
      return { bathsafeUserId: data.bathsafeUserId, sub: data.sub, email: data.email };
    }
    return super.verifyToken(token);
  }

  private hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return { salt, passwordHash: hash };
  }

  override async register(opts: { userId: string; email: string; password: string }): Promise<string> {
    const lower = opts.email.toLowerCase();
    const { salt, passwordHash } = this.hashPassword(opts.password);
    this.hashedPasswords.set(lower, { passwordHash, salt, userId: opts.userId });
    this.saveAuth();
    return this.signJwt(opts.userId, lower);
  }

  override async login(email: string, password: string): Promise<string> {
    const lower = email.toLowerCase();
    const rec = this.hashedPasswords.get(lower);
    if (!rec) throw new Error('Invalid Cognito credentials');
    const derived = crypto.scryptSync(password, rec.salt, 64).toString('hex');
    if (!crypto.timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(rec.passwordHash, 'hex'))) {
      throw new Error('Invalid Cognito credentials');
    }
    return this.signJwt(rec.userId, lower);
  }

  override async confirmForgotPassword(email: string, code: string, newPassword: string): Promise<void> {
    const lower = email.toLowerCase();
    const rec = this.resetCodes.get(lower);
    if (!rec || rec.expiresAt < Date.now() || rec.code !== code) {
      throw new Error('Invalid or expired verification code');
    }
    const existing = this.hashedPasswords.get(lower);
    if (existing) {
      const { salt, passwordHash } = this.hashPassword(newPassword);
      existing.passwordHash = passwordHash;
      existing.salt = salt;
      this.saveAuth();
    }
    this.resetCodes.delete(lower);
  }

  override async ensureDemoUser(opts: { userId: string; email: string; password: string }): Promise<string> {
    const lower = opts.email.toLowerCase();
    if (!this.hashedPasswords.has(lower)) {
      await this.register(opts);
    }
    return this.signJwt(opts.userId, lower);
  }
}

export function loadOrCreateVapidKeys(dataDir: string): { publicKey: string; privateKey: string } {
  fs.mkdirSync(dataDir, { recursive: true });
  const vapidPath = path.join(dataDir, 'vapid-keys.json');
  if (fs.existsSync(vapidPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(vapidPath, 'utf8')) as { publicKey: string; privateKey: string };
      if (parsed.publicKey && parsed.privateKey) return parsed;
    } catch {
      // Regenerate below
    }
  }
  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(vapidPath, JSON.stringify(keys, null, 2), { encoding: 'utf8', mode: 0o600 });
  return keys;
}
