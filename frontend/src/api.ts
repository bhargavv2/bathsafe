import type {
  AwsEfficiencySnapshot,
  BathSession,
  DeviceCommand,
  DeviceInfo,
  Language,
  OutboxEmail,
  OutboxSms,
  TrustedContact,
  UserProfile,
} from './types';

const TOKEN_STORAGE_KEY = 'bathsafe_jwt';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () => request<{ status: string; timestamp: string }>('/api/health'),

  awsEfficiency: () => request<AwsEfficiencySnapshot>('/api/aws-efficiency'),

  authConfig: () => request<{ googleEnabled: boolean }>('/api/auth/config'),

  googleAuthUrl: (redirectUri: string) =>
    request<{ url: string }>(`/api/auth/google/url?redirectUri=${encodeURIComponent(redirectUri)}`),

  googleCallback: (code: string, redirectUri: string) =>
    request<{ token: string; user: UserProfile }>('/api/auth/google/callback', {
      method: 'POST',
      body: JSON.stringify({ code, redirectUri }),
    }),

  forgotPassword: (email: string) =>
    request<{ destinationHint: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  resetPassword: (email: string, code: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    }),

  demoLogin: () =>
    request<{
      token: string;
      user: UserProfile;
      demoDevice: { deviceId: string; secret: string };
    }>('/api/auth/demo', { method: 'POST' }),

  register: (payload: {
    name: string;
    email: string;
    phone: string;
    password: string;
    role: 'elder' | 'family_admin';
    language: Language;
    elderMode: boolean;
  }) =>
    request<{ token: string; user: UserProfile }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  getMe: () => request<{ user: UserProfile }>('/api/me'),

  bootstrap: () =>
    request<{
      user: UserProfile;
      contacts: TrustedContact[];
      session: BathSession | null;
      sessions: BathSession[];
      alerts: import('./types').AlertEvent[];
      devices: DeviceInfo[];
      suggestion: {
        consented: boolean;
        sampleCount: number;
        suggestedDurationSec: number | null;
        reason: string;
      };
      telemetry: {
        safetyScore: number;
        optedInContacts: number;
        totalContacts: number;
        devicesOnline: number;
        latestCoPpm: number;
        totalCompletedSafe: number;
        totalEscalations: number;
      };
    }>('/api/bootstrap'),

  live: () =>
    request<{
      session: BathSession | null;
      alerts: import('./types').AlertEvent[];
      devices: DeviceInfo[];
    }>('/api/live'),

  updateSettings: (
    patch: Partial<
      Pick<
        UserProfile,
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
  ) =>
    request<{ user: UserProfile }>('/api/me/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getDurationSuggestion: () =>
    request<{
      consented: boolean;
      sampleCount: number;
      suggestedDurationSec: number | null;
      reason: string;
    }>('/api/me/suggestion'),

  getTelemetry: () =>
    request<{
      safetyScore: number;
      optedInContacts: number;
      totalContacts: number;
      devicesOnline: number;
      latestCoPpm: number;
      totalCompletedSafe: number;
      totalEscalations: number;
    }>('/api/me/telemetry'),

  alexaIntent: (intent: 'StartBathIntent' | 'CompleteBathIntent' | 'ExtendBathIntent', durationSec?: number) =>
    request<{ speech: string; session: BathSession | null }>('/api/integrations/alexa', {
      method: 'POST',
      body: JSON.stringify({ intent, durationSec }),
    }),

  watchAction: (action: 'start' | 'done' | 'extend', durationSec?: number) =>
    request<{ session: BathSession }>('/api/integrations/watch-action', {
      method: 'POST',
      body: JSON.stringify({ action, durationSec }),
    }),

  doorSensorEvent: (event: 'entered' | 'exited', autoStartDurationSec?: number) =>
    request<{ session: BathSession | null; message: string }>('/api/integrations/door-sensor', {
      method: 'POST',
      body: JSON.stringify({ event, autoStartDurationSec }),
    }),

  gatewayStatus: () =>
    request<{
      smtpConfigured: boolean;
      smtpUser: string | null;
      voiceConfigured: boolean;
      smsConfigured?: boolean;
      twilioFrom: string | null;
      googleOAuthConfigured: boolean;
    }>('/api/dev/gateway-status'),

  saveGatewayConfig: (payload: {
    smtpUser?: string;
    smtpPass?: string;
    twilioSid?: string;
    twilioToken?: string;
    twilioFrom?: string;
  }) =>
    request<{ smtpConfigured: boolean; voiceConfigured: boolean; smsConfigured?: boolean }>('/api/dev/gateway-config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listContacts: () => request<{ contacts: TrustedContact[] }>('/api/contacts'),

  addContact: (payload: { name: string; email?: string; phone?: string; language: Language; notifyFirst?: boolean }) =>
    request<{ contact: TrustedContact }>('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  optInContact: (contactId: string) =>
    request<{ contact: TrustedContact }>(`/api/contacts/${contactId}/opt-in`, { method: 'POST' }),

  testContactAlert: (contactId: string) =>
    request<{ emailStatus: string; smsStatus?: string; voiceStatus: string; pushSent?: number }>(`/api/contacts/${contactId}/test-alert`, {
      method: 'POST',
    }),

  reorderContacts: (contactIds: string[]) =>
    request<{ contacts: TrustedContact[] }>('/api/contacts/reorder', {
      method: 'PUT',
      body: JSON.stringify({ contactIds }),
    }),

  deleteContact: (contactId: string) =>
    request<void>(`/api/contacts/${contactId}`, { method: 'DELETE' }),

  getActiveSession: () => request<{ session: BathSession | null }>('/api/sessions/active'),

  getSessionHistory: () => request<{ sessions: BathSession[] }>('/api/sessions/history'),

  startSession: (payload: { durationSec?: number; isDemo?: boolean }) =>
    request<{ session: BathSession }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  extendSession: (sessionId: string, extraSeconds = 600) =>
    request<{ session: BathSession }>(`/api/sessions/${sessionId}/extend`, {
      method: 'POST',
      body: JSON.stringify({ extraSeconds }),
    }),

  completeSession: (sessionId: string) =>
    request<{ session: BathSession }>(`/api/sessions/${sessionId}/complete`, {
      method: 'POST',
    }),

  listAlerts: () => request<{ alerts: import('./types').AlertEvent[] }>('/api/alerts'),

  listOutbox: async (): Promise<{ emails: OutboxEmail[]; sms: OutboxSms[] }> => {
    try {
      const res = await request<{ emails: OutboxEmail[]; sms?: OutboxSms[] }>('/api/dev/outbox');
      return { emails: res.emails ?? [], sms: res.sms ?? [] };
    } catch {
      return { emails: [], sms: [] };
    }
  },

  getVapidKey: () => request<{ publicKey: string; enabled: boolean }>('/api/push/vapid-key'),

  subscribePush: (subscription: PushSubscriptionJSON) =>
    request<{ ok: boolean; devicesSubscribed: number }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription }),
    }),

  simulateCo: (ppmReading = 185) =>
    request<{ session: BathSession }>('/api/co-alarm/simulate', {
      method: 'POST',
      body: JSON.stringify({ ppmReading }),
    }),

  simulateSound: (soundDb = 94, deviceId?: string) =>
    request<{ session: BathSession | null; message: string }>('/api/sound-sensor/simulate', {
      method: 'POST',
      body: JSON.stringify({ soundDb, ...(deviceId ? { deviceId } : {}) }),
    }),

  simulateTemp: (temperatureC = 48, deviceId?: string) =>
    request<{ session: BathSession | null; stoppedTimer: boolean; message: string }>('/api/temp-sensor/simulate', {
      method: 'POST',
      body: JSON.stringify({ temperatureC, ...(deviceId ? { deviceId } : {}) }),
    }),

  listDevices: () => request<{ devices: DeviceInfo[] }>('/api/devices'),

  registerDevice: (deviceId: string, label: string) =>
    request<{ deviceId: string; secret: string }>('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ deviceId, label }),
    }),

  controlDevice: (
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
  ) =>
    request<{ device: DeviceInfo }>(`/api/devices/${deviceId}/control`, {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  rotateDeviceSecret: (deviceId: string) =>
    request<{ deviceId: string; secret: string }>(`/api/devices/${deviceId}/rotate-secret`, {
      method: 'POST',
    }),

  getAckInfo: (token: string) =>
    request<{
      valid: boolean;
      expired: boolean;
      userName: string;
      contactName: string;
      sessionState: string;
      purpose: string;
      actionTaken: string;
      coTriggered: boolean;
    }>(`/api/ack/${token}`),

  submitAck: (token: string, action: 'checking' | 'confirmed') =>
    request<{ session: BathSession; actionTaken: string }>(`/api/ack/${token}`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  getFamilyStatus: (code: string) =>
    request<{
      userName: string;
      status: string;
      updatedAt: number | null;
      coTriggered: boolean;
      acknowledgedBy: string | null;
    }>(`/api/family-status/${code}`),
};
