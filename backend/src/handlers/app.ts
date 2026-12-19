import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  ackActionSchema,
  alexaIntentSchema,
  createContactSchema,
  deviceCoWebhookSchema,
  deviceControlSchema,
  deviceDoorWebhookSchema,
  deviceHeartbeatSchema,
  deviceSoundWebhookSchema,
  deviceTempWebhookSchema,
  doorSensorSchema,
  extendSessionSchema,
  forgotPasswordSchema,
  googleCallbackSchema,
  loginSchema,
  registerSchema,
  reorderContactsSchema,
  resetPasswordSchema,
  simulateCoSchema,
  simulateSoundSchema,
  simulateTempSchema,
  startSessionSchema,
  updateSettingsSchema,
  watchActionSchema,
} from '../domain/schemas.js';
import { AppError, type BathSafeService } from '../services/BathSafeService.js';
import type { AuthService } from '../services/CognitoAuthService.js';

export interface AuthenticatedRequest extends Request {
  authUserId?: string;
  rawBody?: string;
}

export interface CreateAppOptions {
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  authRateLimitMax?: number;
  auth: AuthService;
}

function validate<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new AppError(400, `${first.path.join('.') || 'body'}: ${first.message}`);
  }
  return result.data;
}

export function createApp(service: BathSafeService, opts: CreateAppOptions): express.Express {
  const app = express();

  app.set('trust proxy', 1);

  const isProdLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  app.use(
    helmet({
      hsts: isProdLambda,
      crossOriginOpenerPolicy: isProdLambda ? { policy: 'same-origin' } : false,
      originAgentCluster: isProdLambda,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          upgradeInsecureRequests: isProdLambda ? [] : null,
        },
      },
    })
  );

  app.use(
    cors({
      origin: process.env.BATHSAFE_CORS_ORIGIN
        ? process.env.BATHSAFE_CORS_ORIGIN.split(',')
        : true,
      credentials: false,
    })
  );

  app.use(
    express.json({
      limit: '64kb',
      verify: (req, _res, buf) => {
        (req as AuthenticatedRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  const clientKey = (req: Request) => {
    const fwd = req.header('x-forwarded-for');
    return req.ip || (fwd ? fwd.split(',')[0].trim() : '') || req.socket?.remoteAddress || 'unknown';
  };

  const apiLimiter = rateLimit({
    windowMs: opts.rateLimitWindowMs ?? 60_000,
    max: opts.rateLimitMax ?? 300,
    keyGenerator: clientKey,
    validate: { xForwardedForHeader: false, ip: false },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  });

  const authLimiter = rateLimit({
    windowMs: opts.rateLimitWindowMs ?? 60_000,
    max: opts.authRateLimitMax ?? 40,
    keyGenerator: clientKey,
    validate: { xForwardedForHeader: false, ip: false },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Try again shortly.' },
  });

  app.use('/api', apiLimiter);

  const requireAuth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    const cognitoSub = req.header('x-cognito-sub');
    if (cognitoSub && process.env.AWS_LAMBDA_FUNCTION_NAME) {
      req.authUserId = cognitoSub;
      return next();
    }
    const header = req.header('authorization');
    if (!header || !header.startsWith('Bearer ')) {
      return next(new AppError(401, 'Missing or invalid authorization token'));
    }
    const token = header.slice('Bearer '.length).trim();
    const verified = await opts.auth.verifyToken(token);
    if (!verified) {
      return next(new AppError(401, 'Invalid or expired Cognito token'));
    }
    req.authUserId = verified.bathsafeUserId;
    return next();
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'bathsafe-aws-api',
      timestamp: new Date().toISOString(),
    });
  });

  app.all('/api/voice/twiml', (req, res) => {
    const raw = typeof req.query.msg === 'string' ? req.query.msg : 'BathSafe safety check-in alert. Please confirm you are safe.';
    const safe = raw.replace(/[<>&"']/g, ' ').slice(0, 320);
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Aditi">${safe}</Say></Response>`);
  });

  app.get('/api/aws-efficiency', (_req, res) => {
    res.json(service.getAwsEfficiency());
  });

  app.get('/api/auth/config', (_req, res) => {
    res.json(service.getAuthConfig());
  });

  app.get('/api/auth/google/url', (req, res, next) => {
    try {
      const redirectUri = validate(z.string().trim().url().max(300), req.query.redirectUri);
      res.json({ url: service.getGoogleAuthUrl(redirectUri) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/google/callback', authLimiter, async (req, res, next) => {
    try {
      const body = validate(googleCallbackSchema, req.body);
      const out = await service.loginWithGoogleCode(body.code, body.redirectUri);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/forgot-password', authLimiter, async (req, res, next) => {
    try {
      const body = validate(forgotPasswordSchema, req.body);
      const out = await service.forgotPassword(body.email);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/reset-password', authLimiter, async (req, res, next) => {
    try {
      const body = validate(resetPasswordSchema, req.body);
      const out = await service.resetPassword(body.email, body.code, body.newPassword);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/register', authLimiter, async (req, res, next) => {
    try {
      const body = validate(registerSchema, req.body);
      const out = await service.registerUser(body);
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', authLimiter, async (req, res, next) => {
    try {
      const body = validate(loginSchema, req.body);
      const out = await service.loginUser(body.email, body.password);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/demo', authLimiter, async (_req, res, next) => {
    try {
      const out = await service.ensureDemoUser();
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/bootstrap', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await service.getBootstrap(req.authUserId!);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/live', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await service.getLiveSnapshot(req.authUserId!);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = await service.getProfile(req.authUserId!);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/me/settings', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(updateSettingsSchema, req.body);
      const user = await service.updateSettings(req.authUserId!, body);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/me/suggestion', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const suggestion = await service.getDurationSuggestion(req.authUserId!);
      res.json(suggestion);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/me/telemetry', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const telemetry = await service.getTelemetrySummary(req.authUserId!);
      res.json(telemetry);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/integrations/alexa', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(alexaIntentSchema, req.body);
      const out = await service.handleAlexaIntent(req.authUserId!, body.intent, body.durationSec);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/integrations/watch-action', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(watchActionSchema, req.body);
      const session = await service.handleWatchAction(req.authUserId!, body.action, body.durationSec);
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/integrations/door-sensor', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(doorSensorSchema, req.body);
      const out = await service.handleDoorSensorEvent(
        req.authUserId!,
        body.event,
        body.autoStartDurationSec
      );
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/sessions/history', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const sessions = await service.getSessionHistory(req.authUserId!);
      res.json({ sessions });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/contacts', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const contacts = await service.listContacts(req.authUserId!);
      res.json({ contacts });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/contacts', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(createContactSchema, req.body);
      const contact = await service.addContact(req.authUserId!, body);
      res.status(201).json({ contact });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/contacts/:id/opt-in', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const contactId = validate(z.string().uuid(), req.params.id);
      const contact = await service.confirmContactOptIn(req.authUserId!, contactId);
      res.json({ contact });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/contacts/:id/test-alert', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const contactId = validate(z.string().uuid(), req.params.id);
      const result = await service.sendTestAlertToContact(req.authUserId!, contactId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/contacts/reorder', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(reorderContactsSchema, req.body);
      const contacts = await service.reorderContacts(req.authUserId!, body.contactIds);
      res.json({ contacts });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/contacts/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const contactId = validate(z.string().uuid(), req.params.id);
      await service.deleteContact(req.authUserId!, contactId);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/sessions/active', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const session = await service.getActiveOrLatestSession(req.authUserId!);
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sessions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(startSessionSchema, req.body ?? {});
      const session = await service.startSession(req.authUserId!, body);
      res.status(201).json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sessions/:id/extend', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const sessionId = validate(z.string().uuid(), req.params.id);
      const body = validate(extendSessionSchema, req.body ?? {});
      const session = await service.extendSession(req.authUserId!, sessionId, body.extraSeconds);
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sessions/:id/complete', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const sessionId = validate(z.string().uuid(), req.params.id);
      const session = await service.completeSession(req.authUserId!, sessionId);
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/alerts', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const alerts = await service.listAlerts(req.authUserId!);
      res.json({ alerts });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/co-alarm/simulate', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(simulateCoSchema, req.body ?? {});
      const session = await service.triggerCoAlarm(
        req.authUserId!,
        'web_simulator',
        body.ppmReading ?? 185
      );
      res.status(201).json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/devices', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const devices = await service.listDevices(req.authUserId!);
      res.json({ devices });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/devices', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z
        .object({
          deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
          label: z.string().trim().min(2).max(80),
        })
        .strict();
      const body = validate(schema, req.body);
      const created = await service.registerDevice(req.authUserId!, body.deviceId, body.label);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/devices/:id/control', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const deviceId = validate(z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/), req.params.id);
      const body = validate(deviceControlSchema, req.body ?? {});
      const device = await service.controlDevice(req.authUserId!, deviceId, body);
      res.json({ device });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/devices/:id/rotate-secret', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const deviceId = validate(z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/), req.params.id);
      const rotated = await service.rotateDeviceSecret(req.authUserId!, deviceId);
      res.json(rotated);
    } catch (err) {
      next(err);
    }
  });

  const parseSignedDevice = (req: AuthenticatedRequest, bodyDeviceId: string) => {
    const deviceIdHeader = req.header('x-device-id');
    const timestampHeader = req.header('x-timestamp');
    const signatureHeader = req.header('x-signature');
    if (!deviceIdHeader || !timestampHeader || !signatureHeader) {
      throw new AppError(401, 'Missing device authentication headers');
    }
    if (bodyDeviceId !== deviceIdHeader) {
      throw new AppError(401, 'Device ID mismatch');
    }
    return {
      deviceId: bodyDeviceId,
      timestampSec: Number(timestampHeader),
      signatureHex: signatureHeader,
      rawBody: req.rawBody ?? JSON.stringify(req.body),
    };
  };

  app.post('/api/co-alarm/device', async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(deviceCoWebhookSchema, req.body);
      const signed = parseSignedDevice(req, body.deviceId);
      const session = await service.handleDeviceCoWebhook({
        ...signed,
        ppmReading: body.ppmReading,
      });
      res.status(201).json({ session, status: 'co_alarm_dispatched' });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sound-sensor/simulate', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(simulateSoundSchema, req.body ?? {});
      const out = await service.triggerSoundDistress(
        req.authUserId!,
        body.soundDb ?? 94,
        body.deviceId
      );
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sound-sensor/device', async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(deviceSoundWebhookSchema, req.body);
      const signed = parseSignedDevice(req, body.deviceId);
      const out = await service.handleDeviceSoundWebhook({
        ...signed,
        soundDb: body.soundDb,
        humanPresent: body.humanPresent,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/temp-sensor/simulate', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(simulateTempSchema, req.body ?? {});
      const out = await service.triggerHighTempAlert(
        req.authUserId!,
        body.temperatureC ?? 48,
        body.deviceId
      );
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/temp-sensor/device', async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(deviceTempWebhookSchema, req.body);
      const signed = parseSignedDevice(req, body.deviceId);
      const out = await service.handleDeviceTempWebhook({
        ...signed,
        temperatureC: body.temperatureC,
        humidityPct: body.humidityPct,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/door-sensor/device', async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(deviceDoorWebhookSchema, req.body);
      const signed = parseSignedDevice(req, body.deviceId);
      const out = await service.handleDeviceDoorWebhook({
        ...signed,
        event: body.event,
        ppmReading: body.ppmReading,
        soundDb: body.soundDb,
        humanPresent: body.humanPresent,
        autoStartDurationSec: body.autoStartDurationSec,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/devices/heartbeat', async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = validate(deviceHeartbeatSchema, req.body);
      const signed = parseSignedDevice(req, body.deviceId);
      const out = await service.handleDeviceHeartbeat({
        ...signed,
        pi: body.pi,
        ppmReading: body.ppmReading,
        soundDb: body.soundDb,
        temperatureC: body.temperatureC,
        humidityPct: body.humidityPct,
        humanPresent: body.humanPresent,
        doorState: body.doorState,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/ack/:token', async (req, res, next) => {
    try {
      const token = validate(z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/), req.params.token);
      const info = await service.getAckInfo(token);
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ack/:token', async (req, res, next) => {
    try {
      const token = validate(z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/), req.params.token);
      const body = validate(ackActionSchema, req.body);
      const out = await service.submitAckAction(token, body.action);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/family-status/:code', async (req, res, next) => {
    try {
      const code = validate(z.string().trim().min(4).max(16).regex(/^[A-Za-z0-9]+$/), req.params.code);
      const status = await service.getFamilyStatus(code);
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/push/vapid-key', async (_req, res, next) => {
    try {
      const keys = await service.getVapidPublicKey();
      res.json(keys);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/push/subscribe', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const sub = (req.body as { subscription?: { endpoint?: string; keys?: { p256dh: string; auth: string } } })?.subscription;
      if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
        throw new AppError(400, 'Valid Web Push subscription required');
      }
      const out = await service.subscribePush(req.authUserId!, sub as never);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    console.error('[BathSafe Error]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
