import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_SETTING,
  parseAppearanceSetting,
} from "./tokens";
import type { Appearance, AppearanceSetting, ColorMode, ColorScheme, ThemeName } from "./tokens";
import "./themes.css";
import "./palettes.css";
import {
  readReading,
  resetReading,
  READING_STORAGE_KEY,
  type ReadingPreferences,
} from "./reading";

interface AppearanceContextValue {
  /** The palette and the light or dark it resolves to now. */
  appearance: Appearance;
  /** Light, dark, or the device's setting. */
  mode: ColorMode;
  setMode: (mode: ColorMode) => void;
  setTheme: (theme: ThemeName) => void;
  setScheme: (scheme: ColorScheme) => void;
  toggleScheme: () => void;
  reading: ReadingPreferences;
  /** Settings the value leaves out keep what they have (an app shell may not know them all). */
  setReading: (reading: ReadingPreferences) => void;
  resetReading: () => void;
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

function readStoredSetting(): AppearanceSetting {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return raw == null ? { ...DEFAULT_SETTING } : parseAppearanceSetting(JSON.parse(raw));
  } catch {
    // No storage (private mode, disabled) or an unreadable record.
    return { ...DEFAULT_SETTING };
  }
}

function readStoredReading(): ReadingPreferences {
  try {
    return readReading(window.localStorage);
  } catch {
    return resetReading();
  }
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

function deviceScheme(): ColorScheme {
  try {
    return window.matchMedia?.(DARK_QUERY).matches === false ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/**
 * The palette, light or dark, and reading preferences for the page, kept on
 * this device. `mode` starts light, dark or System in place of the saved
 * one, and with `persist` false nothing is saved (the app in a chat's panel,
 * whose light or dark is the chat's).
 */
export function AppearanceProvider({
  children,
  mode: startMode,
  persist = true,
}: {
  children: ReactNode;
  mode?: ColorMode;
  persist?: boolean;
}) {
  const [setting, setSetting] = useState<AppearanceSetting>(() => {
    const stored = readStoredSetting();
    return startMode ? { ...stored, mode: startMode } : stored;
  });
  const [device, setDevice] = useState<ColorScheme>(deviceScheme);
  // Follow the device while the page is open, for the System mode.
  useEffect(() => {
    const query = window.matchMedia?.(DARK_QUERY);
    if (!query) return;
    const update = () => setDevice(query.matches ? "dark" : "light");
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const appearance = useMemo<Appearance>(
    () => ({ theme: setting.theme, scheme: setting.mode === "system" ? device : setting.mode }),
    [setting, device],
  );
  const [reading, setStoredReading] = useState<ReadingPreferences>(readStoredReading);
  const setReading = useCallback(
    (next: ReadingPreferences) => setStoredReading((current) => ({ ...current, ...next })),
    [],
  );
  const resetReadingPreferences = useCallback(
    () => setStoredReading(resetReading()),
    [],
  );

  // Settings changed in another tab show here too. They are not saved again:
  // two versions of the app, open side by side, would each write their own
  // form of them in answer to the other's, without end.
  const elsewhere = useRef<{ setting: AppearanceSetting | null; reading: ReadingPreferences | null }>({ setting: null, reading: null });
  const follows = persist && startMode === undefined;
  useEffect(() => {
    if (!follows) return;
    const follow = ({ key, storageArea }: StorageEvent) => {
      if (storageArea !== window.localStorage) return;
      if (key === null || key === APPEARANCE_STORAGE_KEY) setSetting((elsewhere.current.setting = readStoredSetting()));
      if (key === null || key === READING_STORAGE_KEY) setStoredReading((elsewhere.current.reading = readStoredReading()));
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [follows]);

  useEffect(() => {
    if (!persist || reading === elsewhere.current.reading) return;
    try {
      window.localStorage.setItem(READING_STORAGE_KEY, JSON.stringify(reading));
    } catch {
      /* Keep in-memory preferences when storage is unavailable. */
    }
  }, [persist, reading]);

  const setTheme = useCallback((theme: ThemeName) => {
    setSetting((prev) => (prev.theme === theme ? prev : { ...prev, theme }));
  }, []);

  const setMode = useCallback((mode: ColorMode) => {
    setSetting((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
  }, []);

  /** An explicit light or dark, leaving System. */
  const setScheme = useCallback((scheme: ColorScheme) => setMode(scheme), [setMode]);

  const toggleScheme = useCallback(
    () => setMode(appearance.scheme === "dark" ? "light" : "dark"),
    [appearance.scheme, setMode],
  );

  useEffect(() => {
    if (!persist || setting === elsewhere.current.setting) return;
    try {
      window.localStorage.setItem(
        APPEARANCE_STORAGE_KEY,
        JSON.stringify(setting),
      );
    } catch {
      // Storage unavailable (private mode, quota, disabled): keep in-memory state.
    }
  }, [persist, setting]);

  // The palette's colours are CSS variables selected by these attributes
  // (palettes.css); the dark class drives Tailwind's dark: variant.
  useEffect(() => {
    const root = document.documentElement;
    const prevTheme = root.getAttribute("data-theme");
    const prevScheme = root.getAttribute("data-scheme");
    const prevMode = root.getAttribute("data-appearance-mode");
    const prevDark = root.classList.contains("dark");

    root.setAttribute("data-theme", appearance.theme);
    root.setAttribute("data-scheme", appearance.scheme);
    root.setAttribute("data-appearance-mode", setting.mode);
    root.classList.toggle("dark", appearance.scheme === "dark");

    return () => {
      if (prevTheme == null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", prevTheme);
      if (prevScheme == null) root.removeAttribute("data-scheme");
      else root.setAttribute("data-scheme", prevScheme);
      if (prevMode == null) root.removeAttribute("data-appearance-mode");
      else root.setAttribute("data-appearance-mode", prevMode);
      root.classList.toggle("dark", prevDark);
    };
  }, [appearance, setting.mode]);

  const value = useMemo<AppearanceContextValue>(
    () => ({
      appearance,
      mode: setting.mode,
      setMode,
      setTheme,
      setScheme,
      toggleScheme,
      reading,
      setReading,
      resetReading: resetReadingPreferences,
    }),
    [
      appearance,
      setting.mode,
      setMode,
      setTheme,
      setScheme,
      toggleScheme,
      reading,
      setReading,
      resetReadingPreferences,
    ],
  );

  return (
    <AppearanceContext.Provider value={value}>
      {children}
    </AppearanceContext.Provider>
  );
}

/**
 * Other reading settings for the notes inside it, such as a file link's own.
 * They are shown, never saved: `setReading` still changes this device's.
 * Keep `reading` the same object between renders; a new one is sent to every
 * note's frame.
 */
export function ReadingScope({ reading, children }: { reading: ReadingPreferences; children: ReactNode }) {
  const outer = useAppearance();
  const value = useMemo<AppearanceContextValue>(() => ({ ...outer, reading }), [outer, reading]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance(): AppearanceContextValue {
  const context = useContext(AppearanceContext);
  if (context == null) {
    throw new Error("useAppearance must be used within AppearanceProvider");
  }
  return context;
}
