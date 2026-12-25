import { expect, test } from "bun:test";
import {
  DEFAULT_READING,
  READING_STORAGE_KEY,
  parseReading,
  parseReadingChoices,
  readReading,
  readingStyle,
  resetReading,
  sameReading,
} from "./reading";
import { APPEARANCE_STORAGE_KEY, parseAppearanceSetting } from "./tokens";
import { checkParentMessage } from "../rendered/protocol";

test("valid reading records round-trip; unknown and invalid settings recover to defaults", () => {
  const custom = {
    width: "full",
    textSize: "larger",
    wideMedia: true,
    wideTables: false,
  } as const;
  // The settings added since this record was saved are at their defaults.
  expect(parseReading(custom)).toEqual({ ...custom, wideCode: false, fullHeightDrawings: false });
  const all = { ...custom, wideCode: true, fullHeightDrawings: true };
  expect(parseReading(all)).toEqual(all);
  for (const invalid of [
    null,
    [],
    { ...custom, width: "120vw" },
    { ...custom, textSize: 99 },
    { ...custom, wideMedia: "yes" },
  ])
    expect(parseReading(invalid)).toEqual(DEFAULT_READING);
  expect(readReading({ getItem: () => "{broken" })).toEqual(DEFAULT_READING);
  expect(
    readReading({
      getItem: () => {
        throw new Error("storage denied");
      },
    }),
  ).toEqual(DEFAULT_READING);
});

test("old appearance records retain themes while reading preferences default independently", () => {
  const old = { theme: "pewter", scheme: "light" } as const;
  const storage = {
    getItem: (key: string) =>
      key === APPEARANCE_STORAGE_KEY ? JSON.stringify(old) : null,
  };
  expect(
    parseAppearanceSetting(JSON.parse(storage.getItem(APPEARANCE_STORAGE_KEY)!)),
  ).toEqual({ theme: old.theme, mode: old.scheme });
  expect(readReading(storage)).toEqual(DEFAULT_READING);
  const custom = { ...DEFAULT_READING, width: "wide", wideTables: true } as const;
  expect(
    readReading({
      getItem: (key) =>
        key === READING_STORAGE_KEY ? JSON.stringify(custom) : null,
    }),
  ).toEqual(custom);
});

test("reset produces fresh reading defaults without touching the existing theme record", () => {
  const appearance = { theme: "circuit", scheme: "dark" };
  const result = { appearance, reading: resetReading() };
  expect(result).toEqual({ appearance, reading: DEFAULT_READING });
  expect(result.reading).not.toBe(DEFAULT_READING);
});

test("frame reading input rejects unknown enums and stale sessions without accepting CSS", () => {
  const message = {
    kind: "reading-preferences",
    session: "reading-session",
    preferences: DEFAULT_READING,
  };
  expect(
    checkParentMessage({
      data: message,
      source: {},
      activeSession: "reading-session",
    }).ok,
  ).toBe(true);
  expect(
    checkParentMessage({
      data: message,
      source: {},
      activeSession: "other-session",
    }).ok,
  ).toBe(false);
  expect(
    checkParentMessage({
      data: {
        ...message,
        preferences: { ...DEFAULT_READING, width: "calc(200vw)" },
      },
      source: {},
      activeSession: "reading-session",
    }).ok,
  ).toBe(false);
});

test("the default reading is C5's note: a 680px column of 15.5px text, 16px on a phone", () => {
  expect(readingStyle(DEFAULT_READING)).toMatchObject({
    "--reading-width": "680px",
    "--reading-font-size": "15.5px",
    "--reading-mobile-font-size": "16px",
    "--reading-scale": "1",
    "--reading-mobile-scale": "1",
  });
  expect(readingStyle({ ...DEFAULT_READING, textSize: "larger" })["--reading-font-size"]).toBe("19px");
});

test("a link's settings keep what this version knows and never fail", () => {
  for (const nothing of [null, undefined, "wide", 3, [], [{ width: "wide" }], {}])
    expect(parseReadingChoices(nothing)).toEqual({});
  expect(
    parseReadingChoices({
      width: "wide", textSize: "huge", wideMedia: "true", wideTables: false,
      fullHeightDrawings: true, wideCode: null, palette: "other", __proto__: { wideCode: true },
    }),
  ).toEqual({ width: "wide", wideTables: false, fullHeightDrawings: true });
  expect(parseReadingChoices(DEFAULT_READING)).toEqual(DEFAULT_READING);
});

test("two views are the same when what they leave out is at its default", () => {
  expect(sameReading({}, DEFAULT_READING)).toBe(true);
  expect(sameReading({ width: "wide" }, { ...DEFAULT_READING, width: "wide" })).toBe(true);
  expect(sameReading({ fullHeightDrawings: true }, {})).toBe(false);
});
