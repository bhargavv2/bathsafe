import { getCopy } from '../i18n';
import type { Language, SessionState } from '../types';

export function CoWaveformChart({
  latestPpm,
  coTriggered,
  lang = 'en',
}: {
  latestPpm: number;
  coTriggered: boolean;
  lang?: Language;
}) {
  const t = getCopy(lang);
  const points = coTriggered
    ? [4, 5, 4, 6, 8, 12, 48, 125, Math.max(185, latestPpm), Math.max(210, latestPpm)]
    : [3, 4, 3, 5, 4, 6, 4, 3, 5, latestPpm];

  const maxVal = Math.max(100, ...points) * 1.15;
  const w = 420;
  const h = 105;
  const stepX = w / (points.length - 1);

  const coords = points.map((val, i) => {
    const x = i * stepX;
    const y = h - (val / maxVal) * (h - 14) - 6;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = `M ${coords.join(' L ')}`;
  const areaPath = `${linePath} L ${w},${h} L 0,${h} Z`;
  const thresholdY = h - (70 / maxVal) * (h - 14) - 6;
  const stroke = coTriggered ? '#841b23' : '#113327';
  const fill = coTriggered ? 'rgba(132, 27, 35, 0.16)' : 'rgba(17, 51, 39, 0.1)';

  return (
    <div>
      <div className="row-between" style={{ marginBottom: 8 }}>
        <div>
          <strong style={{ fontSize: '0.94rem' }}>{t.airMonitorTitle}</strong>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            {t.airMonitorSub}
          </div>
        </div>
        <span className={`badge ${coTriggered ? 'badge-red' : 'badge-green'}`}>
          {coTriggered ? `${latestPpm} ppm CRITICAL` : `${latestPpm} ppm SAFE`}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 105, display: 'block' }}>
        <line
          x1="0"
          y1={thresholdY}
          x2={w}
          y2={thresholdY}
          stroke="rgba(132, 27, 35, 0.45)"
          strokeDasharray="5 4"
          strokeWidth="1.2"
        />
        <path d={areaPath} fill={fill} />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.8" strokeLinecap="round" />
      </svg>
    </div>
  );
}

export function SafetyStatusPipeline({
  state,
  lang = 'en',
}: {
  state: SessionState | null;
  lang?: Language;
}) {
  const t = getCopy(lang);
  const isAlert =
    state === 'Alerting' ||
    state === 'SafetyUnconfirmed' ||
    state === 'EmergencyEscalation' ||
    state === 'CoAlarm';
  const isGrace = state === 'Grace';
  const isActive = state === 'Active';

  const nodes = [
    { name: 'App & Sensors', sub: state === 'CoAlarm' ? 'Air Alert' : 'Watch & Door', lit: true, alert: state === 'CoAlarm' },
    { name: 'Secure Edge', sub: 'Rate Protected', lit: Boolean(state), alert: false },
    { name: 'Safety Engine', sub: 'State Machine', lit: Boolean(state), alert: isAlert },
    { name: 'Encrypted Vault', sub: 'Private Data', lit: Boolean(state), alert: false },
    { name: 'Cloud Timer', sub: isGrace ? 'Grace Loop' : isActive ? 'Armed' : 'Standby', lit: isActive || isGrace || isAlert, alert: isGrace },
    { name: 'Family Alerts', sub: isAlert ? 'Dispatching!' : 'Ready', lit: isAlert, alert: isAlert },
  ];

  return (
    <div>
      <div className="row-between">
        <strong style={{ fontSize: '0.92rem' }}>{t.pipelineTitle}</strong>
        <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--forest)' }}>
          {t.pipelineBadge}
        </span>
      </div>
      <div className="aws-pipeline">
        {nodes.map((n) => (
          <div key={n.name} className={`pipeline-node ${n.alert ? 'alert' : n.lit ? 'lit' : ''}`}>
            <div style={{ fontWeight: 700 }}>{n.name}</div>
            <div style={{ fontSize: '0.7rem', opacity: 0.85 }}>{n.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
