import type webpushType from 'web-push';
import type {
  AckTokenRecord,
  AlertEvent,
  BathSession,
  DeviceRegistration,
  TrustedContact,
  User,
} from '../domain/types.js';

export interface StoredPushSubscription {
  id: string;
  userId: string;
  phone: string;
  endpoint: string;
  subscription: webpushType.PushSubscription;
  createdAt: number;
}

export class OptimisticLockError extends Error {
  constructor(message = 'Concurrent modification detected') {
    super(message);
    this.name = 'OptimisticLockError';
  }
}

export interface StorageRepository {
  // Users
  createUser(user: User): Promise<void>;
  getUserById(id: string): Promise<User | null>;
  getUserByEmail(email: string): Promise<User | null>;
  getUserByFamilyCode(code: string): Promise<User | null>;
  updateUserSettings(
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
  ): Promise<User | null>;

  // Contacts
  listContacts(userId: string): Promise<TrustedContact[]>;
  upsertContact(contact: TrustedContact): Promise<void>;
  deleteContact(userId: string, contactId: string): Promise<boolean>;
  reorderContacts(userId: string, orderedIds: string[]): Promise<TrustedContact[]>;
  markContactOptIn(userId: string, contactId: string): Promise<TrustedContact | null>;

  // Sessions (with optimistic concurrency control via version)
  createSession(session: BathSession): Promise<void>;
  getSessionById(sessionId: string): Promise<BathSession | null>;
  getActiveOrLatestSession(userId: string): Promise<BathSession | null>;
  listSessionsForUser(userId: string, limit?: number): Promise<BathSession[]>;
  updateSessionConditional(session: BathSession, expectedVersion: number): Promise<void>;

  // Ack Tokens
  createAckToken(token: AckTokenRecord): Promise<void>;
  getAckTokenByHash(tokenHash: string): Promise<AckTokenRecord | null>;
  updateAckToken(token: AckTokenRecord): Promise<void>;

  // Alerts
  appendAlert(alert: AlertEvent): Promise<void>;
  listAlertsForUser(userId: string, limit?: number): Promise<AlertEvent[]>;
  listAlertsForSession(sessionId: string): Promise<AlertEvent[]>;

  // Devices (Arduino CO Test Gateways)
  upsertDevice(device: DeviceRegistration): Promise<void>;
  getDevice(deviceId: string): Promise<DeviceRegistration | null>;
  listDevicesForUser(userId: string): Promise<DeviceRegistration[]>;

  // Web Push Subscriptions & Encrypted VAPID Keys (Zomato-style Phone/Browser Push)
  getOrCreateVapidKeys(generator: () => { publicKey: string; privateKey: string }): Promise<{ publicKey: string; privateKey: string }>;
  savePushSubscription(sub: StoredPushSubscription): Promise<void>;
  listPushSubscriptions(opts: { userId?: string; phone?: string }): Promise<StoredPushSubscription[]>;
  removePushSubscription(endpoint: string, userId?: string, phone?: string): Promise<void>;
}
