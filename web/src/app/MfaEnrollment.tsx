import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from './Session';
import { disableMfa, setupMfa, verifyMfa, type MfaSetupResponse } from '../api/portal';
import { errorText } from '../api/errors';
import { Icon } from '../ui/Icon';
import './rm-mfa-enrollment.css';

type Stage = 'intro' | 'key' | 'verify' | 'recovery' | 'done';

export function MfaEnrollment({ onClose }: { onClose: () => void }) {
  const { mfaEnabled } = useSession();
  const qc = useQueryClient();
  const [stage, setStage] = useState<Stage>('intro');
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hiddenKey = useRef<HTMLInputElement>(null);
  const [qrReady, setQrReady] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const guarded = stage === 'recovery' || busy;

  useEffect(() => {
    const prior = document.activeElement;
    title.current?.focus();
    return () => { if (prior instanceof HTMLElement && prior.isConnected) prior.focus(); };
  }, []);
  useEffect(() => {
    if (stage === 'verify') codeInput.current?.focus();
    else title.current?.focus();
  }, [stage]);
  useEffect(() => {
    const el = canvas.current;
    if (stage !== 'key' || !setup?.otpauth_uri.startsWith('otpauth://totp/') || !el) return;
    let stopped = false;
    void import('qrcode').then((module) => module.toCanvas(el, setup.otpauth_uri, {
      width: 160, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' },
    })).then(() => { if (!stopped) setQrReady(true); }, () => { if (!stopped) setQrReady(false); });
    return () => { stopped = true; };
  }, [stage, setup]);

  const handleKeys = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); event.stopPropagation(); }
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!guarded) onClose();
    }
    if (event.key !== 'Tab') return;
    const targets = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])') ?? [])];
    const first = targets.at(0);
    const last = targets.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    try { setSetup(await setupMfa()); setStage('key'); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await verifyMfa(code);
      setSetup(null);
      setCode('');
      setQrReady(false);
      const realCodes = (result.recovery_codes ?? []).filter((c) => /^[A-Za-z0-9_-]{24}$/.test(c));
      if (realCodes.length) { setCodes(realCodes); setStage('recovery'); }
      else { setStatus('Two-factor authentication is now enabled. This server did not return recovery codes.'); setStage('done'); }
      void qc.invalidateQueries({ queryKey: ['portal-profile'] });
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };

  const disable = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await disableMfa({ password });
      setPassword('');
      setStatus('Two-factor authentication is disabled. Previously saved recovery codes no longer work.');
      setStage('done');
      void qc.invalidateQueries({ queryKey: ['portal-profile'] });
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(codes.join('\n')); setCopied(true); }
    catch { setError('Select and copy the codes below manually.'); }
  };

  return <>
    <div className="scrim rm-mfa-scrim" onClick={() => { if (!guarded) onClose(); }} aria-hidden="true" />
    <section className="rm-mfa-dialog card solid" role="dialog" aria-modal="true" aria-labelledby="rm-mfa-title" onKeyDown={handleKeys} ref={dialog}>
      <header><h2 id="rm-mfa-title" ref={title} tabIndex={-1}>Two-factor authentication</h2>
        {!guarded && <button type="button" className="ib" aria-label="Close" onClick={onClose}><Icon name="close" size={18} /></button>}
      </header>
      {error && <p className="note" role="alert"><Icon name="warning" />{error}</p>}
      {stage === 'intro' && !mfaEnabled && <>
        <p>Protect your account with a code from an authenticator app.</p>
        <button type="button" className="b pri" disabled={busy} onClick={() => void start()}>{busy ? 'Preparing key' : 'Generate authenticator key'}</button>
      </>}
      {stage === 'intro' && mfaEnabled && <form onSubmit={disable}>
        <p>Two-factor is on. Confirm your password to turn it off and revoke those recovery codes.</p>
        <label className="field">Current password<input className="inp" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="b dest" type="submit" disabled={busy || !password}>Disable MFA</button>
      </form>}
      {stage === 'key' && setup && <>
        <p className="rm-mfa-step">Step 1 · Add the key</p>
        <p>Scan this code with your authenticator app, or enter the key by hand.</p>
        <canvas className="rm-mfa-qr" ref={canvas} aria-label="Authenticator setup QR code" hidden={!qrReady} />
        <label className="field">Setup key<input className="inp rm-mfa-key" ref={hiddenKey} readOnly value={setup.secret} onFocus={(event) => event.target.select()} /></label>
        <button type="button" className="b pri" onClick={() => setStage('verify')}>I added it</button>
      </>}
      {stage === 'verify' && <form onSubmit={confirm}>
        <p className="rm-mfa-step">Step 2 · Enter the code</p>
        <label className="field">6-digit verification code<input className="inp" ref={codeInput} type="text" inputMode="numeric" autoComplete="one-time-code"
          placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
        <div className="rm-mfa-actions"><button type="button" className="b plain" disabled={busy} onClick={() => { setError(null); setStage('key'); }}>Back</button>
          <button type="submit" className="b pri" disabled={busy || code.length !== 6}>Verify and turn on</button></div>
      </form>}
      {stage === 'recovery' && <>
        <p className="rm-mfa-step">Step 3 · Save recovery codes</p>
        <p>Each code works once, with your password, if you lose access to your authenticator. They’re shown only here. Keep them somewhere safe.</p>
        <ul className="rm-mfa-codes" aria-label="One-time recovery codes">{codes.map((value) => <li key={value}>{value}</li>)}</ul>
        <div className="rm-mfa-actions"><button type="button" className="b sec2" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy codes'}</button>
          <button type="button" className="b pri" onClick={() => { setCodes([]); setCopied(false); setError(null); setStatus('Two-factor authentication is now enabled.'); setStage('done'); }}>I saved them</button></div>
      </>}
      {stage === 'done' && <><p role="status">{status}</p><button type="button" className="b pri" onClick={onClose}>Done</button></>}
    </section>
  </>;
}
