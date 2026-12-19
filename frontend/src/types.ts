export type Language = 'en' | 'hi' | 'ta' | 'te' | 'kn';

export type SessionState =
  | 'Active'
  | 'Grace'
  | 'Alerting'
  | 'SafetyConfirmed'
  | 'SafetyUnconfirmed'
  | 'EmergencyEscalation'
  | 'Closed'
  | 'CoAlarm';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: 'elder' | 'family_admin';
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
  contactStates: Record<string, string>;
  acknowledgedByContactName: string | null;
  safetyConfirmedBy: string | null;
}

export interface AlertEvent {
  id: string;
  sessionId: string;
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

export type DeviceCommand = 'none' | 'test_siren' | 'silence_siren' | 'reset_alarm';

export interface DeviceInfo {
  deviceId: string;
  label: string;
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
  pendingCommand?: DeviceCommand;
  pendingCommandAt?: number | null;
  lastSeenAt: number | null;
  lastPpm: number | null;
  pi?: {
    temperatureC?: number | null;
    humidityPct?: number | null;
    distanceCm?: number | null;
    motion?: boolean;
    events: Array<{ id: string; message: string; at: number; kind: string }>;
  };
}

export interface OutboxEmail {
  id: string;
  to: string;
  subject: string;
  body: string;
  code?: string;
  sentAt: number;
}

export interface OutboxSms {
  id: string;
  to: string;
  body: string;
  deliveredLive: boolean;
  sentAt: number;
}

export interface AwsEfficiencySnapshot {
  runtime: {
    uptimeSec: number;
    kmsGenerateDataKeyCalls: number;
    kmsDecryptCalls: number;
    kmsDekCacheHits: number;
    kmsCallsSavedPct: number;
    schedulesCreated: number;
    schedulesPruned: number;
    dynamoGetCalls: number;
    dynamoQueryCalls: number;
    dynamoWriteCalls: number;
    dynamoScanCalls: number;
    pollySynthCalls: number;
    pollyCacheHits: number;
    iotEdgeFilteredEvents: number;
  };
  optimizations: Array<{
    id: string;
    service: string;
    optimization: string;
    impactMetric: string;
    detail: string;
  }>;
  costBenchmark1000Elders: {
    naiveMonthlyUsd: number;
    bathsafeServerlessMonthlyUsd: number;
    savingsPct: number;
    breakdown: Array<{
      layer: string;
      naiveAwsApproach: string;
      naiveUsd: number;
      bathsafeApproach: string;
      bathsafeUsd: number;
    }>;
  };
}
