export type SessionState =
  | 'Active'
  | 'Grace'
  | 'Alerting'
  | 'SafetyConfirmed'
  | 'SafetyUnconfirmed'
  | 'EmergencyEscalation'
  | 'Closed'
  | 'CoAlarm';

export type ContactAckState =
  | 'Pending'
  | 'Sent'
  | 'ContactChecking'
  | 'SafetyConfirmed'
  | 'SafetyUnconfirmed'
  | 'Failed';

export type Language = 'en' | 'hi' | 'ta' | 'te' | 'kn';

export type UserRole = 'elder' | 'family_admin';

export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  language: Language;
  elderMode: boolean;
  defaultDurationSec: number;
  graceDurationSec: number;
  escalationIntervalSec: number;
  familyStatusCode: string;
  mlConsent?: boolean;
  emergencyNumber?: string;
  autoCallEmergency?: boolean;
  autoStartRoutineTime?: string | null;
  notifyContactsOnTimerComplete?: boolean;
  createdAt: number;
}

export interface StoredUserRecord {
  id: string;
  name: string;
  emailEncrypted: string;
  emailHash: string;
  phoneEncrypted: string;
  role: UserRole;
  language: Language;
  elderMode: boolean;
  defaultDurationSec: number;
  graceDurationSec: number;
  escalationIntervalSec: number;
  familyStatusCode: string;
  mlConsent?: boolean;
  emergencyNumber?: string;
  autoCallEmergency?: boolean;
  autoStartRoutineTime?: string | null;
  notifyContactsOnTimerComplete?: boolean;
  createdAt: number;
}

export interface TrustedContact {
  id: string;
  userId: string;
  name: string;
  email: string;
  phone: string;
  priority: number;
  language: Language;
  optedIn: boolean;
  snsTopicArn?: string;
  createdAt: number;
}

export interface StoredContactRecord {
  id: string;
  userId: string;
  name: string;
  emailEncrypted: string;
  phoneEncrypted: string;
  priority: number;
  language: Language;
  optedIn: boolean;
  snsTopicArn?: string;
  createdAt: number;
}

export interface BathSession {
  id: string;
  userId: string;
  userName: string;
  state: SessionState;
  durationSec: number;
  graceDurationSec: number;
  escalationIntervalSec: number;
  startedAt: number;
  expiresAt: number;
  graceEndsAt: number | null;
  nextEscalationAt: number | null;
  closedAt: number | null;
  currentContactIndex: number;
  version: number;
  isDemo: boolean;
  coTriggered: boolean;
  coSource: 'none' | 'web_simulator' | 'aws_iot_core' | 'arduino_webhook' | 'pi_gateway';
  coPpmReading: number | null;
  triggerSource?: 'manual' | 'door_sensor' | 'door_human_sensor' | 'sound_detector' | 'temp_sensor' | 'alexa' | 'smartwatch' | 'routine';
  graceReminderCount?: number;
  emergencyDialedNumber?: string | null;
  alertedContactIds: string[];
  contactStates: Record<string, ContactAckState>;
  acknowledgedByContactName: string | null;
  safetyConfirmedBy: string | null;
  scheduleTag: string;
}

export interface AckTokenRecord {
  tokenHash: string;
  sessionId: string;
  userId: string;
  contactId: string;
  contactName: string;
  purpose: 'overdue_ack' | 'co_ack' | 'opt_in';
  actionTaken: 'none' | 'checking' | 'confirmed';
  expiresAt: number;
  createdAt: number;
  usedAt: number | null;
}

export interface AlertEvent {
  id: string;
  sessionId: string;
  userId: string;
  contactId: string | null;
  contactName: string | null;
  channel: 'sns_email' | 'ses_email' | 'sns_sms' | 'aws_voice' | 'sns_push' | 'in_app_siren' | 'emergency_call';
  kind: 'reminder' | 'overdue' | 'co_alarm' | 'all_clear' | 'final_unconfirmed' | 'emergency_fallback' | 'opt_in' | 'test';
  status: 'sent' | 'delivered' | 'failed';
  language: Language;
  subject: string;
  messagePreview: string;
  ackUrl: string | null;
  pollyVoiceId: string | null;
  createdAt: number;
}

export type DeviceCommand =
  | 'none'
  | 'test_siren'
  | 'silence_siren'
  | 'reset_alarm';

export interface DeviceRegistration {
  deviceId: string;
  userId: string;
  label: string;
  secretHash: string;
  iotThingName?: string;
  doorState?: 'open' | 'closed' | 'unknown';
  doorArmed?: boolean;
  humanSensorArmed?: boolean;
  humanPresent?: boolean;
  lastHumanAt?: number | null;
  soundArmed?: boolean;
  soundThresholdDb?: number;
  lastSoundDb?: number | null;
  tempArmed?: boolean;
  tempThresholdC?: number;
  lastTempC?: number | null;
  lastHumidityPct?: number | null;
  lastTempAlertAt?: number | null;
  coThresholdPpm?: number;
  pi?: {
    temperatureC?: number | null;
    humidityPct?: number | null;
    distanceCm?: number | null;
    motion?: boolean;
    events: Array<{ id: string; message: string; at: number; kind: string }>;
  };
  pendingCommand?: DeviceCommand;
  pendingCommandAt?: number | null;
  lastSeenAt: number | null;
  lastPpm: number | null;
  createdAt: number;
}
