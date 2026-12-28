"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "chain_mcp_theme";
const listeners = new Set<() => void>();

interface ThemeContextValue {
  theme: ThemeMode;
  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}

function storedTheme(): ThemeMode | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function systemTheme(): ThemeMode {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  } catch {
    return "dark";
  }
}

export function resolveInitialTheme(): ThemeMode {
  return storedTheme() ?? systemTheme();
}

function syncThemeClass(theme: ThemeMode) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function subscribe(onChange: () => void) {
  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      syncThemeClass(resolveInitialTheme());
    }
    onChange();
  };
  const onSystemChange = () => {
    if (!storedTheme()) {
      syncThemeClass(resolveInitialTheme());
    }
    onChange();
  };
  listeners.add(onChange);
  window.addEventListener("storage", onStorage);
  mediaQuery.addEventListener("change", onSystemChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
    mediaQuery.removeEventListener("change", onSystemChange);
  };
}

function getSnapshot(): ThemeMode {
  return resolveInitialTheme();
}

// Hydration must match the server-rendered markup; the pre-paint script in
// layout.tsx applies the real preference to <html> before React hydrates.
function getServerSnapshot(): ThemeMode {
  return "dark";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useLayoutEffect(() => {
    syncThemeClass(resolveInitialTheme());
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    syncThemeClass(next);
    listeners.forEach((listener) => listener());
  }, []);

  const toggleTheme = useCallback(
    () => setTheme(theme === "dark" ? "light" : "dark"),
    [theme, setTheme],
  );

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}
