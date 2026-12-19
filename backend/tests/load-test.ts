import type http from 'node:http';
import { createApp } from '../src/handlers/app.js';
import { BathSafeService } from '../src/services/BathSafeService.js';
import { BathSafeNotificationService } from '../src/services/NotificationService.js';
import {
  InMemoryDynamoTestRepo,
  InMemoryEventBridgeDouble,
  MockCognitoAuthService,
  MockKmsEnvelopeCipher,
} from './helpers/awsTestDoubles.js';

const CONCURRENT_USERS = 1000;

async function main() {
  const repo = new InMemoryDynamoTestRepo(new MockKmsEnvelopeCipher());
  const scheduler = new InMemoryEventBridgeDouble();
  const mockAws = {
    sns: { send: async () => ({ MessageId: '1' }) } as never,
    ses: { send: async () => ({ MessageId: '1' }) } as never,
    polly: { send: async () => ({}) } as never,
    voice: { send: async () => ({}) } as never,
    translate: { send: async (c: { input: { Text: string } }) => ({ TranslatedText: c.input.Text }) } as never,
  };
  const notifier = new BathSafeNotificationService(repo, mockAws);
  const auth = new MockCognitoAuthService();
  const service = new BathSafeService(repo, scheduler, notifier, auth);

  const app = createApp(service, { auth, rateLimitMax: 100_000, authRateLimitMax: 100_000 });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', 2048, () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`[LoadTest] Seeding ${CONCURRENT_USERS} users...`);
  const users: Array<{ id: string; token: string }> = [];
  for (let i = 0; i < CONCURRENT_USERS; i++) {
    const id = `load-user-${i}`;
    await repo.createUser({
      id,
      name: `Elder ${i}`,
      email: `elder${i}@loadtest.local`,
      phone: `+9198000${String(i).padStart(5, '0')}`,
      role: 'elder',
      language: i % 2 === 0 ? 'en' : 'hi',
      elderMode: true,
      defaultDurationSec: 1200,
      graceDurationSec: 120,
      escalationIntervalSec: 180,
      familyStatusCode: `FC${String(i).padStart(6, '0')}`,
      createdAt: Date.now(),
    });
    users.push({ id, token: auth.issueTestToken(id) });
  }

  console.log(`[LoadTest] Firing ${CONCURRENT_USERS} concurrent user journeys (3,000 HTTP API requests)...`);
  const latencies: number[] = [];
  let failures = 0;
  const tStart = performance.now();

  const BATCH_SIZE = 100;
  for (let offset = 0; offset < users.length; offset += BATCH_SIZE) {
    const slice = users.slice(offset, offset + BATCH_SIZE);
    await Promise.all(
      slice.map(async (u) => {
        const reqStart = performance.now();
        try {
          const startRes = await fetch(`${baseUrl}/api/sessions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
            body: JSON.stringify({ durationSec: 900, isDemo: false }),
          });
          if (startRes.status !== 201) throw new Error(`Start HTTP ${startRes.status}`);
          const { session } = (await startRes.json()) as { session: { id: string } };

          const extRes = await fetch(`${baseUrl}/api/sessions/${session.id}/extend`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
            body: JSON.stringify({ extraSeconds: 600 }),
          });
          if (extRes.status !== 200) throw new Error(`Extend HTTP ${extRes.status}`);

          const compRes = await fetch(`${baseUrl}/api/sessions/${session.id}/complete`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${u.token}` },
          });
          if (compRes.status !== 200) throw new Error(`Complete HTTP ${compRes.status}`);
          const { session: done } = (await compRes.json()) as { session: { state: string } };
          if (done.state !== 'Closed') throw new Error(`Expected Closed, got ${done.state}`);
        } catch (err) {
          failures++;
          if (failures <= 5) console.error('[LoadTest] Error:', err);
        } finally {
          latencies.push(performance.now() - reqStart);
        }
      })
    );
  }

  const totalMs = performance.now() - tStart;
  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)];
  const p95 = latencies[Math.floor(latencies.length * 0.95)];
  const p99 = latencies[Math.floor(latencies.length * 0.99)];
  const rps = Math.round(((CONCURRENT_USERS * 3) / totalMs) * 1000);

  console.log('--------------------------------------------------');
  console.log(`Concurrent Users Tested : ${CONCURRENT_USERS}`);
  console.log(`Total HTTP Requests     : ${CONCURRENT_USERS * 3}`);
  console.log(`Failed Journeys         : ${failures}`);
  console.log(`Total Wall Time         : ${totalMs.toFixed(1)} ms`);
  console.log(`Throughput              : ${rps} req/sec`);
  console.log(`Journey p50 / p95 / p99 : ${p50.toFixed(1)} ms / ${p95.toFixed(1)} ms / ${p99.toFixed(1)} ms`);
  console.log('--------------------------------------------------');

  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (failures > 0) process.exit(1);
}

void main();
