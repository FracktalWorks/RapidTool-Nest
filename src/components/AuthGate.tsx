/**
 * AuthGate — RapidTool cross-tool SSO entry guard.
 *
 * On mount it validates the shared .appliedadditive.com session cookie via
 * `fetchCurrentUser()`. While checking → splash. If no session → show our own
 * sign-in (which also offers the Portal hop). When VITE_DISABLE_AUTH is true
 * (local dev) it's a transparent pass-through using a mock user.
 *
 * Ported from RapidTool-ShadowBox — same pattern, same backend.
 */
import { useEffect, type ReactNode } from 'react';
import { LoadingOverlay } from '@rapidtool/cad-ui';
import { useAuthStore } from '@/stores/authStore';
import { LoginPage } from './LoginPage';

const AUTH_DISABLED = import.meta.env.VITE_DISABLE_AUTH === 'true';

export function AuthGate({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated, fetchCurrentUser } = useAuthStore();

  useEffect(() => {
    fetchCurrentUser();
  }, [fetchCurrentUser]);

  if (AUTH_DISABLED) return <>{children}</>;

  if (isLoading) {
    return (
      <div className="fixed inset-0 z-50 bg-background">
        <LoadingOverlay isVisible message="Checking your session…" type="generic" />
      </div>
    );
  }

  // No shared session → show our own sign-in. If the user is already logged
  // into Portal/Fixture/ShadowBox, fetchCurrentUser above will have
  // authenticated them via the shared cookie and we never reach here.
  if (!isAuthenticated) return <LoginPage />;

  return <>{children}</>;
}

export default AuthGate;
