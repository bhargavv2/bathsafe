import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Lock } from 'lucide-react';
import { api } from '../api';
import { FontScale, FontScaleControl } from './FontScaleControl';

interface AckViewProps {
  token: string;
  onBackHome: () => void;
  fontScale: FontScale;
  onFontScaleChange: (next: FontScale) => void;
}

export function AckView({ token, onBackHome, fontScale, onFontScaleChange }: AckViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [info, setInfo] = useState<{
    valid: boolean;
    expired: boolean;
    userName: string;
    contactName: string;
    sessionState: string;
    purpose: string;
    actionTaken: string;
    coTriggered: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAckInfo(token)
      .then((res) => {
        if (active) setInfo(res);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function handleAction(action: 'checking' | 'confirmed') {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.submitAck(token, action);
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              sessionState: res.session.state,
              actionTaken: res.actionTaken,
            }
          : prev
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ maxWidth: 540, margin: '28px auto', padding: '0 20px 64px' }}>
      <div className="row-between" style={{ marginBottom: 22 }}>
        <div className="brand-mark">
          <div className="brand-icon">
            <img src="/bathsafe-logo.jpg" alt="BathSafe Logo" className="brand-logo-img" />
          </div>
          <strong style={{ fontSize: '1.15rem' }}>BathSafe</strong>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <FontScaleControl scale={fontScale} onChange={onFontScaleChange} />
          <span className="mint-pill-badge">
            <Lock size={12} />
            SECURE LINK
          </span>
        </div>
      </div>

      {loading && <div className="card">Verifying single-purpose cryptographic link...</div>}
      {error && <div className="banner banner-co">{error}</div>}

      {info && (
        <>
          <div className="eyebrow">TRUSTED CONTACT RESPONSE</div>
          <h1 className="hero-title" style={{ marginBottom: 14 }}>
            {info.coTriggered ? 'Possible CO hazard alert.' : `Check on ${info.userName}.`}
          </h1>

          {info.coTriggered ? (
            <div className="crimson-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <AlertTriangle size={22} />
                <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                  TEST / SIMULATED
                </span>
              </div>
              <p style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700 }}>
                Possible CO hazard at {info.userName}&apos;s home. Call 112. Do not enter the affected area. Tell {info.userName} by phone or from outside to get to fresh air.
              </p>
            </div>
          ) : (
            <div className="amber-card">
              <div className="amber-status-pill" style={{ marginBottom: 10 }}>
                SESSION {info.sessionState}
              </div>
              <p style={{ margin: 0, fontWeight: 700, fontSize: '1.02rem' }}>
                {info.userName}&apos;s bath session is overdue and they have not confirmed they are safe. This is not a confirmed emergency. Check on them now.
              </p>
            </div>
          )}

          <div className="card">
            <div className="eyebrow">WHAT TO DO NEXT</div>
            <p style={{ margin: '0 0 10px', fontWeight: 700 }}>Hello {info.contactName},</p>
            <ol style={{ margin: 0, paddingLeft: 20, color: 'var(--text-secondary)', display: 'grid', gap: 6 }}>
              <li>Phone {info.userName} first.</li>
              <li>Knock and shout outside the bathroom door if nearby.</li>
              <li>If there is no answer, call <strong>112</strong> and get help to open the door.</li>
              <li>Open outside doors and windows; never enter an unventilated unsafe space.</li>
            </ol>
          </div>

          {info.expired ? (
            <div className="banner banner-co">This single-purpose link has expired.</div>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              <button
                className="btn btn-primary btn-full"
                disabled={submitting}
                onClick={() => handleAction('confirmed')}
              >
                <Check size={18} />
                Acknowledge — Person is Safe
              </button>
              <button
                className="btn btn-full"
                disabled={submitting}
                onClick={() => handleAction('checking')}
              >
                I am checking on them now
              </button>
            </div>
          )}

          {info.actionTaken !== 'none' && (
            <div className="banner banner-ok" style={{ marginTop: 14 }}>
              Recorded response: <strong>{info.actionTaken}</strong> (Session: {info.sessionState}).
            </div>
          )}
        </>
      )}

      <div style={{ marginTop: 18 }}>
        <button className="btn btn-full" onClick={onBackHome}>
          → Return to BathSafe
        </button>
      </div>
    </div>
  );
}
