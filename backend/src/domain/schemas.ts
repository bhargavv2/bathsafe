import { z } from 'zod';

const SAFE_TEXT_REGEX = /^[\p{L}\p{N}\s.,'’\-()!?:/]+$/u;
const PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const INJECTION_PATTERN = /(\$ne|\$gt|\$lt|\$where|\$regex|;\s*drop\s+table|--\s|union\s+select|<script)/i;
const LANGUAGE_ENUM = z.enum(['en', 'hi', 'ta', 'te', 'kn']);

export function normalizePhoneInput(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('00')) return `+${cleaned.slice(2)}`;
  if (cleaned.startsWith('+')) return cleaned;
  if (/^0\d{10}$/.test(cleaned)) return `+91${cleaned.slice(1)}`;
  if (/^[6-9]\d{9}$/.test(cleaned) || /^\d{10}$/.test(cleaned)) return `+91${cleaned}`;
  return `+${cleaned}`;
}

const optionalPhoneField = z
  .string()
  .trim()
  .transform(normalizePhoneInput)
  .refine((v) => v === '' || PHONE_REGEX.test(v), 'Enter a valid phone number (e.g. 9876543210 or +919876543210)');

const requiredPhoneField = z
  .string()
  .trim()
  .transform(normalizePhoneInput)
  .refine((v) => PHONE_REGEX.test(v), 'Enter a valid phone number (e.g. 9876543210 or +919876543210)');

function safeString(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((val) => !INJECTION_PATTERN.test(val), {
      message: 'Input contains disallowed characters or operators',
    })
    .refine((val) => SAFE_TEXT_REGEX.test(val), {
      message: 'Input contains unsupported symbols',
    });
}

export const registerSchema = z
  .object({
    name: safeString(2, 80),
    email: z.string().trim().email().max(120),
    phone: requiredPhoneField,
    password: z.string().min(8).max(128),
    role: z.enum(['elder', 'family_admin']).default('elder'),
    language: LANGUAGE_ENUM.default('en'),
    elderMode: z.boolean().default(true),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().email().max(120),
    password: z.string().min(1).max(128),
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    email: z.string().trim().email().max(120),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    email: z.string().trim().email().max(120),
    code: z.string().trim().min(4).max(16).regex(/^[A-Za-z0-9-]+$/),
    newPassword: z.string().min(8).max(128),
  })
  .strict();

export const googleCallbackSchema = z
  .object({
    code: z.string().trim().min(4).max(1024),
    redirectUri: z.string().trim().url().max(300),
  })
  .strict();

export const alexaIntentSchema = z
  .object({
    intent: z.enum(['StartBathIntent', 'CompleteBathIntent', 'ExtendBathIntent']),
    durationSec: z.number().int().min(10).max(5400).optional(),
  })
  .strict();

export const watchActionSchema = z
  .object({
    action: z.enum(['start', 'done', 'extend']),
    durationSec: z.number().int().min(10).max(5400).optional(),
  })
  .strict();

export const doorSensorSchema = z
  .object({
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).default('bathroom-door-01'),
    event: z.enum(['entered', 'exited']),
    autoStartDurationSec: z.number().int().min(10).max(5400).optional(),
  })
  .strict();

export const updateSettingsSchema = z
  .object({
    email: z.string().trim().email().max(120).optional(),
    phone: requiredPhoneField.optional(),
    language: LANGUAGE_ENUM.optional(),
    elderMode: z.boolean().optional(),
    defaultDurationSec: z.number().int().min(10).max(5400).optional(),
    graceDurationSec: z.number().int().min(5).max(600).optional(),
    escalationIntervalSec: z.number().int().min(5).max(600).optional(),
    mlConsent: z.boolean().optional(),
    emergencyNumber: z.string().trim().min(3).max(20).regex(/^\+?\d{3,15}$/).optional(),
    autoCallEmergency: z.boolean().optional(),
    autoStartRoutineTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    notifyContactsOnTimerComplete: z.boolean().optional(),
  })
  .strict();

export const createContactSchema = z
  .object({
    name: safeString(2, 80),
    email: z
      .string()
      .trim()
      .refine((v) => v === '' || z.string().email().max(120).safeParse(v).success, 'Enter a valid email address')
      .optional()
      .default(''),
    phone: optionalPhoneField.optional().default(''),
    language: LANGUAGE_ENUM.default('en'),
    notifyFirst: z.boolean().optional(),
  })
  .strict()
  .refine((d) => Boolean(d.email || d.phone), {
    message: 'Provide at least an email address or a phone number',
  });

export const reorderContactsSchema = z
  .object({
    contactIds: z.array(z.string().uuid()).min(1).max(10),
  })
  .strict();

export const startSessionSchema = z
  .object({
    durationSec: z.number().int().min(10).max(5400).optional(),
    graceDurationSec: z.number().int().min(5).max(600).optional(),
    escalationIntervalSec: z.number().int().min(5).max(600).optional(),
    isDemo: z.boolean().default(false),
  })
  .strict();

export const extendSessionSchema = z
  .object({
    extraSeconds: z.number().int().min(10).max(3600).default(600),
  })
  .strict();

export const ackActionSchema = z
  .object({
    action: z.enum(['checking', 'confirmed']),
  })
  .strict();

export const simulateCoSchema = z
  .object({
    ppmReading: z.number().min(0).max(5000).optional(),
  })
  .strict();

export const deviceCoWebhookSchema = z
  .object({
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    ppmReading: z.number().min(0).max(5000),
    triggerSource: z.enum(['mq_sensor', 'test_button']).default('test_button'),
    simulated: z.boolean().default(true),
  })
  .strict();

export const deviceDoorWebhookSchema = z
  .object({
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    event: z.enum(['entered', 'exited']),
    ppmReading: z.number().min(0).max(5000).optional(),
    soundDb: z.number().min(0).max(140).optional(),
    humanPresent: z.boolean().optional(),
    autoStartDurationSec: z.number().int().min(10).max(5400).optional(),
    simulated: z.boolean().default(false),
  })
  .strict();

export const deviceSoundWebhookSchema = z
  .object({
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    soundDb: z.number().min(0).max(140),
    humanPresent: z.boolean().optional(),
    triggerSource: z.enum(['sound_mic', 'fall_thud', 'test_button']).default('sound_mic'),
    simulated: z.boolean().default(true),
  })
  .strict();

export const simulateSoundSchema = z
  .object({
    soundDb: z.number().min(40).max(140).optional(),
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  })
  .strict();

export const deviceTempWebhookSchema = z
  .object({
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    temperatureC: z.number().min(-40).max(100),
    humidityPct: z.number().min(0).max(100).optional(),
    simulated: z.boolean().default(true),
  })
  .strict();

export const simulateTempSchema = z
  .object({
    temperatureC: z.number().min(20).max(90).optional(),
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  })
  .strict();

export const piReadingSchema = z
  .object({
    temperatureC: z.number().min(-40).max(85).nullable().optional(),
    humidityPct: z.number().min(0).max(100).nullable().optional(),
    distanceCm: z.number().min(2).max(400).nullable().optional(),
    motion: z.boolean().optional(),
    push: z.boolean().optional(),
    event: z
      .object({
        id: z.string().regex(/^[a-f0-9]{32}$/),
        kind: z.enum(['entered', 'exited', 'noise', 'noise_test', 'co_test', 'co_reset']),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PiReading = z.infer<typeof piReadingSchema>;

export const deviceHeartbeatSchema = z
  .object({
    pi: piReadingSchema.optional(),
    deviceId: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    ppmReading: z.number().min(0).max(5000).optional(),
    soundDb: z.number().min(0).max(140).optional(),
    temperatureC: z.number().min(-40).max(100).optional(),
    humidityPct: z.number().min(0).max(100).optional(),
    humanPresent: z.boolean().optional(),
    doorState: z.enum(['open', 'closed', 'unknown']).optional(),
  })
  .strict();

export const deviceControlSchema = z
  .object({
    doorArmed: z.boolean().optional(),
    humanSensorArmed: z.boolean().optional(),
    soundArmed: z.boolean().optional(),
    soundThresholdDb: z.number().int().min(55).max(120).optional(),
    tempArmed: z.boolean().optional(),
    tempThresholdC: z.number().int().min(35).max(70).optional(),
    coThresholdPpm: z.number().int().min(25).max(1000).optional(),
    command: z.enum(['none', 'test_siren', 'silence_siren', 'reset_alarm']).optional(),
  })
  .strict();
