import serverless from 'serverless-http';
import { KmsEnvelopeCipher } from '../domain/crypto.js';
import { DynamoRepository } from '../repositories/DynamoRepository.js';
import { BathSafeService } from '../services/BathSafeService.js';
import { CognitoAuthService } from '../services/CognitoAuthService.js';
import { awsEfficiency } from '../services/AwsEfficiencyTracker.js';
import { BathSafeNotificationService } from '../services/NotificationService.js';
import { EventBridgeSchedulerService, type ScheduledPayload } from '../services/SchedulerService.js';
import { createWebPushSender } from '../services/WebPushHelper.js';
import { type AlexaSkillRequest, handleAlexaSkillRequest } from './alexaSkill.js';
import { createApp } from './app.js';

interface ApiGatewayEvent {
  version?: string;
  rawPath?: string;
  rawQueryString?: string;
  path?: string;
  httpMethod?: string;
  queryStringParameters?: Record<string, string | undefined> | null;
  headers: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext: {
    stage?: string;
    http?: { method: string; path?: string; sourceIp?: string };
    authorizer?: {
      jwt?: { claims?: Record<string, string> };
      claims?: Record<string, string>;
    };
  };
}

interface ApiGatewayResult {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface IotCoAlarmEvent {
  deviceId: string;
  ppmReading: number;
}

function buildLambdaService() {
  const cipher = new KmsEnvelopeCipher({
    keyId: process.env.KMS_KEY_ID!,
  });
  const repo = new DynamoRepository(
    {
      usersTable: process.env.USERS_TABLE!,
      contactsTable: process.env.CONTACTS_TABLE!,
      sessionsTable: process.env.SESSIONS_TABLE!,
      alertsTable: process.env.ALERTS_TABLE!,
    },
    cipher
  );
  const scheduler = new EventBridgeSchedulerService({
    targetLambdaArn: process.env.SCHEDULER_TARGET_LAMBDA_ARN!,
    roleArn: process.env.SCHEDULER_ROLE_ARN!,
    dlqArn: process.env.SCHEDULER_DLQ_ARN,
    groupName: process.env.SCHEDULER_GROUP_NAME ?? 'default',
  });
  const notifier = new BathSafeNotificationService(repo, {
    pushSender: createWebPushSender(repo),
  });
  const auth = new CognitoAuthService({
    userPoolId: process.env.COGNITO_USER_POOL_ID!,
    clientId: process.env.COGNITO_CLIENT_ID!,
  });
  const service = new BathSafeService(repo, scheduler, notifier, auth, process.env.BATHSAFE_PUBLIC_URL);
  const app = createApp(service, { auth });
  const handler = serverless(app);
  return { service, auth, app, handler };
}

let cached: ReturnType<typeof buildLambdaService> | null = null;
function getContext() {
  if (!cached) {
    cached = buildLambdaService();
  }
  return cached;
}

/**
 * AWS Lambda handler for Amazon EventBridge Scheduler timer & escalation events.
 */
export async function schedulerHandler(event: ScheduledPayload): Promise<{ ok: boolean }> {
  const { service } = getContext();
  await service.handleScheduledEvent(event);
  return { ok: true };
}

/**
 * AWS Lambda handler for AWS IoT Core Topic Rule (bathsafe/co-alarm/#).
 */
export async function iotCoHandler(event: IotCoAlarmEvent): Promise<{ ok: boolean; sessionId?: string; skipped?: boolean }> {
  const ppm = Number(event.ppmReading ?? 200);
  if (ppm < 70) {
    awsEfficiency.recordIotEdgeFiltered();
    return { ok: true, skipped: true };
  }
  const { service } = getContext();
  const session = await service.handleIotCoreCoEvent({
    deviceId: event.deviceId,
    ppmReading: ppm,
  });
  return { ok: true, sessionId: session.id };
}

/**
 * AWS Lambda handler for Amazon Alexa Custom Skill ("Alexa, tell BathSafe I'm done").
 */
export async function alexaSkillHandler(event: AlexaSkillRequest) {
  const { service, auth } = getContext();
  return handleAlexaSkillRequest(event, service, (token) => auth.verifyToken(token));
}

/**
 * AWS Lambda handler for Amazon API Gateway requests.
 */
export async function apiHandler(event: ApiGatewayEvent, lambdaContext?: unknown): Promise<ApiGatewayResult> {
  if (event.requestContext?.stage && event.requestContext.stage !== '$default') {
    const prefix = `/${event.requestContext.stage}`;
    if (event.rawPath?.startsWith(`${prefix}/`)) {
      event.rawPath = event.rawPath.slice(prefix.length);
    }
    if (event.requestContext.http?.path?.startsWith(`${prefix}/`)) {
      event.requestContext.http.path = event.requestContext.http.path.slice(prefix.length);
    }
  }

  const claims = event.requestContext?.authorizer?.jwt?.claims ?? event.requestContext?.authorizer?.claims;
  const bathsafeId = claims?.['custom:bathsafeUserId'] ?? claims?.sub;
  if (bathsafeId) {
    event.headers = { ...(event.headers ?? {}), 'x-cognito-sub': bathsafeId };
  }

  const { handler } = getContext();
  return (await handler(event, lambdaContext as never)) as ApiGatewayResult;
}
