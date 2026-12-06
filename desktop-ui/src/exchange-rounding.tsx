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
  getExchangeRounding,
  setExchangeRounding as persistExchangeRounding,
} from "@desktop/api";
import { useAuth } from "@desktop/auth";

type ExchangeRoundingContextValue = {
  /** True when exchange auto-calc rounds to whole numbers (half-up). Default off. */
  exchangeRoundingEnabled: boolean;
  ready: boolean;
  refresh: () => Promise<void>;
  setExchangeRoundingEnabled: (enabled: boolean) => Promise<void>;
};

const ExchangeRoundingContext = createContext<ExchangeRoundingContextValue | null>(null);

export function ExchangeRoundingProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [exchangeRoundingEnabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    if (!session) {
      setEnabled(false);
      setReady(true);
      return;
    }
    try {
      const row = await getExchangeRounding();
      setEnabled(row.exchangeRounding === "on");
    } catch {
      setEnabled(false);
    } finally {
      setReady(true);
    }
  }, [session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setExchangeRoundingEnabled = useCallback(async (enabled: boolean) => {
    const saved = await persistExchangeRounding(enabled ? "on" : "off");
    setEnabled(saved.exchangeRounding === "on");
  }, []);

  const value = useMemo(
    () => ({
      exchangeRoundingEnabled,
      ready,
      refresh,
      setExchangeRoundingEnabled,
    }),
    [exchangeRoundingEnabled, ready, refresh, setExchangeRoundingEnabled],
  );

  return (
    <ExchangeRoundingContext.Provider value={value}>
      {children}
    </ExchangeRoundingContext.Provider>
  );
}

export function useExchangeRounding(): ExchangeRoundingContextValue {
  const ctx = useContext(ExchangeRoundingContext);
  if (!ctx) {
    return {
      exchangeRoundingEnabled: false,
      ready: true,
      refresh: async () => undefined,
      setExchangeRoundingEnabled: async () => undefined,
    };
  }
  return ctx;
}
