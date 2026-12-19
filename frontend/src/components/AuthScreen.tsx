import { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { FontScale, FontScaleControl } from './FontScaleControl';

interface AuthScreenProps {
  onAuthenticated: (token: string, demoDevice?: { deviceId: string; secret: string }) => Promise<void>;
  fontScale: FontScale;
  onFontScaleChange: (next: FontScale) => void;
}

type AuthView = 'login' | 'register' | 'forgot' | 'reset';

const SAMPLE_GOOGLE_ACCOUNTS = [
  { email: 'asha.elder@gmail.com', label: 'Asha Devi (Personal Gmail)' },
  { email: 'rahul.caregiver@gmail.com', label: 'Rahul Sharma (Caregiver Gmail)' },
];

export function AuthScreen({ onAuthenticated, fontScale, onFontScaleChange }: AuthScreenProps) {
  const [view, setView] = useState<AuthView>('login');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [showGoogleModal, setShowGoogleModal] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [googleEmailInput, setGoogleEmailInput] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [previewOutboxCode, setPreviewOutboxCode] = useState<string | null>(null);

  useEffect(() => {
    void api
      .authConfig()
      .then((c) => setGoogleEnabled(c.googleEnabled))
      .catch(() => setGoogleEnabled(false));
  }, []);

  async function handleGoogleClick() {
    setError(null);
    const redirectUri = `${window.location.origin}/auth/callback`;
    if (googleEnabled) {
      try {
        const res = await api.googleAuthUrl(redirectUri);
        window.location.href = res.url;
        return;
      } catch {
        // Fallback to account modal if redirect construction fails
      }
    }
    setShowGoogleModal(true);
  }

  async function signInWithGoogleEmail(selectedEmail: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.googleCallback(
        `google-preview:${selectedEmail.trim()}`,
        `${window.location.origin}/auth/callback`
      );
      setShowGoogleModal(false);
      await onAuthenticated(res.token);
    } catch (err) {
      setShowGoogleModal(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLoginOrRegister(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfoMsg(null);
    try {
      const res =
        view === 'login'
          ? await api.login(email, password)
          : await api.register({
              name,
              email,
              phone,
              password,
              role: 'elder',
              language: 'en',
              elderMode: true,
            });
      await onAuthenticated(res.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendResetEmail(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfoMsg(null);
    setPreviewOutboxCode(null);
    try {
      const res = await api.forgotPassword(email);
      setInfoMsg(`Verification code sent to ${res.destinationHint}. Enter the 6-digit code below.`);
      const outbox = await api.listOutbox();
      const latest = outbox.emails.find((m) => m.to.toLowerCase() === email.trim().toLowerCase() && m.code);
      if (latest?.code) {
        setPreviewOutboxCode(latest.code);
      }
      setView('reset');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(email, resetCode, newPassword);
      setInfoMsg('Password updated. Sign in with your new password.');
      setPassword('');
      setPreviewOutboxCode(null);
      setView('login');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDemoLogin() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.demoLogin();
      await onAuthenticated(res.token, res.demoDevice);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <header className="auth-topbar">
        <div className="auth-brand-link">
          <img src="/bathsafe-logo.jpg" alt="BathSafe" className="auth-logo-mark" />
          <div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.15rem', color: 'var(--forest-deep)', lineHeight: 1.1 }}>
              BathSafe
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Someone notices if you don’t come out.
            </div>
          </div>
        </div>
        <FontScaleControl scale={fontScale} onChange={onFontScaleChange} />
      </header>

      <main className="auth-center-stage">
        <div className="auth-card">
          <div className="auth-card-header">
            <div className="badge badge-green" style={{ marginBottom: 10 }}>
              <Lock size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
              Private Safety Check-In
            </div>
            <h1>
              {view === 'login' && 'Welcome back'}
              {view === 'register' && 'Create your account'}
              {view === 'forgot' && 'Reset password'}
              {view === 'reset' && 'Enter reset code'}
            </h1>
            <p>
              {view === 'login' && 'Sign in to access your timers, contacts, and live alerts.'}
              {view === 'register' && 'Set up automated bathroom check-ins in under a minute.'}
              {view === 'forgot' && 'Receive a verification code at your registered email.'}
              {view === 'reset' && 'Check your email and enter the 6-digit code.'}
            </p>
          </div>

          {(view === 'login' || view === 'register') && (
            <div className="auth-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'login'}
                className={`auth-tab-btn ${view === 'login' ? 'active' : ''}`}
                onClick={() => {
                  setError(null);
                  setView('login');
                }}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'register'}
                className={`auth-tab-btn ${view === 'register' ? 'active' : ''}`}
                onClick={() => {
                  setError(null);
                  setView('register');
                }}
              >
                Create Account
              </button>
            </div>
          )}

          {(view === 'login' || view === 'register') && (
            <>
              <button className="google-btn" type="button" disabled={busy} onClick={handleGoogleClick}>
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                Continue with Google
              </button>

              <div className="divider">or with email</div>
            </>
          )}

          {error && <div className="banner banner-co">{error}</div>}
          {infoMsg && <div className="banner banner-ok">{infoMsg}</div>}
          {previewOutboxCode && (
            <div className="banner banner-grace">
              <strong>Verification Code:</strong> <code className="mono">{previewOutboxCode}</code>
            </div>
          )}

          {(view === 'login' || view === 'register') && (
            <form className="form-grid" onSubmit={handleLoginOrRegister}>
              {view === 'register' && (
                <>
                  <div>
                    <label className="field-label">Full Name</label>
                    <input
                      className="input"
                      placeholder="e.g. Bhargav Sai"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="field-label">Phone Number</label>
                    <input
                      className="input"
                      placeholder="9876543210 or +919876543210"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      required
                    />
                  </div>
                </>
              )}

              <div>
                <label className="field-label">Email Address</label>
                <input
                  className="input"
                  type="email"
                  placeholder="you@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div>
                <div className="row-between" style={{ marginBottom: 4 }}>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    Password
                  </label>
                  {view === 'login' && (
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}
                      onClick={() => {
                        setError(null);
                        setInfoMsg(null);
                        setView('forgot');
                      }}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    className="input"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Minimum 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((s) => !s)}
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: 'var(--text-muted)',
                    }}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <button className="btn btn-primary" style={{ padding: '12px 16px' }} type="submit" disabled={busy}>
                {busy ? 'Signing in...' : view === 'login' ? 'Sign In' : 'Create Account'}
              </button>
            </form>
          )}

          {view === 'forgot' && (
            <form className="form-grid" onSubmit={handleSendResetEmail}>
              <div>
                <label className="field-label">Registered Email</label>
                <input
                  className="input"
                  type="email"
                  placeholder="you@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                <KeyRound size={17} />
                {busy ? 'Sending code...' : 'Send Reset Code'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setError(null);
                  setView('login');
                }}
              >
                Back to Sign In
              </button>
            </form>
          )}

          {view === 'reset' && (
            <form className="form-grid" onSubmit={handleResetPassword}>
              <div>
                <label className="field-label">Email</label>
                <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <div>
                <label className="field-label">6-Digit Code</label>
                <input
                  className="input mono"
                  placeholder="482910"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="field-label">New Password</label>
                <input
                  className="input"
                  type="password"
                  placeholder="Minimum 8 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {busy ? 'Updating...' : 'Update Password'}
              </button>
              <button type="button" className="btn" onClick={() => setView('login')}>
                Cancel
              </button>
            </form>
          )}

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)', textAlign: 'center' }}>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={handleDemoLogin}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: '0.84rem',
                fontWeight: 700,
                color: 'var(--forest)',
                cursor: 'pointer',
              }}
            >
              <ShieldCheck size={16} />
              1-Tap Guest Login (Asha Devi)
            </button>
          </div>
        </div>
      </main>

      <footer className="auth-footer-meta">
        End-to-end encrypted contacts • Server-side timers • BathSafe does not detect gas or dispatch 112 directly.
      </footer>

      {showGoogleModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>Sign in with Google</h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
              {googleEnabled
                ? 'Choose a Google account to sign in.'
                : 'Google Cloud OAuth Client ID is not configured on this server yet. In preview mode you can choose/enter a Gmail address; on live AWS, configure Cognito Google IdP or use Email Sign In / Create Account.'}
            </p>
            <div className="form-grid" style={{ marginBottom: 14 }}>
              {SAMPLE_GOOGLE_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  className="list-item row-between"
                  style={{ cursor: 'pointer', color: 'var(--text)', width: '100%' }}
                  onClick={() => signInWithGoogleEmail(acc.email)}
                >
                  <span>
                    <strong>{acc.label}</strong>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{acc.email}</div>
                  </span>
                  <span className="badge badge-green">Continue →</span>
                </button>
              ))}
            </div>
            <form
              className="form-grid"
              onSubmit={(e) => {
                e.preventDefault();
                if (googleEmailInput.trim()) void signInWithGoogleEmail(googleEmailInput);
              }}
            >
              <input
                className="input"
                type="email"
                placeholder="Enter your Gmail (e.g. name@gmail.com)"
                value={googleEmailInput}
                onChange={(e) => setGoogleEmailInput(e.target.value)}
                required
              />
              <div className="row-between">
                <button type="button" className="btn" onClick={() => setShowGoogleModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Continue
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
