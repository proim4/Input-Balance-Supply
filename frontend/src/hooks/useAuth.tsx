import type { Session } from '@supabase/supabase-js';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { Profile } from '../types/db';

const SCOPE_KEY = 'ibs.scope';

interface Scope {
  regions: string[];
  factoryIds: number[]; // empty = every permitted factory
}

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  /** factory ids this user may access (null = all, for admin/central) */
  permittedFactoryIds: number[] | null;
  scope: Scope;
  setScope: (s: Scope) => void;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  isAdmin: boolean;
  isCentral: boolean;
}

const Ctx = createContext<AuthState | null>(null);

function readScope(): Scope {
  try {
    return JSON.parse(sessionStorage.getItem(SCOPE_KEY) ?? '') as Scope;
  } catch {
    return { regions: [], factoryIds: [] };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [permitted, setPermitted] = useState<number[] | null>(null);
  const [scope, setScopeState] = useState<Scope>(readScope);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      setPermitted(null);
      return;
    }
    const { data } = await supabase.from('profiles').select('id,username,display_name,role,status').eq('id', s.user.id).maybeSingle();
    setProfile((data as Profile) ?? null);
    if (data && data.role === 'factory') {
      const { data: links } = await supabase.from('user_factories').select('factory_id').eq('user_id', s.user.id);
      setPermitted((links ?? []).map((l) => l.factory_id as number));
    } else setPermitted(null);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      await loadProfile(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void loadProfile(s);
    });
    return () => sub.subscription.unsubscribe();
  }, [loadProfile]);

  const setScope = useCallback((s: Scope) => {
    sessionStorage.setItem(SCOPE_KEY, JSON.stringify(s));
    setScopeState(s);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      session,
      profile,
      permittedFactoryIds: permitted,
      scope,
      setScope,
      loading,
      signOut: async () => {
        sessionStorage.removeItem(SCOPE_KEY);
        await supabase.auth.signOut();
      },
      refreshProfile: () => loadProfile(session),
      isAdmin: profile?.role === 'admin' && profile.status === 'active',
      isCentral: (profile?.role === 'admin' || profile?.role === 'central') && profile?.status === 'active',
    }),
    [session, profile, permitted, scope, setScope, loading, loadProfile],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
