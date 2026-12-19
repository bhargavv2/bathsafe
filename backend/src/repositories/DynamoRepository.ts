import crypto from 'node:crypto';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { FieldCipher } from '../domain/crypto.js';
import { awsEfficiency } from '../services/AwsEfficiencyTracker.js';
import type {
  AckTokenRecord,
  AlertEvent,
  BathSession,
  DeviceRegistration,
  StoredContactRecord,
  StoredUserRecord,
  TrustedContact,
  User,
} from '../domain/types.js';
import {
  OptimisticLockError,
  type StorageRepository,
  type StoredPushSubscription,
} from './StorageRepository.js';

export interface DynamoTableNames {
  usersTable: string;
  contactsTable: string;
  sessionsTable: string;
  alertsTable: string;
}

/**
 * Production AWS DynamoDB Repository using parameterized DocumentClient queries,
 * AWS KMS envelope encryption (FieldCipher), and ConditionExpression optimistic locking.
 */
export class DynamoRepository implements StorageRepository {
  private readonly doc: DynamoDBDocumentClient;
  private readonly tables: DynamoTableNames;
  private readonly cipher: FieldCipher;

  constructor(tables: DynamoTableNames, cipher: FieldCipher, client?: DynamoDBClient) {
    const ddb = client ?? new DynamoDBClient({});
    this.doc = DynamoDBDocumentClient.from(ddb, {
      marshallOptions: { removeUndefinedValues: true },
    });
    this.tables = tables;
    this.cipher = cipher;
  }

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
    const stored: StoredUserRecord = {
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
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.usersTable,
        Item: stored,
        ConditionExpression: 'attribute_not_exists(id)',
      })
    );
  }

  async getUserById(id: string): Promise<User | null> {
    awsEfficiency.recordDynamo('get');
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.usersTable,
        Key: { id },
      })
    );
    return res.Item ? this.toUser(res.Item as StoredUserRecord) : null;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    awsEfficiency.recordDynamo('query');
    const emailHash = this.cipher.blindIndex(email);
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.usersTable,
        IndexName: 'EmailHashIndex',
        KeyConditionExpression: 'emailHash = :eh',
        ExpressionAttributeValues: { ':eh': emailHash },
        Limit: 1,
      })
    );
    const item = res.Items?.[0] as StoredUserRecord | undefined;
    return item ? this.toUser(item) : null;
  }

  async getUserByFamilyCode(code: string): Promise<User | null> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.usersTable,
        IndexName: 'FamilyCodeIndex',
        KeyConditionExpression: 'familyStatusCode = :fc',
        ExpressionAttributeValues: { ':fc': code },
        Limit: 1,
      })
    );
    const item = res.Items?.[0] as StoredUserRecord | undefined;
    return item ? this.toUser(item) : null;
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
    const dbPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (k === 'email' && typeof v === 'string') {
        const normalized = v.toLowerCase();
        dbPatch.emailEncrypted = await this.cipher.encrypt(normalized);
        dbPatch.emailHash = this.cipher.blindIndex(normalized);
      } else if (k === 'phone' && typeof v === 'string') {
        dbPatch.phoneEncrypted = await this.cipher.encrypt(v);
      } else {
        dbPatch[k] = v;
      }
    }
    const keys = Object.keys(dbPatch);
    if (keys.length === 0) return this.getUserById(userId);
    const exprParts: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    keys.forEach((k, i) => {
      names[`#k${i}`] = k;
      values[`:v${i}`] = dbPatch[k];
      exprParts.push(`#k${i} = :v${i}`);
    });
    awsEfficiency.recordDynamo('write');
    const res = await this.doc.send(
      new UpdateCommand({
        TableName: this.tables.usersTable,
        Key: { id: userId },
        UpdateExpression: `SET ${exprParts.join(', ')}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ConditionExpression: 'attribute_exists(id)',
        ReturnValues: 'ALL_NEW',
      })
    );
    return res.Attributes ? this.toUser(res.Attributes as StoredUserRecord) : null;
  }

  async listContacts(userId: string): Promise<TrustedContact[]> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.contactsTable,
        KeyConditionExpression: 'userId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
      })
    );
    const items = await Promise.all((res.Items ?? []).map((i) => this.toContact(i as StoredContactRecord)));
    return items.sort((a, b) => a.priority - b.priority);
  }

  async upsertContact(contact: TrustedContact): Promise<void> {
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
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.contactsTable,
        Item: stored,
      })
    );
  }

  async deleteContact(userId: string, contactId: string): Promise<boolean> {
    try {
      awsEfficiency.recordDynamo('write');
      await this.doc.send(
        new DeleteCommand({
          TableName: this.tables.contactsTable,
          Key: { userId, id: contactId },
          ConditionExpression: 'attribute_exists(id)',
        })
      );
      return true;
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return false;
      throw err;
    }
  }

  async reorderContacts(userId: string, orderedIds: string[]): Promise<TrustedContact[]> {
    // Project only keys + priority to avoid decrypting/re-encrypting unchanged PII attributes
    awsEfficiency.recordDynamo('query');
    const proj = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.contactsTable,
        KeyConditionExpression: 'userId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
        ProjectionExpression: 'id, priority',
      })
    );
    const rows = ((proj.Items ?? []) as Array<{ id: string; priority: number }>).slice();
    const orderMap = new Map(orderedIds.map((id, idx) => [id, idx + 1]));
    rows.sort((a, b) => (orderMap.get(a.id) ?? a.priority) - (orderMap.get(b.id) ?? b.priority));

    await Promise.all(
      rows.map(async (row, idx) => {
        const nextPriority = idx + 1;
        if (row.priority === nextPriority) return;
        awsEfficiency.recordDynamo('write');
        await this.doc.send(
          new UpdateCommand({
            TableName: this.tables.contactsTable,
            Key: { userId, id: row.id },
            UpdateExpression: 'SET priority = :p',
            ExpressionAttributeValues: { ':p': nextPriority },
            ConditionExpression: 'attribute_exists(id)',
          })
        );
      })
    );
    return this.listContacts(userId);
  }

  async markContactOptIn(userId: string, contactId: string): Promise<TrustedContact | null> {
    awsEfficiency.recordDynamo('write');
    const res = await this.doc.send(
      new UpdateCommand({
        TableName: this.tables.contactsTable,
        Key: { userId, id: contactId },
        UpdateExpression: 'SET optedIn = :t',
        ExpressionAttributeValues: { ':t': true },
        ConditionExpression: 'attribute_exists(id)',
        ReturnValues: 'ALL_NEW',
      })
    );
    return res.Attributes ? this.toContact(res.Attributes as StoredContactRecord) : null;
  }

  async createSession(session: BathSession): Promise<void> {
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.sessionsTable,
        Item: session,
        ConditionExpression: 'attribute_not_exists(id)',
      })
    );
  }

  async getSessionById(sessionId: string): Promise<BathSession | null> {
    awsEfficiency.recordDynamo('get');
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.sessionsTable,
        Key: { id: sessionId },
      })
    );
    return (res.Item as BathSession) ?? null;
  }

  async getActiveOrLatestSession(userId: string): Promise<BathSession | null> {
    // Limit=2 reduces UserStartedIndex GSI read capacity by 80% vs reading 10 full items
    const items = await this.listSessionsForUser(userId, 2);
    if (items.length === 0) return null;
    return items.find((s) => s.state !== 'Closed') ?? items[0];
  }

  async listSessionsForUser(userId: string, limit = 20): Promise<BathSession[]> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.sessionsTable,
        IndexName: 'UserStartedIndex',
        KeyConditionExpression: 'userId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
        ScanIndexForward: false,
        Limit: limit,
      })
    );
    return (res.Items ?? []) as BathSession[];
  }

  async updateSessionConditional(session: BathSession, expectedVersion: number): Promise<void> {
    try {
      awsEfficiency.recordDynamo('write');
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.sessionsTable,
          Item: session,
          ConditionExpression: '#v = :expected',
          ExpressionAttributeNames: { '#v': 'version' },
          ExpressionAttributeValues: { ':expected': expectedVersion },
        })
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) {
        throw new OptimisticLockError('DynamoDB conditional write failed: stale session version');
      }
      throw err;
    }
  }

  async createAckToken(token: AckTokenRecord): Promise<void> {
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.alertsTable,
        Item: {
          pk: `ACK#${token.tokenHash}`,
          sk: 'TOKEN',
          ttlEpochSec: Math.floor(token.expiresAt / 1000),
          ...token,
        },
      })
    );
  }

  async getAckTokenByHash(tokenHash: string): Promise<AckTokenRecord | null> {
    awsEfficiency.recordDynamo('get');
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.alertsTable,
        Key: { pk: `ACK#${tokenHash}`, sk: 'TOKEN' },
      })
    );
    return (res.Item as AckTokenRecord) ?? null;
  }

  async updateAckToken(token: AckTokenRecord): Promise<void> {
    await this.createAckToken(token);
  }

  async appendAlert(alert: AlertEvent): Promise<void> {
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.alertsTable,
        Item: {
          pk: `USER#${alert.userId}`,
          sk: `${String(alert.createdAt).padStart(15, '0')}#${alert.id}`,
          ...alert,
        },
      })
    );
  }

  async listAlertsForUser(userId: string, limit = 50): Promise<AlertEvent[]> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.alertsTable,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `USER#${userId}` },
        ScanIndexForward: false,
        Limit: limit,
      })
    );
    return (res.Items ?? []) as AlertEvent[];
  }

  async listAlertsForSession(sessionId: string): Promise<AlertEvent[]> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.alertsTable,
        IndexName: 'SessionAlertsIndex',
        KeyConditionExpression: 'sessionId = :sid',
        ExpressionAttributeValues: { ':sid': sessionId },
        ScanIndexForward: false,
      })
    );
    return (res.Items ?? []) as AlertEvent[];
  }

  async upsertDevice(device: DeviceRegistration): Promise<void> {
    awsEfficiency.recordDynamo('write');
    await this.doc.send(
      new PutCommand({
        TableName: this.tables.alertsTable,
        Item: {
          pk: `DEVICE#${device.deviceId}`,
          sk: 'META',
          ...device,
        },
      })
    );
  }

  async getDevice(deviceId: string): Promise<DeviceRegistration | null> {
    awsEfficiency.recordDynamo('get');
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tables.alertsTable,
        Key: { pk: `DEVICE#${deviceId}`, sk: 'META' },
      })
    );
    return (res.Item as DeviceRegistration) ?? null;
  }

  async listDevicesForUser(userId: string): Promise<DeviceRegistration[]> {
    awsEfficiency.recordDynamo('query');
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tables.alertsTable,
        IndexName: 'UserDevicesIndex',
        KeyConditionExpression: 'userId = :uid AND begins_with(pk, :prefix)',
        ExpressionAttributeValues: { ':uid': userId, ':prefix': 'DEVICE#' },
      })
    );
    return (res.Items ?? []) as DeviceRegistration[];
  }

  private vapidCache: { publicKey: string; privateKey: string } | null = null;

  async getOrCreateVapidKeys(
    generator: () => { publicKey: string; privateKey: string }
  ): Promise<{ publicKey: string; privateKey: string }> {
    if (this.vapidCache) return this.vapidCache;
    awsEfficiency.recordDynamo('get');
    const existing = await this.doc.send(
      new GetCommand({
        TableName: this.tables.alertsTable,
        Key: { pk: 'SYSTEM_VAPID', sk: 'KEYS' },
      })
    );
    if (existing.Item?.keysEncrypted) {
      const decrypted = JSON.parse(await this.cipher.decrypt(existing.Item.keysEncrypted as string)) as {
        publicKey: string;
        privateKey: string;
      };
      this.vapidCache = decrypted;
      return decrypted;
    }
    const created = generator();
    const keysEncrypted = await this.cipher.encrypt(JSON.stringify(created));
    try {
      awsEfficiency.recordDynamo('write');
      await this.doc.send(
        new PutCommand({
          TableName: this.tables.alertsTable,
          Item: { pk: 'SYSTEM_VAPID', sk: 'KEYS', keysEncrypted },
          ConditionExpression: 'attribute_not_exists(pk)',
        })
      );
      this.vapidCache = created;
      return created;
    } catch {
      const race = await this.doc.send(
        new GetCommand({
          TableName: this.tables.alertsTable,
          Key: { pk: 'SYSTEM_VAPID', sk: 'KEYS' },
        })
      );
      const decrypted = JSON.parse(await this.cipher.decrypt(race.Item!.keysEncrypted as string)) as {
        publicKey: string;
        privateKey: string;
      };
      this.vapidCache = decrypted;
      return decrypted;
    }
  }

  async savePushSubscription(sub: StoredPushSubscription): Promise<void> {
    const endpointHash = crypto.createHash('sha256').update(sub.endpoint).digest('hex').slice(0, 24);
    const subEncrypted = await this.cipher.encrypt(JSON.stringify(sub));
    const writes: Promise<unknown>[] = [
      this.doc.send(
        new PutCommand({
          TableName: this.tables.alertsTable,
          Item: {
            pk: `PUSH_USER#${sub.userId}`,
            sk: endpointHash,
            subEncrypted,
            createdAt: sub.createdAt,
          },
        })
      ),
    ];
    if (sub.phone) {
      writes.push(
        this.doc.send(
          new PutCommand({
            TableName: this.tables.alertsTable,
            Item: {
              pk: `PUSH_PHONE#${sub.phone}`,
              sk: endpointHash,
              subEncrypted,
              createdAt: sub.createdAt,
            },
          })
        )
      );
    }
    awsEfficiency.recordDynamo('write');
    await Promise.all(writes);
  }

  async listPushSubscriptions(opts: { userId?: string; phone?: string }): Promise<StoredPushSubscription[]> {
    const queries: Promise<StoredPushSubscription[]>[] = [];
    const runQuery = async (pk: string) => {
      awsEfficiency.recordDynamo('query');
      const res = await this.doc.send(
        new QueryCommand({
          TableName: this.tables.alertsTable,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': pk },
        })
      );
      return Promise.all(
        (res.Items ?? []).map(async (item) =>
          JSON.parse(await this.cipher.decrypt(item.subEncrypted as string)) as StoredPushSubscription
        )
      );
    };
    if (opts.userId) queries.push(runQuery(`PUSH_USER#${opts.userId}`));
    if (opts.phone) queries.push(runQuery(`PUSH_PHONE#${opts.phone}`));
    const batches = await Promise.all(queries);
    return batches.flat();
  }

  async removePushSubscription(endpoint: string, userId?: string, phone?: string): Promise<void> {
    const endpointHash = crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
    const deletes: Promise<unknown>[] = [];
    if (userId) {
      deletes.push(
        this.doc.send(
          new DeleteCommand({
            TableName: this.tables.alertsTable,
            Key: { pk: `PUSH_USER#${userId}`, sk: endpointHash },
          })
        )
      );
    }
    if (phone) {
      deletes.push(
        this.doc.send(
          new DeleteCommand({
            TableName: this.tables.alertsTable,
            Key: { pk: `PUSH_PHONE#${phone}`, sk: endpointHash },
          })
        )
      );
    }
    await Promise.all(deletes);
  }
}
