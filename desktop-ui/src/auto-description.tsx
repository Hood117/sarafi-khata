import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  getAutoDescription,
  setAutoDescription as persistAutoDescription,
} from "@desktop/api";
import { useAuth } from "@desktop/auth";

type AutoDescriptionContextValue = {
  /** True when forms auto-fill movement descriptions (default). */
  autoDescriptionEnabled: boolean;
  ready: boolean;
  refresh: () => Promise<void>;
  setAutoDescriptionEnabled: (enabled: boolean) => Promise<void>;
};

const AutoDescriptionContext = createContext<AutoDescriptionContextValue | null>(null);

export function AutoDescriptionProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [autoDescriptionEnabled, setEnabled] = useState(true);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    if (!session) {
      setEnabled(true);
      setReady(true);
      return;
    }
    try {
      const row = await getAutoDescription();
      setEnabled(row.autoDescription !== "off");
    } catch {
      setEnabled(true);
    } finally {
      setReady(true);
    }
  }, [session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setAutoDescriptionEnabled = useCallback(async (enabled: boolean) => {
    const saved = await persistAutoDescription(enabled ? "on" : "off");
    setEnabled(saved.autoDescription !== "off");
  }, []);

  const value = useMemo(
    () => ({
      autoDescriptionEnabled,
      ready,
      refresh,
      setAutoDescriptionEnabled,
    }),
    [autoDescriptionEnabled, ready, refresh, setAutoDescriptionEnabled],
  );

  return (
    <AutoDescriptionContext.Provider value={value}>{children}</AutoDescriptionContext.Provider>
  );
}

export function useAutoDescription(): AutoDescriptionContextValue {
  const ctx = useContext(AutoDescriptionContext);
  if (!ctx) {
    return {
      autoDescriptionEnabled: true,
      ready: true,
      refresh: async () => undefined,
      setAutoDescriptionEnabled: async () => undefined,
    };
  }
  return ctx;
}
