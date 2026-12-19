import type { BathSession, TrustedContact } from './types.js';

export class InvalidTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTransitionError';
  }
}

export interface TransitionResult {
  session: BathSession;
  changed: boolean;
  needsAllClear: boolean;
}

export function transitionComplete(session: BathSession, nowMs: number): TransitionResult {
  if (session.state === 'Closed') {
    return { session, changed: false, needsAllClear: false };
  }
  const needsAllClear = session.alertedContactIds.length > 0;
  return {
    session: {
      ...session,
      state: 'Closed',
      closedAt: nowMs,
      nextEscalationAt: null,
      version: session.version + 1,
      scheduleTag: `closed-${session.version + 1}`,
    },
    changed: true,
    needsAllClear,
  };
}

export function transitionExtend(
  session: BathSession,
  extraSeconds: number,
  nowMs: number
): TransitionResult {
  if (session.state !== 'Active' && session.state !== 'Grace') {
    throw new InvalidTransitionError(`Cannot extend session in state ${session.state}`);
  }
  const baseMs = session.state === 'Grace' ? nowMs : Math.max(session.expiresAt, nowMs);
  const newExpiresAt = baseMs + extraSeconds * 1000;
  const nextVersion = session.version + 1;
  return {
    session: {
      ...session,
      state: 'Active',
      expiresAt: newExpiresAt,
      graceEndsAt: null,
      graceReminderCount: 0,
      nextEscalationAt: null,
      version: nextVersion,
      scheduleTag: `active-${nextVersion}-${newExpiresAt}`,
    },
    changed: true,
    needsAllClear: false,
  };
}

export function transitionTimerExpired(
  session: BathSession,
  expectedScheduleTag: string,
  nowMs: number
): TransitionResult {
  if (session.state !== 'Active' || session.scheduleTag !== expectedScheduleTag) {
    return { session, changed: false, needsAllClear: false };
  }
  const graceEndsAt = nowMs + session.graceDurationSec * 1000;
  const nextVersion = session.version + 1;
  return {
    session: {
      ...session,
      state: 'Grace',
      graceEndsAt,
      graceReminderCount: 1,
      version: nextVersion,
      scheduleTag: `grace-${nextVersion}-${graceEndsAt}`,
    },
    changed: true,
    needsAllClear: false,
  };
}

export function transitionGraceReminder(
  session: BathSession,
  expectedScheduleTag: string,
  nowMs: number
): { session: BathSession; shouldRemind: boolean } {
  if (
    session.state !== 'Grace' ||
    session.scheduleTag !== expectedScheduleTag ||
    !session.graceEndsAt ||
    nowMs >= session.graceEndsAt - 500
  ) {
    return { session, shouldRemind: false };
  }
  return {
    session: {
      ...session,
      graceReminderCount: (session.graceReminderCount ?? 1) + 1,
    },
    shouldRemind: true,
  };
}

export function transitionGraceExpired(
  session: BathSession,
  expectedScheduleTag: string,
  contacts: TrustedContact[],
  nowMs: number,
  autoCallEmergency = false,
  emergencyNumber = '112'
): {
  session: BathSession;
  changed: boolean;
  contactToAlert: TrustedContact | null;
  becameUnconfirmed: boolean;
  triggeredEmergencyFallback: boolean;
} {
  if (session.state !== 'Grace' || session.scheduleTag !== expectedScheduleTag) {
    return {
      session,
      changed: false,
      contactToAlert: null,
      becameUnconfirmed: false,
      triggeredEmergencyFallback: false,
    };
  }
  const optedIn = contacts
    .filter((c) => c.optedIn)
    .sort((a, b) => a.priority - b.priority);

  const nextVersion = session.version + 1;
  if (optedIn.length === 0) {
    const finalState = autoCallEmergency ? 'EmergencyEscalation' : 'SafetyUnconfirmed';
    return {
      session: {
        ...session,
        state: finalState,
        nextEscalationAt: null,
        emergencyDialedNumber: autoCallEmergency ? emergencyNumber : null,
        version: nextVersion,
        scheduleTag: `${finalState.toLowerCase()}-${nextVersion}`,
      },
      changed: true,
      contactToAlert: null,
      becameUnconfirmed: !autoCallEmergency,
      triggeredEmergencyFallback: autoCallEmergency,
    };
  }

  const firstContact = optedIn[0];
  const nextEscAt = nowMs + session.escalationIntervalSec * 1000;
  return {
    session: {
      ...session,
      state: 'Alerting',
      currentContactIndex: 0,
      nextEscalationAt: nextEscAt,
      alertedContactIds: [firstContact.id],
      contactStates: {
        ...session.contactStates,
        [firstContact.id]: 'Sent',
      },
      version: nextVersion,
      scheduleTag: `esc-0-${nextVersion}-${nextEscAt}`,
    },
    changed: true,
    contactToAlert: firstContact,
    becameUnconfirmed: false,
    triggeredEmergencyFallback: false,
  };
}

export function transitionEscalationStep(
  session: BathSession,
  expectedScheduleTag: string,
  contacts: TrustedContact[],
  nowMs: number,
  autoCallEmergency = false,
  emergencyNumber = '112'
): {
  session: BathSession;
  changed: boolean;
  contactToAlert: TrustedContact | null;
  becameUnconfirmed: boolean;
  triggeredEmergencyFallback: boolean;
} {
  if ((session.state !== 'Alerting' && session.state !== 'CoAlarm') || session.scheduleTag !== expectedScheduleTag) {
    return {
      session,
      changed: false,
      contactToAlert: null,
      becameUnconfirmed: false,
      triggeredEmergencyFallback: false,
    };
  }

  const someoneChecking = Object.values(session.contactStates).some((s) => s === 'ContactChecking');
  if (someoneChecking) {
    return {
      session,
      changed: false,
      contactToAlert: null,
      becameUnconfirmed: false,
      triggeredEmergencyFallback: false,
    };
  }

  const optedIn = contacts
    .filter((c) => c.optedIn)
    .sort((a, b) => a.priority - b.priority);

  const nextIndex = session.currentContactIndex + 1;
  const nextVersion = session.version + 1;

  if (nextIndex >= optedIn.length) {
    const updatedContactStates = { ...session.contactStates };
    for (const cid of session.alertedContactIds) {
      if (updatedContactStates[cid] === 'Sent') {
        updatedContactStates[cid] = 'SafetyUnconfirmed';
      }
    }
    const finalState = autoCallEmergency ? 'EmergencyEscalation' : 'SafetyUnconfirmed';
    return {
      session: {
        ...session,
        state: finalState,
        nextEscalationAt: null,
        emergencyDialedNumber: autoCallEmergency ? emergencyNumber : null,
        contactStates: updatedContactStates,
        version: nextVersion,
        scheduleTag: `${finalState.toLowerCase()}-${nextVersion}`,
      },
      changed: true,
      contactToAlert: null,
      becameUnconfirmed: !autoCallEmergency,
      triggeredEmergencyFallback: autoCallEmergency,
    };
  }

  const nextContact = optedIn[nextIndex];
  const nextEscAt = nowMs + session.escalationIntervalSec * 1000;
  const alertedSet = new Set(session.alertedContactIds);
  alertedSet.add(nextContact.id);

  return {
    session: {
      ...session,
      currentContactIndex: nextIndex,
      nextEscalationAt: nextEscAt,
      alertedContactIds: Array.from(alertedSet),
      contactStates: {
        ...session.contactStates,
        [nextContact.id]: 'Sent',
      },
      version: nextVersion,
      scheduleTag: `esc-${nextIndex}-${nextVersion}-${nextEscAt}`,
    },
    changed: true,
    contactToAlert: nextContact,
    becameUnconfirmed: false,
    triggeredEmergencyFallback: false,
  };
}
