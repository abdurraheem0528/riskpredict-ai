import { useState } from 'react';
import { signOut } from '../api/auth';
import { useMe } from '../api/queries';
import { navigate } from '../lib/router';
import { Icon } from '../ui/Icon';
import { AuthMap } from './AuthMap';
import './auth-rm.css';

/** Signed in, but in no workspace yet (RM-No-workspace): one panel over the dimmed map. */
export function NoWorkspace() {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const email = me.data?.user.email;

  const leave = async (to: string) => {
    setBusy(true);
    await signOut();
    navigate(to, { replace: true });
  };

  return (
    <div className="au-nw">
      <AuthMap />
      <div className="au-nw-veil" aria-hidden="true" />
      <a className="au-brand" href="/">
        <span className="au-appic" aria-hidden="true">
          <Icon name="overview" />
        </span>
        RiskPredict AI
      </a>
      <main>
        <section aria-labelledby="nw-t">
          <h1 id="nw-t">You are not in a workspace</h1>
          <p>Ask an admin to add your email to theirs, or sign out and create a new account for your company.</p>
          {email && <p className="who">Signed in as <b>{email}</b></p>}
          <div className="acts">
            <button type="button" className="btn pri" disabled={busy} onClick={() => void leave('/sign-in')}>Sign out</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void leave('/sign-up')}>Create a new account</button>
          </div>
        </section>
      </main>
    </div>
  );
}
