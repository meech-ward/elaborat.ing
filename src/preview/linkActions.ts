import { Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { AddMarkStep } from "prosemirror-transform";
import { linkRange, typedDestination, type LinkRange } from "../features/rendered/linkRange";
import { mapReadingAnchor, readingAnchor } from "./readingPosition";

/**
 * Links in the text of a note that can be edited. A click puts the caret in
 * the link's words, as anywhere else, and offers Open link and Edit link;
 * with Command (Ctrl off Apple platforms) it opens the link at once.
 * preview-entry.tsx has the click handler.
 */

const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
/** Whether a click opens a link at once. */
export const opensAtOnce = (event: MouseEvent) => (APPLE ? event.metaKey : event.ctrlKey);

/** A click that opens a link selects nothing: ProseMirror would select the paragraph, and the next key replace it. */
export const linkClicks = () =>
  new Plugin({
    props: {
      handleClick: (_view, _pos, event) => opensAtOnce(event) && event.target instanceof Element && event.target.closest("a[href]") !== null,
    },
  });

type Box = { left: number; right: number; top: number; bottom: number };

/** The space between the actions and what is beside them. */
const GAP = 8;
/** The space kept clear after the end of a line, where a click goes on writing. */
const END = 32;
/** A line of text, for the space left clear above and below the link when there is no blank space. */
const LINE = 28;
/** Blank space further than this from the link is not beside it. */
const NEAR = 260;
const meet = (a: Box, b: Box) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

/**
 * Where the actions go, `width` by `height`, for a link at `link`: never on it
 * or in the way of a click beside it. In the margin right of the text
 * (`column` is its right edge) when they fit there, level with the link and
 * under the Comment button of a heading. Else in the nearest blank space at
 * the right that covers no words. Else, in dense text, a line away from the
 * link, where they cover no other link if there is such a place. `taken` is
 * every line of text and every block without text on screen, and `links`
 * every line of a link.
 */
export function actionsPlace(
  link: Box,
  { width, height, column, heading, taken, links, view }: { width: number; height: number; column: number; heading: boolean; taken: readonly Box[]; links: readonly Box[]; view: { width: number; height: number } },
): { left: number; top: number } {
  const middle = (link.top + link.bottom) / 2;
  if (view.width - column >= width + 2 * GAP) return { left: column + GAP, top: heading ? middle + 16 + GAP : middle - height / 2 };
  const left = Math.max(GAP, view.width - width - GAP);
  const lowest = view.height - height - GAP;
  const free = (top: number) =>
    top >= GAP && top <= lowest && Math.abs(top + height / 2 - middle) <= NEAR &&
    ![...taken, link].some((box) => box.right + END > left && box.left < left + width && box.bottom + 1 > top && box.top - 1 < top + height);
  const [nearest] = [middle - height / 2, ...taken.flatMap((box) => [box.bottom + 2, box.top - height - 2])]
    .filter(free)
    .sort((a, b) => Math.abs(a + height / 2 - middle) - Math.abs(b + height / 2 - middle));
  if (nearest !== undefined) return { left, top: nearest };
  const above = link.top - LINE - height;
  const below = link.bottom + LINE;
  const sides = above < GAP ? [below] : below > lowest ? [above] : [above, below];
  const spots = [left, GAP].flatMap((left) => sides.map((top) => ({ left, top })));
  return spots.find((spot) => !links.some((box) => meet(box, { ...spot, right: spot.left + width, bottom: spot.top + height }))) ?? spots[0];
}

/** The lines of text on screen, and the blocks the caret cannot go in, such as a drawing. */
function takenIn(dom: HTMLElement): Box[] {
  const island = "[data-fluid-object]";
  const onScreen = ({ top, bottom }: Box) => bottom > 0 && top < innerHeight;
  const boxes: Box[] = [];
  const range = document.createRange();
  for (const block of dom.children) {
    if (!onScreen(block.getBoundingClientRect())) continue;
    for (const element of block.matches(island) ? [block] : block.querySelectorAll(island)) boxes.push(element.getBoundingClientRect());
    const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      if (texts.currentNode.parentElement?.closest(island)) continue;
      range.selectNodeContents(texts.currentNode);
      boxes.push(...range.getClientRects());
    }
  }
  return boxes.filter(onScreen);
}

let dismiss: (() => void) | undefined;
/** Where a new part of the page goes: in its main landmark. */
const page = () => document.querySelector("main") ?? document.body;

/**
 * Offer Open link and Edit link beside `link`, clicked at `y`. The text keeps
 * the caret and the keyboard. The actions stay by the link while the note
 * scrolls or changes, and leave on a key, on a press elsewhere, or when the
 * link leaves the view or the keyboard the note.
 */
export function showLinkActions(view: EditorView, link: HTMLAnchorElement, y: number, open: () => void) {
  dismiss?.();
  const before = view.state.doc;
  const range = linkRange(before, view.posAtDOM(link, 0));
  const panel = document.createElement("div");
  panel.className = "document-link-actions";
  panel.popover = "manual";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Link actions");
  const listening = new AbortController();
  const changes = new MutationObserver(() => follow());
  const close = () => {
    panel.remove();
    listening.abort();
    changes.disconnect();
    if (dismiss === close) dismiss = undefined;
  };
  dismiss = close;
  // The text keeps the caret and, on a phone, its keyboard.
  panel.addEventListener("mousedown", (event) => event.preventDefault());
  panel.addEventListener("contextmenu", (event) => event.stopPropagation());
  const offer = (label: string, action: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      close();
      action();
    });
    panel.append(button);
  };
  offer("Open link", open);
  if (range) offer("Edit link", () => editLink(view, range, before, link));

  // A link that wraps has a box on each line: the one clicked.
  const lines = [...link.getClientRects()];
  const line = Math.max(0, lines.findIndex((box) => y >= box.top && y <= box.bottom));
  const box = () => link.getClientRects()[line] ?? link.getBoundingClientRect();
  let from = { left: 0, top: 0 };
  const place = () => {
    let block: Element = link;
    while (block.parentElement && block.parentElement !== view.dom) block = block.parentElement;
    const at = box();
    const column = block.getBoundingClientRect().right;
    // One above the other where the margin holds only that.
    const fits = () => innerWidth - column >= panel.offsetWidth + 2 * GAP;
    delete panel.dataset.stacked;
    if (!fits()) {
      panel.dataset.stacked = "";
      if (!fits()) delete panel.dataset.stacked;
    }
    const spot = actionsPlace(at, {
      width: panel.offsetWidth,
      height: panel.offsetHeight,
      column,
      heading: link.closest("h1,h2,h3,h4,h5,h6") !== null,
      taken: takenIn(view.dom),
      links: [...view.dom.querySelectorAll("a[href]")].flatMap((other) => [...other.getClientRects()]),
      view: { width: innerWidth, height: innerHeight },
    });
    from = { left: spot.left, top: spot.top - at.top };
    follow();
  };
  const follow = () => {
    const at = box();
    if (!link.isConnected || at.bottom < 0 || at.top > innerHeight) return close();
    panel.style.left = `${from.left}px`;
    panel.style.top = `${Math.max(GAP, Math.min(at.top + from.top, innerHeight - panel.offsetHeight - GAP))}px`;
  };
  page().append(panel);
  panel.showPopover();
  place();

  const { signal } = listening;
  const outside = (event: Event) => !(event.target instanceof Node && panel.contains(event.target));
  document.addEventListener("pointerdown", (event) => { if (outside(event)) close(); }, { signal, capture: true });
  document.addEventListener("beforeinput", close, { signal, capture: true });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing) {
      // Only this: the editor's own Escape lets Tab leave the text, and the app hears the frame's.
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    } else if (outside(event) && !["Shift", "Control", "Alt", "Meta"].includes(event.key)) close();
  }, { signal, capture: true });
  window.addEventListener("scroll", follow, { signal, capture: true, passive: true });
  window.addEventListener("resize", place, { signal });
  window.addEventListener("blur", close, { signal });
  changes.observe(view.dom, { childList: true, subtree: true, characterData: true });
}

/**
 * The heading of the note a link to "#id" names, by GitHub's rule, as other
 * Markdown renderers have it: the heading's text in small letters without its
 * punctuation, with a hyphen for each space, and a number after a repeated one.
 */
export function headingFor<Heading extends { textContent: string | null }>(headings: Iterable<Heading>, id: string): Heading | undefined {
  const seen = new Map<string, number>();
  for (const heading of headings) {
    const name = (heading.textContent ?? "").trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
    let own = name;
    while (seen.has(own)) {
      const times = seen.get(name)! + 1;
      seen.set(name, times);
      own = `${name}-${times}`;
    }
    seen.set(own, 0);
    if (own === id.toLowerCase()) return heading;
  }
}

/** What a link in a note can open: a file, a heading, an email link or a web page (src/features/workbench/noteLinks.ts). */
export function isDestination(value: string): boolean {
  if (!value || value.startsWith("//") || [...value].some((char) => char < " " || char === "\x7f")) return false;
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(value, "https://local.invalid/").protocol);
  } catch {
    return false;
  }
}

/**
 * Change where a link goes, keeping its words, formatting and title as
 * written. A link whose text is its address gets the new address as its text.
 */
function editLink(view: EditorView, range: LinkRange, before: EditorView["state"]["doc"], link: HTMLAnchorElement) {
  const { mark, address } = range;
  const href = String(mark.attrs.href);
  const words = before.textBetween(range.from, range.to);
  const dialog = document.createElement("dialog");
  dialog.className = "document-link-editor";
  dialog.setAttribute("aria-label", "Edit link");
  const label = document.createElement("label");
  label.textContent = address ? "Address" : "Link destination";
  const input = document.createElement("input");
  input.type = "text";
  const opened = address ? words : href;
  input.value = opened;
  input.maxLength = 2048;
  input.autocomplete = "off";
  input.autocapitalize = "off";
  input.spellcheck = false;
  input.enterKeyHint = "done";
  label.append(input);
  const about = document.createElement("p");
  about.textContent = "The link's text is its address, so both change.";
  const problem = document.createElement("p");
  problem.setAttribute("role", "alert");
  const actions = document.createElement("div");
  actions.className = "authoring-actions";
  /**
   * Close, with the keyboard back in the text at the caret at once: a key can
   * come before the dialog's own close event, which follows a moment later.
   */
  const close = () => {
    if (!dialog.isConnected) return;
    dialog.close();
    dialog.remove();
    sized.disconnect();
    window.removeEventListener("resize", reveal);
    document.body.style.minHeight = "";
    view.focus();
  };
  const button = (text: string, action: () => void) => {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = text;
    control.addEventListener("click", action);
    actions.append(control);
  };
  const apply = () => {
    // Left as it was: how it would read, typed anew, does not matter.
    if (input.value === opened) return close();
    const typed = input.value.trim();
    if (!isDestination(typed)) {
      problem.textContent = "Enter a file path, heading, email link or web address.";
      return;
    }
    // The note may have changed since, for example by an agent's edit: the link is where it moved to.
    const { doc, tr } = view.state;
    const now = doc === before ? range : linkRange(doc, mapReadingAnchor(readingAnchor(before, range.from + 1), doc));
    if (!view.editable || !now?.mark.eq(mark) || doc.textBetween(now.from, now.to) !== words) {
      problem.textContent = "The note changed. Close this and choose the link again.";
      return;
    }
    const next = typedDestination(typed);
    if (!next) {
      problem.textContent = "Enter each email address in full, such as me@example.com, with a comma between two.";
      return;
    }
    const text = address ? next.text : words;
    const changed = mark.type.create({ href: next.href, title: mark.attrs.title });
    if (address && text !== words) {
      view.dispatch(tr.replaceWith(now.from, now.to, doc.type.schema.text(text, changed.addToSet(doc.nodeAt(now.from)!.marks))));
    } else if (!changed.eq(mark)) {
      // One step over the link there is. Taking it off first would lose how its Markdown was written.
      view.dispatch(tr.step(new AddMarkStep(now.from, now.to, changed)));
    }
    close();
  };
  button("Cancel", close);
  button("Apply link", apply);
  // Forms are forbidden by the frame's sandbox.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    apply();
  });
  dialog.append(label, ...(address ? [about] : []), problem, actions);
  // Escape, or a phone's Back.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("close", close);
  page().append(dialog);
  // As a dialog closes, the browser gives the keyboard back to what had it, in
  // Firefox with the caret at the text's start, which the editor would take as
  // the person's. So nothing has it here, and `close` alone gives it back.
  view.dom.blur();
  dialog.showModal();
  // An embedded note's frame is as tall as its text: beside the link, not in the
  // frame's middle, and the frame grows to hold it, also as a message makes it taller.
  const hold = () => {
    if (!dialog.isConnected) return;
    const top = link.isConnected ? Math.round(link.getBoundingClientRect().bottom + GAP) : parseFloat(dialog.style.marginTop);
    dialog.style.marginTop = `${top}px`;
    document.body.style.minHeight = `${top + dialog.offsetHeight + GAP}px`;
  };
  // After the observer's own turn: the page's height is watched too, and one that changes in it is an error.
  const sized = new ResizeObserver(() => requestAnimationFrame(hold));
  // The frame grows a moment later, and part of the dialog can then be under the window's edge.
  const reveal = () => dialog.scrollIntoView({ block: "nearest" });
  input.focus();
  input.select();
  if (document.documentElement.dataset.embeddedDocument !== undefined) {
    hold();
    sized.observe(dialog);
    window.addEventListener("resize", reveal);
    reveal();
  }
}
