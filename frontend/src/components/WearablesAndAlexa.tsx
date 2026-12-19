import { useState } from 'react';
import { Battery, Bluetooth, Check, DoorOpen, HeartPulse, Mic, Radio, Watch } from 'lucide-react';
import { api } from '../api';
import { speakReminder } from '../audioAlarm';
import { getCopy } from '../i18n';
import { isWebBluetoothSupported, type BleWatchConnection } from '../integrations/smartwatchBle';
import type { BathSession, DeviceInfo, Language } from '../types';
import { HardwareControlPanel } from './HardwareControlPanel';

interface WearablesAndAlexaProps {
  session: BathSession | null;
  lang: Language;
  devices: DeviceInfo[];
  provisionedSecret: { deviceId: string; secret: string } | null;
  onProvisionedSecret: (creds: { deviceId: string; secret: string }) => void;
  btConn: BleWatchConnection | null;
  btHeartRate: number | null;
  btBattery: number | null;
  btError: string | null;
  onConnectRealBluetooth: () => Promise<void>;
  onConnectVirtualBluetooth: () => void;
  onDisconnectBluetooth: () => void;
  onSessionChange: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function WearablesAndAlexa({
  session,
  lang,
  devices,
  provisionedSecret,
  onProvisionedSecret,
  btConn,
  btHeartRate,
  btBattery,
  btError,
  onConnectRealBluetooth,
  onConnectVirtualBluetooth,
  onDisconnectBluetooth,
  onSessionChange,
  onToast,
}: WearablesAndAlexaProps) {
  const [voiceResponse, setVoiceResponse] = useState<string>(
    'Say or tap a command: "Start my bath", "I’m done", or "Extend 10 minutes".'
  );
  const [doorMsg, setDoorMsg] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);

  const isOpen = session && session.state !== 'Closed' && session.state !== 'SafetyConfirmed';
  const t = getCopy(lang);

  async function runVoiceCommand(intent: 'StartBathIntent' | 'CompleteBathIntent' | 'ExtendBathIntent') {
    setBusy(true);
    try {
      const res = await api.alexaIntent(intent);
      setVoiceResponse(res.speech);
      speakReminder(res.speech, lang);
      await onSessionChange();
    } catch (err) {
      setVoiceResponse((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runWatch(action: 'start' | 'done' | 'extend') {
    setBusy(true);
    try {
      await api.watchAction(action, action === 'start' ? 20 : undefined);
      onToast(
        action === 'done'
          ? 'Wrist confirmation sent over Bluetooth.'
          : action === 'extend'
            ? 'Extended timer from Smartwatch.'
            : 'Started safety timer from Smartwatch.'
      );
      await onSessionChange();
    } catch (err) {
      setVoiceResponse((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function triggerDoor(event: 'entered' | 'exited') {
    setBusy(true);
    try {
      const res = await api.doorSensorEvent(event, event === 'entered' ? 15 : undefined);
      setDoorMsg(res.message);
      speakReminder(res.message, lang);
      await onSessionChange();
    } catch (err) {
      setDoorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function startVoiceListen() {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) {
      setVoiceResponse('Microphone voice recognition is unavailable in this browser; tap a quick voice button below.');
      return;
    }

    const rec = new SpeechRec() as {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    rec.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    setListening(true);
    rec.onresult = (e) => {
      const text = e.results[0][0].transcript.toLowerCase();
      if (text.includes('done') || text.includes('safe') || text.includes('finish')) {
        void runVoiceCommand('CompleteBathIntent');
      } else if (text.includes('more') || text.includes('extend') || text.includes('ten')) {
        void runVoiceCommand('ExtendBathIntent');
      } else {
        void runVoiceCommand('StartBathIntent');
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 18, minWidth: 0 }}>
      <div className="card">
        <div className="eyebrow">{t.handsFreeEyebrow}</div>
        <h2 style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <DoorOpen size={22} color="#113327" />
          {t.handsFreeHeading}
        </h2>
        <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginTop: 0 }}>
          {t.handsFreeDesc}
        </p>
        {doorMsg && <div className="banner banner-ok">{doorMsg}</div>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button className="btn btn-primary" disabled={busy} onClick={() => triggerDoor('entered')}>
            <DoorOpen size={16} />
            {t.testDoorEntryBtn}
          </button>
          <button className="btn" disabled={busy} onClick={() => triggerDoor('exited')}>
            {t.testDoorExitBtn}
          </button>
        </div>
      </div>

      <div className="two-col-grid">
        {/* Working Bluetooth Smartwatch Card */}
        <div className="card">
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div>
              <div className="eyebrow">{t.btEyebrow}</div>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Watch size={19} color="#113327" />
                {t.btTitle}
              </h3>
            </div>
            {btConn ? (
              <button className="btn" onClick={onDisconnectBluetooth}>
                {t.disconnectBtn}
              </button>
            ) : (
              <span className="badge badge-amber">{t.notPairedBadge}</span>
            )}
          </div>

          {!btConn && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {isWebBluetoothSupported() && (
                <button className="btn btn-primary" onClick={onConnectRealBluetooth}>
                  <Bluetooth size={16} />
                  {t.scanRealBtBtn}
                </button>
              )}
              <button className="btn" onClick={onConnectVirtualBluetooth}>
                <Radio size={16} />
                {t.pairVirtualBtBtn}
              </button>
            </div>
          )}

          {btError && <div className="banner banner-grace">{btError}</div>}
          {btConn && (
            <div className="banner banner-ok" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Bluetooth size={17} />
                <strong>{btConn.deviceName}</strong>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: '0.84rem' }}>
                {btHeartRate !== null && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <HeartPulse size={15} />
                    <strong className="mono">{btHeartRate} bpm</strong>
                  </span>
                )}
                {btBattery !== null && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Battery size={15} />
                    <strong className="mono">{btBattery}%</strong>
                  </span>
                )}
              </span>
            </div>
          )}

          <div className="watch-bezel">
            <div style={{ fontSize: '0.68rem', color: '#d8f29b', fontWeight: 800, letterSpacing: '0.08em' }}>
              {btConn ? `BLUETOOTH ACTIVE` : 'BATHSAFE WATCH'}
            </div>
            <div style={{ fontSize: '1.1rem', fontWeight: 800, margin: '8px 0 4px' }}>
              {isOpen ? `${session.state}` : btConn ? t.watchReady : t.watchStandby}
            </div>
            <div style={{ fontSize: '0.76rem', color: '#c4d8cc', marginBottom: 14 }}>
              {btHeartRate ? `${btHeartRate} bpm` : session?.state === 'Grace' ? t.imDone : t.tapWristPrompt}
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {!isOpen ? (
                <button
                  className="btn btn-lime"
                  style={{ width: '100%', padding: '9px 10px', fontSize: '0.84rem' }}
                  disabled={busy}
                  onClick={() => runWatch('start')}
                >
                  → {t.startBath}
                </button>
              ) : (
                <>
                  <button
                    className="btn btn-lime"
                    style={{ width: '100%', padding: '9px 10px', fontSize: '0.84rem' }}
                    disabled={busy}
                    onClick={() => runWatch('done')}
                  >
                    <Check size={15} />
                    {t.imDone}
                  </button>
                  <button
                    className="btn"
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      fontSize: '0.82rem',
                      background: 'rgba(255,255,255,0.1)',
                      color: '#fff',
                      borderColor: 'rgba(255,255,255,0.2)',
                    }}
                    disabled={busy}
                    onClick={() => runWatch('extend')}
                  >
                    {t.tenMoreMin}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Voice Assistant Card */}
        <div className="card">
          <div className="eyebrow">{t.voiceEyebrow}</div>
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Mic size={19} color="#113327" />
            {t.voiceTitle}
          </h3>
          <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginTop: 0 }}>
            {t.voiceDesc}
          </p>

          <div className="list-item" style={{ background: 'var(--bg)' }}>
            <div className="eyebrow" style={{ marginBottom: 4 }}>
              {t.voiceTitle}
            </div>
            <div style={{ fontSize: '0.95rem', fontWeight: 600 }}>&ldquo;{voiceResponse}&rdquo;</div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            <button className="btn btn-primary" disabled={busy} onClick={startVoiceListen}>
              <Mic size={16} />
              {listening ? '...' : t.speakCmdBtn}
            </button>
            <button className="btn" disabled={busy} onClick={() => runVoiceCommand('StartBathIntent')}>
              {t.startBath}
            </button>
            <button className="btn" disabled={busy} onClick={() => runVoiceCommand('CompleteBathIntent')}>
              {t.imDone}
            </button>
            <button className="btn" disabled={busy} onClick={() => runVoiceCommand('ExtendBathIntent')}>
              {t.tenMoreMin}
            </button>
          </div>
        </div>
      </div>

      <HardwareControlPanel
        devices={devices}
        provisionedSecret={provisionedSecret}
        onProvisionedSecret={onProvisionedSecret}
        onRefresh={onSessionChange}
        onToast={onToast}
        lang={lang}
      />
    </div>
  );
}
