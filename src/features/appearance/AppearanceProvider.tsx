import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  parseReadingChoices,
  readReading,
  resetReading,
  READING_STORAGE_KEY,
  type ReadingChoices,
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

/** The settings the stored record has (an older version of the app leaves out ones it does not know), or null without one. */
function readStoredChoices(): ReadingChoices | null {
  try {
    const raw = window.localStorage.getItem(READING_STORAGE_KEY);
    return raw == null ? null : parseReadingChoices(JSON.parse(raw));
  } catch {
    return null;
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
  // `changed`: by the person, in this tab. Only that is saved. A tab that has
  // just opened, or one with another version of the app, would write its own
  // form of the settings over what was chosen elsewhere.
  const [{ setting, changed: settingChanged }, setSettingState] = useState<{ setting: AppearanceSetting; changed?: boolean }>(() => {
    const stored = readStoredSetting();
    return { setting: startMode ? { ...stored, mode: startMode } : stored };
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
  const [{ reading, changed: readingChanged }, setReadingState] = useState<{ reading: ReadingPreferences; changed?: boolean }>(() => ({ reading: readStoredReading() }));
  const setReading = useCallback(
    (next: ReadingPreferences) => setReadingState((current) => ({ reading: { ...current.reading, ...next }, changed: true })),
    [],
  );
  useEffect(() => {
    if (!persist || window.top !== window || document.documentElement.dataset.nativePreferences !== "1") return;
    let current = true;
    let dispose: (() => void) | undefined;
    void import("./mobilePreferences").then(({ installPreferences }) => {
      if (!current) return;
      dispose = installPreferences(window, setting, reading, (next, preferences) => {
        setSettingState({ setting: next, changed: true });
        setReading(preferences);
      });
    });
    return () => { current = false; dispose?.(); };
  }, [persist, setting, reading, setReading]);
  const resetReadingPreferences = useCallback(
    () => setReadingState({ reading: resetReading(), changed: true }),
    [],
  );

  // Settings changed in another tab show here too.
  const follows = persist && startMode === undefined;
  useEffect(() => {
    if (!follows) return;
    const follow = ({ key }: StorageEvent) => {
      if (key === null || key === APPEARANCE_STORAGE_KEY) setSettingState({ setting: readStoredSetting() });
      if (key === null || key === READING_STORAGE_KEY) {
        const stored = readStoredChoices();
        setReadingState((current) => ({ reading: stored ? { ...current.reading, ...stored } : resetReading() }));
      }
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [follows]);

  useEffect(() => {
    if (!persist || !readingChanged) return;
    try {
      window.localStorage.setItem(READING_STORAGE_KEY, JSON.stringify(reading));
    } catch {
      /* Keep in-memory preferences when storage is unavailable. */
    }
  }, [persist, reading, readingChanged]);

  const setTheme = useCallback((theme: ThemeName) => {
    setSettingState((prev) => (prev.setting.theme === theme ? prev : { setting: { ...prev.setting, theme }, changed: true }));
  }, []);

  const setMode = useCallback((mode: ColorMode) => {
    setSettingState((prev) => (prev.setting.mode === mode ? prev : { setting: { ...prev.setting, mode }, changed: true }));
  }, []);

  /** An explicit light or dark, leaving System. */
  const setScheme = useCallback((scheme: ColorScheme) => setMode(scheme), [setMode]);

  const toggleScheme = useCallback(
    () => setMode(appearance.scheme === "dark" ? "light" : "dark"),
    [appearance.scheme, setMode],
  );

  useEffect(() => {
    if (!persist || !settingChanged) return;
    try {
      window.localStorage.setItem(
        APPEARANCE_STORAGE_KEY,
        JSON.stringify(setting),
      );
    } catch {
      // Storage unavailable (private mode, quota, disabled): keep in-memory state.
    }
  }, [persist, setting, settingChanged]);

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
