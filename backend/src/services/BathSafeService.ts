import crypto from 'node:crypto';
import {
  generateOpaqueToken,
  hashToken,
  verifyDeviceSignature,
} from '../domain/crypto.js';
import { normalizePhoneInput } from '../domain/schemas.js';
import {
  buildAllClearMessage,
  buildCoContactMessage,
  buildCoUserWarning,
  buildEmergencyFallbackMessage,
  buildFinalUnconfirmedMessage,
  buildOverdueMessage,
} from '../domain/messages.js';
import {
  InvalidTransitionError,
  transitionComplete,
  transitionEscalationStep,
  transitionExtend,
  transitionGraceExpired,
  transitionGraceReminder,
  transitionTimerExpired,
} from '../domain/sessionMachine.js';
import type {
  AckTokenRecord,
  AlertEvent,
  BathSession,
  DeviceCommand,
  DeviceRegistration,
  Language,
  TrustedContact,
  User,
} from '../domain/types.js';
import { OptimisticLockError, type StorageRepository } from '../repositories/StorageRepository.js';
import type { AuthService } from './CognitoAuthService.js';
import { awsEfficiency, type AwsEfficiencySnapshot } from './AwsEfficiencyTracker.js';
import type { NotificationService } from './NotificationService.js';
import type { ScheduledPayload, SchedulerService } from './SchedulerService.js';
import { generateVapidKeys } from './WebPushHelper.js';
import type webpushType from 'web-push';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface AuthResponse {
  token: string;
  user: User;
}

export class BathSafeService {
  private readonly baseUrl: string;
  private demoUserInflight: Promise<AuthResponse & { demoDevice: { deviceId: string; secret: string } }> | null = null;

  constructor(
    private readonly repo: StorageRepository,
    private readonly scheduler: SchedulerService,
    private readonly notifier: NotificationService,
    private readonly auth: AuthService,
    baseUrl = process.env.BATHSAFE_PUBLIC_URL ?? 'https://app.bathsafe.example.com'
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async registerUser(input: {
    name: string;
    email: string;
    phone: string;
    password: string;
    role: 'elder' | 'family_admin';
    language: Language;
    elderMode: boolean;
  }): Promise<AuthResponse> {
    const existing = await this.repo.getUserByEmail(input.email);
    if (existing) {
      throw new AppError(409, 'An account with this email already exists');
    }
    const user: User = {
      id: crypto.randomUUID(),
      name: input.name,
      email: input.email.toLowerCase(),
      phone: normalizePhoneInput(input.phone),
      role: input.role,
      language: input.language,
      elderMode: input.elderMode,
      defaultDurationSec: input.elderMode ? 1800 : 1200,
      graceDurationSec: 120,
      escalationIntervalSec: 180,
      familyStatusCode: crypto.randomBytes(4).toString('hex').toUpperCase(),
      mlConsent: false,
      emergencyNumber: '112',
      autoCallEmergency: true,
      autoStartRoutineTime: null,
      notifyContactsOnTimerComplete: true,
      createdAt: Date.now(),
    };
    const token = await this.auth.register({
      userId: user.id,
      email: user.email,
      password: input.password,
      name: user.name,
    });
    await this.repo.createUser(user);
    return { token, user };
  }

  async loginUser(email: string, password: string): Promise<AuthResponse> {
    const user = await this.repo.getUserByEmail(email);
    if (!user) {
      throw new AppError(401, 'Invalid email or password');
    }
    try {
      const token = await this.auth.login(email.toLowerCase(), password);
      return { token, user };
    } catch {
      throw new AppError(401, 'Invalid email or password');
    }
  }

  getAuthConfig(): { googleEnabled: boolean } {
    return { googleEnabled: this.auth.isGoogleEnabled() };
  }

  getGoogleAuthUrl(redirectUri: string): string {
    return this.auth.getGoogleAuthUrl(redirectUri);
  }

  async loginWithGoogleCode(code: string, redirectUri: string): Promise<AuthResponse> {
    const oauth = await this.auth.exchangeGoogleCode(code, redirectUri);
    let user = await this.repo.getUserByEmail(oauth.email);
    if (!user) {
      user = {
        id: oauth.sub || crypto.randomUUID(),
        name: oauth.name,
        email: oauth.email.toLowerCase(),
        phone: '+910000000000',
        role: 'elder',
        language: 'en',
        elderMode: true,
        defaultDurationSec: 1500,
        graceDurationSec: 120,
        escalationIntervalSec: 180,
        familyStatusCode: crypto.randomBytes(4).toString('hex').toUpperCase(),
        mlConsent: false,
        notifyContactsOnTimerComplete: true,
        createdAt: Date.now(),
      };
      await this.repo.createUser(user);
    }
    return { token: oauth.token, user };
  }

  async forgotPassword(email: string): Promise<{ destinationHint: string }> {
    const user = await this.repo.getUserByEmail(email);
    if (!user) {
      // Prevent user enumeration while keeping UX clear
      return { destinationHint: email };
    }
    return this.auth.forgotPassword(email);
  }

  async resetPassword(email: string, code: string, newPassword: string): Promise<{ ok: true }> {
    await this.auth.confirmForgotPassword(email, code, newPassword);
    return { ok: true };
  }

  async ensureDemoUser(): Promise<AuthResponse & { demoDevice: { deviceId: string; secret: string } }> {
    if (this.demoUserInflight) {
      return this.demoUserInflight;
    }
    this.demoUserInflight = this.ensureDemoUserInternal().finally(() => {
      this.demoUserInflight = null;
    });
    return this.demoUserInflight;
  }

  private async ensureDemoUserInternal(): Promise<AuthResponse & { demoDevice: { deviceId: string; secret: string } }> {
    const demoEmail = 'elder.demo@bathsafe.local';
    let user = await this.repo.getUserByEmail(demoEmail);
    if (!user) {
      const reg = await this.registerUser({
        name: 'Asha Devi',
        email: demoEmail,
        phone: '+919876543210',
        password: 'DemoPassword!2026',
        role: 'elder',
        language: 'en',
        elderMode: true,
      });
      user = reg.user;
      await this.repo.upsertContact({
        id: crypto.randomUUID(),
        userId: user.id,
        name: 'Rahul Sharma (Son)',
        email: 'rahul.family@bathsafe.local',
        phone: '+919811112233',
        priority: 1,
        language: 'en',
        optedIn: true,
        createdAt: Date.now(),
      });
      await this.repo.upsertContact({
        id: crypto.randomUUID(),
        userId: user.id,
        name: 'Meera Kapoor (Neighbour)',
        email: 'meera.neighbour@bathsafe.local',
        phone: '+919822223344',
        priority: 2,
        language: 'hi',
        optedIn: true,
        createdAt: Date.now(),
      });
    }

    const demoDeviceId = 'bathsafe-arduino-01';
    const demoSecret = process.env.BATHSAFE_DEMO_DEVICE_SECRET ?? 'bathsafe-arduino-demo-secret-2026';
    const existingDevice = await this.repo.getDevice(demoDeviceId);
    if (!existingDevice) {
      await this.repo.upsertDevice({
        deviceId: demoDeviceId,
        userId: user.id,
        label: 'Bathroom Door & CO Sensor Hub',
        secretHash: demoSecret,
        iotThingName: demoDeviceId,
        doorState: 'closed',
        doorArmed: true,
        coThresholdPpm: 70,
        pendingCommand: 'none',
        pendingCommandAt: null,
        lastSeenAt: null,
        lastPpm: 4,
        createdAt: Date.now(),
      });
    }

    const token = await this.auth.ensureDemoUser({
      userId: user.id,
      email: demoEmail,
      password: 'DemoPassword!2026',
      name: user.name,
    });

    return {
      token,
      user,
      demoDevice: { deviceId: demoDeviceId, secret: demoSecret },
    };
  }

  async getProfile(userId: string): Promise<User> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');
    return user;
  }

  async updateSettings(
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
  ): Promise<User> {
    const cleanPatch = {
      ...patch,
      ...(patch.email ? { email: patch.email.toLowerCase() } : {}),
      ...(patch.phone ? { phone: normalizePhoneInput(patch.phone) } : {}),
    };
    const updated = await this.repo.updateUserSettings(userId, cleanPatch);
    if (!updated) throw new AppError(404, 'User not found');
    return updated;
  }

  async listContacts(userId: string): Promise<TrustedContact[]> {
    return this.repo.listContacts(userId);
  }

  async addContact(
    userId: string,
    input: { name: string; email?: string; phone?: string; language: Language; notifyFirst?: boolean }
  ): Promise<TrustedContact> {
    const current = await this.repo.listContacts(userId);
    if (current.length >= 10) {
      throw new AppError(400, 'Maximum of 10 trusted contacts allowed');
    }
    const cleanEmail = (input.email ?? '').trim().toLowerCase();
    const cleanPhone = normalizePhoneInput(input.phone ?? '');
    if (!cleanEmail && !cleanPhone) {
      throw new AppError(400, 'Provide at least an email address or a phone number');
    }
    const placeFirst =
      input.notifyFirst === true ||
      (input.notifyFirst !== false &&
        current.length > 0 &&
        current.every((c) => c.email.endsWith('@bathsafe.local')));
    const draftContact: TrustedContact = {
      id: crypto.randomUUID(),
      userId,
      name: input.name,
      email: cleanEmail,
      phone: cleanPhone,
      priority: placeFirst ? 1 : current.length + 1,
      language: input.language,
      optedIn: true,
      createdAt: Date.now(),
    };
    const snsTopicArn = await this.notifier.provisionContactTopic(draftContact);
    const contact: TrustedContact = { ...draftContact, snsTopicArn };
    await this.repo.upsertContact(contact);
    if (placeFirst && current.length > 0) {
      await this.repo.reorderContacts(userId, [contact.id, ...current.map((c) => c.id)]);
    }
    return contact;
  }

  async confirmContactOptIn(userId: string, contactId: string): Promise<TrustedContact> {
    const updated = await this.repo.markContactOptIn(userId, contactId);
    if (!updated) throw new AppError(404, 'Contact not found');
    return updated;
  }

  async deleteContact(userId: string, contactId: string): Promise<void> {
    const deleted = await this.repo.deleteContact(userId, contactId);
    if (!deleted) throw new AppError(404, 'Contact not found');
  }

  async reorderContacts(userId: string, orderedIds: string[]): Promise<TrustedContact[]> {
    return this.repo.reorderContacts(userId, orderedIds);
  }

  async getActiveOrLatestSession(userId: string): Promise<BathSession | null> {
    return this.repo.getActiveOrLatestSession(userId);
  }

  async startSession(
    userId: string,
    opts: {
      durationSec?: number;
      graceDurationSec?: number;
      escalationIntervalSec?: number;
      isDemo: boolean;
      triggerSource?: BathSession['triggerSource'];
    }
  ): Promise<BathSession> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');

    const existing = await this.repo.getActiveOrLatestSession(userId);
    if (existing && existing.state !== 'Closed' && existing.state !== 'SafetyConfirmed') {
      return existing;
    }

    const now = Date.now();
    const durationSec = opts.durationSec ?? user.defaultDurationSec;
    const graceDurationSec = opts.graceDurationSec ?? (opts.isDemo ? 8 : user.graceDurationSec);
    const escalationIntervalSec = opts.escalationIntervalSec ?? (opts.isDemo ? 10 : user.escalationIntervalSec);
    const expiresAt = now + durationSec * 1000;

    const session: BathSession = {
      id: crypto.randomUUID(),
      userId: user.id,
      userName: user.name,
      state: 'Active',
      durationSec,
      graceDurationSec,
      escalationIntervalSec,
      startedAt: now,
      expiresAt,
      graceEndsAt: null,
      nextEscalationAt: null,
      closedAt: null,
      currentContactIndex: 0,
      version: 1,
      isDemo: opts.isDemo,
      coTriggered: false,
      coSource: 'none',
      coPpmReading: null,
      triggerSource: opts.triggerSource ?? 'manual',
      graceReminderCount: 0,
      emergencyDialedNumber: null,
      alertedContactIds: [],
      contactStates: {},
      acknowledgedByContactName: null,
      safetyConfirmedBy: null,
      scheduleTag: `active-1-${expiresAt}`,
    };

    await this.repo.createSession(session);
    await this.scheduler.schedule(
      { sessionId: session.id, kind: 'timer_expired', scheduleTag: session.scheduleTag },
      expiresAt
    );
    return session;
  }

  async extendSession(userId: string, sessionId: string, extraSeconds: number): Promise<BathSession> {
    const session = await this.repo.getSessionById(sessionId);
    if (!session || session.userId !== userId) {
      throw new AppError(404, 'Session not found');
    }
    try {
      const { session: next } = transitionExtend(session, extraSeconds, Date.now());
      await this.repo.updateSessionConditional(next, session.version);
      await this.scheduler.cancelForTag?.(session.id, session.scheduleTag);
      await this.scheduler.schedule(
        { sessionId: next.id, kind: 'timer_expired', scheduleTag: next.scheduleTag },
        next.expiresAt
      );
      return next;
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        throw new AppError(409, err.message);
      }
      if (err instanceof OptimisticLockError) {
        throw new AppError(409, 'Session was updated concurrently, please retry');
      }
      throw err;
    }
  }

  async completeSession(userId: string, sessionId: string): Promise<BathSession> {
    const session = await this.repo.getSessionById(sessionId);
    if (!session || session.userId !== userId) {
      throw new AppError(404, 'Session not found');
    }
    const { session: next, changed, needsAllClear } = transitionComplete(session, Date.now());
    if (!changed) return session;

    await this.repo.updateSessionConditional(next, session.version);
    await this.scheduler.cancelForTag?.(session.id, session.scheduleTag);

    if (needsAllClear) {
      const [user, contacts] = await Promise.all([
        this.repo.getUserById(userId),
        this.repo.listContacts(userId),
      ]);
      if (user) {
        const alertedSet = new Set(next.alertedContactIds);
        await Promise.all(
          contacts
            .filter((c) => alertedSet.has(c.id))
            .map((c) => this.notifier.sendAllClear(user, c, next.id, buildAllClearMessage(user.name, c.language)))
        );
      }
    }
    return next;
  }

  private async issueAckUrl(
    session: BathSession,
    contact: TrustedContact,
    purpose: 'overdue_ack' | 'co_ack'
  ): Promise<string> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const record: AckTokenRecord = {
      tokenHash,
      sessionId: session.id,
      userId: session.userId,
      contactId: contact.id,
      contactName: contact.name,
      purpose,
      actionTaken: 'none',
      expiresAt: Date.now() + 1000 * 60 * 60 * 6,
      createdAt: Date.now(),
      usedAt: null,
    };
    await this.repo.createAckToken(record);
    return `${this.baseUrl}/ack/${rawToken}`;
  }

  async handleScheduledEvent(payload: ScheduledPayload): Promise<void> {
    const session = await this.repo.getSessionById(payload.sessionId);
    if (!session) return;
    const user = await this.repo.getUserById(session.userId);
    if (!user) return;
    const now = Date.now();

    if (payload.kind === 'timer_expired') {
      const { session: next, changed } = transitionTimerExpired(session, payload.scheduleTag, now);
      if (!changed) return;
      try {
        await this.repo.updateSessionConditional(next, session.version);
      } catch (err) {
        if (err instanceof OptimisticLockError) return;
        throw err;
      }
      await this.notifier.sendUserReminder(user, next.id, 1);
      if (user.notifyContactsOnTimerComplete !== false) {
        const contacts = (await this.repo.listContacts(session.userId)).filter((c) => c.optedIn);
        if (contacts.length > 0) {
          await this.notifier.sendTimerCompletedContactAlerts(user, contacts, next.id);
        }
      }
      if (next.graceEndsAt) {
        await this.scheduler.schedule(
          { sessionId: next.id, kind: 'grace_expired', scheduleTag: next.scheduleTag },
          next.graceEndsAt
        );
        // Repeat user grace reminder notifications & ring again if not answered
        const repeatIntervalMs = next.isDemo ? 3500 : 25000;
        if (now + repeatIntervalMs < next.graceEndsAt - 500) {
          await this.scheduler.schedule(
            { sessionId: next.id, kind: 'grace_reminder', scheduleTag: next.scheduleTag },
            now + repeatIntervalMs
          );
        }
      }
      return;
    }

    if (payload.kind === 'grace_reminder') {
      const res = transitionGraceReminder(session, payload.scheduleTag, now);
      if (!res.shouldRemind) return;
      try {
        await this.repo.updateSessionConditional(res.session, session.version);
      } catch (err) {
        if (err instanceof OptimisticLockError) return;
        throw err;
      }
      await this.notifier.sendUserReminder(user, res.session.id, res.session.graceReminderCount ?? 2);
      const repeatIntervalMs = res.session.isDemo ? 3500 : 25000;
      if (res.session.graceEndsAt && now + repeatIntervalMs < res.session.graceEndsAt - 500) {
        await this.scheduler.schedule(
          { sessionId: res.session.id, kind: 'grace_reminder', scheduleTag: res.session.scheduleTag },
          now + repeatIntervalMs
        );
      }
      return;
    }

    if (payload.kind === 'grace_expired') {
      const contacts = await this.repo.listContacts(session.userId);
      const res = transitionGraceExpired(
        session,
        payload.scheduleTag,
        contacts,
        now,
        user.autoCallEmergency ?? true,
        user.emergencyNumber ?? '112'
      );
      if (!res.changed) return;
      try {
        await this.repo.updateSessionConditional(res.session, session.version);
      } catch (err) {
        if (err instanceof OptimisticLockError) return;
        throw err;
      }
      if (res.contactToAlert) {
        const isCoAlarm = res.session.state === 'CoAlarm';
        const ackUrl = await this.issueAckUrl(res.session, res.contactToAlert, isCoAlarm ? 'co_ack' : 'overdue_ack');
        const copy = isCoAlarm
          ? buildCoContactMessage(user.name, res.contactToAlert.language, ackUrl)
          : buildOverdueMessage(user.name, res.contactToAlert.language, ackUrl);
        await this.notifier.sendContactAlert({
          user,
          contact: res.contactToAlert,
          sessionId: res.session.id,
          kind: isCoAlarm ? 'co_alarm' : 'overdue',
          copy,
          ackUrl,
        });
        if (res.session.nextEscalationAt) {
          await this.scheduler.schedule(
            { sessionId: res.session.id, kind: 'escalation_step', scheduleTag: res.session.scheduleTag },
            res.session.nextEscalationAt
          );
        }
      } else if (res.triggeredEmergencyFallback) {
        const emergNum = user.emergencyNumber ?? '112';
        await this.notifier.sendEmergencyFallbackCall(
          user,
          emergNum,
          res.session.id,
          buildEmergencyFallbackMessage(user.name, emergNum, user.language)
        );
      } else if (res.becameUnconfirmed) {
        for (const c of contacts.filter((ct) => ct.optedIn)) {
          await this.notifier.sendFinalUnconfirmed(user, c, res.session.id, buildFinalUnconfirmedMessage(user.name, c.language));
        }
      }
      return;
    }

    if (payload.kind === 'escalation_step') {
      const contacts = await this.repo.listContacts(session.userId);
      const res = transitionEscalationStep(
        session,
        payload.scheduleTag,
        contacts,
        now,
        user.autoCallEmergency ?? true,
        user.emergencyNumber ?? '112'
      );
      if (!res.changed) return;
      try {
        await this.repo.updateSessionConditional(res.session, session.version);
      } catch (err) {
        if (err instanceof OptimisticLockError) return;
        throw err;
      }
      if (res.contactToAlert) {
        const isCoAlarm = res.session.state === 'CoAlarm';
        const ackUrl = await this.issueAckUrl(res.session, res.contactToAlert, isCoAlarm ? 'co_ack' : 'overdue_ack');
        const copy = isCoAlarm
          ? buildCoContactMessage(user.name, res.contactToAlert.language, ackUrl)
          : buildOverdueMessage(user.name, res.contactToAlert.language, ackUrl);
        await this.notifier.sendContactAlert({
          user,
          contact: res.contactToAlert,
          sessionId: res.session.id,
          kind: isCoAlarm ? 'co_alarm' : 'overdue',
          copy,
          ackUrl,
        });
        if (res.session.nextEscalationAt) {
          await this.scheduler.schedule(
            { sessionId: res.session.id, kind: 'escalation_step', scheduleTag: res.session.scheduleTag },
            res.session.nextEscalationAt
          );
        }
      } else if (res.triggeredEmergencyFallback) {
        const emergNum = user.emergencyNumber ?? '112';
        await this.notifier.sendEmergencyFallbackCall(
          user,
          emergNum,
          res.session.id,
          buildEmergencyFallbackMessage(user.name, emergNum, user.language)
        );
        for (const c of contacts.filter((ct) => ct.optedIn)) {
          await this.notifier.sendFinalUnconfirmed(
            user,
            c,
            res.session.id,
            buildEmergencyFallbackMessage(user.name, emergNum, c.language)
          );
        }
      } else if (res.becameUnconfirmed) {
        for (const c of contacts.filter((ct) => ct.optedIn)) {
          await this.notifier.sendFinalUnconfirmed(
            user,
            c,
            res.session.id,
            buildFinalUnconfirmedMessage(user.name, c.language)
          );
        }
      }
    }
  }

  async getAckInfo(rawToken: string): Promise<{
    valid: boolean;
    expired: boolean;
    userName: string;
    contactName: string;
    sessionState: string;
    purpose: string;
    actionTaken: string;
    coTriggered: boolean;
  }> {
    const tokenHash = hashToken(rawToken);
    const rec = await this.repo.getAckTokenByHash(tokenHash);
    if (!rec) {
      throw new AppError(404, 'Acknowledgement link is invalid');
    }
    const session = await this.repo.getSessionById(rec.sessionId);
    if (!session) {
      throw new AppError(404, 'Session no longer exists');
    }
    const expired = Date.now() > rec.expiresAt;
    return {
      valid: !expired,
      expired,
      userName: session.userName,
      contactName: rec.contactName,
      sessionState: session.state,
      purpose: rec.purpose,
      actionTaken: rec.actionTaken,
      coTriggered: session.coTriggered,
    };
  }

  async submitAckAction(
    rawToken: string,
    action: 'checking' | 'confirmed'
  ): Promise<{ session: BathSession; actionTaken: string }> {
    const tokenHash = hashToken(rawToken);
    const rec = await this.repo.getAckTokenByHash(tokenHash);
    if (!rec) {
      throw new AppError(404, 'Acknowledgement link is invalid');
    }
    if (Date.now() > rec.expiresAt) {
      throw new AppError(410, 'Acknowledgement link has expired');
    }
    const session = await this.repo.getSessionById(rec.sessionId);
    if (!session) {
      throw new AppError(404, 'Session not found');
    }

    const nextContactStates = { ...session.contactStates };
    nextContactStates[rec.contactId] =
      action === 'confirmed' ? 'SafetyConfirmed' : 'ContactChecking';

    const nextVersion = session.version + 1;
    const nextState = action === 'confirmed' ? 'SafetyConfirmed' : session.state;
    const updatedSession: BathSession = {
      ...session,
      state: nextState,
      contactStates: nextContactStates,
      acknowledgedByContactName: rec.contactName,
      safetyConfirmedBy: action === 'confirmed' ? rec.contactName : session.safetyConfirmedBy,
      nextEscalationAt: null,
      version: nextVersion,
      scheduleTag: `ack-${action}-${nextVersion}`,
    };

    await this.repo.updateSessionConditional(updatedSession, session.version);
    rec.actionTaken = action;
    rec.usedAt = Date.now();
    await this.repo.updateAckToken(rec);

    return { session: updatedSession, actionTaken: action };
  }

  async triggerCoAlarm(
    userId: string,
    source: BathSession['coSource'],
    ppmReading: number | null = 150
  ): Promise<BathSession> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');

    const now = Date.now();
    const contacts = (await this.repo.listContacts(userId))
      .filter((c) => c.optedIn)
      .sort((a, b) => a.priority - b.priority);
    let session = await this.repo.getActiveOrLatestSession(userId);

    const existingAlerted = session ? session.alertedContactIds : [];
    const firstContact = contacts.find((c) => !existingAlerted.includes(c.id)) ?? contacts[0] ?? null;
    const hasMoreContacts = firstContact ? contacts.some((c) => c.id !== firstContact.id && !existingAlerted.includes(c.id)) : false;
    const intervalSec = Math.max(user.escalationIntervalSec || 180, 15);
    const nextEscAt = hasMoreContacts ? now + intervalSec * 1000 : null;
    const firstContactIdx = firstContact ? Math.max(0, contacts.findIndex((c) => c.id === firstContact.id)) : 0;

    if (!session || session.state === 'Closed' || session.state === 'SafetyConfirmed') {
      const nextVersion = 1;
      const tag = `co-alarm-${nextVersion}-${now}`;
      session = {
        id: crypto.randomUUID(),
        userId: user.id,
        userName: user.name,
        state: 'CoAlarm',
        durationSec: 0,
        graceDurationSec: 0,
        escalationIntervalSec: intervalSec,
        startedAt: now,
        expiresAt: now,
        graceEndsAt: null,
        nextEscalationAt: nextEscAt,
        closedAt: null,
        currentContactIndex: firstContactIdx,
        version: nextVersion,
        isDemo: false,
        coTriggered: true,
        coSource: source,
        coPpmReading: ppmReading,
        alertedContactIds: firstContact ? [firstContact.id] : [],
        contactStates: firstContact ? { [firstContact.id]: 'Sent' } : {},
        acknowledgedByContactName: null,
        safetyConfirmedBy: null,
        scheduleTag: tag,
      };
      await this.repo.createSession(session);
    } else {
      const nextVersion = session.version + 1;
      const tag = `co-alarm-${nextVersion}-${now}`;
      const updated: BathSession = {
        ...session,
        state: 'CoAlarm',
        coTriggered: true,
        coSource: source,
        coPpmReading: ppmReading,
        expiresAt: now,
        graceEndsAt: null,
        escalationIntervalSec: Math.max(session.escalationIntervalSec || intervalSec, 15),
        currentContactIndex: firstContactIdx,
        nextEscalationAt: nextEscAt,
        alertedContactIds: firstContact
          ? Array.from(new Set([...session.alertedContactIds, firstContact.id]))
          : session.alertedContactIds,
        contactStates: firstContact
          ? { ...session.contactStates, [firstContact.id]: 'Sent' }
          : session.contactStates,
        version: nextVersion,
        scheduleTag: tag,
      };
      await this.repo.updateSessionConditional(updated, session.version);
      await this.scheduler.cancelForTag?.(session.id, session.scheduleTag);
      session = updated;
    }

    await this.notifier.sendUserCoWarning(user, session.id, buildCoUserWarning(user.language));
    if (firstContact) {
      const ackUrl = await this.issueAckUrl(session, firstContact, 'co_ack');
      const copy = buildCoContactMessage(user.name, firstContact.language, ackUrl);
      await this.notifier.sendContactAlert({
        user,
        contact: firstContact,
        sessionId: session.id,
        kind: 'co_alarm',
        copy,
        ackUrl,
      });
    }
    if (session.nextEscalationAt) {
      await this.scheduler.schedule(
        { sessionId: session.id, kind: 'escalation_step', scheduleTag: session.scheduleTag },
        session.nextEscalationAt
      );
    }

    return session;
  }

  async getFamilyStatus(familyCode: string): Promise<{
    userName: string;
    status: 'NoneToday' | BathSession['state'];
    updatedAt: number | null;
    coTriggered: boolean;
    acknowledgedBy: string | null;
  }> {
    const user = await this.repo.getUserByFamilyCode(familyCode.trim().toUpperCase());
    if (!user) throw new AppError(404, 'Family status code not found');

    const latest = await this.repo.getActiveOrLatestSession(user.id);
    if (!latest) {
      return {
        userName: user.name,
        status: 'NoneToday',
        updatedAt: null,
        coTriggered: false,
        acknowledgedBy: null,
      };
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    if (latest.startedAt < startOfToday.getTime() && latest.state === 'Closed') {
      return {
        userName: user.name,
        status: 'NoneToday',
        updatedAt: null,
        coTriggered: false,
        acknowledgedBy: null,
      };
    }

    return {
      userName: user.name,
      status: latest.state,
      updatedAt: latest.closedAt ?? latest.startedAt,
      coTriggered: latest.coTriggered,
      acknowledgedBy: latest.safetyConfirmedBy ?? latest.acknowledgedByContactName,
    };
  }

  async listAlerts(userId: string): Promise<AlertEvent[]> {
    return this.repo.listAlertsForUser(userId, 50);
  }

  async getSessionHistory(userId: string): Promise<BathSession[]> {
    return this.repo.listSessionsForUser(userId, 20);
  }

  /**
   * Blueprint Page 8: With user consent, learn usual bathing duration from completed sessions
   * and suggest an optional duration update (user must approve; never blocks alerts/CO).
   */
  async getDurationSuggestion(userId: string): Promise<{
    consented: boolean;
    sampleCount: number;
    suggestedDurationSec: number | null;
    reason: string;
  }> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');
    if (!user.mlConsent) {
      return {
        consented: false,
        sampleCount: 0,
        suggestedDurationSec: null,
        reason: 'Enable routine personalization consent in Settings to receive duration suggestions.',
      };
    }
    const history = await this.repo.listSessionsForUser(userId, 20);
    const completed = history.filter(
      (s) => s.state === 'Closed' && !s.isDemo && !s.coTriggered && s.closedAt && s.closedAt > s.startedAt
    );
    if (completed.length < 3) {
      return {
        consented: true,
        sampleCount: completed.length,
        suggestedDurationSec: null,
        reason: `Need at least 3 completed normal sessions to compute a routine baseline (${completed.length}/3 recorded).`,
      };
    }
    const durationsSec = completed.map((s) => Math.max(300, Math.round((s.closedAt! - s.startedAt) / 1000)));
    const avg = durationsSec.reduce((a, b) => a + b, 0) / durationsSec.length;
    // Add a safe 5-minute buffer rounded to nearest 5 minutes (300s)
    const suggested = Math.min(3600, Math.max(900, Math.ceil((avg + 300) / 300) * 300));
    return {
      consented: true,
      sampleCount: completed.length,
      suggestedDurationSec: suggested,
      reason: `Based on ${completed.length} completed baths (avg ${Math.round(avg / 60)} min + 5 min safety buffer).`,
    };
  }

  async registerDevice(userId: string, deviceId: string, label: string): Promise<{ deviceId: string; secret: string }> {
    const secret = crypto.randomBytes(24).toString('hex');
    const reg: DeviceRegistration = {
      deviceId,
      userId,
      label,
      secretHash: secret,
      iotThingName: deviceId,
      doorState: 'closed',
      doorArmed: true,
      humanSensorArmed: true,
      humanPresent: false,
      lastHumanAt: null,
      soundArmed: true,
      soundThresholdDb: 82,
      lastSoundDb: 38,
      tempArmed: true,
      tempThresholdC: 42,
      lastTempC: 27,
      lastHumidityPct: 54,
      lastTempAlertAt: null,
      coThresholdPpm: 70,
      pendingCommand: 'none',
      pendingCommandAt: null,
      lastSeenAt: null,
      lastPpm: 4,
      createdAt: Date.now(),
    };
    await this.repo.upsertDevice(reg);
    return { deviceId, secret };
  }

  async listDevices(userId: string): Promise<Array<Omit<DeviceRegistration, 'secretHash'>>> {
    const devs = await this.repo.listDevicesForUser(userId);
    return devs.map(({ secretHash: _s, ...rest }) => ({
      doorState: 'unknown' as const,
      doorArmed: true,
      humanSensorArmed: true,
      humanPresent: false,
      lastHumanAt: null,
      soundArmed: true,
      soundThresholdDb: 82,
      lastSoundDb: 38,
      tempArmed: true,
      tempThresholdC: 42,
      lastTempC: null,
      lastHumidityPct: null,
      lastTempAlertAt: null,
      coThresholdPpm: 70,
      pendingCommand: 'none' as const,
      pendingCommandAt: null,
      ...rest,
    }));
  }

  async controlDevice(
    userId: string,
    deviceId: string,
    patch: {
      doorArmed?: boolean;
      humanSensorArmed?: boolean;
      soundArmed?: boolean;
      soundThresholdDb?: number;
      tempArmed?: boolean;
      tempThresholdC?: number;
      coThresholdPpm?: number;
      command?: DeviceCommand;
    }
  ): Promise<Omit<DeviceRegistration, 'secretHash'>> {
    const device = await this.repo.getDevice(deviceId);
    if (!device || device.userId !== userId) {
      throw new AppError(404, 'Hardware device not found');
    }
    if (patch.doorArmed !== undefined) device.doorArmed = patch.doorArmed;
    if (patch.humanSensorArmed !== undefined) device.humanSensorArmed = patch.humanSensorArmed;
    if (patch.soundArmed !== undefined) device.soundArmed = patch.soundArmed;
    if (patch.soundThresholdDb !== undefined) device.soundThresholdDb = patch.soundThresholdDb;
    if (patch.tempArmed !== undefined) device.tempArmed = patch.tempArmed;
    if (patch.tempThresholdC !== undefined) device.tempThresholdC = patch.tempThresholdC;
    if (patch.coThresholdPpm !== undefined) device.coThresholdPpm = patch.coThresholdPpm;
    if (patch.command !== undefined) {
      device.pendingCommand = patch.command;
      device.pendingCommandAt = patch.command === 'none' ? null : Date.now();
    }
    await this.repo.upsertDevice(device);
    const { secretHash: _s, ...publicDevice } = device;
    return publicDevice;
  }

  async rotateDeviceSecret(userId: string, deviceId: string): Promise<{ deviceId: string; secret: string }> {
    const device = await this.repo.getDevice(deviceId);
    if (!device || device.userId !== userId) {
      throw new AppError(404, 'Hardware device not found');
    }
    const secret = crypto.randomBytes(24).toString('hex');
    device.secretHash = secret;
    await this.repo.upsertDevice(device);
    return { deviceId, secret };
  }

  private async verifyAuthorizedDevice(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
  }): Promise<DeviceRegistration> {
    const device = await this.repo.getDevice(opts.deviceId);
    if (!device) {
      throw new AppError(404, 'Unknown Arduino/ESP32 device ID');
    }
    const valid = verifyDeviceSignature(
      opts.deviceId,
      opts.timestampSec,
      opts.rawBody,
      opts.signatureHex,
      device.secretHash
    );
    if (!valid) {
      throw new AppError(401, 'Invalid or expired device HMAC signature');
    }
    return device;
  }

  async handleDeviceCoWebhook(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
    ppmReading: number;
  }): Promise<BathSession> {
    const device = await this.verifyAuthorizedDevice(opts);
    device.lastSeenAt = Date.now();
    device.lastPpm = opts.ppmReading;
    await this.repo.upsertDevice(device);

    return this.triggerCoAlarm(device.userId, 'arduino_webhook', opts.ppmReading);
  }

  /**
   * Hardware Magnetic Reed / PIR Smart Door Sensor webhook (HMAC-SHA256 authenticated).
   * Respects app-controlled `doorArmed` setting before auto-starting timer sessions.
   */
  async handleDeviceDoorWebhook(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
    event: 'entered' | 'exited';
    ppmReading?: number;
    soundDb?: number;
    humanPresent?: boolean;
    autoStartDurationSec?: number;
  }): Promise<{
    ok: true;
    doorArmed: boolean;
    humanSensorArmed: boolean;
    humanPresent: boolean;
    coThresholdPpm: number;
    command: DeviceCommand;
    session: BathSession | null;
    message: string;
  }> {
    const device = await this.verifyAuthorizedDevice(opts);
    const now = Date.now();
    device.lastSeenAt = now;
    device.doorState = opts.event === 'entered' ? 'open' : 'closed';
    if (opts.ppmReading !== undefined) device.lastPpm = opts.ppmReading;
    if (opts.soundDb !== undefined) device.lastSoundDb = opts.soundDb;
    const detectedHuman = opts.humanPresent ?? (opts.event === 'entered');
    device.humanPresent = detectedHuman;
    if (detectedHuman) device.lastHumanAt = now;

    const command = device.pendingCommand ?? 'none';
    device.pendingCommand = 'none';
    device.pendingCommandAt = null;
    await this.repo.upsertDevice(device);

    const doorArmed = device.doorArmed ?? true;
    const humanSensorArmed = device.humanSensorArmed ?? true;
    const coThresholdPpm = device.coThresholdPpm ?? 70;

    if (!doorArmed) {
      return {
        ok: true,
        doorArmed,
        humanSensorArmed,
        humanPresent: detectedHuman,
        coThresholdPpm,
        command,
        session: await this.repo.getActiveOrLatestSession(device.userId),
        message: 'Door sensor is currently disarmed from the BathSafe app.',
      };
    }

    if (humanSensorArmed && opts.event === 'entered' && opts.humanPresent === false) {
      return {
        ok: true,
        doorArmed,
        humanSensorArmed,
        humanPresent: false,
        coThresholdPpm,
        command,
        session: await this.repo.getActiveOrLatestSession(device.userId),
        message: 'Door opened without human entry detected — skipped timer auto-start.',
      };
    }

    const result = await this.handleDoorSensorEvent(
      device.userId,
      opts.event,
      opts.autoStartDurationSec
    );
    return {
      ok: true,
      doorArmed,
      humanSensorArmed,
      humanPresent: detectedHuman,
      coThresholdPpm,
      command,
      session: result.session,
      message: result.message,
    };
  }

  async triggerSoundDistress(
    userId: string,
    soundDb: number,
    deviceId?: string
  ): Promise<{ session: BathSession | null; message: string }> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');

    const now = Date.now();
    const devs = await this.repo.listDevicesForUser(userId);
    const dev = (deviceId ? devs.find((d) => d.deviceId === deviceId) : devs[0]) ?? null;
    if (dev) {
      dev.lastSeenAt = now;
      dev.lastSoundDb = soundDb;
      await this.repo.upsertDevice(dev);
    }

    const session = await this.repo.getActiveOrLatestSession(userId);
    const refSessionId = session?.id ?? `sound-${now}`;
    const soundLabel = `${Math.round(soundDb)} dB`;

    const contacts = (await this.repo.listContacts(userId))
      .filter((c) => c.optedIn)
      .sort((a, b) => a.priority - b.priority);

    await this.notifier.sendUserSensorAlert(
      user,
      refSessionId,
      `Sound Sensor Alert (${soundLabel})`,
      `Bathroom sound spike (${soundLabel}) detected — email alert dispatched to trusted contacts (timer unchanged).`,
      'reminder',
      false
    );

    await Promise.all(
      contacts.map((c) => this.notifier.sendSoundEmailAlert(user, c, refSessionId, soundLabel))
    );

    return {
      session,
      message: `Sound spike (${soundLabel}) recorded — email alert sent to trusted contacts (timer unchanged).`,
    };
  }

  async triggerHighTempAlert(
    userId: string,
    temperatureC: number,
    deviceId?: string,
    humidityPct?: number
  ): Promise<{ session: BathSession | null; stoppedTimer: boolean; message: string }> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');

    const now = Date.now();
    const devs = await this.repo.listDevicesForUser(userId);
    const dev = (deviceId ? devs.find((d) => d.deviceId === deviceId) : devs[0]) ?? null;
    if (dev) {
      dev.lastSeenAt = now;
      dev.lastTempC = temperatureC;
      if (humidityPct !== undefined) dev.lastHumidityPct = humidityPct;
      dev.lastTempAlertAt = now;
      await this.repo.upsertDevice(dev);
    }

    let session = await this.repo.getActiveOrLatestSession(userId);
    let stoppedTimer = false;
    if (session && session.state !== 'Closed' && session.state !== 'SafetyConfirmed') {
      const { session: closed, changed } = transitionComplete(session, now);
      if (changed) {
        const closedTemp: BathSession = { ...closed, triggerSource: 'temp_sensor' };
        await this.repo.updateSessionConditional(closedTemp, session.version);
        await this.scheduler.cancelForTag?.(session.id, session.scheduleTag);
        session = closedTemp;
        stoppedTimer = true;
      }
    }

    const contacts = (await this.repo.listContacts(userId))
      .filter((c) => c.optedIn)
      .sort((a, b) => a.priority - b.priority);
    const refSessionId = session?.id ?? `temp-${now}`;

    await this.notifier.sendUserSensorAlert(
      user,
      refSessionId,
      `[HIGH TEMP ${temperatureC.toFixed(1)}°C] Bath Timer Stopped`,
      `High temperature (${temperatureC.toFixed(1)}°C) detected — bath timer stopped and email + voice call dispatched to emergency contacts.`,
      'overdue',
      true
    );

    await Promise.all(
      contacts.map(async (c) => {
        const ackUrl = session ? await this.issueAckUrl(session, c, 'overdue_ack') : this.baseUrl;
        await this.notifier.sendHighTempContactAlert({
          user,
          contact: c,
          sessionId: refSessionId,
          temperatureC,
          ackUrl,
        });
      })
    );

    return {
      session,
      stoppedTimer,
      message: `High temperature (${temperatureC.toFixed(1)}°C) alert: ${stoppedTimer ? 'bath timer stopped and ' : ''}email + voice call dispatched to emergency contacts.`,
    };
  }

  async handleDeviceTempWebhook(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
    temperatureC: number;
    humidityPct?: number;
  }): Promise<{ ok: true; triggered: boolean; tempArmed: boolean; tempThresholdC: number; stoppedTimer: boolean; message: string }> {
    const device = await this.verifyAuthorizedDevice(opts);
    const now = Date.now();
    device.lastSeenAt = now;
    device.lastTempC = opts.temperatureC;
    if (opts.humidityPct !== undefined) device.lastHumidityPct = opts.humidityPct;
    await this.repo.upsertDevice(device);

    const tempArmed = device.tempArmed ?? true;
    const tempThresholdC = device.tempThresholdC ?? 42;
    if (!tempArmed || opts.temperatureC < tempThresholdC) {
      return {
        ok: true,
        triggered: false,
        tempArmed,
        tempThresholdC,
        stoppedTimer: false,
        message: !tempArmed
          ? 'Temperature sensor is disarmed.'
          : `Temperature (${opts.temperatureC.toFixed(1)}°C) is below ${tempThresholdC}°C threshold.`,
      };
    }

    const res = await this.triggerHighTempAlert(
      device.userId,
      opts.temperatureC,
      device.deviceId,
      opts.humidityPct
    );
    return {
      ok: true,
      triggered: true,
      tempArmed,
      tempThresholdC,
      stoppedTimer: res.stoppedTimer,
      message: res.message,
    };
  }

  async handleDeviceSoundWebhook(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
    soundDb: number;
    humanPresent?: boolean;
  }): Promise<{ ok: true; triggered: boolean; soundArmed: boolean; soundThresholdDb: number; message: string }> {
    const device = await this.verifyAuthorizedDevice(opts);
    const now = Date.now();
    device.lastSeenAt = now;
    device.lastSoundDb = opts.soundDb;
    if (opts.humanPresent !== undefined) {
      device.humanPresent = opts.humanPresent;
      if (opts.humanPresent) device.lastHumanAt = now;
    }
    await this.repo.upsertDevice(device);

    const soundArmed = device.soundArmed ?? true;
    const soundThresholdDb = device.soundThresholdDb ?? 82;
    if (!soundArmed || opts.soundDb < soundThresholdDb) {
      return {
        ok: true,
        triggered: false,
        soundArmed,
        soundThresholdDb,
        message: !soundArmed
          ? 'Sound detector is disarmed.'
          : `Sound reading (${Math.round(opts.soundDb)} dB) is below ${soundThresholdDb} dB threshold.`,
      };
    }

    const res = await this.triggerSoundDistress(device.userId, opts.soundDb, device.deviceId);
    return { ok: true, triggered: true, soundArmed, soundThresholdDb, message: res.message };
  }

  /**
   * Hardware Telemetry Heartbeat & App -> Hardware Command Poll (HMAC-SHA256 authenticated).
   * Pushes live PPM, sound dB, temperature, human occupancy, Pi telemetry & door state up to cloud and returns app commands.
   */
  async handleDeviceHeartbeat(opts: {
    deviceId: string;
    timestampSec: number;
    signatureHex: string;
    rawBody: string;
    ppmReading?: number;
    soundDb?: number;
    temperatureC?: number;
    humidityPct?: number;
    humanPresent?: boolean;
    doorState?: 'open' | 'closed' | 'unknown';
    pi?: {
      temperatureC?: number | null;
      humidityPct?: number | null;
      distanceCm?: number | null;
      motion?: boolean;
      push?: boolean;
      event?: { id: string; kind: 'entered' | 'exited' | 'noise' | 'noise_test' | 'co_test' | 'co_reset' };
    };
  }): Promise<{
    ok: true;
    doorArmed: boolean;
    humanSensorArmed: boolean;
    soundArmed: boolean;
    soundThresholdDb: number;
    tempArmed: boolean;
    tempThresholdC: number;
    coThresholdPpm: number;
    command: DeviceCommand;
    piVersion?: number;
    pushSent?: number;
  }> {
    const device = await this.verifyAuthorizedDevice(opts);
    const now = Date.now();
    device.lastSeenAt = now;
    if (opts.ppmReading !== undefined) device.lastPpm = opts.ppmReading;
    if (opts.soundDb !== undefined) device.lastSoundDb = opts.soundDb;

    const incomingTempC =
      opts.temperatureC ?? (opts.pi?.temperatureC !== null && opts.pi?.temperatureC !== undefined ? opts.pi.temperatureC : undefined);
    const incomingHumidityPct =
      opts.humidityPct ?? (opts.pi?.humidityPct !== null && opts.pi?.humidityPct !== undefined ? opts.pi.humidityPct : undefined);
    if (incomingTempC !== undefined) device.lastTempC = incomingTempC;
    if (incomingHumidityPct !== undefined) device.lastHumidityPct = incomingHumidityPct;

    const motionHuman = opts.humanPresent ?? opts.pi?.motion;
    if (motionHuman !== undefined) {
      device.humanPresent = motionHuman;
      if (motionHuman) device.lastHumanAt = now;
    }
    if (opts.doorState !== undefined) device.doorState = opts.doorState;

    let pushSent = 0;
    let piEventToRun: { id: string; kind: 'entered' | 'exited' | 'noise' | 'noise_test' | 'co_test' | 'co_reset' } | null = null;
    if (opts.pi) {
      const prevEvents = device.pi?.events ?? [];
      let nextEvents = prevEvents;
      if (opts.pi.event) {
        const dup = prevEvents.some((e) => e.id === opts.pi!.event!.id);
        if (!dup) {
          piEventToRun = opts.pi.event;
          const labelMap: Record<string, string> = {
            entered: 'Occupancy entered detected',
            exited: 'Bathroom exit / empty detected',
            noise: 'Acoustic distress detected',
            noise_test: 'Sound alert test triggered',
            co_test: 'CO hazard alarm triggered',
            co_reset: 'CO alarm reset on unit',
          };
          nextEvents = [
            {
              id: opts.pi.event.id,
              kind: opts.pi.event.kind,
              message: labelMap[opts.pi.event.kind] ?? opts.pi.event.kind,
              at: now,
            },
            ...prevEvents,
          ].slice(0, 12);
        }
      }
      device.pi = {
        temperatureC: opts.pi.temperatureC ?? device.pi?.temperatureC ?? null,
        humidityPct: opts.pi.humidityPct ?? device.pi?.humidityPct ?? null,
        distanceCm: opts.pi.distanceCm ?? device.pi?.distanceCm ?? null,
        motion: opts.pi.motion ?? device.pi?.motion ?? false,
        events: nextEvents,
      };
    }

    const command = device.pendingCommand ?? 'none';
    device.pendingCommand = 'none';
    device.pendingCommandAt = null;
    const prevTempAlertAt = device.lastTempAlertAt ?? null;
    await this.repo.upsertDevice(device);

    const doorArmed = device.doorArmed ?? true;
    const soundArmed = device.soundArmed ?? true;
    const tempArmed = device.tempArmed ?? true;
    const soundThresholdDb = device.soundThresholdDb ?? 82;
    const tempThresholdC = device.tempThresholdC ?? 42;
    const coThresholdPpm = device.coThresholdPpm ?? 70;

    if (piEventToRun) {
      if (piEventToRun.kind === 'co_test') {
        await this.triggerCoAlarm(device.userId, 'pi_gateway', opts.ppmReading ?? 150);
        pushSent = 1;
      } else if ((piEventToRun.kind === 'entered' || piEventToRun.kind === 'exited') && doorArmed) {
        await this.handleDoorSensorEvent(device.userId, piEventToRun.kind);
      } else if ((piEventToRun.kind === 'noise' || piEventToRun.kind === 'noise_test') && soundArmed) {
        await this.triggerSoundDistress(device.userId, opts.soundDb ?? 88, device.deviceId);
        pushSent = 1;
      }
    }

    if (
      tempArmed &&
      incomingTempC !== undefined &&
      incomingTempC >= tempThresholdC &&
      (!prevTempAlertAt || now - prevTempAlertAt > 120_000)
    ) {
      await this.triggerHighTempAlert(device.userId, incomingTempC, device.deviceId, incomingHumidityPct);
      pushSent = 1;
    }

    return {
      ok: true,
      doorArmed,
      humanSensorArmed: device.humanSensorArmed ?? true,
      soundArmed,
      soundThresholdDb,
      tempArmed,
      tempThresholdC,
      coThresholdPpm,
      command,
      ...(opts.pi ? { piVersion: 1, pushSent } : {}),
    };
  }

  /**
   * AWS IoT Core Rule trigger (MQTT X.509 certificate-authenticated device message).
   */
  async handleIotCoreCoEvent(opts: { deviceId: string; ppmReading: number }): Promise<BathSession> {
    const device = await this.repo.getDevice(opts.deviceId);
    if (!device) {
      throw new AppError(404, 'Unknown AWS IoT Thing device ID');
    }
    device.lastSeenAt = Date.now();
    device.lastPpm = opts.ppmReading;
    await this.repo.upsertDevice(device);
    return this.triggerCoAlarm(device.userId, 'aws_iot_core', opts.ppmReading);
  }

  /**
   * Blueprint Page 5: Alexa Skill Lambda Integration ("Alexa, tell BathSafe I'm done / start my bath")
   * Adds a voice route without ever replacing phone timers or contact alerts.
   */
  async handleAlexaIntent(
    userId: string,
    intent: 'StartBathIntent' | 'CompleteBathIntent' | 'ExtendBathIntent',
    durationSec?: number
  ): Promise<{ speech: string; session: BathSession | null }> {
    const active = await this.repo.getActiveOrLatestSession(userId);
    if (intent === 'StartBathIntent') {
      const s = await this.startSession(userId, { durationSec, isDemo: false });
      return {
        speech: `BathSafe session started for ${Math.round(s.durationSec / 60)} minutes. Say Alexa, tell BathSafe I'm done when you step out.`,
        session: s,
      };
    }
    if (intent === 'CompleteBathIntent') {
      if (!active || active.state === 'Closed' || active.state === 'SafetyConfirmed') {
        return { speech: 'You do not have an active BathSafe session right now.', session: active };
      }
      const s = await this.completeSession(userId, active.id);
      return { speech: 'Glad you are safe. Your BathSafe session is now closed.', session: s };
    }
    if (!active || (active.state !== 'Active' && active.state !== 'Grace')) {
      return { speech: 'No active BathSafe timer to extend.', session: active };
    }
    const s = await this.extendSession(userId, active.id, active.isDemo ? 20 : 600);
    return { speech: 'Extended your BathSafe timer by 10 more minutes.', session: s };
  }

  /**
   * Blueprint Page 5: Paired Smartwatch notification wrist action ("I'm done" / "+10 min").
   */
  async handleWatchAction(
    userId: string,
    action: 'start' | 'done' | 'extend',
    durationSec?: number
  ): Promise<BathSession> {
    if (action === 'start') {
      return this.startSession(userId, { durationSec, isDemo: false, triggerSource: 'smartwatch' });
    }
    const active = await this.repo.getActiveOrLatestSession(userId);
    if (!active || active.state === 'Closed' || active.state === 'SafetyConfirmed') {
      throw new AppError(404, 'No active bath session for watch confirmation');
    }
    if (action === 'done') {
      return this.completeSession(userId, active.id);
    }
    return this.extendSession(userId, active.id, active.isDemo ? 20 : 600);
  }

  /**
   * Zero-Phone-Needed Bathroom Entry / Exit Door Sensor:
   * - 'entered': automatically arms BathSafe timer without needing the user to carry or tap their phone.
   * - 'exited': triggers a gentle reminder outside the door so the elder taps "I'm done" (door alone never proves safe exit).
   */
  async handleDoorSensorEvent(
    userId: string,
    event: 'entered' | 'exited',
    autoStartDurationSec?: number
  ): Promise<{ session: BathSession | null; message: string }> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');
    const active = await this.repo.getActiveOrLatestSession(userId);

    if (event === 'entered') {
      if (active && active.state !== 'Closed' && active.state !== 'SafetyConfirmed') {
        return { session: active, message: 'BathSafe session already active.' };
      }
      const created = await this.startSession(userId, {
        durationSec: autoStartDurationSec,
        isDemo: autoStartDurationSec !== undefined && autoStartDurationSec <= 30,
        triggerSource: 'door_sensor',
      });
      await this.notifier.sendUserSensorAlert(
        user,
        created.id,
        'Door / Motion Entry — Bath Timer Started',
        'Bathroom occupancy detected — BathSafe safety timer started automatically.',
        'reminder',
        false
      );
      return {
        session: created,
        message: 'Bathroom entry detected — BathSafe timer auto-started without touching your phone.',
      };
    }

    if (active && active.state !== 'Closed' && active.state !== 'SafetyConfirmed') {
      const completed = await this.completeSession(userId, active.id);
      await this.notifier.sendUserSensorAlert(
        user,
        completed.id,
        'Door / Motion Empty — Marked "I’m Out"',
        'Bathroom empty/exit detected — BathSafe automatically marked "I’m out" and stopped the timer.',
        'all_clear',
        false
      );
      return {
        session: completed,
        message: 'Bathroom exit / empty detected — BathSafe automatically marked "I’m out" and stopped the timer.',
      };
    }
    return { session: active, message: 'Door exit logged (no open bath session).' };
  }

  async sendTestAlertToContact(
    userId: string,
    contactId: string
  ): Promise<{ emailStatus: string; smsStatus: string; voiceStatus: string; pushSent: number }> {
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');
    const contacts = await this.repo.listContacts(userId);
    const target = contacts.find((c) => c.id === contactId);
    if (!target) throw new AppError(404, 'Contact not found');
    return this.notifier.sendTestContactProbe(user, target);
  }

  /**
   * Computes Household Safety Readiness Score & live telemetry summary.
   */
  private computeTelemetryFrom(
    contacts: TrustedContact[],
    devices: Array<Pick<DeviceRegistration, 'lastPpm'>>,
    history: BathSession[]
  ) {
    const optedInContacts = contacts.filter((c) => c.optedIn).length;
    const devicesOnline = devices.length;
    const latestCoPpm = devices.find((d) => d.lastPpm !== null)?.lastPpm ?? 4;
    const totalCompletedSafe = history.filter((s) => s.state === 'Closed' && !s.coTriggered).length;
    const totalEscalations = history.filter((s) => s.alertedContactIds.length > 0).length;

    let safetyScore = 35; // Base AWS server-side EventBridge timer protection
    if (optedInContacts >= 1) safetyScore += 25;
    if (optedInContacts >= 2) safetyScore += 20;
    if (devicesOnline >= 1) safetyScore += 10;
    if (totalCompletedSafe >= 1) safetyScore += 10;

    return {
      safetyScore: Math.min(100, safetyScore),
      optedInContacts,
      totalContacts: contacts.length,
      devicesOnline,
      latestCoPpm,
      totalCompletedSafe,
      totalEscalations,
    };
  }

  /**
   * Aggregated single-request bootstrap eliminating 9-call client waterfall on initial page load.
   */
  async getBootstrap(userId: string) {
    let [user, contacts, session, sessions, alerts, devices, suggestion] = await Promise.all([
      this.getProfile(userId),
      this.repo.listContacts(userId),
      this.repo.getActiveOrLatestSession(userId),
      this.repo.listSessionsForUser(userId, 20),
      this.repo.listAlertsForUser(userId, 40),
      this.listDevices(userId),
      this.getDurationSuggestion(userId),
    ]);
    if (devices.length === 0) {
      const cleanSuffix = userId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || '01';
      await this.registerDevice(userId, `bathsafe-hub-${cleanSuffix}`, 'Bathroom Multi-Sensor Hub');
      devices = await this.listDevices(userId);
    }
    return {
      user,
      contacts,
      session,
      sessions,
      alerts,
      devices,
      suggestion,
      telemetry: this.computeTelemetryFrom(contacts, devices, sessions),
    };
  }

  /**
   * Lightweight single-request live state snapshot replacing multi-endpoint polling intervals.
   */
  async getLiveSnapshot(userId: string) {
    const [session, alerts, devices] = await Promise.all([
      this.repo.getActiveOrLatestSession(userId),
      this.repo.listAlertsForUser(userId, 20),
      this.listDevices(userId),
    ]);
    return {
      session,
      alerts,
      devices,
    };
  }

  async getTelemetrySummary(userId: string): Promise<{
    safetyScore: number;
    optedInContacts: number;
    totalContacts: number;
    devicesOnline: number;
    latestCoPpm: number;
    totalCompletedSafe: number;
    totalEscalations: number;
  }> {
    const [contacts, devices, history] = await Promise.all([
      this.repo.listContacts(userId),
      this.repo.listDevicesForUser(userId),
      this.repo.listSessionsForUser(userId, 50),
    ]);
    return this.computeTelemetryFrom(contacts, devices, history);
  }

  getAwsEfficiency(): AwsEfficiencySnapshot {
    return awsEfficiency.getSnapshot();
  }

  async getVapidPublicKey(): Promise<{ publicKey: string; enabled: boolean }> {
    const keys = await this.repo.getOrCreateVapidKeys(generateVapidKeys);
    return { publicKey: keys.publicKey, enabled: true };
  }

  async subscribePush(
    userId: string,
    subscription: webpushType.PushSubscription
  ): Promise<{ ok: true; devicesSubscribed: number }> {
    if (!subscription?.endpoint) {
      throw new AppError(400, 'Invalid push subscription');
    }
    const user = await this.repo.getUserById(userId);
    if (!user) throw new AppError(404, 'User not found');
    await this.repo.savePushSubscription({
      id: crypto.randomUUID(),
      userId: user.id,
      phone: user.phone,
      endpoint: subscription.endpoint,
      subscription,
      createdAt: Date.now(),
    });
    const list = await this.repo.listPushSubscriptions({ userId: user.id });
    return { ok: true, devicesSubscribed: list.length };
  }
}
