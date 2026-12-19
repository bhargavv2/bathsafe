import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Bluetooth,
  Check,
  Clock,
  Copy,
  Cpu,
  HeartHandshake,
  LogOut,
  Mail,
  PhoneCall,
  Search,
  ShieldCheck,
  Sliders,
  User,
  Volume2,
  VolumeX,
  Watch,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { getCopy } from '../i18n';
import type { BathSession, DeviceInfo, Language, TrustedContact, UserProfile } from '../types';
import { FontScaleControl, type FontScale } from './FontScaleControl';

export type AppTab = 'session' | 'contacts' | 'alerts' | 'watch' | 'family' | 'system' | 'settings';

interface DrawerItem {
  id: string;
  sectionKey: 'Navigation' | 'Safety Actions' | 'Accessibility' | 'Emergency Contacts' | 'Sensors';
  sectionLabel: string;
  title: string;
  subtitle: string;
  keywords: string;
  icon: ReactNode;
  badge?: string;
  danger?: boolean;
  href?: string;
  onSelect?: () => void;
}

interface AppDrawerProps {
  open: boolean;
  focusSearchOnOpen: boolean;
  onClose: () => void;
  activeTab: AppTab;
  user: UserProfile;
  session: BathSession | null;
  contacts: TrustedContact[];
  alertsCount: number;
  devices: DeviceInfo[];
  online: boolean;
  soundMuted: boolean;
  btConnectedName: string | null;
  fontScale: FontScale;
  onFontScaleChange: (next: FontScale) => void;
  lang: Language;
  onNavigateTab: (tab: AppTab) => void;
  onToggleElderMode: () => void;
  onSelectLanguage: (nextLang: Language) => void;
  onToggleSound: () => void;
  onPairBluetooth: () => void;
  onReadAloud: () => void;
  onTestSound: () => void;
  onSimulateCo: () => void;
  onStartBath: () => void;
  onCompleteSession: () => void;
  onCopyFamilyCode: () => void;
  onLogout: () => void;
}

export function AppDrawer({
  open,
  focusSearchOnOpen,
  onClose,
  activeTab,
  user,
  session,
  contacts,
  alertsCount,
  devices,
  online,
  soundMuted,
  btConnectedName,
  fontScale,
  onFontScaleChange,
  lang,
  onNavigateTab,
  onToggleElderMode,
  onSelectLanguage,
  onToggleSound,
  onPairBluetooth,
  onReadAloud,
  onTestSound,
  onSimulateCo,
  onStartBath,
  onCompleteSession,
  onCopyFamilyCode,
  onLogout,
}: AppDrawerProps) {
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const t = getCopy(lang);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (focusSearchOnOpen) {
      const timer = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => window.clearTimeout(timer);
    }
  }, [open, focusSearchOnOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const optedInCount = contacts.filter((c) => c.optedIn).length;
  const hasOpenSession = Boolean(
    session && session.state !== 'Closed' && session.state !== 'SafetyConfirmed'
  );

  const allItems = useMemo<DrawerItem[]>(() => {
    const items: DrawerItem[] = [
      {
        id: 'nav-session',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navSessionTitle,
        subtitle: hasOpenSession ? `${session?.state}` : t.navSessionSub,
        keywords: 'session timer start bath active grace countdown check in home',
        icon: <Clock size={18} />,
        badge: hasOpenSession ? session?.state : undefined,
        onSelect: () => {
          onNavigateTab('session');
          onClose();
        },
      },
      {
        id: 'nav-contacts',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navContactsTitle,
        subtitle: t.navContactsSub,
        keywords: 'contacts emergency family phone email priority opt in call alert test',
        icon: <User size={18} />,
        badge: `${optedInCount}/${contacts.length}`,
        onSelect: () => {
          onNavigateTab('contacts');
          onClose();
        },
      },
      {
        id: 'nav-alerts',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navAlertsTitle,
        subtitle: t.navAlertsSub,
        keywords: 'alerts log notifications email voice history ack outbox',
        icon: <Mail size={18} />,
        badge: String(alertsCount),
        onSelect: () => {
          onNavigateTab('alerts');
          onClose();
        },
      },
      {
        id: 'nav-watch',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navWatchTitle,
        subtitle: btConnectedName ? `${t.actBtPairedPrefix}: ${btConnectedName}` : t.navWatchSub,
        keywords: 'bluetooth smartwatch ble wearables voice assistant door sensor co air',
        icon: <Watch size={18} />,
        badge: btConnectedName ? 'BT' : String(devices.length),
        onSelect: () => {
          onNavigateTab('watch');
          onClose();
        },
      },
      {
        id: 'nav-family',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navFamilyTitle,
        subtitle: t.navFamilySub,
        keywords: 'family code status lookup recent baths history privacy',
        icon: <HeartHandshake size={18} />,
        badge: user.familyStatusCode,
        onSelect: () => {
          onNavigateTab('family');
          onClose();
        },
      },
      {
        id: 'nav-system',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navSystemTitle,
        subtitle: t.navSystemSub,
        keywords: 'system health performance speed uptime efficiency encryption metrics',
        icon: <Activity size={18} />,
        onSelect: () => {
          onNavigateTab('system');
          onClose();
        },
      },
      {
        id: 'nav-settings',
        sectionKey: 'Navigation',
        sectionLabel: t.secNavigation,
        title: t.navSettingsTitle,
        subtitle: t.navSettingsSub,
        keywords: 'settings preferences font size grace escalation 112 emergency routine language',
        icon: <Sliders size={18} />,
        onSelect: () => {
          onNavigateTab('settings');
          onClose();
        },
      },

      ...(hasOpenSession
        ? [
            {
              id: 'act-done',
              sectionKey: 'Safety Actions' as const,
              sectionLabel: t.secActions,
              title: t.actDoneTitle,
              subtitle: t.actDoneSub,
              keywords: 'done safe complete close session stop timer',
              icon: <Check size={18} />,
              onSelect: () => {
                onCompleteSession();
                onClose();
              },
            },
          ]
        : [
            {
              id: 'act-start',
              sectionKey: 'Safety Actions' as const,
              sectionLabel: t.secActions,
              title: `${t.actStartTitle} (${Math.round(user.defaultDurationSec / 60)} ${t.minUnit})`,
              subtitle: t.actStartSub,
              keywords: 'start bath timer begin session arm',
              icon: <Clock size={18} />,
              onSelect: () => {
                onStartBath();
                onClose();
              },
            },
          ]),
      {
        id: 'act-bt',
        sectionKey: 'Safety Actions',
        sectionLabel: t.secActions,
        title: btConnectedName ? `${t.actBtPairedPrefix}: ${btConnectedName}` : t.actBtPairTitle,
        subtitle: t.actBtPairSub,
        keywords: 'bluetooth connect pair watch wearable wrist heart rate',
        icon: <Bluetooth size={18} />,
        onSelect: () => {
          onPairBluetooth();
          onClose();
        },
      },
      {
        id: 'act-co-sim',
        sectionKey: 'Safety Actions',
        sectionLabel: t.secActions,
        title: t.actCoTitle,
        subtitle: t.actCoSub,
        keywords: 'co carbon monoxide smoke gas alarm emergency hazard simulate bypass test',
        icon: <AlertTriangle size={18} />,
        danger: true,
        onSelect: () => {
          onSimulateCo();
          onClose();
        },
      },
      {
        id: 'act-call-112',
        sectionKey: 'Safety Actions',
        sectionLabel: t.secActions,
        title: `${t.actCall112Title} (${user.emergencyNumber ?? '112'})`,
        subtitle: t.actCall112Sub,
        keywords: '112 911 emergency sos call ambulance police dial',
        icon: <PhoneCall size={18} />,
        danger: true,
        href: `tel:${user.emergencyNumber ?? '112'}`,
      },
      {
        id: 'act-copy-code',
        sectionKey: 'Safety Actions',
        sectionLabel: t.secActions,
        title: `${t.actCopyCodeTitle} (${user.familyStatusCode})`,
        subtitle: t.actCopyCodeSub,
        keywords: 'copy family code share status',
        icon: <Copy size={18} />,
        onSelect: () => {
          onCopyFamilyCode();
          onClose();
        },
      },

      {
        id: 'acc-elder',
        sectionKey: 'Accessibility',
        sectionLabel: t.secAccessibility,
        title: user.elderMode ? t.accElderSwitchFull : t.accElderEnable,
        subtitle: user.elderMode ? t.accElderActiveSub : t.accElderOffSub,
        keywords: 'elder mode senior accessible large buttons simple view switch dashboard',
        icon: <ShieldCheck size={18} />,
        onSelect: () => {
          onToggleElderMode();
          onClose();
        },
      },
      {
        id: 'acc-read',
        sectionKey: 'Accessibility',
        sectionLabel: t.secAccessibility,
        title: t.accReadTitle,
        subtitle: t.accReadSub,
        keywords: 'read aloud voice speak accessibility',
        icon: <Volume2 size={18} />,
        onSelect: () => {
          onReadAloud();
          onClose();
        },
      },
      {
        id: 'acc-sound',
        sectionKey: 'Accessibility',
        sectionLabel: t.secAccessibility,
        title: t.accSoundTitle,
        subtitle: t.accSoundSub,
        keywords: 'sound audio alarm chime siren speaker test',
        icon: <Bell size={18} />,
        onSelect: () => {
          onTestSound();
          onClose();
        },
      },
    ];

    for (const c of contacts) {
      items.push({
        id: `contact-${c.id}`,
        sectionKey: 'Emergency Contacts',
        sectionLabel: t.secContacts,
        title: `${t.callLabel} ${c.name}`,
        subtitle: `#${c.priority} · ${c.phone} · ${c.email}`,
        keywords: `contact call relative ${c.name} ${c.phone} ${c.email}`,
        icon: <PhoneCall size={18} />,
        badge: `#${c.priority}`,
        href: `tel:${c.phone}`,
      });
    }

    for (const d of devices) {
      items.push({
        id: `dev-${d.deviceId}`,
        sectionKey: 'Sensors',
        sectionLabel: t.secSensors,
        title: t.remoteSensorTitle,
        subtitle: `${d.deviceId} · ${d.lastPpm ?? 4} ppm`,
        keywords: `device hardware sensor door co air ${d.deviceId} ${d.label}`,
        icon: <Cpu size={18} />,
        onSelect: () => {
          onNavigateTab('watch');
          onClose();
        },
      });
    }

    return items;
  }, [
    alertsCount,
    btConnectedName,
    contacts,
    devices,
    hasOpenSession,
    onClose,
    onCompleteSession,
    onCopyFamilyCode,
    onNavigateTab,
    onPairBluetooth,
    onReadAloud,
    onSimulateCo,
    onStartBath,
    onTestSound,
    onToggleElderMode,
    optedInCount,
    session?.state,
    t,
    user.defaultDurationSec,
    user.elderMode,
    user.emergencyNumber,
    user.familyStatusCode,
  ]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredItems = useMemo(() => {
    if (!normalizedQuery) return allItems;
    const terms = normalizedQuery.split(/\s+/).filter(Boolean);
    return allItems.filter((item) => {
      const hay = `${item.title} ${item.subtitle} ${item.keywords} ${item.sectionLabel}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  }, [allItems, normalizedQuery]);

  const sectionsOrder: DrawerItem['sectionKey'][] = [
    'Navigation',
    'Safety Actions',
    'Accessibility',
    'Emergency Contacts',
    'Sensors',
  ];

  if (!open) return null;

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="app-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t.menuSearchTitle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div className="brand-mark">
            <div className="brand-icon" style={{ width: 38, height: 38 }}>
              <img src="/bathsafe-logo.jpg" alt="BathSafe Logo" className="brand-logo-img" />
            </div>
            <div>
              <strong style={{ fontSize: '1.08rem', fontFamily: 'var(--font-display)' }}>
                {t.menuSearchTitle}
              </strong>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{user.name}</span>
                <span>·</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: online ? 'var(--forest)' : 'var(--crimson)' }}>
                  {online ? <Wifi size={12} /> : <WifiOff size={12} />}
                  {online ? t.protectedLabel : t.offlineLabel}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn"
            style={{ padding: '7px 10px' }}
            aria-label="Close menu"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="drawer-search-wrap">
          <Search size={17} className="drawer-search-icon" />
          <input
            ref={searchInputRef}
            type="search"
            className="drawer-search-input"
            placeholder={t.searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t.searchBtn}
          />
          {query && (
            <button
              type="button"
              className="drawer-search-clear"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Consolidated Font Size + 3-Way Language Switcher (English, Hindi, Telugu) + Sound + Sign Out */}
        <div className="drawer-font-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <FontScaleControl scale={fontScale} onChange={onFontScaleChange} label={t.fontSizeLabel} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '6px 10px', fontSize: '0.78rem', minHeight: 34 }}
                onClick={onToggleSound}
              >
                {soundMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                {soundMuted ? t.soundMuted : t.soundOn}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '6px 10px', fontSize: '0.78rem', minHeight: 34 }}
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                title={t.signOut}
              >
                <LogOut size={14} />
                {t.signOut}
              </button>
            </div>
          </div>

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
                style={{
                  border: '1px solid var(--border-strong)',
                  padding: '6px 12px',
                  fontSize: '0.8rem',
                }}
                onClick={() => onSelectLanguage(code)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="drawer-body">
          {filteredItems.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', marginTop: 8 }}>
              <p style={{ margin: '0 0 8px', fontWeight: 700 }}>
                {t.noSearchResultsTitle} &ldquo;{query}&rdquo;
              </p>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                {t.noSearchResultsHint}
              </p>
            </div>
          ) : (
            sectionsOrder.map((secKey) => {
              const itemsInSection = filteredItems.filter((item) => item.sectionKey === secKey);
              if (itemsInSection.length === 0) return null;
              return (
                <div key={secKey} className="drawer-section">
                  <div className="eyebrow" style={{ marginBottom: 8 }}>
                    {itemsInSection[0].sectionLabel}
                  </div>
                  <div className="drawer-item-list">
                    {itemsInSection.map((item) => {
                      const isCurrent = item.id === `nav-${activeTab}` && !user.elderMode;
                      const inner = (
                        <>
                          <div className={`drawer-item-icon ${item.danger ? 'danger' : ''}`}>
                            {item.icon}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>{item.title}</div>
                            <div
                              style={{
                                fontSize: '0.78rem',
                                color: 'var(--text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.subtitle}
                            </div>
                          </div>
                          {item.badge && (
                            <span className={`badge ${item.danger ? 'badge-red' : 'badge-green'} mono`}>
                              {item.badge}
                            </span>
                          )}
                        </>
                      );

                      if (item.href) {
                        return (
                          <a
                            key={item.id}
                            href={item.href}
                            className={`drawer-item ${item.danger ? 'danger' : ''}`}
                            onClick={onClose}
                          >
                            {inner}
                          </a>
                        );
                      }

                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`drawer-item ${isCurrent ? 'active' : ''} ${item.danger ? 'danger' : ''}`}
                          onClick={item.onSelect}
                        >
                          {inner}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
