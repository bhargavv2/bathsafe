import type { BathSafeService } from '../services/BathSafeService.js';

export interface AlexaSkillRequest {
  request: {
    type: 'LaunchRequest' | 'IntentRequest' | 'SessionEndedRequest';
    intent?: {
      name: string;
    };
  };
  session?: {
    user?: {
      accessToken?: string;
    };
  };
}

export interface AlexaSkillResponse {
  version: '1.0';
  response: {
    outputSpeech: {
      type: 'PlainText';
      text: string;
    };
    shouldEndSession: boolean;
  };
}

function alexaSpeech(text: string, shouldEndSession = true): AlexaSkillResponse {
  return {
    version: '1.0',
    response: {
      outputSpeech: { type: 'PlainText', text },
      shouldEndSession,
    },
  };
}

/**
 * Production AWS Lambda Alexa Custom Skill handler.
 * Handles "Alexa, tell BathSafe start my bath", "I'm done", and "10 more minutes".
 */
export async function handleAlexaSkillRequest(
  event: AlexaSkillRequest,
  service: BathSafeService,
  verifyAccessToken: (token: string) => Promise<{ bathsafeUserId: string } | null>
): Promise<AlexaSkillResponse> {
  if (event.request.type === 'SessionEndedRequest') {
    return alexaSpeech('Stay safe.', true);
  }

  const token = event.session?.user?.accessToken;
  if (!token) {
    return alexaSpeech('Please link your BathSafe account in the Alexa app first.', true);
  }

  const auth = await verifyAccessToken(token);
  if (!auth) {
    return alexaSpeech('Your BathSafe session expired. Please re-link your account.', true);
  }

  if (event.request.type === 'LaunchRequest') {
    return alexaSpeech(
      'Welcome to BathSafe. You can say start my bath, I am done, or 10 more minutes.',
      false
    );
  }

  const intentName = event.request.intent?.name;
  if (intentName === 'StartBathIntent' || intentName === 'CompleteBathIntent' || intentName === 'ExtendBathIntent') {
    const out = await service.handleAlexaIntent(auth.bathsafeUserId, intentName);
    return alexaSpeech(out.speech, true);
  }

  return alexaSpeech('Sorry, say start my bath, I am done, or 10 more minutes.', false);
}
