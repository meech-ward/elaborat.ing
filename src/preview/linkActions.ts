import { AllSelection, Plugin, Selection, TextSelection, type EditorState } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import { AddMarkStep, RemoveMarkStep } from "prosemirror-transform";
import { fluidSchema } from "../features/rendered/fluidSchema";
import { linkableWords, linkRange, typedDestination, type LinkRange } from "../features/rendered/linkRange";
import { mapReadingAnchor, readingAnchor } from "./readingPosition";

/**
 * Links in the text of a note that can be edited. A click puts the caret in
 * the link's words, as anywhere else, and offers Open link and Edit link;
 * with Command (Ctrl off Apple platforms) it opens the link at once.
 * preview-entry.tsx has the click handler.
 */

export const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
/** Whether a click opens a link at once. */
export const opensAtOnce = (event: MouseEvent) => (APPLE ? event.metaKey : event.ctrlKey);

/** Markdown makes a link of an address by itself, also where other words are around it. */
const HOLDS_ADDRESS = /(?:^|[\s(*_~])(?:https?:\/\/|www\.)\S|[^\s@]@[^\s@]+\.[^\s@]/i;

const onLink = (event: MouseEvent) => event.target instanceof Element && event.target.closest("a[href]") !== null;

/**
 * A click that opens a link selects nothing: ProseMirror would select the
 * paragraph, and the next key replace it. One with Shift selects up to where it
 * is, as on any other word: browsers leave that out for a link.
 */
export const linkClicks = () =>
  new Plugin({
    props: {
      handleClick: (_view, _pos, event) => opensAtOnce(event) && onLink(event),
      handleDOMEvents: {
        mousedown: (view, event) => {
          if (!event.shiftKey || event.button !== 0 || opensAtOnce(event) || !view.editable || !view.hasFocus() || !onLink(event)) return false;
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!at) return false;
          event.preventDefault();
          const { doc, selection, tr } = view.state;
          view.dispatch(tr.setSelection(TextSelection.between(selection.$anchor, doc.resolve(at.pos))));
          return true;
        },
      },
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
 * every line of a link. Always in `view`, the part of the frame on screen.
 */
export function actionsPlace(
  link: Box,
  { width, height, column, heading, taken, links, view }: { width: number; height: number; column: number; heading: boolean; taken: readonly Box[]; links: readonly Box[]; view: { width: number; top: number; bottom: number } },
): { left: number; top: number } {
  const middle = (link.top + link.bottom) / 2;
  const highest = view.top + GAP;
  const lowest = view.bottom - height - GAP;
  const within = (top: number) => Math.max(highest, Math.min(top, lowest));
  if (view.width - column >= width + 2 * GAP) return { left: column + GAP, top: within(heading ? middle + 16 + GAP : middle - height / 2) };
  const left = Math.max(GAP, view.width - width - GAP);
  const free = (top: number) =>
    top >= highest && top <= lowest && Math.abs(top + height / 2 - middle) <= NEAR &&
    ![...taken, link].some((box) => box.right + END > left && box.left < left + width && box.bottom + 1 > top && box.top - 1 < top + height);
  const [nearest] = [middle - height / 2, ...taken.flatMap((box) => [box.bottom + 2, box.top - height - 2])]
    .filter(free)
    .sort((a, b) => Math.abs(a + height / 2 - middle) - Math.abs(b + height / 2 - middle));
  if (nearest !== undefined) return { left, top: nearest };
  const above = link.top - LINE - height;
  const below = link.bottom + LINE;
  const sides = above < highest ? [within(below)] : below > lowest ? [above] : [above, below];
  const spots = [left, GAP].flatMap((left) => sides.map((top) => ({ left, top })));
  return spots.find((spot) => !links.some((box) => meet(box, { ...spot, right: spot.left + width, bottom: spot.top + height }))) ?? spots[0];
}

const embedded = () => document.documentElement.dataset.embeddedDocument !== undefined;

/**
 * Tell which part of this frame is on screen. An embedded note's frame is as
 * tall as its text, and the note around it shows a part, which only the
 * browser can say: a moment later.
 */
function whenSeen(tell: (part: { top: number; bottom: number }) => void) {
  const whole = { top: 0, bottom: innerHeight };
  if (!embedded()) return tell(whole);
  const observer = new IntersectionObserver(([{ intersectionRect: { top, bottom } }]) => {
    observer.disconnect();
    tell(bottom > top ? { top, bottom } : whole);
  });
  observer.observe(document.documentElement);
}

/** The lines of text in view, and the blocks the caret cannot go in, such as a drawing. */
function takenIn(dom: HTMLElement, view: { top: number; bottom: number }): Box[] {
  const island = "[data-fluid-object]";
  const onScreen = ({ top, bottom }: Box) => bottom > view.top && top < view.bottom;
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
  if (range) offer("Edit link", () => editLink(view, range));

  // A link that wraps has a box on each line: the one clicked.
  const lines = [...link.getClientRects()];
  const line = Math.max(0, lines.findIndex((box) => y >= box.top && y <= box.bottom));
  const box = () => link.getClientRects()[line] ?? link.getBoundingClientRect();
  let from = { left: 0, top: 0 };
  const place = () => whenSeen((seen) => {
    if (!panel.isConnected) return;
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
      taken: takenIn(view.dom, seen),
      links: [...view.dom.querySelectorAll("a[href]")].flatMap((other) => [...other.getClientRects()]),
      view: { width: innerWidth, ...seen },
    });
    from = { left: spot.left, top: spot.top - at.top };
    panel.style.visibility = "";
    follow();
  });
  const follow = () => {
    const at = box();
    if (!link.isConnected || at.bottom < 0 || at.top > innerHeight) return close();
    panel.style.left = `${from.left}px`;
    panel.style.top = `${Math.max(GAP, Math.min(at.top + from.top, innerHeight - panel.offsetHeight - GAP))}px`;
  };
  panel.style.visibility = "hidden"; // Until it has its place.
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

/** What a link in a note can open: a file, a heading, an email link or a web page (src/features/workbench/noteLinks.ts). */
export function isDestination(value: string): boolean {
  if (!value || value.startsWith("//") || [...value].some((char) => char < " " || char === "\x7f")) return false;
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(value, "https://local.invalid/").protocol);
  } catch {
    return false;
  }
}

type Words = { from: number; to: number };

/** Make `words` one link to what a person gave as its address. False when that is none. The caret goes after it, to write on. */
export function linkWords(view: EditorView, { from, to }: Words, typed: string): boolean {
  const next = typedDestination(typed);
  if (!next || !isDestination(next.href)) return false;
  const { doc, tr } = view.state;
  const there = linkRange(doc, from + 1);
  const title = there?.from === from && there.to === to ? there.mark.attrs.title : null;
  // One step, also over links there are: `addMark` would take those off first. An undo step of its own, as a paste is.
  tr.step(new AddMarkStep(from, to, fluidSchema.marks.link.create({ href: next.href, title })));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, to)).setMeta("uiEvent", "paste").scrollIntoView());
  return true;
}

/** The text selected, from its first letter to its last, also with all of the note selected. Null for a selected drawing or table. */
export function textSelected({ doc, selection }: EditorState): { from: number; to: number } | null {
  if (selection instanceof AllSelection) return { from: Selection.atStart(doc).from, to: Selection.atEnd(doc).to };
  return selection instanceof TextSelection ? selection : null;
}

/**
 * What Command+K (Ctrl+K) is for in a note's text: a link for the words
 * selected, or another address for the link that they or the caret are in.
 * False where there is nothing to link, and the app has the key.
 */
export function linkFromKeyboard(view: EditorView): boolean {
  const { doc } = view.state, selected = textSelected(view.state);
  if (!selected) return false;
  const { from, to } = selected, empty = from === to;
  const link = linkRange(doc, empty ? from : from + 1);
  if (link && (empty ? from > link.from && from < link.to : from >= link.from && to <= link.to)) editLink(view, link);
  else {
    const words = linkableWords(doc, from, to);
    if (!words) return false;
    editLink(view, words);
  }
  return true;
}

/**
 * Change where a link goes, keeping its words, formatting and title as
 * written. A link whose text is its address gets the new address as its text.
 * Words that are no link yet become one.
 */
function editLink(view: EditorView, range: LinkRange | Words) {
  // Opened with the key, which the actions do not hear: left there, they would take the dialog's Escape.
  dismiss?.();
  const before = view.state.doc;
  const { mark, address } = "mark" in range ? range : { mark: null, address: false };
  const href = String(mark?.attrs.href ?? "");
  const words = before.textBetween(range.from, range.to);
  const title = mark ? "Edit link" : "Add link";
  const dialog = document.createElement("dialog");
  dialog.className = "document-link-editor";
  dialog.setAttribute("aria-label", title);
  const label = document.createElement("label");
  label.textContent = address ? "Address" : "Link destination";
  const input = document.createElement("input");
  input.type = "text";
  const opened = address ? words : href;
  input.value = opened;
  input.autocomplete = "off";
  input.autocapitalize = "off";
  input.spellcheck = false;
  input.enterKeyHint = "done";
  label.append(input);
  const about = document.createElement("p");
  about.textContent = "The link's text is its address, so both change.";
  const problem = document.createElement("p");
  problem.setAttribute("role", "alert");
  /** Say why not. The dialog is taller with it, and stays whole on screen. */
  const refuse = (why: string) => {
    problem.textContent = why;
    if (embedded()) reveal();
  };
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
  /** The link, or the words for one, in the note as it is now. */
  const placeNow = (): Words | null => {
    const { doc } = view.state;
    if (doc === before) return range;
    const at = (position: number) => mapReadingAnchor(readingAnchor(before, position), doc);
    if (!mark) return linkableWords(doc, at(range.from + 1) - 1, at(range.to - 1) + 1);
    const link = linkRange(doc, at(range.from + 1));
    return link?.mark.eq(mark) ? link : null;
  };
  const apply = () => {
    // Left as it was: how it would read, typed anew, does not matter.
    if (mark && input.value === opened) return close();
    const typed = input.value.trim();
    const next = typedDestination(typed);
    if (!isDestination(next?.href ?? typed)) return refuse("Enter a file path, heading, email link or web address.");
    // The note may have changed since, for example by an agent's edit: the link is where it moved to.
    const { doc, tr } = view.state;
    const now = placeNow();
    if (!view.editable || !now || doc.textBetween(now.from, now.to) !== words)
      return refuse(`The note changed. Close this and ${mark ? "choose the link" : "select the words"} again.`);
    if (!next) return refuse("Enter each email address in full, such as me@example.com, with a comma between two.");
    if (!mark) {
      linkWords(view, now, typed);
      return close();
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
  // An address is a link by itself in Markdown: there is no taking the link off.
  if (mark && !address) button("Remove link", () => {
    const now = placeNow();
    if (!view.editable || !now) return refuse("The note changed. Close this and choose the link again.");
    const { doc, selection, tr } = view.state;
    if (HOLDS_ADDRESS.test(words)) {
      // As if typed: an address in the words then links to itself.
      const plain: PMNode[] = [];
      doc.nodesBetween(now.from, now.to, (node) => {
        if (node.isText) plain.push(node.mark(mark.removeFromSet(node.marks)));
      });
      tr.replaceWith(now.from, now.to, plain).setSelection(TextSelection.create(tr.doc, selection.anchor, selection.head));
    } else tr.step(new RemoveMarkStep(now.from, now.to, mark));
    view.dispatch(tr.setMeta("uiEvent", "paste"));
    close();
  });
  button("Cancel", close);
  button("Apply link", apply);
  // Forms are forbidden by the frame's sandbox.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    apply();
  });
  dialog.append(label, ...(address ? [about] : []), problem, actions);
  // Tab goes round in the dialog: the app around the frame is not closed off by it, and would be next.
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll<HTMLElement>("input,button")];
    const [end, other] = event.shiftKey ? [controls[0], controls.at(-1)!] : [controls.at(-1)!, controls[0]];
    if (document.activeElement !== end) return;
    event.preventDefault();
    other.focus();
  });
  // Escape, or a phone's Back.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("close", close);
  // A press beside its controls, such as the second of a double click on Edit link, leaves the keyboard in the field.
  dialog.addEventListener("mousedown", (event) => {
    if (event.target instanceof Element && !event.target.closest("input,button,label")) event.preventDefault();
  });
  page().append(dialog);
  // As a dialog closes, the browser gives the keyboard back to what had it, in
  // Firefox with the caret at the text's start, which the editor would take as
  // the person's. So nothing has it here, and `close` alone gives it back.
  view.dom.blur();
  // An embedded note's frame is as tall as its text: beside the link, not in the
  // frame's middle, and the frame grows to hold it, also as a message makes it taller.
  const hold = () => {
    if (!dialog.isConnected) return;
    const now = placeNow();
    const top = now ? Math.round(view.coordsAtPos(now.to, -1).bottom + GAP) : parseFloat(dialog.style.marginTop);
    dialog.style.marginTop = `${top}px`;
    if (dialog.open) document.body.style.minHeight = `${top + dialog.offsetHeight + GAP}px`;
  };
  // In its place before it opens: the browser scrolls to the field that gets the keyboard.
  if (embedded()) hold();
  dialog.showModal();
  // After the observer's own turn: the page's height is watched too, and one that changes in it is an error.
  const sized = new ResizeObserver(() => requestAnimationFrame(hold));
  // The frame grows a moment later, and part of the dialog can then be under the window's edge.
  const reveal = () => dialog.scrollIntoView({ block: "nearest" });
  input.focus();
  input.select();
  if (embedded()) {
    hold();
    sized.observe(dialog);
    window.addEventListener("resize", reveal);
    reveal();
  }
}
