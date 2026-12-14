import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { signIn, signUp } from '../api/auth';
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
import { DASHBOARD_PATH, Link, navigate, useLocation } from '../lib/router';
import { Icon } from '../ui/Icon';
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

const PORTAL_METRICS: Record<PortalRole, readonly [string, string][]> = {
  risk_manager: [
    ['Live Map', 'Global chokepoints'],
    ['What-If', 'Port closure sims'],
    ['Playbooks', 'Actionable steps'],
  ],
  compliance_officer: [
    ['Frameworks', 'Multi-jurisdiction'],
    ['Evidence', 'Versioned vault'],
    ['Audit Log', 'Full traceability'],
  ],
  executive: [
    ['Risk Index', '7d & 30d trends'],
    ['Decisions', 'Ranked by spend'],
    ['Briefing', 'One-click export'],
  ],
  system_admin: [
    ['RBAC', 'Scoped roles'],
    ['Policies', 'MFA & lockouts'],
    ['Thresholds', 'Alert escalation'],
  ],
  analyst: [
    ['Register', 'Live exposure list'],
    ['Evidence', 'Scoring receipts'],
    ['Read-Only', 'Safe inspection'],
  ],
};

function isMfaRequired(err: unknown): boolean {
  return err instanceof ApiError && (err.code as string) === 'mfa_required';
}

export function AuthPortal({ mode }: { mode: AuthPortalMode }) {
  const qc = useQueryClient();
  const { query } = useLocation();
  const urlPortal = parsePortalParam(query.get('portal'));

  const [selectedPortal, setSelectedPortal] = useState<PortalRole>(() => urlPortal ?? getPreferredPortal());
  const [explicitPortalPick, setExplicitPortalPick] = useState<boolean>(() => urlPortal !== null);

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
  const mfaInputRef = useRef<HTMLInputElement>(null);

  // Forgot-password 2-step state
  const [resetStep, setResetStep] = useState<'request' | 'verify' | 'done'>('request');
  const [resetCode, setResetCode] = useState('');
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (urlPortal) {
      setSelectedPortal(urlPortal);
      setSignupRole(urlPortal);
      setPreferredPortal(urlPortal);
      setExplicitPortalPick(true);
    }
  }, [urlPortal]);

  // Reset transient errors and challenge state when switching between sign-in / sign-up / forgot-password.
  useEffect(() => {
    setError(null);
    setMfaRequired(false);
    setMfaCode('');
    if (mode !== 'forgot-password') {
      setResetStep('request');
      setResetCode('');
      setResetNotice(null);
      setDevCode(null);
    }
  }, [mode]);

  useEffect(() => {
    if (mfaRequired) mfaInputRef.current?.focus();
  }, [mfaRequired]);

  const pickPortal = (role: PortalRole) => {
    setSelectedPortal(role);
    setPreferredPortal(role);
    setExplicitPortalPick(true);
    if (mode === 'sign-up') setSignupRole(role);
  };

  const fieldError = (f: string) =>
    error instanceof ApiError ? error.errors.find((e) => e.field === `/${f}`)?.message : undefined;

  const activeMeta = PORTAL_META[mode === 'sign-up' ? signupRole : selectedPortal];
  const activeMetrics = PORTAL_METRICS[activeMeta.id];

  const handleSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await signIn(email.trim(), password, mfaRequired ? mfaCode.trim() : undefined);
      qc.clear();
      if (r.workspace_id) setWorkspaceId(r.workspace_id);
      const target = r.portal_role
        ? portalHome(r.portal_role)
        : explicitPortalPick
          ? portalHome(selectedPortal)
          : DASHBOARD_PATH;
      navigate(target, { replace: true });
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

  const handleSignUp = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) return;
    setBusy(true);
    setError(null);
    try {
      const r = await signUp({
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
      setDevCode(res.dev_code ?? null);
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
  const showBannerError = error != null && !(error instanceof ApiError && error.errors.length);

  return (
    <div className="ap-shell">
      <main className="ap-left" aria-label={isSignUp ? 'Create an account' : isForgot ? 'Reset password' : 'Sign in'}>
        <header className="ap-top">
          <a href="/" className="ap-back">
            <span aria-hidden="true">←</span> Back to website
          </a>
          <span className="ap-brand">
            <span className="ap-mark" aria-hidden="true">
              <Icon name="signals" size={16} stroke={2} />
            </span>
            RiskPredict AI
          </span>
        </header>

        <div className="ap-body">
          <div className="ap-head">
            <h1 className="ap-title">
              {isSignUp ? 'Create your workspace' : isForgot ? 'Reset password' : 'Sign in'}
            </h1>
            <p className="ap-sub">
              {isSignUp
                ? 'One workspace per company. Choose your primary portal role to tailor your landing view.'
                : isForgot
                  ? 'Recover access to your RiskPredict AI workspace with a 6-digit verification code.'
                  : 'Access your role-scoped supply chain risk, compliance, and executive workspace.'}
            </p>
          </div>

          {!isForgot && (
            <div className="ap-portals-wrap">
              <span className="lbl" id="ap-portal-label">Select portal</span>
              <div className="ap-portals" role="group" aria-labelledby="ap-portal-label">
                {SELECTABLE_PORTALS.map((role) => {
                  const meta = PORTAL_META[role];
                  const active = (isSignUp ? signupRole : selectedPortal) === role;
                  return (
                    <button
                      key={role}
                      type="button"
                      className={`ap-portal-btn${active ? ' on' : ''}`}
                      aria-pressed={active}
                      onClick={() => pickPortal(role)}
                    >
                      <span className="ap-portal-row">
                        <span className="ap-portal-name">{meta.shortLabel}</span>
                        <span className="ap-portal-dot" aria-hidden="true" />
                      </span>
                      <span className="ap-portal-hint">{meta.badge}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {mode === 'sign-in' && (
            <form className="ap-form" onSubmit={handleSignIn} noValidate>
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
                    <label htmlFor="mfa-code">Authentication code</label>
                    <input
                      ref={mfaInputRef}
                      id="mfa-code"
                      className="inp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={8}
                      placeholder="000000"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                    />
                    <span className="t12">Two-factor authentication is enabled on this account. Enter the 6-digit code from your authenticator app.</span>
                  </div>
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
                disabled={busy || !email || !password || (mfaRequired && mfaCode.trim().length < 6)}
              >
                {busy && <span className="spin" />}
                Sign in
              </button>
            </form>
          )}

          {mode === 'sign-up' && (
            <form className="ap-form" onSubmit={handleSignUp} noValidate>
              <div className="ap-row2">
                <div className="field">
                  <label htmlFor="company">Company</label>
                  <input
                    id="company"
                    className="inp"
                    required
                    maxLength={120}
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    autoComplete="organization"
                    aria-invalid={!!fieldError('workspace_name')}
                  />
                  {fieldError('workspace_name') && <span className="err">{fieldError('workspace_name')}</span>}
                </div>

                <div className="field">
                  <label htmlFor="name">Your name <span className="t12">(optional)</span></label>
                  <input
                    id="name"
                    className="inp"
                    maxLength={120}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="portal-role">Role</label>
                <select
                  id="portal-role"
                  className="sel"
                  value={signupRole}
                  onChange={(e) => {
                    const next = e.target.value as PortalRole;
                    setSignupRole(next);
                    if (SELECTABLE_PORTALS.includes(next)) {
                      setSelectedPortal(next);
                      setPreferredPortal(next);
                    }
                  }}
                >
                  {SIGNUP_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {PORTAL_META[r].label}
                    </option>
                  ))}
                </select>
              </div>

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

              <div className="ap-row2">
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
              </div>

              {showBannerError && (
                <div className="note" role="alert">
                  <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
                  {error instanceof ApiError && error.code === 'email_taken'
                    ? 'An account with this email exists. Sign in instead.'
                    : errorText(error)}
                </div>
              )}

              <button
                type="submit"
                className="b pri ap-submit"
                disabled={
                  busy ||
                  !email ||
                  !company.trim() ||
                  password.length < 12 ||
                  password !== confirmPassword
                }
              >
                {busy && <span className="spin" />}
                Create workspace
              </button>
            </form>
          )}

          {mode === 'forgot-password' && resetStep === 'request' && (
            <form className="ap-form" onSubmit={handleForgotRequest} noValidate>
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
                  {devCode && (
                    <span className="ap-dev-code">
                      Dev code: <code>{devCode}</code>
                    </span>
                  )}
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
              <span className="t13">Your password has been reset. You can now sign in with your new credentials.</span>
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
                Remembered your password? <Link to="/sign-in">Sign in</Link>
              </>
            ) : (
              <>
                New here? <Link to="/sign-up">Create a workspace</Link>
              </>
            )}
          </p>
        </div>

        <footer className="ap-foot">
          <span>Workspace data isolated via PostgreSQL RLS</span>
          <a href="/privacy.html" className="ap-forgot">Privacy</a>
        </footer>
      </main>

      <aside className="ap-right" aria-label="Portal capabilities preview">
        <div className="ap-preview-wrap">
          <div className="ap-rbac-row">
            <span className="ap-badge solar">
              <span className="ap-badge-dot" aria-hidden="true" />
              {activeMeta.label} Portal
            </span>
            <span className="ap-badge">RBAC · Role-scoped access</span>
          </div>

          <section className="ap-preview-card" aria-label={`${activeMeta.label} workspace preview`}>
            <div className="ap-preview-head">
              <div>
                <h2 className="ap-preview-title">{activeMeta.label} Workspace</h2>
                <p className="ap-preview-desc">{activeMeta.description}</p>
              </div>
              <span className="ap-route-pill">{activeMeta.home}</span>
            </div>

            <ul className="ap-list">
              {activeMeta.highlights.map((item) => (
                <li key={item}>
                  <span className="ap-list-ico" aria-hidden="true">
                    <Icon name="done" size={13} stroke={2.2} />
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <div className="ap-metrics">
              {activeMetrics.map(([title, sub]) => (
                <div className="ap-metric" key={title}>
                  <strong>{title}</strong>
                  <span>{sub}</span>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="ap-trust" aria-label="Security controls">
          <div className="ap-trust-item">
            <b>Encrypted in transit</b>
            <span>TLS 1.3 & strict CSP headers</span>
          </div>
          <div className="ap-trust-item">
            <b>Tenant isolation</b>
            <span>Enforced row-level security</span>
          </div>
          <div className="ap-trust-item">
            <b>Session defense</b>
            <span>TOTP MFA & token rotation</span>
          </div>
        </div>
      </aside>
    </div>
  );
}
