import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Eye, EyeOff, LoaderCircle, LockKeyhole, LogIn, ShieldCheck, UserPlus, X } from 'lucide-react';
import { authenticate, type AppUser } from '../lib/auth';

export type AuthMode = 'login' | 'signup';

type AuthModalProps = {
  initialMode: AuthMode;
  onClose: () => void;
  onAuthenticated: (user: AppUser) => void;
};

export function AuthModal({ initialMode, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.setTimeout(() => emailRef.current?.focus(), 60);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [busy, onClose]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError('');
    setNotice('');
    setPassword('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!email.trim() || password.length < 8) {
      setError('Enter your email and a password containing at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const result = await authenticate(mode, email.trim(), password);
      if (result.needsConfirmation) {
        setNotice('Check your email to confirm your account, then log in.');
        setPassword('');
      } else if (result.user) {
        onAuthenticated(result.user);
      } else {
        setError('The server did not return an account session. Please try again.');
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The request could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="modal auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <div className="modal__header">
          <div className="modal__heading-icon"><LockKeyhole size={21} /></div>
          <div className="modal__heading-copy">
            <h2 id="auth-title">Welcome to WorldStream TV</h2>
            <p>Watch freely. Manage channels with an Admin account.</p>
          </div>
          <button className="modal__close icon-button" type="button" onClick={onClose} disabled={busy} aria-label="Close"><X size={19} /></button>
        </div>
        <div className="modal-tabs" role="tablist" aria-label="Account access">
          <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} type="button" onClick={() => switchMode('login')}><LogIn size={16} /> Log in</button>
          <button role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'active' : ''} type="button" onClick={() => switchMode('signup')}><UserPlus size={16} /> Sign up</button>
        </div>
        <form onSubmit={submit} noValidate>
          <div className="modal__body">
            <div className="form-intro">
              <h3>{mode === 'login' ? 'Log in to your account' : 'Create your account'}</h3>
              <p>{mode === 'login' ? 'Admin accounts can manage the shared channel list.' : 'Registration is restricted to the authorized Admin email.'}</p>
            </div>
            <label className="form-field">
              <span>Email address <b>*</b></span>
              <input ref={emailRef} type="email" value={email} maxLength={254} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" required />
            </label>
            <label className="form-field">
              <span>Password <b>*</b></span>
              <span className="password-field">
                <input type={showPassword ? 'text' : 'password'} value={password} minLength={8} maxLength={72} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
                <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button>
              </span>
              <small>8–72 characters. Your session uses an HTTP-only cookie.</small>
            </label>
            {mode === 'signup' && <div className="auth-role-note"><ShieldCheck size={16} /><span>Only the configured Admin email can register. All other signup attempts are rejected.</span></div>}
            {error && <div className="form-error" role="alert"><AlertCircle size={15} />{error}</div>}
            {notice && <div className="auth-notice" role="status"><ShieldCheck size={15} />{notice}</div>}
          </div>
          <div className="modal__footer">
            <span className="modal-privacy"><LockKeyhole size={13} /> No account data in localStorage</span>
            <div className="modal__footer-actions">
              <button className="button button--ghost" type="button" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="button button--primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : mode === 'login' ? <LogIn size={16} /> : <UserPlus size={16} />}{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
