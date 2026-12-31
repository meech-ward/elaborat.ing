import { expect, test } from "bun:test";
import { emptyNavigationTabs, navigationTabTransition as transition } from "./navigationTabs";

const file = (path: string) => ({ path, content: `# ${path}`, revision: "saved" });
test("returning to Files keeps a dirty tab, rejects the pending read and pushes when reopened", () => {
  let state = transition(emptyNavigationTabs, { type: "opened", sequence: 0, file: file("log.md") });
  state = transition(state, { type: "dirty", path: "log.md", dirty: true });
  state = transition(state, { type: "request", sequence: 1 });
  const files = transition(state, { type: "show-files", sequence: 2 });
  expect(files.active).toBeNull();
  expect(files.tabs).toBe(state.tabs);
  expect(files.locationCommand).toBeNull();
  expect(transition(files, { type: "opened", sequence: 1, file: file("late.md") })).toBe(files);
  const reopened = transition(files, { type: "select", path: "log.md" });
  expect(reopened.tabs[0].dirty).toBe(true);
  expect(reopened.locationCommand).toMatchObject({ path: "log.md", replace: false });
});

test("renaming, moving or closing a parked document keeps the folder onscreen", () => {
  const state = transition(emptyNavigationTabs, { type: "restored", files: [file("a.md"), file("b.md")], activePath: "a.md", fromLocation: true });
  const renamed = transition(state, { type: "move-reconciled", files: [{ ...file("notes/main.md"), from: "a.md" }], preserveLocation: true });
  expect(renamed.active).toBe("notes/main.md");
  expect(renamed.locationCommand).toBeNull();
  const closed = transition(renamed, { type: "close", path: "notes/main.md", discard: true, preserveLocation: true });
  expect(closed.active).toBe("b.md");
  expect(closed.locationCommand).toBeNull();
  expect(transition(closed, { type: "select", path: "b.md" }).locationCommand?.path).toBe("b.md");
});

test("reordering emits no location command or active-file change", () => {
  const state = transition(emptyNavigationTabs, { type: "restored", files: [file("a.md"), file("b.md")], activePath: "a.md", fromLocation: true });
  const next = transition(state, { type: "reorder", path: "b.md", target: "a.md", side: "before" });
  expect(next.tabs.map(tab => tab.path)).toEqual(["b.md", "a.md"]);
  expect(next.active).toBe("a.md");
  expect(next.locationCommand).toBeNull();
  expect(next.locationVersion).toBe(state.locationVersion);
});
test("location requests cannot echo a URL command or revive stale reads", () => {
  let state = transition(emptyNavigationTabs, { type: "request", sequence: 1, fromLocation: true });
  state = transition(state, { type: "request", sequence: 2, fromLocation: true });
  state = transition(state, { type: "opened", sequence: 1, file: file("stale.mdx"), fromLocation: true });
  expect(state.tabs).toHaveLength(0);
  state = transition(state, { type: "opened", sequence: 2, file: file("new.mdx"), fromLocation: true });
  expect(state.active).toBe("new.mdx");
  expect(state.locationCommand).toBeNull();
});
test("restoration retains files without overriding an explicit missing target", () => {
  const state = transition(emptyNavigationTabs, { type: "restored", files: [file("remembered.mdx")], activePath: "remembered.mdx", activate: false });
  expect(state.tabs.map(tab => tab.path)).toEqual(["remembered.mdx"]);
  expect(state.active).toBeNull();
  expect(state.locationCommand).toBeNull();
});
test("direct target opened during restoration retains remembered tab order and session identity", () => {
  let state = transition(emptyNavigationTabs, {type:"opened",sequence:0,file:file("target.mdx"),fromLocation:true});
  const target = state.tabs[0];
  state = transition(state, {type:"restored",files:[file("first.mdx"),file("target.mdx")],activePath:"first.mdx",activate:false,order:["first.mdx","target.mdx"]});
  expect(state.tabs.map(tab=>tab.path)).toEqual(["first.mdx","target.mdx"]);
  expect(state.active).toBe("target.mdx");
  expect(state.tabs[1]).toBe(target);
  expect(state.locationCommand).toBeNull();
});
test("first open and explicit links push; file replacement, close and move preserve the opener", () => {
  let state = transition(emptyNavigationTabs, {type:"restored",files:[file("first.mdx"),file("next.mdx")],activePath:"first.mdx"});
  expect(state.locationCommand?.replace).toBe(true);
  state = transition(state, {type:"select",path:"next.mdx",replaceFile:true});
  expect(state.locationCommand?.replace).toBe(true);
  state = transition(state, {type:"select",path:"first.mdx"});
  expect(state.locationCommand?.replace).toBe(false);
  state = transition(state, {type:"select",path:"next.mdx",replaceFile:true});
  state = transition(state, {type:"restored",files:[file("next.mdx")],activePath:"first.mdx"});
  expect(state.tabs).toHaveLength(2);
  state = transition(state, {type:"renamed",from:"next.mdx",to:"renamed.mdx",content:"# fresh",revision:"new"});
  expect(state.locationCommand).toMatchObject({replace:true,path:"renamed.mdx"});
  state = transition(state, {type:"move-reconciled",files:[{...file("folder/renamed.mdx"),from:"renamed.mdx"}]});
  expect(state.locationCommand).toMatchObject({replace:true,path:"folder/renamed.mdx"});
  state = transition(state, {type:"close",path:"folder/renamed.mdx",discard:true});
  expect(state.locationCommand).toMatchObject({replace:true,path:"first.mdx"});
});
test("an action that changes nothing returns the same state, so the workbench does not render for it", () => {
  const state = transition(emptyNavigationTabs, { type: "restored", files: [file("a.md")], activePath: "a.md", fromLocation: true });
  expect(transition(state, { type: "dirty", path: "a.md", dirty: false })).toBe(state);
  expect(transition(state, { type: "dirty", path: "a.md", dirty: false, fromLocation: true })).toBe(state);
  const dirty = transition(state, { type: "dirty", path: "a.md", dirty: true });
  expect(dirty).not.toBe(state);
  expect(dirty.tabs[0].dirty).toBe(true);
  // A location read still clears a command waiting to be applied.
  const selected = transition(transition(state, { type: "restored", files: [file("b.md")], activePath: "a.md", fromLocation: true }), { type: "select", path: "b.md" });
  expect(selected.locationCommand).not.toBeNull();
  expect(transition(selected, { type: "dirty", path: "b.md", dirty: false, fromLocation: true }).locationCommand).toBeNull();
});
