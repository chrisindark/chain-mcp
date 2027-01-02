"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type ConsentChoice = "essential" | "all";
export type StoredConsent = ConsentChoice | null | "loading";

export const CONSENT_STORAGE_KEY = "chain_mcp_cookie_consent";

const listeners = new Set<() => void>();
let memoryFallback: ConsentChoice | null = null;

export function parseConsentChoice(raw: string | null): ConsentChoice | null {
  return raw === "essential" || raw === "all" ? raw : null;
}

export function shouldEnableTelemetry(stored: StoredConsent): boolean {
  return stored === "all";
}

interface ConsentContextValue {
  readonly consent: ConsentChoice | null;
  readonly isHydrated: boolean;
  readonly isPreferencesOpen: boolean;
  setConsent(choice: ConsentChoice): void;
  openPreferences(): void;
  closePreferences(): void;
}

const ConsentContext = createContext<ConsentContextValue | undefined>(
  undefined,
);

export function useConsent(): ConsentContextValue {
  const context = useContext(ConsentContext);
  if (!context) {
    throw new Error("useConsent must be used within a ConsentProvider");
  }
  return context;
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === CONSENT_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  listeners.add(onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function getSnapshot(): StoredConsent {
  try {
    return (
      parseConsentChoice(localStorage.getItem(CONSENT_STORAGE_KEY)) ??
      memoryFallback
    );
  } catch {
    return memoryFallback;
  }
}

function getServerSnapshot(): StoredConsent {
  return "loading";
}

export function ConsentProvider({ children }: { children: ReactNode }) {
  const stored = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);

  const setConsent = useCallback((choice: ConsentChoice) => {
    try {
      localStorage.setItem(CONSENT_STORAGE_KEY, choice);
      memoryFallback = null;
    } catch {
      // Storage may be blocked; keep the choice in memory for this session.
      memoryFallback = choice;
    }
    setIsPreferencesOpen(false);
    for (const listener of listeners) {
      listener();
    }
  }, []);

  const openPreferences = useCallback(() => {
    setIsPreferencesOpen(true);
  }, []);

  const closePreferences = useCallback(() => {
    setIsPreferencesOpen(false);
  }, []);

  const isHydrated = stored !== "loading";
  const consent: ConsentChoice | null =
    stored === "essential" || stored === "all" ? stored : null;

  return (
    <ConsentContext.Provider
      value={{
        consent,
        isHydrated,
        isPreferencesOpen,
        setConsent,
        openPreferences,
        closePreferences,
      }}
    >
      {children}
    </ConsentContext.Provider>
  );
}
