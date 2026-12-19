import crypto from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { awsEfficiency } from '../services/AwsEfficiencyTracker.js';

export interface FieldCipher {
  encrypt(plaintext: string): Promise<string>;
  decrypt(payload: string): Promise<string>;
  blindIndex(value: string): string;
}

const KMS_ENCRYPTION_CONTEXT = {
  app: 'bathsafe',
  purpose: 'pii-envelope',
} as const;

interface CachedEncryptDek {
  plainDek: Buffer;
  encDekB64: string;
  expiresAt: number;
  opsRemaining: number;
}

interface CachedDecryptDek {
  plainDek: Buffer;
  expiresAt: number;
}

/**
 * AWS KMS Envelope Encryption (GenerateDataKey + AES-256-GCM) with bounded in-memory DEK caching
 * and cryptographic EncryptionContext binding. Reduces remote KMS API calls by >95% under burst
 * load while automatically rotating data keys by TTL and max-message count.
 */
export class KmsEnvelopeCipher implements FieldCipher {
  private readonly kms: KMSClient;
  private readonly keyId: string;
  private readonly indexHmacKey: string;
  private readonly cacheTtlMs: number;
  private readonly maxEncryptsPerDek: number;
  private readonly maxDecryptCacheEntries: number;
  private activeEncryptDek: CachedEncryptDek | null = null;
  private inflightEncryptDek: Promise<{ plainDek: Buffer; encDekB64: string }> | null = null;
  private readonly decryptCache = new Map<string, CachedDecryptDek>();
  private readonly inflightDecrypts = new Map<string, Promise<Buffer>>();

  constructor(opts: {
    keyId: string;
    indexSecret?: string;
    kmsClient?: KMSClient;
    cacheTtlMs?: number;
    maxEncryptsPerDek?: number;
    maxDecryptCacheEntries?: number;
  }) {
    this.keyId = opts.keyId;
    this.kms = opts.kmsClient ?? new KMSClient({});
    this.indexHmacKey = opts.indexSecret ?? opts.keyId;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5 * 60 * 1000;
    this.maxEncryptsPerDek = opts.maxEncryptsPerDek ?? 250;
    this.maxDecryptCacheEntries = opts.maxDecryptCacheEntries ?? 512;
  }

  private async getEncryptDek(now = Date.now()): Promise<{ plainDek: Buffer; encDekB64: string }> {
    const cached = this.activeEncryptDek;
    if (cached && cached.expiresAt > now && cached.opsRemaining > 0) {
      cached.opsRemaining -= 1;
      awsEfficiency.recordKmsCacheHit();
      return { plainDek: cached.plainDek, encDekB64: cached.encDekB64 };
    }

    if (this.inflightEncryptDek) {
      const shared = await this.inflightEncryptDek;
      awsEfficiency.recordKmsCacheHit();
      return shared;
    }

    if (cached) {
      cached.plainDek.fill(0);
      this.activeEncryptDek = null;
    }

    this.inflightEncryptDek = (async () => {
      awsEfficiency.recordKmsGenerate();
      const res = await this.kms.send(
        new GenerateDataKeyCommand({
          KeyId: this.keyId,
          KeySpec: 'AES_256',
          EncryptionContext: KMS_ENCRYPTION_CONTEXT,
        })
      );
      if (!res.Plaintext || !res.CiphertextBlob) {
        throw new Error('AWS KMS did not return a data key');
      }
      const plainDek = Buffer.from(res.Plaintext);
      const encDekB64 = Buffer.from(res.CiphertextBlob).toString('base64url');
      this.activeEncryptDek = {
        plainDek,
        encDekB64,
        expiresAt: now + this.cacheTtlMs,
        opsRemaining: Math.max(0, this.maxEncryptsPerDek - 1),
      };
      this.setDecryptCacheEntry(encDekB64, plainDek, now);
      return { plainDek, encDekB64 };
    })();

    try {
      return await this.inflightEncryptDek;
    } finally {
      this.inflightEncryptDek = null;
    }
  }

  private setDecryptCacheEntry(encDekB64: string, plainDek: Buffer, now = Date.now()): void {
    const cacheKey = hashToken(encDekB64);
    const existing = this.decryptCache.get(cacheKey);
    if (existing) {
      existing.plainDek.fill(0);
      this.decryptCache.delete(cacheKey);
    }
    while (this.decryptCache.size >= this.maxDecryptCacheEntries) {
      const oldestKey = this.decryptCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.decryptCache.get(oldestKey);
      oldest?.plainDek.fill(0);
      this.decryptCache.delete(oldestKey);
    }
    this.decryptCache.set(cacheKey, {
      plainDek: Buffer.from(plainDek),
      expiresAt: now + this.cacheTtlMs,
    });
  }

  private async getDecryptDek(encDekB64: string, now = Date.now()): Promise<Buffer> {
    const cacheKey = hashToken(encDekB64);
    const cached = this.decryptCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      awsEfficiency.recordKmsCacheHit();
      return cached.plainDek;
    }
    const inflight = this.inflightDecrypts.get(cacheKey);
    if (inflight) {
      awsEfficiency.recordKmsCacheHit();
      return inflight;
    }
    if (cached) {
      cached.plainDek.fill(0);
      this.decryptCache.delete(cacheKey);
    }

    const job = (async () => {
      awsEfficiency.recordKmsDecrypt();
      const decRes = await this.kms.send(
        new DecryptCommand({
          CiphertextBlob: Buffer.from(encDekB64, 'base64url'),
          EncryptionContext: KMS_ENCRYPTION_CONTEXT,
        })
      );
      if (!decRes.Plaintext) {
        throw new Error('AWS KMS decryption failed');
      }
      const plainDek = Buffer.from(decRes.Plaintext);
      this.setDecryptCacheEntry(encDekB64, plainDek, now);
      return plainDek;
    })();

    this.inflightDecrypts.set(cacheKey, job);
    try {
      return await job;
    } finally {
      this.inflightDecrypts.delete(cacheKey);
    }
  }

  async encrypt(plaintext: string): Promise<string> {
    const { plainDek, encDekB64 } = await this.getEncryptDek();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', plainDek, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `kms1:${encDekB64}:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
  }

  async decrypt(payload: string): Promise<string> {
    const parts = payload.split(':');
    if (parts.length !== 5 || parts[0] !== 'kms1') {
      throw new Error('Unsupported or malformed KMS ciphertext');
    }
    const [, encDekB64, ivB64, tagB64, dataB64] = parts;
    const plainDek = await this.getDecryptDek(encDekB64);
    const decipher = crypto.createDecipheriv('aes-256-gcm', plainDek, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]);
    return plain.toString('utf8');
  }

  blindIndex(value: string): string {
    return crypto
      .createHmac('sha256', this.indexHmacKey)
      .update(value.trim().toLowerCase(), 'utf8')
      .digest('hex');
  }

  /** Zeroes and clears any cached plaintext data keys on graceful shutdown. */
  clearCache(): void {
    this.activeEncryptDek?.plainDek.fill(0);
    this.activeEncryptDek = null;
    for (const entry of this.decryptCache.values()) {
      entry.plainDek.fill(0);
    }
    this.decryptCache.clear();
  }
}

export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function signDeviceRequest(
  deviceId: string,
  timestampSec: number,
  rawBody: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${deviceId}:${timestampSec}:${rawBody}`, 'utf8')
    .digest('hex');
}

export function verifyDeviceSignature(
  deviceId: string,
  timestampSec: number,
  rawBody: string,
  providedHex: string,
  secret: string,
  nowMs = Date.now()
): boolean {
  const ageSec = Math.abs(Math.floor(nowMs / 1000) - timestampSec);
  if (!Number.isFinite(timestampSec) || ageSec > 300) {
    return false;
  }
  const expectedHex = signDeviceRequest(deviceId, timestampSec, rawBody, secret);
  const a = Buffer.from(providedHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
