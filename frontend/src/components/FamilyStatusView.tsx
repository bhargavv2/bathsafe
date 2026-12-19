import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { getCopy } from '../i18n';
import type { Language } from '../types';

interface FamilyStatusViewProps {
  defaultCode?: string;
  lang?: Language;
}

export function FamilyStatusView({ defaultCode = '', lang = 'en' }: FamilyStatusViewProps) {
  const t = getCopy(lang);
  const [code, setCode] = useState(defaultCode);
  const [result, setResult] = useState<{
    userName: string;
    status: string;
    updatedAt: number | null;
    coTriggered: boolean;
    acknowledgedBy: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function lookup(e?: React.FormEvent) {
    e?.preventDefault();
    if (!code.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.getFamilyStatus(code.trim());
      setResult(data);
    } catch (err) {
      setError((err as Error).message);
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="card">
        <div className="eyebrow">{t.familyEyebrow}</div>
        <h2 style={{ margin: '0 0 6px' }}>{t.familyHeading}</h2>
        <p style={{ color: 'var(--text-secondary)', marginTop: 0 }}>{t.familyDesc}</p>
        <form onSubmit={lookup} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            className="input mono"
            style={{ maxWidth: 240 }}
            placeholder={t.enterFamilyCodePlaceholder}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? t.checkingBtn : t.checkStatusBtn}
          </button>
        </form>
      </div>

      {error && <div className="banner banner-co">{error}</div>}
      {result && (
        <div className="forest-card">
          <div className="row-between" style={{ marginBottom: 10 }}>
            <span className="forest-status-pill">
              <ShieldCheck size={14} />
              {result.status}
            </span>
            <span style={{ fontSize: '0.82rem', color: '#c4d8cc' }}>
              {result.updatedAt ? new Date(result.updatedAt).toLocaleTimeString() : '—'}
            </span>
          </div>
          <h3 style={{ margin: '0 0 4px', fontSize: '1.35rem' }}>{result.userName}</h3>
          {result.coTriggered && (
            <p style={{ color: '#fda4af', fontWeight: 700, margin: '6px 0' }}>
              {t.coSimulatedTag}
            </p>
          )}
          <p style={{ margin: 0, color: '#d5e5db', fontSize: '0.9rem' }}>
            {result.acknowledgedBy ?? t.pipelineBadge}
          </p>
        </div>
      )}
    </div>
  );
}
