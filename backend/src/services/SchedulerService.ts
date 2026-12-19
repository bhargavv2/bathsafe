import {
  CreateScheduleCommand,
  DeleteScheduleCommand,
  SchedulerClient,
} from '@aws-sdk/client-scheduler';
import { awsEfficiency } from './AwsEfficiencyTracker.js';

export type ScheduledEventKind = 'timer_expired' | 'grace_reminder' | 'grace_expired' | 'escalation_step';

export interface ScheduledPayload {
  sessionId: string;
  kind: ScheduledEventKind;
  scheduleTag: string;
}

export interface SchedulerService {
  schedule(payload: ScheduledPayload, runAtMs: number): Promise<void>;
  cancelForTag?(sessionId: string, scheduleTag: string, kinds?: ScheduledEventKind[]): Promise<void>;
}

const ALL_KINDS: ScheduledEventKind[] = [
  'timer_expired',
  'grace_reminder',
  'grace_expired',
  'escalation_step',
];

function scheduleNameFor(sessionId: string, kind: ScheduledEventKind, scheduleTag: string): string {
  const safeTag = scheduleTag.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return `bs-${sessionId.slice(0, 12)}-${kind}-${safeTag}`.slice(0, 64);
}

/**
 * Pure AWS EventBridge Scheduler implementation with proactive DeleteSchedule pruning
 * when a session extends, completes safely, or escalates directly via CO alarm.
 */
export class EventBridgeSchedulerService implements SchedulerService {
  private readonly client: SchedulerClient;
  private readonly targetLambdaArn: string;
  private readonly roleArn: string;
  private readonly dlqArn?: string;
  private readonly groupName: string;

  constructor(opts: {
    targetLambdaArn: string;
    roleArn: string;
    dlqArn?: string;
    groupName?: string;
    client?: SchedulerClient;
  }) {
    this.client = opts.client ?? new SchedulerClient({});
    this.targetLambdaArn = opts.targetLambdaArn;
    this.roleArn = opts.roleArn;
    this.dlqArn = opts.dlqArn;
    this.groupName = opts.groupName ?? 'default';
  }

  async schedule(payload: ScheduledPayload, runAtMs: number): Promise<void> {
    const targetTime = new Date(Math.max(Date.now() + 2000, runAtMs));
    const isoNoMs = targetTime.toISOString().replace(/\.\d{3}Z$/, '');
    const scheduleName = scheduleNameFor(payload.sessionId, payload.kind, payload.scheduleTag);

    await this.client.send(
      new CreateScheduleCommand({
        Name: scheduleName,
        GroupName: this.groupName,
        ScheduleExpression: `at(${isoNoMs})`,
        ScheduleExpressionTimezone: 'UTC',
        FlexibleTimeWindow: { Mode: 'OFF' },
        ActionAfterCompletion: 'DELETE',
        Target: {
          Arn: this.targetLambdaArn,
          RoleArn: this.roleArn,
          Input: JSON.stringify(payload),
          RetryPolicy: {
            MaximumEventAgeInSeconds: 300,
            MaximumRetryAttempts: 3,
          },
          ...(this.dlqArn ? { DeadLetterConfig: { Arn: this.dlqArn } } : {}),
        },
      })
    );
    awsEfficiency.recordScheduleCreated();
  }

  async cancelForTag(
    sessionId: string,
    scheduleTag: string,
    kinds: ScheduledEventKind[] = ALL_KINDS
  ): Promise<void> {
    await Promise.all(
      kinds.map(async (kind) => {
        const Name = scheduleNameFor(sessionId, kind, scheduleTag);
        try {
          await this.client.send(
            new DeleteScheduleCommand({
              Name,
              GroupName: this.groupName,
            })
          );
          awsEfficiency.recordSchedulePruned();
        } catch (err) {
          if ((err as { name?: string })?.name !== 'ResourceNotFoundException') {
            console.warn('[EventBridgeScheduler] Prune skipped:', err);
          }
        }
      })
    );
  }
}
