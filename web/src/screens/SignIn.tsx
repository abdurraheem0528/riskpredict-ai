import { AuthPortal, type AuthPortalMode } from './AuthPortal';

export function SignIn({ mode }: { mode: AuthPortalMode }) {
  return <AuthPortal mode={mode} />;
}
