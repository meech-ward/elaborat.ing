import { z } from "zod/mini";

export const readingPreferencesSchema = z.object({
  width: z.enum(["standard", "wide", "full"]),
  textSize: z.enum(["default", "large", "larger"]),
  wideMedia: z.boolean(),
  wideTables: z.boolean(),
  // Added later, so optional: a record saved before them, or an app shell
  // that does not know them, leaves them out.
  wideCode: z.optional(z.boolean()),
  fullHeightDrawings: z.optional(z.boolean()),
});
export type ReadingPreferences = z.infer<typeof readingPreferencesSchema>;
/** Some of the settings: what a file link opens with, or what a reader changed on one. */
export type ReadingChoices = Partial<ReadingPreferences>;
export const READING_STORAGE_KEY = "elaborating.reading.v1";
export const DEFAULT_READING: ReadingPreferences = {
  width: "standard",
  textSize: "default",
  wideMedia: false,
  wideTables: false,
  wideCode: false,
  fullHeightDrawings: false,
};
export function parseReading(value: unknown): ReadingPreferences {
  const parsed = readingPreferencesSchema.safeParse(value);
  return parsed.success ? { ...DEFAULT_READING, ...parsed.data } : resetReading();
}
/**
 * The settings in `value` this version knows. Anything else is left out and
 * nothing is an error, so a file link made by an older or newer version of
 * the app always opens. The file-share Edge Function reads a link's with
 * this too.
 */
export function parseReadingChoices(value: unknown): ReadingChoices {
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  if (!record.success) return {};
  const choices: Record<string, unknown> = {};
  for (const [name, setting] of Object.entries(readingPreferencesSchema.shape)) {
    const parsed = setting.safeParse(record.data[name]);
    if (parsed.success && parsed.data !== undefined) choices[name] = parsed.data;
  }
  return choices;
}
/** Whether two views look the same: a setting left out is at its default. */
export function sameReading(a: ReadingChoices, b: ReadingChoices): boolean {
  const names = Object.keys(DEFAULT_READING) as (keyof ReadingPreferences)[];
  return names.every((name) => (a[name] ?? DEFAULT_READING[name]) === (b[name] ?? DEFAULT_READING[name]));
}
export function readReading(
  storage: Pick<Storage, "getItem">,
): ReadingPreferences {
  try {
    const raw = storage.getItem(READING_STORAGE_KEY);
    return raw == null ? resetReading() : parseReading(JSON.parse(raw));
  } catch {
    return resetReading();
  }
}
export function resetReading(): ReadingPreferences {
  return { ...DEFAULT_READING };
}

/**
 * Finite presentation values, never arbitrary CSS from storage or a message.
 * The defaults are C5's note: a 680px column, body text 15.5px (16 on a
 * phone); headings scale with the text.
 */
export function readingStyle(
  preferences: ReadingPreferences,
): Record<string, string> {
  const size =
    preferences.textSize === "large"
      ? 17
      : preferences.textSize === "larger"
        ? 19
        : 15.5;
  return {
    "--reading-width":
      preferences.width === "full"
        ? "100%"
        : preferences.width === "wide"
          ? "1040px"
          : "680px",
    "--reading-font-size": `${size}px`,
    "--reading-mobile-font-size": `${size + 0.5}px`,
    "--reading-scale": String(size / 15.5),
    "--reading-mobile-scale": String((size + 0.5) / 16),
  };
}
