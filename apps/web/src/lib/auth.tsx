import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { get, post, setSessionLostHandler } from "./api";
import { navigate } from "./router";
import type { PublicConfig, User } from "./types";

interface AuthState {
  user: User | null;
  loading: boolean;
  config: PublicConfig | null;
  can: (perm: string) => boolean;
  isStaff: boolean;
  refresh: () => Promise<User | null>;
  setUser: (u: User | null) => void;
  logout: (everywhere?: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const refresh = useCallback(async (): Promise<User | null> => {
    try {
      const me = await get<User>("/me");
      setUser(me);
      return me;
    } catch {
      setUser(null);
      return null;
    }
  }, []);

  useEffect(() => {
    get<PublicConfig>("/config").then(setConfig).catch(() => undefined);
    refresh().finally(() => setLoading(false));
    setSessionLostHandler(() => {
      if (!userRef.current) return; // anonymous visitors on public pages are not redirected
      setUser(null);
      const here = window.location.pathname + window.location.search;
      if (!here.startsWith("/login")) navigate(`/login?next=${encodeURIComponent(here)}`, { replace: true });
    });
  }, [refresh]);

  const logout = useCallback(async (everywhere = false): Promise<void> => {
    try {
      await post(everywhere ? "/auth/logout-all" : "/auth/logout");
    } finally {
      setUser(null);
      navigate("/login", { replace: true });
    }
  }, []);

  const perms = new Set(user?.permissions ?? []);
  const value: AuthState = {
    user,
    loading,
    config,
    can: (p) => perms.has(p),
    isStaff: perms.has("papers.create"),
    refresh,
    setUser,
    logout,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
