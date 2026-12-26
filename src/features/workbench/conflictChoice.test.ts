import { expect, test } from "bun:test";
import { settleChoice, type ChoosingEditor } from "./conflictChoice";

const REVISION = { path: "a.md", revision: "2", savedContent: "theirs", content: "theirs" };

/** An editor over one string, and a device that has the version taken, or not. */
function editor(text: string, { gone = false } = {}) {
  const log: string[] = [];
  const state = { text };
  const editing: ChoosingEditor<string> = {
    finishEdits: async () => { log.push("finish"); },
    hold: () => { log.push("hold"); },
    release: (shown) => { log.push(shown ? "release" : "release and keep"); },
    keep: async () => { log.push(`keep ${state.text}`); return state.text; },
    holds: (held) => held === state.text,
    show: (saved) => { log.push(`show ${saved.savedContent}`); state.text = saved.savedContent; },
    keepEdits: (saved) => { log.push(`keep edits over ${saved?.savedContent ?? "nothing"}`); },
    close: () => { log.push("close"); },
  };
  const client = {
    listEntries: async () => ({ files: gone ? [] : [REVISION], directories: [] }),
    read: async () => { if (gone) throw new Error("asked the server"); return REVISION; },
  } as unknown as Parameters<typeof settleChoice>[2];
  return { log, state, settle: (choice: "mine" | "theirs" | "both", resolve: () => Promise<void> = async () => { log.push("resolve"); }) => settleChoice(editing, choice, client, "a.md", resolve) };
}

test("a choice finishes edits, stores them, and then shows the version taken", async () => {
  const { log, settle } = editor("mine");
  await settle("theirs");
  expect(log).toEqual(["finish", "hold", "keep mine", "resolve", "finish", "show theirs", "release"]);
});

test("Keep mine leaves the editor as it is", async () => {
  const { log, settle } = editor("mine");
  await settle("mine");
  expect(log).toEqual(["finish", "hold", "keep mine", "resolve", "release and keep"]);
});

test("what is typed while the choice is stored stays, over the version taken or as a new file", async () => {
  for (const gone of [false, true]) {
    const { log, state, settle } = editor("mine", { gone });
    await settle("both", async () => { state.text = "mine and more"; });
    expect(log.slice(-2)).toEqual([`keep edits over ${gone ? "nothing" : "theirs"}`, "release and keep"]);
    expect(state.text).toBe("mine and more");
  }
});

test("a deletion taken closes the file, and keeps nothing of it as a draft", async () => {
  const { log, settle } = editor("mine", { gone: true });
  await settle("theirs");
  expect(log.at(-1)).toBe("close");
});

test("a choice that fails lets edits be kept again", async () => {
  const { log, settle } = editor("mine");
  await expect(settle("theirs", async () => { throw new Error("The disk is full."); })).rejects.toThrow("The disk is full.");
  expect(log.at(-1)).toBe("release and keep");
});
