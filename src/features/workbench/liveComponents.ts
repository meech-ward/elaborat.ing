import { useMemo, useState } from "react";
import type { ComponentEnvironment } from "@/features/document/componentModules";
import { codeOf } from "@/features/rendered/offer";

/** What the rendered views of a live note may run. */
export type LiveComponents = {
  /** Checked environments of the note's texts, the newest first. */
  approved: readonly ComponentEnvironment[];
  error?: string;
  pending?: boolean;
};
/** A view can show a text from a moment ago, with the code it had then. */
const KEPT = 4;
const NONE: readonly ComponentEnvironment[] = [];

const codes = new WeakMap<ComponentEnvironment, string>();
const codeIn = (environment: ComponentEnvironment) => {
  let code = codes.get(environment);
  if (code === undefined) codes.set(environment, (code = codeOf(environment.source)));
  return code;
};

/** The environment for `text`, if its code is one that was checked. Only the text around the code is new. */
export function environmentFor({ approved }: Pick<LiveComponents, "approved">, text: string): ComponentEnvironment | undefined {
  if (!approved.length) return undefined;
  const code = codeOf(text);
  const found = approved.find((environment) => codeIn(environment) === code);
  return found && (found.source === text ? found : { ...found, source: text });
}

/**
 * The text a live note's components are made from: it changes only when the
 * note's code does, so words typed by anyone compile nothing. An ordinary
 * note's (`live` false) is the text itself, and so is one whose last check
 * failed, since any words can put that right.
 */
export function useComponentText(text: string, live: boolean, failed: boolean): string {
  const code = useMemo(() => (live ? codeOf(text) : null), [live, text]);
  const [last, setLast] = useState({ code, text });
  if (code === null) return text;
  if (last.code === code && !(failed && last.text !== text)) return last.text;
  setLast({ code, text });
  return text;
}

/**
 * Keeps what was checked for a live note's views. While newer code is checked,
 * or waits for this person to allow it, the text on screen keeps the code it
 * runs and can be edited. Code that fails now, as when a module it uses was
 * changed, does not run any more. `scope` is the document and the reload its
 * modules were read for, `source` the text that was checked.
 */
export function useLiveComponents(live: boolean, scope: string, source: string, checked: ComponentEnvironment | null, error: string | undefined, pending: boolean): LiveComponents {
  const [kept, setKept] = useState({ scope, approved: NONE });
  let { approved } = kept;
  if (live) {
    const known = kept.scope === scope ? kept.approved : NONE;
    const failed = error === undefined ? null : codeOf(source);
    approved = failed !== null ? (known.some((other) => codeIn(other) === failed) ? known.filter((other) => codeIn(other) !== failed) : known) : !checked || known[0] === checked ? known : [checked, ...known.filter((other) => codeIn(other) !== codeIn(checked))].slice(0, KEPT);
    if (approved !== kept.approved || kept.scope !== scope) setKept({ scope, approved });
  }
  return useMemo(() => ({ approved, error, pending }), [approved, error, pending]);
}
