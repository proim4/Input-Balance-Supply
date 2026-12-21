import type { Session } from '@supabase/supabase-js';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase, usernameToEmail } from '../lib/supabase';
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

const SHARED_USERNAME = (import.meta.env.VITE_SHARED_USERNAME as string | undefined) ?? 'shared';
const SHARED_PASSWORD = import.meta.env.VITE_SHARED_PASSWORD as string | undefined;

async function signInShared(): Promise<Session | null> {
  if (!SHARED_PASSWORD) {
    console.error('Missing VITE_SHARED_PASSWORD');
    return null;
  }
  const { data, error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(SHARED_USERNAME), password: SHARED_PASSWORD });
  if (error) console.error(error);
  return data.session;
}

// No login screen any more, so the scope is always every factory.
function readScope(): Scope {
  sessionStorage.removeItem(SCOPE_KEY);
  return { regions: [], factoryIds: [] };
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
      let s = data.session;
      // No login screen: sign in to the shared account automatically.
      if (!s) s = await signInShared();
      setSession(s);
      await loadProfile(s);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void loadProfile(s);
      if (event === 'SIGNED_OUT') void signInShared();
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
