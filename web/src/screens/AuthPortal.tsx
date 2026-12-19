import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { requestSignupCode, signIn, signUp } from '../api/auth';
import { ApiError, errorText } from '../api/errors';
import {
  forgotPassword,
  getPreferredPortal,
  parsePortalParam,
  PORTAL_META,
  portalHome,
  resetPassword,
  setPreferredPortal,
  type PortalRole,
} from '../api/portal';
import { setWorkspaceId } from '../api/workspace';
import { Link, navigate, useLocation } from '../lib/router';
import { Icon } from '../ui/Icon';
import { AuthMap } from './AuthMap';
import './auth-rm.css';

export type AuthPortalMode = 'sign-in' | 'sign-up' | 'forgot-password';

const SELECTABLE_PORTALS: readonly PortalRole[] = [
  'risk_manager',
  'compliance_officer',
  'executive',
  'system_admin',
] as const;

const SIGNUP_ROLES: readonly PortalRole[] = [
  'risk_manager',
  'compliance_officer',
  'executive',
  'system_admin',
  'analyst',
] as const;

const PREVIEW: Record<PortalRole, string> = {
  risk_manager: 'See which suppliers use a closed port and how much you spend with each one.',
  compliance_officer: 'Check which suppliers still owe you evidence before the next audit.',
  executive: 'Review the suppliers and routes behind this week’s biggest changes in risk.',
  system_admin: 'Invite teammates and choose who can make changes in your workspace.',
  analyst: 'Trace a supplier’s risk score back to the events that changed it.',
};

const STEPS = ['Your details', 'Workspace', 'Password', 'Verify email'] as const;

/** What each role sees first, explained before you choose (RM-Sign-up). */
const ROLE_NOTE: Record<PortalRole, string> = {
  ...PREVIEW,
  executive: 'View-only overview of the whole workspace. Choose Risk manager to add data or manage risks.',
  system_admin: 'Manage people, roles, security and alert settings.',
};

/** Role names in sentence case, as the boards write them. */
const roleName = (r: PortalRole) => {
  const l = PORTAL_META[r].label;
  return l.charAt(0) + l.slice(1).toLowerCase();
};

function isMfaRequired(err: unknown): boolean {
  return err instanceof ApiError && (err.code as string) === 'mfa_required';
}

export function AuthPortal({ mode }: { mode: AuthPortalMode }) {
  const qc = useQueryClient();
  const { query } = useLocation();
  const urlPortal = parsePortalParam(query.get('portal'));

  const [selectedPortal, setSelectedPortal] = useState<PortalRole>(() => urlPortal ?? getPreferredPortal());
  const [step, setStep] = useState(0);
  const [signupCode, setSignupCode] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [resent, setResent] = useState(false);
  useEffect(() => {
    if (seconds < 1) return;
    const timer = window.setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Sign-in & sign-up shared state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [signupRole, setSignupRole] = useState<PortalRole>(() => urlPortal ?? getPreferredPortal());

  // MFA challenge state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const mfaInputRef = useRef<HTMLInputElement>(null);

  // Forgot-password 2-step state
  const [resetStep, setResetStep] = useState<'request' | 'verify' | 'done'>('request');
  const [resetCode, setResetCode] = useState('');
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (urlPortal) {
      setSelectedPortal(urlPortal);
      setSignupRole(urlPortal);
      setPreferredPortal(urlPortal);
    }
  }, [urlPortal]);

  // Reset transient errors and challenge state when switching between sign-in / sign-up / forgot-password.
  useEffect(() => {
    setError(null);
    setStep(0);
    setSignupCode('');
    setResent(false);
    setPassword('');
    setConfirmPassword('');
    setMfaRequired(false);
    setMfaCode('');
    setUseRecovery(false);
    if (mode !== 'forgot-password') {
      setResetStep('request');
      setResetCode('');
      setResetNotice(null);
    }
  }, [mode]);

  useEffect(() => {
    if (mfaRequired) mfaInputRef.current?.focus();
  }, [mfaRequired]);

  useEffect(() => {
    if (mode === 'sign-up') titleRef.current?.focus({ preventScroll: true });
  }, [mode, step]);

  const fieldError = (f: string) =>
    error instanceof ApiError ? error.errors.find((e) => e.field === `/${f}`)?.message : undefined;

  const activeMeta = PORTAL_META[mode === 'sign-up' ? signupRole : selectedPortal];

  const handleSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await signIn(email.trim(), password, mfaRequired ? mfaCode.trim() : undefined);
      qc.clear();
      if (r.workspace_id) setWorkspaceId(r.workspace_id);
      // Shell redirects once the active membership and its profile have loaded.
    } catch (err) {
      if (isMfaRequired(err)) {
        setMfaRequired(true);
        setError(null);
      } else {
        setError(err);
      }
    } finally {
      setBusy(false);
    }
  };

  async function sendCode() {
    if (busy) return;
    setError(null);
    setBusy(true);
    setResent(false);
    try {
      await requestSignupCode(email.trim());
      setSentTo(email.trim());
      setSeconds(60);
      setResent(step === 3);
      setSignupCode('');
      setStep(3);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'email_taken') setStep(0);
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const handleSignUp = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (step < 2) {
      setError(null);
      setStep(step + 1);
      return;
    }
    if (password.length < 12 || password !== confirmPassword) return;
    if (step === 2) {
      if (sentTo === email.trim() && seconds > 0) {
        setError(null);
        setStep(3);
        return;
      }
      return sendCode();
    }
    if (signupCode.length !== 6 || email.trim() !== sentTo) return;
    setBusy(true);
    setError(null);
    try {
      const r = await signUp({
        verification_code: signupCode,
        email: email.trim(),
        password,
        workspace_name: company.trim(),
        portal_role: signupRole,
        ...(name.trim() ? { display_name: name.trim() } : {}),
      });
      qc.clear();
      if (r.workspace_id) setWorkspaceId(r.workspace_id);
      setPreferredPortal(r.portal_role ?? signupRole);
      navigate(portalHome(r.portal_role ?? signupRole), { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'email_taken' || err.errors.some(e => ['/email', '/display_name'].includes(e.field ?? ''))) setStep(0);
        else if (err.errors.some(e => e.field === '/workspace_name' || e.field === '/portal_role')) setStep(1);
      }
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleForgotRequest = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await forgotPassword(email.trim());
      setResetNotice(res.message ?? 'If an account matches that email, a 6-digit verification code has been sent.');
      setResetStep('verify');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleForgotReset = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) return;
    setBusy(true);
    setError(null);
    try {
      await resetPassword(email.trim(), resetCode.trim(), password);
      setResetStep('done');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const isSignUp = mode === 'sign-up';
  const isForgot = mode === 'forgot-password';
  const shortPassword = (isSignUp || (isForgot && resetStep === 'verify')) && password.length > 0 && password.length < 12;
  const mismatch = (isSignUp || (isForgot && resetStep === 'verify')) && confirmPassword.length > 0 && password !== confirmPassword;
  const showBannerError = error != null && !['email', 'workspace_name', 'password'].some(fieldError);

  const heading = isSignUp
    ? ['Your details', 'Where do you work?', 'Choose a password', 'Check your email'][step]
    : isForgot ? 'Reset password' : 'Sign in';
  const description = isSignUp
    ? ['Create your workspace in four steps. Use the email you’ll sign in with.', 'Your role decides which screen opens first.', 'You’ll sign in as ' + email + '.',
        'Enter the six-digit code we sent to ' + sentTo + '. It expires in 15 minutes.'][step]
    : isForgot ? (resetStep === 'request' ? 'Enter your account email to request a reset code.' : '')
    : 'Use your workspace email to continue.';

  const appIcon = (
    <span className="au-appic" aria-hidden="true">
      <img src="/favicon.svg" alt="" width="18" height="18" />
    </span>
  );
  const errNote = (content: ReactNode) => (
    <div className="note err" role="alert">
      <Icon name="warning" />
      <span>{content}</span>
    </div>
  );
  const emailTaken = error instanceof ApiError && error.code === 'email_taken';

  return (
    <div className="au">
      <div className="au-l">
        <a href="/" className="au-brand">
          {appIcon}
          RiskPredict AI
        </a>
        {isSignUp && (
          <div className="steps">
            <p>Step {step + 1} of {STEPS.length}</p>
            <ol aria-label="Sign-up progress">
              {STEPS.map((label, i) => (
                <li key={label} className={i < step ? 'done' : i === step ? 'now' : ''} aria-current={i === step ? 'step' : undefined}>
                  <i aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ol>
          </div>
        )}
        <main className="au-main" aria-label={heading}>
          <div className="au-card" key={`${mode}:${step}:${resetStep}`}>
            <h1 ref={titleRef} tabIndex={-1}>{heading}</h1>
            {description && <p className="au-sub">{description}</p>}

            {mode === 'sign-in' && (
              <>
                {showBannerError && errNote(
                  error instanceof ApiError && error.status === 401
                    ? <><b>{errorText(error)}</b><span className="sub">Check them and try again, or reset your password.</span></>
                    : errorText(error),
                )}
                <form className="au-form" onSubmit={handleSignIn}>
                  <div className="field">
                    <label htmlFor="email">Email</label>
                    <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
                      autoComplete="email" aria-invalid={!!fieldError('email')} />
                    {fieldError('email') && <FieldError>{fieldError('email')}</FieldError>}
                  </div>
                  <div className="field">
                    <div className="frow">
                      <label htmlFor="password">Password</label>
                      <Link to="/forgot-password" className="txb">Forgot password?</Link>
                    </div>
                    <Password id="password" value={password} onChange={setPassword} autoComplete="current-password"
                      invalid={!!fieldError('password') || (error instanceof ApiError && error.status === 401)} />
                    {fieldError('password') && <FieldError>{fieldError('password')}</FieldError>}
                  </div>
                  {mfaRequired && (
                    <div className="field">
                      <label htmlFor="mfa-code">{useRecovery ? 'Recovery code' : 'Authentication code'}</label>
                      <input ref={mfaInputRef} id="mfa-code" className={useRecovery ? undefined : 'codein'} type="text"
                        inputMode={useRecovery ? 'text' : 'numeric'} autoComplete={useRecovery ? 'off' : 'one-time-code'}
                        autoCapitalize="none" spellCheck={false} maxLength={useRecovery ? 32 : 8}
                        placeholder={useRecovery ? 'Paste a saved recovery code' : '000000'} aria-describedby="mfa-note"
                        value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} />
                      <small id="mfa-note">{useRecovery ? 'Each saved recovery code can be used once.' : 'Enter the six digits from your authenticator app.'}</small>
                      <button className="btn" type="button" onClick={() => {
                        setMfaCode('');
                        setUseRecovery((value) => !value);
                        mfaInputRef.current?.focus();
                      }}>{useRecovery ? 'Use authenticator instead' : 'Use a recovery code instead'}</button>
                    </div>
                  )}
                  <button type="submit" className="btn pri wide"
                    disabled={busy || !email || !password || (mfaRequired && !(useRecovery ? /^[A-Za-z0-9_-]{24}$/ : /^\d{6}$/).test(mfaCode.trim()))}>
                    {busy && <span className="spin" aria-hidden="true" />}
                    Sign in
                  </button>
                </form>
              </>
            )}

            {isSignUp && (
              <form className="au-form" onSubmit={handleSignUp}>
                {step === 0 && emailTaken && (
                  <div className="note err" role="alert">
                    <Icon name="warning" />
                    <span>
                      <b>An account with this email exists.</b>
                      <span className="sub">Sign in instead, or use a different email.</span>
                      <span className="acts">
                        <Link to="/sign-in" className="btn pri">Sign in</Link>
                        <button type="button" className="btn" onClick={() => { setError(null); document.getElementById('email')?.focus(); }}>Change email</button>
                      </span>
                    </span>
                  </div>
                )}
                {step === 0 && <>
                  <div className="field">
                    <label htmlFor="name">Your name (optional)</label>
                    <input id="name" maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="email">Email</label>
                    <input id="email" type="email" required autoComplete="email" value={email}
                      onChange={(e) => setEmail(e.target.value)} aria-invalid={!!fieldError('email') || emailTaken} />
                    {fieldError('email') && <FieldError>{fieldError('email')}</FieldError>}
                  </div>
                </>}
                {step === 1 && <>
                  <div className="field">
                    <label htmlFor="company">Company</label>
                    <input id="company" required maxLength={120} autoComplete="organization" value={company}
                      onChange={(e) => setCompany(e.target.value)} aria-invalid={!!fieldError('workspace_name')} />
                    {fieldError('workspace_name') && <FieldError>{fieldError('workspace_name')}</FieldError>}
                  </div>
                  <fieldset className="opts">
                    <legend>Role</legend>
                    {SIGNUP_ROLES.map((r) => (
                      <label key={r} className="opt">
                        <input type="radio" name="portal-role" value={r} checked={signupRole === r}
                          onChange={() => setSignupRole(r)} />
                        <span><b>{roleName(r)}</b><small>{ROLE_NOTE[r]}</small></span>
                      </label>
                    ))}
                  </fieldset>
                </>}
                {step === 2 && <>
                  <div className="field">
                    <label htmlFor="password">Password</label>
                    <Password id="password" value={password} onChange={setPassword} autoComplete="new-password"
                      invalid={shortPassword || !!fieldError('password')} describedBy="pw-note" />
                    {fieldError('password')
                      ? <FieldError id="pw-note">{fieldError('password')}</FieldError>
                      : <small id="pw-note">At least 12 characters.</small>}
                  </div>
                  <div className="field">
                    <label htmlFor="confirm-password">Confirm password</label>
                    <Password id="confirm-password" value={confirmPassword} onChange={setConfirmPassword}
                      autoComplete="new-password" invalid={mismatch} describedBy={mismatch ? 'pw2-note' : undefined} />
                    {mismatch && <FieldError id="pw2-note">Passwords do not match.</FieldError>}
                  </div>
                  <ul className="rules" aria-label="Password rules">
                    <Rule met={password.length >= 12}>At least 12 characters</Rule>
                    <Rule met={password.length > 0 && password === confirmPassword}>Both passwords match</Rule>
                  </ul>
                </>}
                {step === 3 && (
                  <div className="field">
                    <label htmlFor="signup-code">Verification code</label>
                    <input id="signup-code" className="codein" type="text" autoComplete="one-time-code" inputMode="numeric"
                      pattern="[0-9]{6}" maxLength={6} placeholder="000000" required value={signupCode}
                      aria-invalid={showBannerError || undefined}
                      onChange={(e) => setSignupCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
                    <div className="frow">
                      <button type="button" className="txb" disabled={busy || seconds > 0} onClick={() => void sendCode()}
                        aria-label={seconds ? `Resend code, available in ${seconds} seconds` : undefined}>
                        {seconds ? `Resend in ${seconds}s` : 'Resend code'}
                      </button>
                      <button type="button" className="txb" disabled={busy}
                        onClick={() => { setError(null); setSignupCode(''); setStep(0); }}>Change email</button>
                    </div>
                  </div>
                )}
                {step === 3 && resent && !showBannerError && (
                  <p className="note ok" role="status"><Icon name="done" /><span>New code sent. Use the most recent email.</span></p>
                )}
                {showBannerError && !(step === 0 && emailTaken) && errNote(errorText(error))}
                <div className="acts">
                  {step > 0 && (
                    <button className="btn" type="button" disabled={busy} onClick={() => { setError(null); setStep(step - 1); }}>
                      <Icon name="back" />
                      Back
                    </button>
                  )}
                  <button type="submit" className="btn pri"
                    disabled={busy || (step === 1 && !company.trim()) ||
                      (step === 2 && (password.length < 12 || password !== confirmPassword)) ||
                      (step === 3 && signupCode.length !== 6)}>
                    {busy && <span className="spin" aria-hidden="true" />}
                    {step === 3 ? 'Verify and create workspace'
                      : step === 2 && !(sentTo === email.trim() && seconds > 0) ? 'Send verification code' : 'Continue'}
                  </button>
                </div>
              </form>
            )}

            {isForgot && resetStep === 'request' && (
              <form className="au-form" onSubmit={handleForgotRequest}>
                <div className="field">
                  <label htmlFor="reset-email">Email</label>
                  <input id="reset-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
                </div>
                {showBannerError && errNote(errorText(error))}
                <button type="submit" className="btn pri wide" disabled={busy || !email.trim()}>
                  {busy && <span className="spin" aria-hidden="true" />}
                  Send reset code
                </button>
              </form>
            )}

            {isForgot && resetStep === 'verify' && (
              <form className="au-form" onSubmit={handleForgotReset} noValidate>
                {resetNotice && <p className="note ok" role="status"><Icon name="done" /><span>{resetNotice}</span></p>}
                <div className="field">
                  <label htmlFor="reset-code">Verification code</label>
                  <input id="reset-code" className="codein" type="text" inputMode="numeric" autoComplete="one-time-code"
                    maxLength={6} placeholder="000000" value={resetCode} onChange={(e) => setResetCode(e.target.value)} />
                  <div className="sent">
                    <b>{email}</b>
                    <button type="button" className="txb" onClick={() => { setResetStep('request'); setError(null); }}>Change email</button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="new-password">New password</label>
                  <Password id="new-password" value={password} onChange={setPassword} autoComplete="new-password"
                    invalid={shortPassword} describedBy="new-pw-note" />
                  {shortPassword
                    ? <FieldError id="new-pw-note">At least 12 characters.</FieldError>
                    : <small id="new-pw-note">At least 12 characters.</small>}
                </div>
                <div className="field">
                  <label htmlFor="confirm-new-password">Confirm password</label>
                  <Password id="confirm-new-password" value={confirmPassword} onChange={setConfirmPassword}
                    autoComplete="new-password" invalid={mismatch} />
                  {mismatch && <FieldError>Passwords do not match.</FieldError>}
                </div>
                {showBannerError && errNote(errorText(error))}
                <button type="submit" className="btn pri wide"
                  disabled={busy || resetCode.trim().length < 6 || password.length < 12 || password !== confirmPassword}>
                  {busy && <span className="spin" aria-hidden="true" />}
                  Update password
                </button>
              </form>
            )}

            {isForgot && resetStep === 'done' && (
              <>
                <div className="note ok" role="status">
                  <Icon name="done" />
                  <span><b>Password updated</b><span className="sub">You can now sign in with your new password.</span></span>
                </div>
                <Link to="/sign-in" className="btn pri wide">Back to sign in</Link>
              </>
            )}

            {!(isForgot && resetStep === 'done') && (
              <p className="au-sw">
                {isSignUp ? (step === 0 && <>Have an account? <Link to="/sign-in" className="lk">Sign in</Link></>)
                  : isForgot ? <Link to="/sign-in" className="lk">Return to sign in</Link>
                  : <>New to RiskPredict? <Link to="/sign-up" className="lk">Create a workspace</Link></>}
              </p>
            )}
          </div>
        </main>
        <nav className="au-foot" aria-label="Site">
          <a href="/">Back to website</a>
          <a href="/privacy.html">Privacy</a>
        </nav>
      </div>
      <aside className="au-r" aria-label="Example workspace">
        <AuthMap />
        <section className="au-ex" aria-labelledby="au-ex-t">
          <div className="au-ex-h">
            <span className="au-appic" aria-hidden="true"><Icon name="overview" /></span>
            <div className="au-ex-t">
              <h2 id="au-ex-t">Sample supply network</h2>
              <small>Example workspace · {roleName(activeMeta.id)}</small>
            </div>
          </div>
          <p>{PREVIEW[activeMeta.id]}</p>
          <ul>
            <li><i style={{ background: '#FFD600' }} aria-hidden="true" />Strait of Hormuz · 47 Medium</li>
            <li><i style={{ background: '#8E8E93' }} aria-hidden="true" />Strait of Malacca · 39 Low</li>
          </ul>
          {!isSignUp && (
            <div className="au-roles" role="group" aria-label="Select portal">
              {SELECTABLE_PORTALS.map((role) => (
                <button key={role} type="button" aria-pressed={selectedPortal === role} onClick={() => setSelectedPortal(role)}>
                  {PORTAL_META[role].shortLabel}
                </button>
              ))}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}

function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span className="ferr" id={id}>
      <Icon name="warning" size={14} />
      {children}
    </span>
  );
}

function Rule({ met, children }: { met: boolean; children: ReactNode }) {
  return (
    <li className={met ? 'met' : undefined}>
      <Icon name={met ? 'done' : 'minus'} size={14} />
      {children}
      <span className="vh">{met ? ' (done)' : ' (not yet)'}</span>
    </li>
  );
}

/** A password field with a Show / Hide button, as on the boards. */
function Password({ id, value, onChange, autoComplete, invalid, describedBy }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="pw">
      <input id={id} type={shown ? 'text' : 'password'} required maxLength={128} value={value}
        onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete}
        aria-invalid={invalid || undefined} aria-describedby={describedBy} />
      <button type="button" className="show" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown}
        onClick={() => setShown((s) => !s)}>
        {shown ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}
