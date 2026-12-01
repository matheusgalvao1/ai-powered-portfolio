import { useCallback, useLayoutEffect, useState } from "react";

export type Theme = "light" | "dark";

// Must match the pre-paint script in index.html and the key read there.
const STORAGE_KEY = "portfolio-theme";

function isTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark";
}

function readStoredTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

function initialTheme(): Theme {
  return readStoredTheme() ?? systemTheme();
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;

  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute(
      "content",
      getComputedStyle(root).getPropertyValue("--bg").trim(),
    );
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  // Before paint, so toggling never flashes the previous palette.
  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Follow the OS only until the visitor makes an explicit choice.
  useLayoutEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const handleChange = (event: MediaQueryListEvent) => {
      if (!readStoredTheme()) {
        setTheme(event.matches ? "light" : "dark");
      }
    };

    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private mode: the theme still applies for this session.
    }
    setTheme(next);
  }, [theme]);

  return { theme, toggleTheme };
}
