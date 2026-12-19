import { useEffect, useState } from 'react';
import { Cpu, Database, KeyRound, RefreshCw, ShieldCheck, Timer, Zap } from 'lucide-react';
import { api } from '../api';
import { getCopy } from '../i18n';
import type { AwsEfficiencySnapshot, Language } from '../types';

function cleanLabel(text: string): string {
  return text
    .replace(/Amazon Cognito/gi, 'Identity Verification')
    .replace(/API Gateway HTTP API v2/gi, 'Edge API Routing')
    .replace(/REST API v1/gi, 'Legacy Routing')
    .replace(/AWS KMS/gi, 'Envelope Encryption')
    .replace(/KMS/gi, 'Encryption')
    .replace(/DynamoDB/gi, 'Encrypted NoSQL Store')
    .replace(/Amazon /gi, '')
    .replace(/EventBridge Scheduler/gi, 'Precision Cloud Timers')
    .replace(/EventBridge/gi, 'Cloud Timers')
    .replace(/AWS IoT Core/gi, 'Smart Sensor Gateway')
    .replace(/IoT Core/gi, 'Sensor Gateway')
    .replace(/CloudFront Edge WAFv2/gi, 'Global Edge Shield')
    .replace(/CloudFront/gi, 'Global Edge CDN')
    .replace(/AWS Lambda/gi, 'Serverless Compute')
    .replace(/Lambda/gi, 'Serverless Workers')
    .replace(/AWS/gi, 'Cloud');
}

export function SystemHealthView({ lang = 'en' }: { lang?: Language }) {
  const t = getCopy(lang);
  const [data, setData] = useState<AwsEfficiencySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [elderCount, setElderCount] = useState(1000);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await api.awsEfficiency();
      setData(snap);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return (
      <div className="card">
        <div className="eyebrow">SYSTEM RELIABILITY &amp; PERFORMANCE</div>
        <p style={{ margin: 0, color: 'var(--text-muted)' }}>Loading live performance telemetry...</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="banner banner-co">
        {error ?? 'Could not load system health metrics.'}
      </div>
    );
  }

  const scaleFactor = elderCount / 1000;
  const scaledNaive = (data.costBenchmark1000Elders.naiveMonthlyUsd * scaleFactor).toFixed(2);
  const scaledBathSafe = (data.costBenchmark1000Elders.bathsafeServerlessMonthlyUsd * scaleFactor).toFixed(2);
  const rt = data.runtime;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="forest-card" style={{ marginBottom: 0 }}>
        <div className="row-between" style={{ alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div className="eyebrow" style={{ color: '#d8f29b' }}>
              {t.sysEyebrow}
            </div>
            <h2
              style={{
                margin: '4px 0 6px',
                fontFamily: 'var(--font-display)',
                fontSize: '1.65rem',
                lineHeight: 1.15,
              }}
            >
              {data.costBenchmark1000Elders.savingsPct}% {t.sysHeadingSuffix}
            </h2>
            <p style={{ margin: 0, color: '#c4d8cc', fontSize: '0.92rem' }}>
              Every layer eliminates idle polling, redundant encryption lookups, unindexed database scans, and unauthorized traffic before compute runs.
            </p>
          </div>
          <button
            className="btn btn-lime"
            style={{ flexShrink: 0 }}
            onClick={load}
            disabled={loading}
          >
            <RefreshCw size={16} />
            {t.sysRefreshBtn}
          </button>
        </div>
      </div>

      <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="kpi-card">
          <div className="kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <KeyRound size={14} color="#113327" />
            Encryption Key Cache Rate
          </div>
          <div className="kpi-value">{rt.kmsCallsSavedPct}%</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {rt.kmsDekCacheHits} local cache hits vs {rt.kmsGenerateDataKeyCalls + rt.kmsDecryptCalls} key calls
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Database size={14} color="#113327" />
            Full Table Scans
          </div>
          <div className="kpi-value">{rt.dynamoScanCalls}</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {rt.dynamoQueryCalls} indexed queries · {rt.dynamoGetCalls} point reads · {rt.dynamoWriteCalls} writes
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Timer size={14} color="#113327" />
            Stale Timers Pruned
          </div>
          <div className="kpi-value">{rt.schedulesPruned}</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {rt.schedulesCreated} active timers armed · 0 cron polling
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Cpu size={14} color="#113327" />
            Serverless Runtime Size
          </div>
          <div className="kpi-value">2.1 MB</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Fast startup bundle · Persistent TLS connection pooling
          </div>
        </div>
      </div>

      <div className="card">
        <div className="row-between" style={{ marginBottom: 12 }}>
          <div>
            <div className="eyebrow">SCALE EFFICIENCY</div>
            <h3 style={{ margin: '2px 0 0', fontSize: '1.15rem' }}>
              Monthly Infrastructure Cost at {elderCount.toLocaleString()} Active Households
            </h3>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="badge badge-amber">Standard Hosting: ${scaledNaive}/mo</span>
            <span className="badge badge-green">BathSafe Optimized: ${scaledBathSafe}/mo</span>
          </div>
        </div>

        <label style={{ display: 'block', marginBottom: 14 }}>
          <div className="row-between" style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: 6 }}>
            <span>Simulate concurrent household scale:</span>
            <strong className="mono">{elderCount.toLocaleString()} households ({(elderCount * 30).toLocaleString()} baths/mo)</strong>
          </div>
          <input
            type="range"
            min={100}
            max={10000}
            step={100}
            value={elderCount}
            onChange={(e) => setElderCount(Number(e.target.value))}
            style={{ width: '100%', accentColor: 'var(--forest)' }}
          />
        </label>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border)' }}>
                <th style={{ padding: '8px 6px' }}>Layer</th>
                <th style={{ padding: '8px 6px' }}>Standard Setup</th>
                <th style={{ padding: '8px 6px' }}>BathSafe Architecture</th>
                <th style={{ padding: '8px 6px', textAlign: 'right' }}>Est. Cost</th>
              </tr>
            </thead>
            <tbody>
              {data.costBenchmark1000Elders.breakdown.map((row) => (
                <tr key={row.layer} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '10px 6px', fontWeight: 700 }}>{row.layer}</td>
                  <td style={{ padding: '10px 6px', color: 'var(--text-muted)' }}>
                    {cleanLabel(row.naiveAwsApproach)} (${(row.naiveUsd * scaleFactor).toFixed(2)})
                  </td>
                  <td style={{ padding: '10px 6px', color: 'var(--forest)', fontWeight: 600 }}>
                    {cleanLabel(row.bathsafeApproach)}
                  </td>
                  <td style={{ padding: '10px 6px', textAlign: 'right', fontWeight: 800 }} className="mono">
                    ${(row.bathsafeUsd * scaleFactor).toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
        {data.optimizations.map((opt) => (
          <div key={opt.id} className="card" style={{ marginBottom: 0 }}>
            <div className="row-between" style={{ marginBottom: 8 }}>
              <span className="badge badge-green">
                <Zap size={12} />
                {cleanLabel(opt.service)}
              </span>
              <span className="badge badge-blue mono">{opt.impactMetric}</span>
            </div>
            <h4 style={{ margin: '0 0 6px', fontSize: '1rem' }}>{cleanLabel(opt.optimization)}</h4>
            <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {cleanLabel(opt.detail)}
            </p>
          </div>
        ))}
      </div>

      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 12,
            background: 'var(--mint)',
            color: 'var(--forest)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          <ShieldCheck size={20} />
        </div>
        <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>Production Safeguards Active:</strong> Edge rate limiting,
          encrypted contact vault with automatic point-in-time recovery, and redundant cloud timer queues.
        </div>
      </div>
    </div>
  );
}
