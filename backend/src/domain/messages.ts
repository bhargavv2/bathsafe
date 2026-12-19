import type { Language } from './types.js';

export interface AlertCopy {
  subject: string;
  body: string;
  voiceScript: string;
  pollyVoiceId: string;
  pollyLanguageCode: string;
}

const CONTACT_GUIDANCE = {
  en: 'What to do: Phone them first, then knock and shout. If there is no answer, call 112 and get help to open the door. A silent or missing detector does not rule out CO, so open outside doors and windows, and do not go into a space that may be unsafe.',
  hi: 'क्या करें: पहले उन्हें फोन करें, फिर दरवाज़ा खटखटाकर आवाज़ दें। यदि कोई जवाब न मिले, तो 112 पर कॉल करें और दरवाज़ा खोलने के लिए मदद लें। शांत या अनुपस्थित डिटेक्टर CO के खतरे से इनकार नहीं करता, इसलिए बाहर के दरवाज़े और खिड़कियां खोलें और असुरक्षित स्थान में प्रवेश न करें।',
};

export function getPollyVoice(language: Language): { voiceId: string; languageCode: string } {
  if (language === 'hi') {
    return { voiceId: 'Kajal', languageCode: 'hi-IN' };
  }
  return { voiceId: 'Aditi', languageCode: 'en-IN' };
}

export function buildOverdueMessage(
  userName: string,
  language: Language,
  ackUrl: string
): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: `BathSafe चेतावनी: ${userName} का स्नान सत्र समय से अधिक हो गया है`,
      body:
        `${userName} का स्नान सत्र समय से अधिक हो गया है और उन्होंने सुरक्षित होने की पुष्टि नहीं की है। यह पुष्ट आपातकाल नहीं है। अभी उनकी जांच करें। यदि वे जवाब न दें, तो 112 पर कॉल करें।\n\n` +
        `${CONTACT_GUIDANCE.hi}\n\n` +
        `पुष्टि करने के लिए यह सुरक्षित बटन खोलें: ${ackUrl}`,
      voiceScript: `नमस्ते, यह BathSafe सुरक्षा अलर्ट है। ${userName} का स्नान सत्र समय से अधिक हो गया है और उन्होंने पुष्टि नहीं की है। कृपया अभी उनकी जांच करें, और जवाब न मिलने पर 112 पर कॉल करें।`,
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: `BathSafe Alert: ${userName}'s bath session is overdue`,
    body:
      `${userName}'s bath session is overdue and they have not confirmed they are safe. This is not a confirmed emergency. Check on them now. If they don't answer, call 112.\n\n` +
      `${CONTACT_GUIDANCE.en}\n\n` +
      `Open this link and press the confirmation button: ${ackUrl}`,
    voiceScript: `Hello, this is a BathSafe alert. ${userName}'s bath session is overdue and they have not confirmed they are safe. This is not a confirmed emergency. Check on them now, and if they do not answer, call 112.`,
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}

export function buildCoContactMessage(
  userName: string,
  language: Language,
  ackUrl: string
): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: `TEST / SIMULATED: ${userName} के घर पर संभावित CO (कार्बन मोनोऑक्साइड) खतरा`,
      body:
        `TEST / SIMULATED. ${userName} के घर पर संभावित CO (कार्बन मोनोऑक्साइड) खतरा। 112 पर कॉल करें। प्रभावित क्षेत्र में प्रवेश न करें। ${userName} को फोन द्वारा या बाहर से ताज़ी हवा में आने के लिए कहें।\n\n` +
        `${CONTACT_GUIDANCE.hi}\n\n` +
        `स्थिति अपडेट करने के लिए खोलें: ${ackUrl}`,
      voiceScript: `TEST SIMULATED. चेतावनी। ${userName} के घर पर संभावित कार्बन मोनोऑक्साइड खतरा है। 112 पर कॉल करें और प्रभावित क्षेत्र में प्रवेश न करें।`,
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: `TEST / SIMULATED: Possible CO hazard at ${userName}'s home`,
    body:
      `TEST / SIMULATED. Possible CO hazard at ${userName}'s home. Call 112. Do not enter the affected area. Tell ${userName} by phone or from outside to get to fresh air.\n\n` +
      `${CONTACT_GUIDANCE.en}\n\n` +
      `Open this link to acknowledge: ${ackUrl}`,
    voiceScript: `TEST SIMULATED. Urgent BathSafe alert. Possible carbon monoxide hazard at ${userName}'s home. Call 112. Do not enter the affected area. Tell ${userName} by phone or from outside to get to fresh air.`,
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}

export function buildCoUserWarning(language: Language): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: 'TEST / SIMULATED: संभावित CO खतरा — तुरंत बाहर निकलें',
      body: 'TEST / SIMULATED. संभावित CO खतरा। अभी बाथरूम छोड़ें, ताज़ी हवा में जाएं और 112 पर कॉल करें।',
      voiceScript: 'TEST SIMULATED. संभावित कार्बन मोनोऑक्साइड खतरा। अभी बाथरूम छोड़ें, ताज़ी हवा में जाएं और 112 पर कॉल करें।',
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: 'TEST / SIMULATED: Possible CO — Leave bathroom now',
    body: 'TEST / SIMULATED. Possible CO. Leave the bathroom now, get to fresh air and call 112.',
    voiceScript: 'TEST SIMULATED. Possible CO. Leave the bathroom now, get to fresh air and call 112.',
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}

export function buildAllClearMessage(userName: string, language: Language): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: `BathSafe सुरक्षित सूचना: ${userName} ने "मैं सुरक्षित हूँ" की पुष्टि की`,
      body: `${userName} ने "मैं ठीक हूँ / समाप्त" बटन दबाकर पुष्टि की है कि वे सुरक्षित हैं। BathSafe सत्र अब बंद कर दिया गया है।`,
      voiceScript: `${userName} ने पुष्टि की है कि वे सुरक्षित हैं।`,
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: `BathSafe All-Clear: ${userName} confirmed they are safe`,
    body: `${userName} tapped "I'm done" and confirmed they are safe. The BathSafe session is now closed.`,
    voiceScript: `${userName} tapped I am done and confirmed they are safe.`,
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}

export function buildFinalUnconfirmedMessage(userName: string, language: Language): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: `BathSafe अंतिम चेतावनी: ${userName} के लिए किसी भी संपर्क ने पुष्टि नहीं की`,
      body: `सुरक्षा अपुष्ट — ${userName} के लिए किसी भी विश्वसनीय संपर्क ने अलर्ट की पुष्टि नहीं की है। कृपया तुरंत सीधे संपर्क करने का प्रयास करें और आपात स्थिति होने पर 112 पर कॉल करें।`,
      voiceScript: `सुरक्षा अपुष्ट। किसी भी संपर्क ने पुष्टि नहीं की है। कृपया तुरंत संपर्क करें या 112 पर कॉल करें।`,
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: `BathSafe Final Notice: Safety unconfirmed for ${userName}`,
    body: `Safety unconfirmed — no contact acknowledged for ${userName}. Attempt direct contact immediately and call 112 if an emergency is suspected.`,
    voiceScript: `Safety unconfirmed. No contact acknowledged for ${userName}. Attempt direct contact immediately and call 112 if an emergency is suspected.`,
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}

export function buildEmergencyFallbackMessage(
  userName: string,
  emergencyNumber: string,
  language: Language
): AlertCopy {
  const polly = getPollyVoice(language);
  if (language === 'hi') {
    return {
      subject: `BathSafe आपातकालीन कॉल (${emergencyNumber}): ${userName} अनुत्तरदायी हैं`,
      body: `किसी भी विश्वसनीय संपर्क ने जवाब नहीं दिया। BathSafe ने ${userName} के लिए सीधी आपातकालीन सहायता प्रक्रिया (${emergencyNumber}) सक्रिय कर दी है। कृपया तुरंत जांच करें।`,
      voiceScript: `आपातकालीन सुरक्षा सूचना। ${userName} बाथरूम चेक-इन के बाद उत्तर नहीं दे रहे हैं और किसी संपर्क ने पुष्टि नहीं की है। कृपया तुरंत सहायता भेजें।`,
      pollyVoiceId: polly.voiceId,
      pollyLanguageCode: polly.languageCode,
    };
  }
  return {
    subject: `BathSafe Direct Emergency Escalation (${emergencyNumber}): ${userName} unresponsive`,
    body: `All trusted contacts failed to acknowledge. BathSafe initiated direct emergency fallback (${emergencyNumber}) for ${userName}. Please check on them immediately.`,
    voiceScript: `Urgent BathSafe emergency alert. ${userName} has not responded after bathing and no trusted contact acknowledged. Please check on ${userName} immediately.`,
    pollyVoiceId: polly.voiceId,
    pollyLanguageCode: polly.languageCode,
  };
}
