import type { Language } from './types';

let audioCtx: AudioContext | null = null;
let alarmInterval: number | null = null;
let muted = false;

export function setSoundMuted(next: boolean): void {
  muted = next;
  if (muted) stopRepeatingAlarm();
}

export function isSoundMuted(): boolean {
  return muted;
}

export function unlockAudio(): boolean {
  try {
    const AudioContextCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return false;
    if (!audioCtx) {
      audioCtx = new AudioContextCtor();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    return true;
  } catch {
    return false;
  }
}

function playNotes(freqs: number[], durationSec = 0.18, gapSec = 0.2, volume = 0.25, wave: OscillatorType = 'sine'): void {
  if (muted) return;
  if (!audioCtx) unlockAudio();
  if (!audioCtx) return;

  const now = audioCtx.currentTime;
  freqs.forEach((freq, idx) => {
    const osc = audioCtx!.createOscillator();
    const gain = audioCtx!.createGain();
    osc.type = wave;
    const t0 = now + idx * gapSec;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + durationSec);
    osc.connect(gain);
    gain.connect(audioCtx!.destination);
    osc.start(t0);
    osc.stop(t0 + durationSec + 0.02);
  });
}

export function playStartChime(): void {
  playNotes([523.25, 659.25], 0.22, 0.16, 0.2, 'sine');
}

export function playSafeCompleteChime(): void {
  playNotes([523.25, 659.25, 783.99, 1046.5], 0.22, 0.14, 0.24, 'sine');
}

export function playTimerTick(finalCountdown = false): void {
  playNotes([finalCountdown ? 880 : 440], 0.07, 0.08, finalCountdown ? 0.14 : 0.06, 'sine');
}

export function speakReminder(text: string, lang: Language): void {
  if (muted || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = lang === 'hi' ? 'hi-IN' : lang === 'te' ? 'te-IN' : 'en-IN';
    utt.rate = 0.95;
    utt.volume = 1;
    window.speechSynthesis.speak(utt);
  } catch {
    // Ignore unsupported browsers
  }
}

export function startRepeatingAlarm(
  kind: 'grace' | 'alerting' | 'co' | 'emergency',
  lang: Language
): void {
  stopRepeatingAlarm();
  if (muted) return;

  const isCritical = kind === 'co' || kind === 'emergency';
  const isAlerting = kind === 'alerting';

  const phrase =
    kind === 'co'
      ? lang === 'hi'
        ? 'चेतावनी! संभावित कार्बन मोनोऑक्साइड खतरा। तुरंत बाहर निकलें।'
        : lang === 'te'
          ? 'హెచ్చరిక! CO వాయు ప్రమాద అవకాశం ఉంది. వెంటనే బాత్రూమ్ నుండి బయటకు రండి!'
          : 'Warning! Possible carbon monoxide hazard. Leave the bathroom now!'
      : kind === 'emergency'
        ? lang === 'hi'
          ? 'आपातकालीन सहायता सक्रिय। किसी संपर्क ने उत्तर नहीं दिया।'
          : lang === 'te'
            ? 'అత్యవసర సహాయ కాల్ ప్రారంభమైంది. ఎవరూ స్పందించలేదు.'
            : 'Direct emergency escalation active. No trusted contact acknowledged.'
        : isAlerting
          ? lang === 'hi'
            ? 'कोई जवाब नहीं मिला। विश्वसनीय संपर्कों को कॉल किया जा रहा है।'
            : lang === 'te'
              ? 'సమాధానం రాలేదు. నమ్మకమైన కాంటాక్ట్స్‌కు కాల్ చేయబడుతోంది.'
              : 'No response yet. Calling your trusted emergency contacts now.'
          : lang === 'hi'
            ? 'स्नान समाप्त हुआ? कृपया मैं सुरक्षित हूँ दबाएं।'
            : lang === 'te'
              ? 'స్నానం పూర్తయిందా? దయచేసి నేను క్షేమంగా ఉన్నాను బటన్ నొక్కండి.'
              : 'Finished bathing? Please tap I am done on your phone or watch.';

  const runBurst = () => {
    if (isCritical) {
      playNotes([980, 1320, 980, 1320], 0.2, 0.22, 0.36, 'sawtooth');
    } else if (isAlerting) {
      playNotes([820, 1040, 820], 0.22, 0.24, 0.32, 'triangle');
    } else {
      playNotes([660, 880, 660], 0.2, 0.24, 0.26, 'sine');
    }
    speakReminder(phrase, lang);
  };

  runBurst();
  alarmInterval = window.setInterval(runBurst, isCritical ? 4000 : isAlerting ? 5500 : 6500);
}

export function stopRepeatingAlarm(): void {
  if (alarmInterval !== null) {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function sendBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body, requireInteraction: true });
  }
}
