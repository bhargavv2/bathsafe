import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  Clock,
  Copy,
  HeartHandshake,
  History,
  LogOut,
  Mail,
  Menu,
  PhoneCall,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Thermometer,
  Trash2,
  UserCheck,
  Volume2,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api';
import {
  isSoundMuted,
  playSafeCompleteChime,
  playStartChime,
  playTimerTick,
  sendBrowserNotification,
  setSoundMuted,
  speakReminder,
  startRepeatingAlarm,
  stopRepeatingAlarm,
  unlockAudio,
} from './audioAlarm';
import { AckView } from './components/AckView';
import { AppDrawer, type AppTab } from './components/AppDrawer';
import { AuthScreen } from './components/AuthScreen';
import { SystemHealthView } from './components/AwsEfficiencyView';
import { CoWaveformChart, SafetyStatusPipeline } from './components/BathTelemetryCharts';
import { FamilyStatusView } from './components/FamilyStatusView';
import { FontScaleControl, useFontScale } from './components/FontScaleControl';
import { HardwareControlPanel } from './components/HardwareControlPanel';
import { WearablesAndAlexa } from './components/WearablesAndAlexa';
import {
  connectSmartwatchBle,
  connectVirtualBluetoothWatch,
  isWebBluetoothSupported,
  type BleWatchConnection,
} from './integrations/smartwatchBle';
import { getCopy } from './i18n';
import type {
  AlertEvent,
  BathSession,
  DeviceInfo,
  Language,
  OutboxEmail,
  OutboxSms,
  TrustedContact,
  UserProfile,
} from './types';

type Tab = AppTab;

function formatCountdown(msRemaining: number): string {
  const clamped = Math.max(0, Math.ceil(msRemaining / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function FigmaCountdownRing({
  progress,
  label,
  caption,
  variant,
}: {
  progress: number;
  label: string;
  caption: string;
  variant: 'forest' | 'amber' | 'crimson';
}) {
  const radius = 88;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, progress));
  const offset = circumference * (1 - clamped);
  const trackColor =
    variant === 'amber'
      ? 'rgba(143, 83, 18, 0.16)'
      : 'rgba(255, 255, 255, 0.16)';
  const strokeColor =
    variant === 'crimson'
      ? '#fca5a5'
      : variant === 'amber'
        ? '#8f5312'
        : '#d8f29b';

  return (
    <div className="ring-wrap">
      <svg width="214" height="214" viewBox="0 0 214 214" aria-hidden="true">
        <circle cx="107" cy="107" r={radius} fill="none" stroke={trackColor} strokeWidth="10" />
        <circle
          cx="107"
          cy="107"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform="rotate(-90 107 107)"
          style={{ transition: 'stroke-dashoffset 0.5s linear, stroke 0.2s ease' }}
        />
      </svg>
      <div className="ring-center" aria-live="polite">
        <div className="ring-time">{label}</div>
        <div className="ring-caption">{caption}</div>
      </div>
    </div>
  );
}

export function App() {
  const [ackTokenRoute, setAckTokenRoute] = useState<string | null>(() => {
    const match = window.location.pathname.match(/^\/ack\/([A-Za-z0-9_-]+)$/);
    return match ? match[1] : null;
  });

  const [user, setUser] = useState<UserProfile | null>(null);
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [session, setSession] = useState<BathSession | null>(null);
  const [history, setHistory] = useState<BathSession[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [outbox, setOutbox] = useState<OutboxEmail[]>([]);
  const [smsOutbox, setSmsOutbox] = useState<OutboxSms[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [telemetry, setTelemetry] = useState<{
    safetyScore: number;
    optedInContacts: number;
    totalContacts: number;
    devicesOnline: number;
    latestCoPpm: number;
    totalCompletedSafe: number;
    totalEscalations: number;
  } | null>(null);
  const [suggestion, setSuggestion] = useState<{
    consented: boolean;
    sampleCount: number;
    suggestedDurationSec: number | null;
    reason: string;
  } | null>(null);

  const [tab, setTab] = useState<Tab>('session');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFocusSearch, setDrawerFocusSearch] = useState(false);
  const [alertFilter, setAlertFilter] = useState<'all' | 'email' | 'sms' | 'voice' | 'push'>('all');
  const [online, setOnline] = useState<boolean>(navigator.onLine);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [selectedDurationSec, setSelectedDurationSec] = useState<number>(1800);
  const [demoTimerSec, setDemoTimerSec] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const [cName, setCName] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cLang, setCLang] = useState<Language>('en');
  const [cNotifyFirst, setCNotifyFirst] = useState(true);

  const [provisionedSecret, setProvisionedSecret] = useState<{ deviceId: string; secret: string } | null>(null);

  const [profileEmailDraft, setProfileEmailDraft] = useState('');
  const [profilePhoneDraft, setProfilePhoneDraft] = useState('');
  const [notifyOnTimerDraft, setNotifyOnTimerDraft] = useState(true);
  const [graceDraft, setGraceDraft] = useState(120);
  const [escDraft, setEscDraft] = useState(180);
  const [emergNumDraft, setEmergNumDraft] = useState('112');
  const [autoCallDraft, setAutoCallDraft] = useState(true);
  const [routineDraft, setRoutineDraft] = useState('');

  const [soundMuted, setMutedState] = useState(false);
  const [fontScale, setFontScale] = useFontScale();
  const [btConn, setBtConn] = useState<BleWatchConnection | null>(null);
  const [btHeartRate, setBtHeartRate] = useState<number | null>(null);
  const [btBattery, setBtBattery] = useState<number | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const [gwStatus, setGwStatus] = useState<{ smtpConfigured: boolean; voiceConfigured: boolean; smsConfigured?: boolean } | null>(null);
  const [smtpUserDraft, setSmtpUserDraft] = useState('');
  const [smtpPassDraft, setSmtpPassDraft] = useState('');
  const [twilioSidDraft, setTwilioSidDraft] = useState('');
  const [twilioTokenDraft, setTwilioTokenDraft] = useState('');
  const [twilioFromDraft, setTwilioFromDraft] = useState('');

  const [audioTested, setAudioTested] = useState(false);
  const [notifPerm, setNotifPerm] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const prevStateRef = useRef<string | null>(null);
  const lastTickSecRef = useRef<number | null>(null);
  const lastAlertIdRef = useRef<string | null>(null);
  const lang: Language = user?.language ?? 'en';
  const t = getCopy(lang);

  const notifyToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3500);
  };

  const loadDashboard = useCallback(async () => {
    if (!getStoredToken()) return;
    try {
      const data = await api.bootstrap();
      setUser(data.user);
      setContacts(data.contacts);
      setSession(data.session);
      setHistory(data.sessions);
      setAlerts(data.alerts);
      setDevices(data.devices);
      setSuggestion(data.suggestion);
      setTelemetry(data.telemetry);
      setProfileEmailDraft(data.user.email);
      setProfilePhoneDraft(data.user.phone);
      setNotifyOnTimerDraft(data.user.notifyContactsOnTimerComplete ?? true);
      setSelectedDurationSec(data.user.defaultDurationSec >= 900 ? data.user.defaultDurationSec : 1800);
      setGraceDraft(data.user.graceDurationSec);
      setEscDraft(data.user.escalationIntervalSec);
      setEmergNumDraft(data.user.emergencyNumber ?? '112');
      setAutoCallDraft(data.user.autoCallEmergency ?? true);
      setRoutineDraft(data.user.autoStartRoutineTime ?? '');

      const isLocalPreview = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isLocalPreview) {
        void api.listOutbox().then((m) => { setOutbox(m.emails); setSmsOutbox(m.sms); }).catch(() => {});
        void api.gatewayStatus().then(setGwStatus).catch(() => {});
      }
    } catch {
      setStoredToken(null);
      setUser(null);
    }
  }, []);

  useEffect(() => {
    if (window.location.pathname === '/auth/callback') {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      if (code) {
        setBusy(true);
        void api
          .googleCallback(code, `${window.location.origin}/auth/callback`)
          .then(async (res) => {
            setStoredToken(res.token);
            window.history.replaceState({}, '', '/');
            await loadDashboard();
          })
          .catch((err: Error) => setError(err.message))
          .finally(() => setBusy(false));
      }
    }
  }, [loadDashboard]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(tick);
  }, []);

  const isActiveLiveState = Boolean(
    session && !['Closed', 'SafetyConfirmed'].includes(session.state)
  );
  const hasPiStream = devices.some((d) => Boolean(d.pi));

  useEffect(() => {
    if (!user) return;
    const token = getStoredToken();
    const pollMs = isActiveLiveState || hasPiStream || devices.length > 0 ? 3000 : 10000;

    const refreshLive = async () => {
      if (document.hidden) return;
      try {
        const liveRes = await api.live();
        setOnline(true);
        setSession(liveRes.session);
        setAlerts(liveRes.alerts);
        setDevices(liveRes.devices);
      } catch {
        setOnline(false);
      }
    };

    const poll = window.setInterval(() => { void refreshLive(); }, pollMs);
    const onVisible = () => {
      if (!document.hidden) void refreshLive();
    };
    document.addEventListener('visibilitychange', onVisible);

    let es: EventSource | null = null;
    const isLocalPreview = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocalPreview && token && typeof EventSource !== 'undefined') {
      es = new EventSource(`/api/events/stream?token=${encodeURIComponent(token)}`);
      es.addEventListener('push_alert', (evt) => {
        try {
          const data = JSON.parse((evt as MessageEvent).data) as { title?: string; body?: string; urgent?: boolean };
          if (data.title && data.body) {
            sendBrowserNotification(data.title, data.body);
            notifyToast(`${data.title}`);
          }
          void refreshLive();
        } catch {
          void refreshLive();
        }
      });
      es.onerror = () => {
        es?.close();
      };
    }

    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      es?.close();
    };
  }, [user, isActiveLiveState, hasPiStream, devices.length]);

  useEffect(() => {
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  useEffect(() => {
    const curState = session?.state ?? null;
    const prevState = prevStateRef.current;
    prevStateRef.current = curState;

    if (curState === 'Grace' && prevState !== 'Grace') {
      startRepeatingAlarm('grace', lang);
      sendBrowserNotification('BathSafe Check-in', t.graceBanner);
    } else if (curState === 'Alerting' && prevState !== 'Alerting') {
      startRepeatingAlarm('alerting', lang);
      sendBrowserNotification('BathSafe Escalation', t.alertingBanner);
    } else if (curState === 'EmergencyEscalation' && prevState !== 'EmergencyEscalation') {
      startRepeatingAlarm('emergency', lang);
      sendBrowserNotification('EMERGENCY ESCALATION ACTIVE', `Dialing ${user?.emergencyNumber ?? '112'}`);
    } else if (curState === 'CoAlarm' && prevState !== 'CoAlarm') {
      startRepeatingAlarm('co', lang);
      sendBrowserNotification('TEST / SIMULATED CO ALARM', t.coBanner);
    } else if (curState === 'Active' && prevState !== 'Active' && session?.triggerSource === 'door_sensor') {
      playStartChime();
      notifyToast('Bath timer auto-started by Door/Motion sensor!');
    } else if (curState === 'Closed' && prevState && prevState !== 'Closed') {
      stopRepeatingAlarm();
      if (session?.triggerSource === 'temp_sensor') {
        playTimerTick(true);
        notifyToast('HIGH TEMPERATURE ALERT: Bath timer stopped & emergency contacts called!');
      } else {
        playSafeCompleteChime();
      }
    } else if (
      curState !== 'Grace' &&
      curState !== 'Alerting' &&
      curState !== 'EmergencyEscalation' &&
      curState !== 'CoAlarm'
    ) {
      stopRepeatingAlarm();
    }
  }, [session?.state, session?.triggerSource, lang, t.graceBanner, t.alertingBanner, t.coBanner, user?.emergencyNumber]);

  useEffect(() => {
    const latest = alerts[0];
    if (!latest) {
      if (lastAlertIdRef.current === null) lastAlertIdRef.current = '__empty__';
      return;
    }
    if (lastAlertIdRef.current === null) {
      lastAlertIdRef.current = latest.id;
      return;
    }
    if (lastAlertIdRef.current !== latest.id) {
      lastAlertIdRef.current = latest.id;
      notifyToast(latest.subject);
      sendBrowserNotification(latest.subject, latest.messagePreview);
      if (latest.subject.includes('HIGH TEMP') || latest.subject.includes('Sound Sensor Alert')) {
        playTimerTick(true);
      }
    }
  }, [alerts]);

  useEffect(() => {
    if (!session || session.state !== 'Active') {
      lastTickSecRef.current = null;
      return;
    }
    const remSec = Math.ceil((session.expiresAt - nowMs) / 1000);
    if (remSec > 0 && remSec <= 5 && lastTickSecRef.current !== remSec) {
      lastTickSecRef.current = remSec;
      playTimerTick(remSec <= 3);
    }
  }, [session, nowMs]);

  // Keep screen awake during active/grace bath check-ins where browser Wake Lock API is supported
  useEffect(() => {
    if (!session || (session.state !== 'Active' && session.state !== 'Grace')) return;
    let sentinel: { release?: () => Promise<void> } | null = null;
    const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release?: () => Promise<void> }> } })
      .wakeLock;
    if (wl) {
      void wl.request('screen').then((s) => {
        sentinel = s;
      }).catch(() => {});
    }
    return () => {
      if (sentinel?.release) void sentinel.release().catch(() => {});
    };
  }, [session?.state]);

  function handleLogout() {
    stopRepeatingAlarm();
    setStoredToken(null);
    setUser(null);
    setSession(null);
  }

  async function handleStartBath(durationSec: number, isDemo: boolean) {
    unlockAudio();
    setBusy(true);
    setError(null);
    try {
      const res = await api.startSession({ durationSec, isDemo });
      setSession(res.session);
      playStartChime();
      await loadDashboard();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleImDone() {
    if (!session) return;
    stopRepeatingAlarm();
    setBusy(true);
    try {
      const res = await api.completeSession(session.id);
      setSession(res.session);
      await loadDashboard();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExtend() {
    if (!session) return;
    stopRepeatingAlarm();
    setBusy(true);
    try {
      const extra = session.isDemo ? 20 : 600;
      const res = await api.extendSession(session.id, extra);
      setSession(res.session);
      notifyToast(session.isDemo ? 'Extended by +20 seconds.' : 'Extended by +10 minutes.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateCo() {
    unlockAudio();
    setBusy(true);
    try {
      const res = await api.simulateCo(215);
      setSession(res.session);
      await loadDashboard();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddContact(e: React.FormEvent) {
    e.preventDefault();
    if (!cEmail.trim() && !cPhone.trim()) {
      setError('Enter at least an email address or a phone number.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.addContact({
        name: cName,
        email: cEmail.trim(),
        phone: cPhone.trim(),
        language: cLang,
        notifyFirst: cNotifyFirst,
      });
      setCName('');
      setCEmail('');
      setCPhone('');
      await loadDashboard();
      notifyToast('Trusted contact added & ready for timer notifications.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleOptIn(contactId: string) {
    const res = await api.optInContact(contactId);
    setContacts((prev) => prev.map((c) => (c.id === contactId ? res.contact : c)));
    notifyToast(`${res.contact.name} confirmed opt-in.`);
  }

  async function handleMoveContact(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= contacts.length) return;
    const copyList = [...contacts];
    const [moved] = copyList.splice(idx, 1);
    copyList.splice(target, 0, moved);
    const res = await api.reorderContacts(copyList.map((c) => c.id));
    setContacts(res.contacts);
  }

  async function handleConnectRealBluetooth() {
    setBtError(null);
    try {
      btConn?.disconnect();
      const conn = await connectSmartwatchBle(
        (bpm) => setBtHeartRate(bpm),
        (bat) => setBtBattery(bat),
        () => {
          setBtConn(null);
          setBtHeartRate(null);
          setBtBattery(null);
        }
      );
      setBtConn(conn);
      notifyToast(`Bluetooth connected: ${conn.deviceName}`);
    } catch (err) {
      setBtError((err as Error).message);
    }
  }

  function handleConnectVirtualBluetooth() {
    setBtError(null);
    btConn?.disconnect();
    const conn = connectVirtualBluetoothWatch(
      (bpm) => setBtHeartRate(bpm),
      (bat) => setBtBattery(bat),
      () => {
        setBtConn(null);
        setBtHeartRate(null);
        setBtBattery(null);
      }
    );
    setBtConn(conn);
    notifyToast(`Bluetooth paired: ${conn.deviceName}`);
  }

  function handleDisconnectBluetooth() {
    btConn?.disconnect();
    setBtConn(null);
    setBtHeartRate(null);
    setBtBattery(null);
    notifyToast('Bluetooth smartwatch disconnected.');
  }

  async function handleToggleElderMode() {
    if (!user) return;
    const res = await api.updateSettings({ elderMode: !user.elderMode });
    setUser(res.user);
    if (res.user.elderMode) {
      setTab('session');
      if (fontScale === 'normal') setFontScale('large');
    }
  }

  async function handleNavigateFromDrawer(targetTab: Tab) {
    setTab(targetTab);
    if (user?.elderMode && targetTab !== 'session') {
      const res = await api.updateSettings({ elderMode: false });
      setUser(res.user);
    }
  }

  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setDrawerFocusSearch(true);
        setDrawerOpen(true);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  function handleReadScreenAloud() {
    unlockAudio();
    if (!session || session.state === 'Closed' || session.state === 'SafetyConfirmed') {
      speakReminder(
        lang === 'hi'
          ? 'BathSafe तैयार है। स्नान शुरू करने के लिए हरा बटन दबाएं।'
          : lang === 'te'
            ? 'BathSafe సిద్ధంగా ఉంది. స్నానం ప్రారంభించేందుకు ఆకుపచ్చ బటన్ నొక్కండి.'
            : 'BathSafe is ready. Choose your bath duration and tap Start Session before entering the bathroom.',
        lang
      );
      return;
    }
    const mins = Math.max(0, Math.ceil(activeRemainingMs / 60000));
    speakReminder(
      lang === 'hi'
        ? `सत्र स्थिति ${session.state}। लगभग ${mins} मिनट शेष हैं। बाहर आने पर मैं सुरक्षित हूँ दबाएं।`
        : lang === 'te'
          ? `సెషన్ స్థితి ${session.state}. సుమారు ${mins} నిమిషాలు మిగిలి ఉన్నాయి. బయటకు వచ్చిన తర్వాత నేను క్షేమంగా ఉన్నాను బటన్ నొక్కండి.`
          : `Session is ${session.state}, with about ${mins} minutes remaining. Tap I am done when you safely finish.`,
      lang
    );
  }

  async function handleSelectLanguage(nextLang: Language) {
    if (!user) return;
    setUser((prev) => (prev ? { ...prev, language: nextLang } : prev));
    const res = await api.updateSettings({ language: nextLang });
    setUser(res.user);
  }

  async function handleTestAudio() {
    unlockAudio();
    startRepeatingAlarm('grace', lang);
    setAudioTested(true);
    window.setTimeout(() => stopRepeatingAlarm(), 2000);
  }

  const registerWebPush = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 0;
    if (Notification.permission !== 'granted') return 0;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { publicKey } = await api.getVapidKey();
      const pad = '='.repeat((4 - (publicKey.length % 4)) % 4);
      const base64 = (publicKey + pad).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = window.atob(base64);
      const applicationServerKey = new Uint8Array(rawData.length);
      for (let i = 0; i < rawData.length; ++i) applicationServerKey[i] = rawData.charCodeAt(i);

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      }
      const res = await api.subscribePush(sub.toJSON());
      return res.devicesSubscribed;
    } catch {
      return 0;
    }
  }, []);

  useEffect(() => {
    if (user && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      void registerWebPush();
    }
  }, [user, registerWebPush]);

  async function handleEnableNotif() {
    if (typeof Notification === 'undefined') return;
    const p = await Notification.requestPermission();
    setNotifPerm(p);
    if (p === 'granted') {
      const count = await registerWebPush();
      notifyToast(count > 0 ? `Device Push enabled (${count} device active)` : 'Browser notifications enabled.');
    }
  }

  const optedInCount = useMemo(() => contacts.filter((c) => c.optedIn).length, [contacts]);
  const isOpenSession =
    session && session.state !== 'Closed' && session.state !== 'SafetyConfirmed';

  const activeRemainingMs = useMemo(() => {
    if (!session) return 0;
    if (session.state === 'Grace' && session.graceEndsAt) {
      return session.graceEndsAt - nowMs;
    }
    return session.expiresAt - nowMs;
  }, [session, nowMs]);

  const ringProgress = useMemo(() => {
    if (!session || !isOpenSession) return 1;
    if (session.state === 'Grace') {
      return Math.max(0, activeRemainingMs / (session.graceDurationSec * 1000));
    }
    const total = Math.max(1000, session.expiresAt - session.startedAt);
    return Math.max(0, activeRemainingMs / total);
  }, [session, isOpenSession, activeRemainingMs]);

  const filteredAlerts = useMemo(() => {
    if (alertFilter === 'all') return alerts;
    if (alertFilter === 'email') return alerts.filter((a) => a.channel.includes('email'));
    if (alertFilter === 'sms') return alerts.filter((a) => a.channel === 'sns_sms');
    if (alertFilter === 'voice') return alerts.filter((a) => a.channel === 'aws_voice' || a.channel === 'emergency_call');
    return alerts.filter((a) => a.channel === 'sns_push' || a.channel === 'in_app_siren');
  }, [alerts, alertFilter]);

  if (ackTokenRoute) {
    return (
      <AckView
        token={ackTokenRoute}
        fontScale={fontScale}
        onFontScaleChange={setFontScale}
        onBackHome={() => {
          window.history.pushState({}, '', '/');
          setAckTokenRoute(null);
          void loadDashboard();
        }}
      />
    );
  }

  if (!user) {
    return (
      <AuthScreen
        fontScale={fontScale}
        onFontScaleChange={setFontScale}
        onAuthenticated={async (token, demoDevice) => {
          unlockAudio();
          setStoredToken(token);
          if (demoDevice) setProvisionedSecret(demoDevice);
          await loadDashboard();
        }}
      />
    );
  }

  const effectiveDuration = demoTimerSec > 0 ? demoTimerSec : selectedDurationSec;
  const isRecentlyClosed = session?.state === 'Closed' && session.closedAt && nowMs - session.closedAt < 30000;

  const renderFigmaSessionCard = () => {
    // 1. CO Alarm Emergency Frame
    if (session?.state === 'CoAlarm') {
      return (
        <div>
          <div className="eyebrow" style={{ color: 'var(--crimson)' }}>
            {t.eyebrowCo}
          </div>
          <h1 className="hero-title">{t.heroCoTitle}</h1>
          <p className="hero-subtitle">{t.heroCoSub}</p>

          <div className="crimson-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <AlertTriangle size={24} />
              <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                {t.coSimulatedTag}
              </span>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: '1.08rem', fontWeight: 700 }}>
              {t.coInstruction}
            </p>
            <div style={{ display: 'grid', gap: 10 }}>
              <a
                href={`tel:${user.emergencyNumber ?? '112'}`}
                className="btn btn-lime btn-full"
                style={{ textDecoration: 'none' }}
              >
                <PhoneCall size={18} />
                {t.callLabel} {user.emergencyNumber ?? '112'}
              </a>
              <button
                className="btn btn-full"
                style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', borderColor: 'rgba(255,255,255,0.25)' }}
                disabled={busy}
                onClick={handleImDone}
              >
                {t.endCoBtn}
              </button>
            </div>
          </div>
        </div>
      );
    }

    // 2. Active Session Frame
    if (session?.state === 'Active') {
      return (
        <div>
          <div className="eyebrow">{t.eyebrowActive}</div>
          <h1 className="hero-title">{t.heroActiveTitle}</h1>
          <p className="hero-subtitle">{t.heroActiveSub}</p>

          <div className="forest-card" style={{ textAlign: 'center' }}>
            <span className="forest-status-pill">
              <Clock size={12} />
              {t.sessionRunningPill}
            </span>
            <FigmaCountdownRing
              progress={ringProgress}
              label={formatCountdown(activeRemainingMs)}
              caption={t.remainingCaption}
              variant="forest"
            />
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            <button
              className={`btn btn-primary ${user.elderMode ? 'elder-btn-mega' : 'btn-full'}`}
              disabled={busy}
              onClick={handleImDone}
            >
              <Check size={user.elderMode ? 24 : 18} />
              {t.imDone}
            </button>
            <button
              className={`btn ${user.elderMode ? 'elder-btn-mega' : 'btn-full'}`}
              disabled={busy}
              onClick={handleExtend}
            >
              <Plus size={user.elderMode ? 24 : 18} />
              {session.isDemo ? '+20s' : t.tenMoreMin}
            </button>
          </div>
          <p style={{ textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 12 }}>
            {t.activeHint}
          </p>
        </div>
      );
    }

    // 3. Grace Period Frame
    if (session?.state === 'Grace') {
      return (
        <div>
          <div className="eyebrow" style={{ color: 'var(--amber-ring)' }}>
            {t.eyebrowGrace}
          </div>
          <h1 className="hero-title">{t.heroGraceTitle}</h1>
          <p className="hero-subtitle">
            {t.reminderWord} #{session.graceReminderCount ?? 1} {t.graceSubSuffix}
          </p>

          <div className="amber-card" style={{ textAlign: 'center' }}>
            <span className="amber-status-pill">
              <Bell size={12} />
              {t.reminderPill}
            </span>
            <FigmaCountdownRing
              progress={ringProgress}
              label={formatCountdown(activeRemainingMs)}
              caption={t.untilContactsCaption}
              variant="amber"
            />
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            <button
              className={`btn btn-primary ${user.elderMode ? 'elder-btn-mega' : 'btn-full'}`}
              disabled={busy}
              onClick={handleImDone}
            >
              <Check size={user.elderMode ? 24 : 18} />
              {t.imDone}
            </button>
            <button
              className={`btn ${user.elderMode ? 'elder-btn-mega' : 'btn-full'}`}
              disabled={busy}
              onClick={handleExtend}
            >
              <Plus size={user.elderMode ? 24 : 18} />
              {session.isDemo ? '+20s' : t.tenMoreMin}
            </button>
          </div>
          <p style={{ textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 12 }}>
            {t.graceRepeatHint}
          </p>
        </div>
      );
    }

    // 4. Alerting / Emergency Escalation Frame
    if (
      session?.state === 'Alerting' ||
      session?.state === 'SafetyUnconfirmed' ||
      session?.state === 'EmergencyEscalation'
    ) {
      return (
        <div>
          <div className="eyebrow" style={{ color: 'var(--crimson)' }}>
            {t.eyebrowAlert} • {session.state.toUpperCase()}
          </div>
          <h1 className="hero-title">
            {session.state === 'EmergencyEscalation' ? t.heroAlertEmergency : t.heroAlertEscalating}
          </h1>
          <p className="hero-subtitle">{t.heroAlertSub}</p>

          <div className={session.state === 'EmergencyEscalation' ? 'crimson-card' : 'amber-card'}>
            <div className="row-between" style={{ marginBottom: 10 }}>
              <span className="badge badge-red">{session.state}</span>
              <span style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                {session.alertedContactIds.length} {t.contactsAlertedCount}
              </span>
            </div>
            <p style={{ margin: '0 0 14px', fontWeight: 700 }}>
              {session.state === 'EmergencyEscalation'
                ? `${t.callingEmergencyDesc} ${session.emergencyDialedNumber ?? user.emergencyNumber ?? '112'}.`
                : t.escalatingDesc}
            </p>
            {session.state === 'EmergencyEscalation' && (
              <a
                href={`tel:${session.emergencyDialedNumber ?? user.emergencyNumber ?? '112'}`}
                className="btn btn-lime btn-full"
                style={{ textDecoration: 'none', marginBottom: 10 }}
              >
                <PhoneCall size={18} />
                {t.callNowBtn} ({session.emergencyDialedNumber ?? user.emergencyNumber ?? '112'})
              </a>
            )}
          </div>

          <button className="btn btn-primary btn-full" disabled={busy} onClick={handleImDone}>
            <Check size={18} />
            {t.sendAllClearBtn}
          </button>
        </div>
      );
    }

    // 5. Recently Closed Frame
    if (isRecentlyClosed) {
      return (
        <div>
          <div className="eyebrow">{t.eyebrowClosed}</div>
          <h1 className="hero-title">{t.heroClosedTitle}</h1>
          <p className="hero-subtitle">{t.heroClosedSub}</p>

          <div className="forest-card">
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'var(--lime)',
                color: 'var(--forest)',
                display: 'grid',
                placeItems: 'center',
                marginBottom: 12,
              }}
            >
              <Check size={20} strokeWidth={3} />
            </div>
            <h3 style={{ margin: '0 0 4px', fontSize: '1.3rem' }}>{t.sessionCompleteTitle}</h3>
            <div style={{ fontSize: '0.86rem', color: '#c4d8cc' }}>
              {t.closedSafelyAt} {new Date(session.closedAt!).toLocaleTimeString()}
            </div>
          </div>

          <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 12,
                background: 'var(--mint)',
                color: 'var(--forest)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <ShieldCheck size={18} />
            </div>
            <div>
              <strong>
                {session.alertedContactIds.length > 0 ? t.allClearSentTitle : t.noAlertSentTitle}
              </strong>
              <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                {session.alertedContactIds.length > 0 ? t.allClearSentSub : t.noAlertSentSub}
              </div>
            </div>
          </div>

          <button className="btn btn-primary btn-full" onClick={() => setSession(null)}>
            <ArrowRight size={18} />
            {t.backToHomeBtn}
          </button>
        </div>
      );
    }

    // 6. Home · Ready Frame
    return (
      <div>
        <div className="eyebrow">{t.eyebrowTimer}</div>
        <h1 className="hero-title">{t.heroReadyTitle}</h1>
        <p className="hero-subtitle">{t.heroReadySub}</p>

        <div className="forest-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '1.02rem' }}>
            <Clock size={18} color="#d8f29b" />
            {t.bathDurationTitle}
          </div>
          <div style={{ fontSize: '0.82rem', color: '#c4d8cc', marginTop: 4 }}>
            {demoTimerSec > 0 ? `${t.demoQuickHint} (${demoTimerSec}s)` : t.elderDefaultHint}
          </div>

          <div className="duration-grid">
            {[900, 1200, 1800].map((sec) => (
              <button
                key={sec}
                className={`duration-chip ${demoTimerSec === 0 && selectedDurationSec === sec ? 'selected' : ''}`}
                onClick={() => {
                  setDemoTimerSec(0);
                  setSelectedDurationSec(sec);
                }}
              >
                {sec / 60} {t.minUnit}
              </button>
            ))}
          </div>

          <button
            className={`btn btn-lime ${user.elderMode ? 'elder-btn-mega' : 'btn-full'}`}
            disabled={busy || !online}
            onClick={() => handleStartBath(effectiveDuration, demoTimerSec > 0)}
          >
            <ArrowRight size={user.elderMode ? 24 : 18} />
            {t.startSessionBtn} ({demoTimerSec > 0 ? `${demoTimerSec}s` : `${selectedDurationSec / 60} ${t.minUnit}`})
          </button>
        </div>

        <div
          className="card"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: user.elderMode ? 'default' : 'pointer' }}
          onClick={() => {
            if (!user.elderMode) setTab('contacts');
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'var(--mint)',
                color: 'var(--forest)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <ShieldCheck size={20} />
            </div>
            <div>
              <strong>
                {optedInCount} / {contacts.length} {t.contactsConfirmedText}
              </strong>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                {contacts.length - optedInCount > 0
                  ? `${contacts.length - optedInCount} ${t.contactsAwaiting}`
                  : t.contactsAllReady}
              </div>
            </div>
          </div>
          {!user.elderMode && <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>›</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: '0.8rem', color: 'var(--text-muted)', padding: '2px 4px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bell size={14} />
            <span>{t.iphonePushHint}</span>
          </div>
          {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 10px', fontSize: '0.76rem', minHeight: 30 }}
              onClick={() => void handleEnableNotif()}
            >
              Enable Phone Alerts
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="layout-shell">
      <header className="topbar-prod">
        <div className="topbar-inner">
          <div className="brand-mark">
            <button
              type="button"
              className="hamburger-btn"
              aria-label="Open menu and all features"
              aria-expanded={drawerOpen}
              onClick={() => {
                setDrawerFocusSearch(false);
                setDrawerOpen(true);
              }}
            >
              <Menu size={20} />
              <span>{t.menuBtn}</span>
            </button>
            <div className="brand-icon">
              <img src="/bathsafe-logo.jpg" alt="BathSafe Logo" className="brand-logo-img" />
            </div>
            <div>
              <strong style={{ fontSize: '1.18rem', letterSpacing: '-0.02em', fontFamily: 'var(--font-display)' }}>
                BathSafe
              </strong>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                {user.name} · {online ? t.safetyCheckInActive : t.offlineLabel}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <button
              type="button"
              className="btn"
              style={{ padding: '7px 12px', fontSize: '0.84rem' }}
              aria-label={t.searchBtn}
              onClick={() => {
                setDrawerFocusSearch(true);
                setDrawerOpen(true);
              }}
            >
              <Search size={15} />
              <span>{t.searchBtn}</span>
            </button>
            <FontScaleControl scale={fontScale} onChange={setFontScale} label={t.fontSizeLabel} />
            <button
              className={user.elderMode ? 'btn btn-primary' : 'btn'}
              style={{ padding: '7px 14px', fontSize: '0.84rem' }}
              onClick={handleToggleElderMode}
            >
              {user.elderMode ? t.elderModeActiveBtn : t.elderModeBtn}
            </button>
          </div>
        </div>
      </header>

      <AppDrawer
        open={drawerOpen}
        focusSearchOnOpen={drawerFocusSearch}
        onClose={() => setDrawerOpen(false)}
        activeTab={tab}
        user={user}
        session={session}
        contacts={contacts}
        alertsCount={alerts.length}
        devices={devices}
        online={online}
        soundMuted={soundMuted}
        btConnectedName={btConn?.deviceName ?? null}
        fontScale={fontScale}
        onFontScaleChange={setFontScale}
        lang={lang}
        onNavigateTab={handleNavigateFromDrawer}
        onToggleElderMode={handleToggleElderMode}
        onSelectLanguage={handleSelectLanguage}
        onToggleSound={() => {
          const next = !isSoundMuted();
          setSoundMuted(next);
          setMutedState(next);
        }}
        onPairBluetooth={() => {
          void handleNavigateFromDrawer('watch');
          if (!btConn && !isWebBluetoothSupported()) {
            handleConnectVirtualBluetooth();
          }
        }}
        onReadAloud={handleReadScreenAloud}
        onTestSound={handleTestAudio}
        onSimulateCo={handleSimulateCo}
        onStartBath={() => void handleStartBath(selectedDurationSec, false)}
        onCompleteSession={() => void handleImDone()}
        onCopyFamilyCode={() => {
          void navigator.clipboard.writeText(user.familyStatusCode);
          notifyToast(`Copied Family Code ${user.familyStatusCode}`);
        }}
        onLogout={handleLogout}
      />

      <main className={`main-container ${user.elderMode ? 'elder-narrow' : ''}`}>
        {!user.elderMode && tab !== 'session' && (
          <div style={{ marginBottom: 14 }}>
            <button
              type="button"
              className="btn"
              style={{ padding: '7px 14px', fontSize: '0.84rem' }}
              onClick={() => setTab('session')}
            >
              <ArrowLeft size={15} />
              {t.backToTimer}
            </button>
          </div>
        )}
        {error && <div className="banner banner-co">{error}</div>}
        {toast && <div className="banner banner-ok">{toast}</div>}

        {user.elderMode ? (
          <>
            {/* 1-Tap Language strip right on Elder Mode */}
            <div className="elder-quick-strip">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Language selection">
                {(
                  [
                    ['en', 'English'],
                    ['hi', 'हिन्दी'],
                    ['te', 'తెలుగు'],
                  ] as const
                ).map(([code, label]) => (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={lang === code}
                    className={`font-scale-btn ${lang === code ? 'active' : ''}`}
                    style={{ border: '1px solid var(--border-strong)', padding: '6px 12px', fontSize: '0.82rem' }}
                    onClick={() => void handleSelectLanguage(code)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {renderFigmaSessionCard()}

            {/* Elder Mode Readiness Card */}
            <div className="card" style={{ marginTop: 16 }}>
              <div className="eyebrow">{t.checklistTitle}</div>
              <div className="row-between">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button className="btn" onClick={handleTestAudio}>
                    <Volume2 size={16} />
                    {audioTested ? t.audioVerified : t.testSound}
                  </button>
                  <button className="btn" onClick={handleEnableNotif}>
                    <Bell size={16} />
                    {t.alertsLabel}: {notifPerm}
                  </button>
                </div>
                <span className="badge badge-blue mono">{user.familyStatusCode}</span>
              </div>
            </div>

            {/* Always-reachable Sticky Floating Elder Quick-Assist Dock */}
            <nav className="elder-dock" aria-label={t.elderQuickHelp}>
              <button className="btn btn-primary" onClick={handleReadScreenAloud}>
                <Volume2 size={18} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.readScreenAloud}
                </span>
              </button>
              {contacts[0] ? (
                <a
                  href={`tel:${contacts[0].phone}`}
                  className="btn"
                  style={{ textDecoration: 'none' }}
                >
                  <PhoneCall size={18} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.callLabel} {contacts[0].name.split(' ')[0]}
                  </span>
                </a>
              ) : (
                <button className="btn" onClick={() => void handleNavigateFromDrawer('contacts')}>
                  + {t.navContactsTitle}
                </button>
              )}
              <a
                href={`tel:${user.emergencyNumber ?? '112'}`}
                className="btn btn-danger"
                style={{ textDecoration: 'none' }}
              >
                <PhoneCall size={18} />
                <span>{user.emergencyNumber ?? '112'}</span>
              </a>
            </nav>
          </>
        ) : (
          <>
            {tab === 'session' && (
              <div className="two-col-grid">
                <div>{renderFigmaSessionCard()}</div>

                <div>
                  {/* KPI Strip */}
                  <div className="kpi-grid">
                    <div className="kpi-card">
                      <div className="kpi-label">{t.safetyReadiness}</div>
                      <div className="kpi-value">{telemetry?.safetyScore ?? 85}%</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">{t.familyCodeLabel}</div>
                      <div className="kpi-value mono">{user.familyStatusCode}</div>
                    </div>
                  </div>

                  {/* Quick Test Panel */}
                  <div className="card" style={{ background: '#fff7f8', borderColor: 'var(--crimson-border)' }}>
                    <div className="row-between" style={{ marginBottom: 8 }}>
                      <div>
                        <div className="eyebrow" style={{ color: 'var(--crimson)' }}>
                          {t.demoPanelEyebrow}
                        </div>
                        <strong style={{ fontSize: '1.02rem' }}>{t.quickSimTitle}</strong>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {[0, 15, 30].map((sec) => (
                          <button
                            key={sec}
                            className={`btn ${demoTimerSec === sec ? 'btn-primary' : ''}`}
                            style={{ padding: '6px 10px', fontSize: '0.78rem' }}
                            onClick={() => setDemoTimerSec(sec)}
                          >
                            {sec === 0 ? 'Off' : `${sec}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      className="btn btn-danger btn-full"
                      style={{ minHeight: 46, marginBottom: 8 }}
                      disabled={busy}
                      onClick={handleSimulateCo}
                    >
                      <AlertTriangle size={17} />
                      {t.simulateCoBtn}
                    </button>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                      <button
                        className="btn"
                        style={{ minHeight: 40, fontSize: '0.84rem' }}
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const out = await api.doorSensorEvent('entered');
                            await loadDashboard();
                            notifyToast(out.message);
                          } catch (err) {
                            setError((err as Error).message);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <UserCheck size={15} />
                        Door Entry (Start)
                      </button>
                      <button
                        className="btn"
                        style={{ minHeight: 40, fontSize: '0.84rem' }}
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const out = await api.doorSensorEvent('exited');
                            await loadDashboard();
                            notifyToast(out.message);
                          } catch (err) {
                            setError((err as Error).message);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <LogOut size={15} />
                        Door Empty (I&apos;m Out)
                      </button>
                    </div>
                    <button
                      className="btn btn-full"
                      style={{ minHeight: 42, marginBottom: 8 }}
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const out = await api.simulateSound(94, devices[0]?.deviceId);
                          await loadDashboard();
                          notifyToast(out.message);
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Volume2 size={16} />
                      Test Sound Detector (Email Alert Only)
                    </button>
                    <button
                      className="btn btn-danger btn-full"
                      style={{ minHeight: 42 }}
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const out = await api.simulateTemp(48, devices[0]?.deviceId);
                          await loadDashboard();
                          notifyToast(out.message);
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Thermometer size={16} />
                      Test High Temp (48°C · Stop Timer + Call)
                    </button>
                  </div>

                  {/* Door→Human, Temp, Sound & CO Live Status */}
                  <div className="card">
                    <div className="eyebrow">ROOM SENSORS</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
                      <div className="list-item" style={{ padding: 10, margin: 0 }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>DOOR → MOTION</div>
                        <div style={{ fontSize: '0.96rem', fontWeight: 800, marginTop: 2 }}>
                          {devices[0]?.humanPresent ? 'Inside' : 'Empty'} ({devices[0]?.doorState ?? 'closed'})
                        </div>
                      </div>
                      <div className="list-item" style={{ padding: 10, margin: 0 }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>TEMPERATURE</div>
                        <div style={{ fontSize: '0.96rem', fontWeight: 800, marginTop: 2 }} className="mono">
                          {Number(devices[0]?.pi?.temperatureC ?? devices[0]?.lastTempC ?? 27.5).toFixed(1)}°C
                        </div>
                      </div>
                      <div className="list-item" style={{ padding: 10, margin: 0 }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>SOUND DETECTOR</div>
                        <div style={{ fontSize: '0.96rem', fontWeight: 800, marginTop: 2 }} className="mono">
                          {devices[0]?.lastSoundDb ?? 38} dB
                        </div>
                      </div>
                      <div className="list-item" style={{ padding: 10, margin: 0 }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>AIR CO LEVEL</div>
                        <div style={{ fontSize: '0.96rem', fontWeight: 800, marginTop: 2 }} className="mono">
                          {session?.coTriggered ? session.coPpmReading ?? 215 : telemetry?.latestCoPpm ?? 4} ppm
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* CO Waveform */}
                  <div className="card">
                    <CoWaveformChart
                      latestPpm={session?.coTriggered ? session.coPpmReading ?? 215 : telemetry?.latestCoPpm ?? 4}
                      coTriggered={Boolean(session?.coTriggered)}
                      lang={lang}
                    />
                  </div>

                  {/* Protection Pipeline */}
                  <div className="card">
                    <SafetyStatusPipeline state={session?.state ?? null} lang={lang} />
                  </div>

                  {/* Adaptive Duration Suggestion */}
                  <div className="card">
                    <div className="row-between">
                      <div>
                        <div className="eyebrow">{t.smartRoutineEyebrow}</div>
                        <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                          {suggestion?.reason ?? t.smartRoutineDefault}
                        </div>
                      </div>
                      {suggestion?.suggestedDurationSec && (
                        <button
                          className="btn btn-primary"
                          onClick={async () => {
                            const res = await api.updateSettings({
                              defaultDurationSec: suggestion.suggestedDurationSec!,
                            });
                            setUser(res.user);
                            setSelectedDurationSec(res.user.defaultDurationSec);
                            notifyToast(`${res.user.defaultDurationSec / 60} ${t.minUnit}`);
                          }}
                        >
                          <Sparkles size={15} />
                          {t.useSuggestedBtn} {suggestion.suggestedDurationSec / 60} {t.minUnit}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'contacts' && (
              <div className="two-col-grid">
                <div className="card">
                  <div className="eyebrow">{t.contactsEyebrow}</div>
                  <h2 style={{ margin: '0 0 6px' }}>{t.contactsHeading}</h2>
                  <p style={{ color: 'var(--text-secondary)', marginTop: 0 }}>
                    {t.contactsEscalateDesc} {user.escalationIntervalSec} {t.contactsFallbackEnd}
                  </p>
                  {contacts.map((c, idx) => (
                    <div key={c.id} className="list-item">
                      <div className="row-between" style={{ marginBottom: 6 }}>
                        <div>
                          <span className="eyebrow" style={{ marginBottom: 0 }}>
                            PRIORITY 0{c.priority}
                          </span>
                          <div>
                            <strong style={{ fontSize: '1.05rem' }}>{c.name}</strong>
                          </div>
                        </div>
                        <span className={`badge ${c.optedIn ? 'badge-green' : 'badge-amber'}`}>
                          {c.optedIn ? t.confirmedBadge : t.pendingBadge}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)', marginBottom: 10 }}>
                        {[c.email, c.phone, c.language.toUpperCase()].filter(Boolean).join(' · ')}
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          className="btn"
                          style={{ padding: '7px 12px', fontSize: '0.82rem' }}
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const r = await api.testContactAlert(c.id);
                              await loadDashboard();
                              notifyToast(
                                `Test sent to ${c.name}: Mail (${r.emailStatus}) · SMS (${r.smsStatus ?? 'sent'}) · Device Push (${r.pushSent ?? 0})`
                              );
                            } catch (err) {
                              setError((err as Error).message);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Send size={13} />
                          {t.testMailCallBtn}
                        </button>
                        {!c.optedIn && (
                          <button
                            className="btn btn-primary"
                            style={{ padding: '7px 12px', fontSize: '0.82rem' }}
                            onClick={() => handleOptIn(c.id)}
                          >
                            {t.confirmOptInBtn}
                          </button>
                        )}
                        <button
                          className="btn"
                          style={{ padding: '7px 10px', fontSize: '0.82rem' }}
                          disabled={idx === 0}
                          onClick={() => handleMoveContact(idx, -1)}
                        >
                          {t.moveUpBtn}
                        </button>
                        <button
                          className="btn"
                          style={{ padding: '7px 10px', fontSize: '0.82rem' }}
                          disabled={idx === contacts.length - 1}
                          onClick={() => handleMoveContact(idx, 1)}
                        >
                          {t.moveDownBtn}
                        </button>
                        <button
                          className="btn"
                          style={{ padding: '7px 10px', color: 'var(--crimson)' }}
                          onClick={async () => {
                            await api.deleteContact(c.id);
                            await loadDashboard();
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div>
                  <div className="card">
                    <div className="eyebrow">{t.addContactEyebrow}</div>
                    <h3 style={{ marginTop: 0 }}>{t.addContactTitle}</h3>
                    <form className="form-grid" onSubmit={handleAddContact}>
                      <div>
                        <label className="field-label">{t.fullNameLabel}</label>
                        <input
                          className="input"
                          placeholder="e.g. Priya Sharma"
                          value={cName}
                          onChange={(e) => setCName(e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <label className="field-label">{t.emailAddressLabel}</label>
                        <input
                          className="input"
                          type="email"
                          placeholder="priya@example.com (optional if phone entered)"
                          value={cEmail}
                          onChange={(e) => setCEmail(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label">{t.phoneNumberLabel}</label>
                        <input
                          className="input"
                          placeholder="9876543210 or +919876543210"
                          value={cPhone}
                          onChange={(e) => setCPhone(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label">{t.alertLanguageLabel}</label>
                        <select className="input" value={cLang} onChange={(e) => setCLang(e.target.value as Language)}>
                          <option value="en">English (India)</option>
                          <option value="hi">Hindi (हिन्दी)</option>
                          <option value="te">Telugu (తెలుగు)</option>
                          <option value="ta">Tamil (தமிழ்)</option>
                          <option value="kn">Kannada (ಕನ್ನಡ)</option>
                        </select>
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={cNotifyFirst}
                          onChange={(e) => setCNotifyFirst(e.target.checked)}
                        />
                        <span>{t.notifyFirstLabel}</span>
                      </label>
                      <button className="btn btn-primary btn-full" type="submit" disabled={busy}>
                        {t.addContactSubmit}
                      </button>
                    </form>
                  </div>

                  <div className="card">
                    <div className="eyebrow">{t.gatewaysEyebrow}</div>
                    <h3 style={{ marginTop: 0 }}>{t.gatewaysTitle}</h3>
                    <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                      <span className={`badge ${gwStatus?.smtpConfigured ? 'badge-green' : 'badge-amber'}`}>
                        Email SMTP: {gwStatus?.smtpConfigured ? 'LIVE' : 'Preview Outbox'}
                      </span>
                      <span className={`badge ${gwStatus?.smsConfigured ? 'badge-green' : 'badge-amber'}`}>
                        Phone SMS: {gwStatus?.smsConfigured ? 'LIVE' : 'Preview SMS Log'}
                      </span>
                      <span className={`badge ${gwStatus?.voiceConfigured ? 'badge-green' : 'badge-amber'}`}>
                        Phone Calls: {gwStatus?.voiceConfigured ? 'LIVE' : 'Standby Mode'}
                      </span>
                    </div>
                    <form
                      className="form-grid"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const res = await api.saveGatewayConfig({
                          smtpUser: smtpUserDraft,
                          smtpPass: smtpPassDraft,
                          twilioSid: twilioSidDraft,
                          twilioToken: twilioTokenDraft,
                          twilioFrom: twilioFromDraft,
                        });
                        setGwStatus((prev) => ({
                          ...(prev ?? { googleOAuthConfigured: false }),
                          ...res,
                        }));
                        notifyToast('Real-life test gateways activated!');
                      }}
                    >
                      <input
                        className="input"
                        placeholder="Gmail Address (SMTP_USER)"
                        value={smtpUserDraft}
                        onChange={(e) => setSmtpUserDraft(e.target.value)}
                      />
                      <input
                        className="input"
                        type="password"
                        placeholder="Gmail App Password (SMTP_PASS)"
                        value={smtpPassDraft}
                        onChange={(e) => setSmtpPassDraft(e.target.value)}
                      />
                      <input
                        className="input"
                        placeholder="Twilio Account SID (optional for live calls)"
                        value={twilioSidDraft}
                        onChange={(e) => setTwilioSidDraft(e.target.value)}
                      />
                      <input
                        className="input"
                        type="password"
                        placeholder="Twilio Auth Token"
                        value={twilioTokenDraft}
                        onChange={(e) => setTwilioTokenDraft(e.target.value)}
                      />
                      <input
                        className="input"
                        placeholder="Twilio From (+1...)"
                        value={twilioFromDraft}
                        onChange={(e) => setTwilioFromDraft(e.target.value)}
                      />
                      <button className="btn btn-primary" type="submit">
                        {t.activateGatewaysBtn}
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {tab === 'alerts' && (
              <>
                <div className="card">
                  <div className="row-between" style={{ marginBottom: 14 }}>
                    <div>
                      <div className="eyebrow">{t.alertsEyebrow}</div>
                      <h2 style={{ margin: 0 }}>{t.alertsHeading}</h2>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {(['all', 'email', 'sms', 'voice', 'push'] as const).map((f) => (
                        <button
                          key={f}
                          className={`btn ${alertFilter === f ? 'btn-primary' : ''}`}
                          style={{ padding: '7px 12px', fontSize: '0.8rem' }}
                          onClick={() => setAlertFilter(f)}
                        >
                          {f.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                  {filteredAlerts.length === 0 && (
                    <p style={{ color: 'var(--text-muted)' }}>
                      {t.noAlertsYet}
                    </p>
                  )}
                  {filteredAlerts.map((a) => (
                    <div key={a.id} className="list-item">
                      <div className="row-between">
                        <div>
                          <span className="badge badge-blue">{a.channel.toUpperCase()}</span>{' '}
                          <span className={`badge ${a.kind === 'co_alarm' || a.kind === 'emergency_fallback' ? 'badge-red' : 'badge-amber'}`}>
                            {a.kind}
                          </span>{' '}
                          <strong>{a.contactName ?? user.name}</strong>
                        </div>
                        <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                          {new Date(a.createdAt).toLocaleTimeString()} · {a.status}
                        </span>
                      </div>
                      <div style={{ fontWeight: 700, marginTop: 6 }}>{a.subject}</div>
                      <p style={{ margin: '6px 0', whiteSpace: 'pre-wrap', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                        {a.messagePreview}
                      </p>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {(a.channel === 'aws_voice' || a.channel === 'emergency_call') && (
                          <button
                            className="btn"
                            onClick={() => {
                              unlockAudio();
                              speakReminder(a.messagePreview, a.language);
                            }}
                          >
                            <Volume2 size={16} />
                            {t.playVoiceAlertBtn}
                          </button>
                        )}
                        {a.ackUrl && (
                          <button
                            className="btn btn-primary"
                            onClick={() => {
                              const tok = a.ackUrl!.split('/ack/')[1];
                              if (tok) {
                                window.history.pushState({}, '', `/ack/${tok}`);
                                setAckTokenRoute(tok);
                              }
                            }}
                          >
                            <HeartHandshake size={16} />
                            {t.openAckPageBtn}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {smsOutbox.length > 0 && (
                  <div className="card">
                    <div className="eyebrow">{t.smsOutboxEyebrow}</div>
                    <h3 style={{ marginTop: 0 }}>{t.smsOutboxHeading}</h3>
                    {smsOutbox.map((s) => (
                      <div key={s.id} className="list-item">
                        <div className="row-between">
                          <strong>To: {s.to}</strong>
                          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                            {s.deliveredLive ? 'LIVE Carrier SMS' : 'Preview SMS'} · {new Date(s.sentAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>{s.body}</p>
                      </div>
                    ))}
                  </div>
                )}

                {outbox.length > 0 && (
                  <div className="card">
                    <div className="eyebrow">{t.outboxEyebrow}</div>
                    <h3 style={{ marginTop: 0 }}>{t.outboxHeading}</h3>
                    {outbox.map((m) => (
                      <div key={m.id} className="list-item">
                        <div className="row-between">
                          <strong>To: {m.to}</strong>
                          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                            {new Date(m.sentAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div style={{ fontWeight: 700 }}>{m.subject}</div>
                        <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>{m.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {tab === 'watch' && (
              <WearablesAndAlexa
                session={session}
                lang={lang}
                devices={devices}
                provisionedSecret={provisionedSecret}
                onProvisionedSecret={setProvisionedSecret}
                btConn={btConn}
                btHeartRate={btHeartRate}
                btBattery={btBattery}
                btError={btError}
                onConnectRealBluetooth={handleConnectRealBluetooth}
                onConnectVirtualBluetooth={handleConnectVirtualBluetooth}
                onDisconnectBluetooth={handleDisconnectBluetooth}
                onSessionChange={loadDashboard}
                onToast={notifyToast}
              />
            )}

            {tab === 'family' && (
              <div className="two-col-grid">
                <FamilyStatusView defaultCode={user.familyStatusCode} lang={lang} />
                <div className="card">
                  <div className="eyebrow">{t.shareableCodeEyebrow}</div>
                  <h3 style={{ marginTop: 0 }}>{t.privacyLinkTitle}</h3>
                  <p style={{ color: 'var(--text-secondary)' }}>
                    {t.privacyLinkDesc}
                  </p>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      void navigator.clipboard.writeText(user.familyStatusCode);
                      notifyToast(`${user.familyStatusCode}`);
                    }}
                  >
                    <Copy size={16} />
                    {t.copyCodeBtn}: <span className="mono">{user.familyStatusCode}</span>
                  </button>

                  <h3 style={{ marginTop: 22, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <History size={18} />
                    {t.recentSessionsTitle}
                  </h3>
                  {history.slice(0, 4).map((s) => (
                    <div key={s.id} className="list-item row-between">
                      <div>
                        <strong>{new Date(s.startedAt).toLocaleTimeString()}</strong>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          {s.coTriggered ? `CO (${s.coSource})` : `${s.durationSec}s`}
                        </div>
                      </div>
                      <span className={`badge ${s.state === 'Closed' ? 'badge-green' : 'badge-amber'}`}>
                        {s.state}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === 'system' && <SystemHealthView lang={lang} />}

            {tab === 'settings' && (
              <div className="two-col-grid">
                <div className="card">
                  <div className="eyebrow">{t.prefEyebrow}</div>
                  <h2 style={{ marginTop: 0 }}>{t.prefTitle}</h2>
                  <div className="form-grid">
                    <div>
                      <label className="field-label">{t.prefLangLabel}</label>
                      <select
                        className="input"
                        value={lang}
                        onChange={(e) => void handleSelectLanguage(e.target.value as Language)}
                      >
                        <option value="en">English</option>
                        <option value="hi">हिन्दी (Hindi)</option>
                        <option value="te">తెలుగు (Telugu)</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label">{t.prefTextSizeLabel}</label>
                      <FontScaleControl scale={fontScale} onChange={setFontScale} label={t.fontSizeLabel} />
                    </div>
                    <div>
                      <label className="field-label">{t.profileEmailLabel}</label>
                      <input
                        className="input"
                        type="email"
                        value={profileEmailDraft}
                        onChange={(e) => setProfileEmailDraft(e.target.value)}
                        placeholder="you@gmail.com"
                      />
                    </div>
                    <div>
                      <label className="field-label">{t.profilePhoneLabel}</label>
                      <input
                        className="input mono"
                        value={profilePhoneDraft}
                        onChange={(e) => setProfilePhoneDraft(e.target.value)}
                        placeholder="+919876543210"
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={notifyOnTimerDraft}
                        onChange={(e) => setNotifyOnTimerDraft(e.target.checked)}
                      />
                      <span>{t.notifyOnTimerLabel}</span>
                    </label>
                    <div>
                      <label className="field-label">{t.graceSecLabel}</label>
                      <input
                        className="input"
                        type="number"
                        min={5}
                        max={600}
                        value={graceDraft}
                        onChange={(e) => setGraceDraft(Number(e.target.value))}
                      />
                    </div>
                    <div>
                      <label className="field-label">{t.escSecLabel}</label>
                      <input
                        className="input"
                        type="number"
                        min={5}
                        max={600}
                        value={escDraft}
                        onChange={(e) => setEscDraft(Number(e.target.value))}
                      />
                    </div>
                    <div>
                      <label className="field-label">{t.emergFallbackLabel}</label>
                      <input
                        className="input mono"
                        value={emergNumDraft}
                        onChange={(e) => setEmergNumDraft(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label">{t.routineTimeLabel}</label>
                      <input
                        className="input mono"
                        value={routineDraft}
                        onChange={(e) => setRoutineDraft(e.target.value)}
                        placeholder="07:30"
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={autoCallDraft}
                        onChange={(e) => setAutoCallDraft(e.target.checked)}
                      />
                      <span>
                        {t.autoCallLabel} {emergNumDraft || '112'}
                      </span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(user.mlConsent)}
                        onChange={async (e) => {
                          const res = await api.updateSettings({ mlConsent: e.target.checked });
                          setUser(res.user);
                          await loadDashboard();
                          notifyToast('Saved.');
                        }}
                      />
                      <span>{t.mlConsentLabel}</span>
                    </label>
                    <button
                      className="btn btn-primary btn-full"
                      onClick={async () => {
                        setError(null);
                        try {
                          const res = await api.updateSettings({
                            email: profileEmailDraft.trim(),
                            phone: profilePhoneDraft.trim(),
                            notifyContactsOnTimerComplete: notifyOnTimerDraft,
                            graceDurationSec: graceDraft,
                            escalationIntervalSec: escDraft,
                            emergencyNumber: emergNumDraft,
                            autoCallEmergency: autoCallDraft,
                            autoStartRoutineTime: routineDraft.trim() ? routineDraft.trim() : null,
                          });
                          setUser(res.user);
                          notifyToast('Saved.');
                        } catch (err) {
                          setError((err as Error).message);
                        }
                      }}
                    >
                      {t.saveSetupBtn}
                    </button>
                  </div>
                </div>

                <HardwareControlPanel
                  devices={devices}
                  provisionedSecret={provisionedSecret}
                  onProvisionedSecret={setProvisionedSecret}
                  onRefresh={loadDashboard}
                  onToast={notifyToast}
                  lang={lang}
                />
              </div>
            )}
          </>
        )}

        <div className="disclaimer-box">{t.disclaimer}</div>
      </main>
    </div>
  );
}
export default App;
