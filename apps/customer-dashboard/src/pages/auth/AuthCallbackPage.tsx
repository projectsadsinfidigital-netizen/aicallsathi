import * as React from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { safeNextPath } from '@/auth/guards';
import { Alert } from '@/components/ui/primitives';
import { FullPageSpinner } from '@/components/ui/states';
import { AuthLayout } from './AuthLayout';

/**
 * Landing page for email confirmation links. supabase-js (PKCE +
 * detectSessionInUrl) exchanges the `?code=` for a session automatically.
 */
export function AuthCallbackPage() {
  const [params] = useSearchParams();
  const { session, loading } = useAuth();
  const [timedOut, setTimedOut] = React.useState(false);
  const errorDescription = params.get('error_description');

  React.useEffect(() => {
    const t = setTimeout(() => setTimedOut(true), 8000);
    return () => clearTimeout(t);
  }, []);

  if (session) return <Navigate to={safeNextPath(params.get('next'))} replace />;
  if (errorDescription || (timedOut && !loading)) {
    return (
      <AuthLayout title="We couldn't verify that link">
        <Alert variant="destructive" title={errorDescription ?? 'The link is invalid or has expired.'}>
          Try <Link to="/login">signing in</Link> — you can request a new confirmation email from there.
        </Alert>
      </AuthLayout>
    );
  }
  return <FullPageSpinner label="Verifying your email…" />;
}
