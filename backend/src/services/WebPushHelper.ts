import crypto from 'node:crypto';
import * as webpushNs from 'web-push';
import type webpushType from 'web-push';
import type { PushDispatchOpts } from './NotificationService.js';
import type { StorageRepository, StoredPushSubscription } from '../repositories/StorageRepository.js';

const webpush = ((webpushNs as unknown as { default?: typeof webpushType }).default ??
  webpushNs) as typeof webpushType;

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  return webpush.generateVAPIDKeys();
}

export function createWebPushSender(
  repo: StorageRepository,
  onEmitRealtime?: (userId: string, opts: PushDispatchOpts) => void
): (opts: PushDispatchOpts) => Promise<number> {
  return async (opts: PushDispatchOpts): Promise<number> => {
    try {
      const vapid = await repo.getOrCreateVapidKeys(generateVapidKeys);
      webpush.setVapidDetails('mailto:alerts@bathsafe.example.com', vapid.publicKey, vapid.privateKey);

      const subs = await repo.listPushSubscriptions({
        userId: opts.userId,
        phone: opts.phone,
      });

      const targetUserIds = new Set<string>([opts.userId]);
      for (const s of subs) {
        if (s.userId) targetUserIds.add(s.userId);
      }
      if (onEmitRealtime) {
        for (const uid of targetUserIds) {
          onEmitRealtime(uid, opts);
        }
      }

      if (subs.length === 0) return 0;

      // Deduplicate by endpoint so a device matching both userId & phone receives once
      const unique = new Map<string, StoredPushSubscription>();
      for (const s of subs) {
        unique.set(s.endpoint, s);
      }

      let delivered = 0;
      const payload = JSON.stringify({
        title: opts.title,
        body: opts.body,
        url: opts.url ?? '/',
        tag: opts.tag ?? `bathsafe-${crypto.randomUUID()}`,
        urgent: Boolean(opts.urgent),
      });

      await Promise.all(
        Array.from(unique.values()).map(async (sub) => {
          try {
            await webpush.sendNotification(sub.subscription, payload);
            delivered += 1;
          } catch (err: unknown) {
            const statusCode = (err as { statusCode?: number })?.statusCode;
            if (statusCode === 404 || statusCode === 410) {
              await repo.removePushSubscription(sub.endpoint, sub.userId, sub.phone);
            }
          }
        })
      );

      return delivered;
    } catch (err) {
      console.warn('[WebPush] Dispatch failed:', err);
      return 0;
    }
  };
}
