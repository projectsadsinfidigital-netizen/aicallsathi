import type { Session } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { supabase } from '@/lib/supabase';

interface AuthState {
  session: Session | null;
  loading: boolean;
  /** True after a PASSWORD_RECOVERY event (user arrived from a reset email). */
  recovering: boolean;
  signOut: (scope?: 'local' | 'global') => Promise<void>;
}

const AuthContext = React.createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = React.useState<Session | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [recovering, setRecovering] = React.useState(false);
  const userIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      userIdRef.current = data.session?.user.id ?? null;
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true);
      const nextUser = next?.user.id ?? null;
      // Never show one user's cached data to another.
      if (nextUser !== userIdRef.current) queryClient.clear();
      userIdRef.current = nextUser;
      setSession(next);
      setLoading(false);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [queryClient]);

  const signOut = React.useCallback(
    async (scope: 'local' | 'global' = 'local') => {
      await supabase.auth.signOut({ scope });
      queryClient.clear();
    },
    [queryClient],
  );

  const value = React.useMemo(() => ({ session, loading, recovering, signOut }), [session, loading, recovering, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
