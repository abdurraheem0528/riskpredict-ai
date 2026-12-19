import { useEffect, useRef, useState, type FormEvent } from 'react';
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
import { RouteGlobe } from './RouteGlobe';
import './auth-portal.css';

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

const STEPS = [
  ['Your details', 'Name and email'],
  ['Workspace', 'Company and role'],
  ['Password', 'Secure your account'],
  ['Verify email', 'Confirm your address'],
] as const;

function landingTheme() {
  try {
    return localStorage.getItem('riskpredict-mode') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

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
  const [theme] = useState(landingTheme);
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
    ? ['Create your workspace', 'Where do you work?', 'Choose a password', 'Check your email'][step]
    : isForgot ? 'Reset password' : 'Sign in';
  const description = isSignUp
    ? ['Use the email you’ll sign in with.', 'Your role determines which dashboard opens first.', 'You’ll sign in as ' + email + '.',
        'Enter the six-digit code we sent to ' + sentTo + '. It expires in 15 minutes.'][step]
    : isForgot ? (resetStep === 'request' ? 'Enter your account email to request a reset code.' : '')
    : 'Use your workspace email to continue.';

  return (
    <div className="ap-shell" data-mode={theme}>
      <main className="ap-left" aria-label={heading}>
        <a href="/" className="ap-brand">
          <img src="/landing/assets/favicon.svg" alt="" width="29" height="29" />
          RiskPredict AI
        </a>
        <div className="ap-body">
          {isSignUp && <p className="ap-counter">Step {step + 1} of {STEPS.length}</p>}
          <h1 className="ap-title" ref={titleRef} tabIndex={-1}>{heading}</h1>
          {description && <p className="ap-sub">{description}</p>}

          {mode === 'sign-in' && (
            <form className="ap-form" onSubmit={handleSignIn}>
              <div className="field">
                <label htmlFor="email">Email</label>
                <input
                  id="email"
                  className="inp"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  aria-invalid={!!fieldError('email')}
                />
                {fieldError('email') && <span className="err">{fieldError('email')}</span>}
              </div>

              <div className="field">
                <div className="ap-label-row">
                  <label htmlFor="password">Password</label>
                  <Link to="/forgot-password" className="ap-forgot">Forgot password?</Link>
                </div>
                <input
                  id="password"
                  className="inp"
                  type="password"
                  required
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  aria-invalid={!!fieldError('password')}
                />
                {fieldError('password') && <span className="err">{fieldError('password')}</span>}
              </div>

              {mfaRequired && (
                <div className="ap-mfa-box">
                  <div className="field">
                    <label htmlFor="mfa-code">{useRecovery ? 'Recovery code' : 'Authentication code'}</label>
                    <input
                      ref={mfaInputRef}
                      id="mfa-code"
                      className="inp"
                      type="text"
                      inputMode={useRecovery ? 'text' : 'numeric'}
                      autoComplete={useRecovery ? 'off' : 'one-time-code'}
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={useRecovery ? 32 : 8}
                      placeholder={useRecovery ? 'Paste a saved recovery code' : '000000'}
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                    />
                    <span className="t12">{useRecovery ? 'Each saved recovery code can be used once.' : 'Enter the six digits from your authenticator app.'}</span>
                  </div>
                  <button className="b plain" type="button" onClick={() => { setMfaCode(''); setUseRecovery(!useRecovery); mfaInputRef.current?.focus(); }}>
                    {useRecovery ? 'Use authenticator instead' : 'Use a recovery code instead'}
                  </button>
                </div>
              )}

              {showBannerError && (
                <div className="note" role="alert">
                  <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
                  {errorText(error)}
                </div>
              )}

              <button
                type="submit"
                className="b pri ap-submit"
                disabled={busy || !email || !password || (mfaRequired && !(useRecovery ? /^[A-Za-z0-9_-]{24}$/ : /^\d{6}$/).test(mfaCode.trim()))}
              >
                {busy && <span className="spin" />}
                Sign in
              </button>
            </form>
          )}

          {isSignUp && (
            <form className="ap-form" onSubmit={handleSignUp} key={step}>
              {step === 0 && <>
                <div className="field">
                  <label htmlFor="name">Your name <span className="t12">(optional)</span></label>
                  <input id="name" className="inp" maxLength={120} autoComplete="name"
                    value={name} onChange={e => setName(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="email">Email</label>
                  <input id="email" className="inp" type="email" required autoComplete="email"
                    value={email} onChange={e => setEmail(e.target.value)} aria-invalid={!!fieldError('email')} />
                  {fieldError('email') && <span className="err">{fieldError('email')}</span>}
                </div>
              </>}
              {step === 1 && <>
                <div className="field">
                  <label htmlFor="company">Company</label>
                  <input id="company" className="inp" required maxLength={120} autoComplete="organization"
                    value={company} onChange={e => setCompany(e.target.value)} aria-invalid={!!fieldError('workspace_name')} />
                  {fieldError('workspace_name') && <span className="err">{fieldError('workspace_name')}</span>}
                </div>
                <div className="field">
                  <label htmlFor="portal-role">Role</label>
                  <select id="portal-role" className="sel" value={signupRole}
                    onChange={e => setSignupRole(e.target.value as PortalRole)}>
                    {SIGNUP_ROLES.map(r => <option key={r} value={r}>{PORTAL_META[r].label}</option>)}
                  </select>
                  <span className="t12">{signupRole === 'executive'
                    ? 'Read-only, even for the workspace owner. Choose Risk Manager to add data or manage risks.'
                    : PREVIEW[signupRole]}</span>
                </div>
              </>}
              {step === 2 && <>
                <div className="field">
                  <label htmlFor="password">Password</label>
                  <input
                    id="password"
                    className="inp"
                    type="password"
                    required
                    minLength={12}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    aria-invalid={shortPassword || !!fieldError('password')}
                    aria-describedby="pw-note"
                  />
                  <span id="pw-note" className={shortPassword || fieldError('password') ? 'err' : 't12'}>
                    {fieldError('password') ?? 'At least 12 characters.'}
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="confirm-password">Confirm password</label>
                  <input
                    id="confirm-password"
                    className="inp"
                    type="password"
                    required
                    minLength={12}
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    aria-invalid={mismatch}
                  />
                  {mismatch && <span className="err">Passwords do not match.</span>}
                </div>
              </>}
              {step === 3 && (
                <div className="field">
                  <label htmlFor="signup-code">Verification code</label>
                  <input id="signup-code" className="inp ap-code" type="text" autoComplete="one-time-code"
                    inputMode="numeric" pattern="[0-9]{6}" required value={signupCode}
                    onChange={e => setSignupCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
                  <div className="ap-label-row">
                    <button type="button" className="ap-minor" disabled={busy}
                      onClick={() => { setError(null); setSignupCode(''); setStep(0); }}>Change email</button>
                    <button type="button" className="ap-minor" disabled={busy || seconds > 0}
                      onClick={() => void sendCode()}>{seconds ? 'Resend in ' + seconds + 's' : 'Resend code'}</button>
                  </div>
                  {resent && <span className="t12" role="status">New code sent. Use the most recent email.</span>}
                </div>
              )}

              {showBannerError && (
                <div className="note" role="alert">
                  <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
                  {error instanceof ApiError && error.code === 'email_taken'
                    ? 'An account with this email exists. Sign in instead.'
                    : errorText(error)}
                </div>
              )}

              <div className="ap-actions">
                {step > 0 && (
                  <button className="ap-prev" type="button" disabled={busy}
                    onClick={() => { setError(null); setStep(step - 1); }}>Back</button>
                )}
                <button type="submit" className="b pri ap-submit"
                  disabled={busy || (step === 1 && !company.trim()) ||
                    (step === 2 && (password.length < 12 || password !== confirmPassword)) ||
                    (step === 3 && signupCode.length !== 6)}>
                  {busy && <span className="spin" />}
                  {step === 3 ? 'Verify and create workspace'
                    : step === 2 && !(sentTo === email.trim() && seconds > 0) ? 'Send verification code' : 'Continue'}
                </button>
              </div>
            </form>
          )}

          {mode === 'forgot-password' && resetStep === 'request' && (
            <form className="ap-form" onSubmit={handleForgotRequest}>
              <div className="field">
                <label htmlFor="reset-email">Email</label>
                <input
                  id="reset-email"
                  className="inp"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                />
              </div>

              {showBannerError && (
                <div className="note" role="alert">
                  <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
                  {errorText(error)}
                </div>
              )}

              <button type="submit" className="b pri ap-submit" disabled={busy || !email.trim()}>
                {busy && <span className="spin" />}
                Send reset code
              </button>
            </form>
          )}

          {mode === 'forgot-password' && resetStep === 'verify' && (
            <form className="ap-form" onSubmit={handleForgotReset} noValidate>
              {resetNotice && (
                <div className="ap-info-banner">
                  <span>{resetNotice}</span>
                </div>
              )}

              <div className="field">
                <div className="ap-label-row">
                  <label htmlFor="reset-code">Verification code</label>
                  <button
                    type="button"
                    className="b plain bsm"
                    onClick={() => {
                      setResetStep('request');
                      setError(null);
                    }}
                  >
                    Change email
                  </button>
                </div>
                <input
                  id="reset-code"
                  className="inp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="6-digit code"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="new-password">New password</label>
                <input
                  id="new-password"
                  className="inp"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  aria-invalid={shortPassword}
                />
                <span className={shortPassword ? 'err' : 't12'}>At least 12 characters.</span>
              </div>

              <div className="field">
                <label htmlFor="confirm-new-password">Confirm password</label>
                <input
                  id="confirm-new-password"
                  className="inp"
                  type="password"
                  required
                  minLength={12}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  aria-invalid={mismatch}
                />
                {mismatch && <span className="err">Passwords do not match.</span>}
              </div>

              {showBannerError && (
                <div className="note" role="alert">
                  <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
                  {errorText(error)}
                </div>
              )}

              <button
                type="submit"
                className="b pri ap-submit"
                disabled={busy || resetCode.trim().length < 6 || password.length < 12 || password !== confirmPassword}
              >
                {busy && <span className="spin" />}
                Update password
              </button>
            </form>
          )}

          {mode === 'forgot-password' && resetStep === 'done' && (
            <div className="ap-success-box" role="status">
              <strong className="h3">Password updated</strong>
              <span className="t13">You can now sign in with your new password.</span>
              <Link to="/sign-in" className="b pri ap-submit">Back to sign in</Link>
            </div>
          )}

          <p className="ap-switch">
            {isSignUp ? (
              <>
                Have an account? <Link to="/sign-in">Sign in</Link>
              </>
            ) : isForgot ? (
              <>
                Return to <Link to="/sign-in">Sign in</Link>
              </>
            ) : (
              <>
                New to RiskPredict? <Link to="/sign-up">Create a workspace</Link>
              </>
            )}
          </p>
        </div>

        <footer className="ap-foot">
          <a href="/">← Back to website</a>
          <a href="/privacy.html">Privacy</a>
        </footer>
      </main>
      <aside className="ap-right" aria-label={isSignUp ? 'Account setup' : 'Workspace preview'}>
        <RouteGlobe />
        {isSignUp ? (
          <ol className="ap-panel ap-progress">
            {STEPS.map(([label, hint], i) => (
              <li key={label} aria-current={step === i ? 'step' : undefined} className={step > i ? 'complete' : ''}>
                <span aria-hidden="true">{step > i ? '✓' : i + 1}</span>
                <div>{label}<small>{hint}</small></div>
              </li>
            ))}
          </ol>
        ) : !isForgot && (
          <section className="ap-panel ap-preview">
            <h2>{activeMeta.label} Workspace</h2>
            <p>{PREVIEW[activeMeta.id]}</p>
            <div role="group" aria-label="Select portal">
              {SELECTABLE_PORTALS.map(role => (
                <button key={role} type="button" aria-label={PORTAL_META[role].shortLabel}
                  title={PORTAL_META[role].shortLabel} aria-pressed={selectedPortal === role}
                  onClick={() => setSelectedPortal(role)} />
              ))}
            </div>
          </section>
        )}
      </aside>
    </div>
  );
}
