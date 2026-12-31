import { Plugin, PluginKey } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { matching } from "../features/document/matching";
import { blockFiles } from "../features/rendered/blockOptions";
import { typedComponent, type TypedComponent } from "../features/rendered/fluidCommands";

/** The most rows the list draws; typing narrows a longer one. */
const MAX_ROWS = 100;
/** The space between the list and the typed line, and the frame's edge. */
const GAP = 6;
const EDGE = 10;
/** The most room one side needs: a longer list scrolls there rather than jump to the other. */
const ENOUGH = 160;
const NOT_LOADED = "The project's files have not all loaded yet.";
/** The components that show a project file, which a bare `<` lists first. */
const FILES: Record<string, string> = { Drawing: "drawings", Diagram: "diagrams", Document: "documents" };

type Choice = { element: string; path?: string; detail?: string };
type Found = { label: string; choices: Choice[]; total: number; loading?: boolean };

export type ComponentPopupHost = {
  /** The components the note can hold: none in plain Markdown. */
  components: () => readonly { name: string; description: string }[];
  /** The project files a component can show. */
  paths: () => readonly string[];
  /** More of the project's files are still to come. */
  loading: () => boolean;
  /** Put a component in place of the typed paragraph at `pos`. */
  insert: (pos: number, element: string, path?: string) => void;
  /** Whether the document on screen is giving way to someone else's version of it: the row chosen stays chosen. */
  keepsChoice?: () => boolean;
};

/** What the list offers for the text typed so far, or null when there is nothing to offer. */
export function componentChoices(
  { name, rest, closed }: TypedComponent,
  { components, paths, loading }: Pick<ComponentPopupHost, "components" | "paths" | "loading">,
): Found | null {
  if (rest === null) {
    const details = new Map(components().map((entry) => [entry.name, entry.description]));
    const names = [...details.keys()];
    // A whole tag is one component, or HTML the note keeps as text. One
    // letter is inside most names: only those that start with it.
    const found = closed ? names.filter((entry) => entry === name)
      : name ? matching(names, name).filter((entry) => name.length > 1 || entry.toLowerCase().startsWith(name.toLowerCase()))
      : [...Object.keys(FILES).filter((entry) => details.has(entry)), ...names.filter((entry) => !FILES[entry])];
    return found.length ? listed("Components", found.map((element) => ({ element, detail: details.get(element) }))) : null;
  }
  const element = components().find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.name;
  const files = element && blockFiles(element, paths());
  if (!files) return null;
  // The path alone filters, also when it is typed as source: src="art/
  const query = rest.replace(/^(?:src\s*=\s*)?["']?/i, "").replace(/["']?\s*\/?>?\s*$/, "");
  const found = matching(files, query);
  if (!found.length && !loading() && (files.length || query)) return null;
  return { ...listed(`Project ${FILES[element]}`, found.map((path) => ({ element, path }))), loading: loading() };
}
const listed = (label: string, choices: Choice[]): Found => ({ label, choices: choices.slice(0, MAX_ROWS), total: choices.length });

const typingKey = new PluginKey<boolean>("componentPopup");

/**
 * The list of components that opens as one is typed at the start of a line:
 * `<` lists components, and `<Drawing ` lists the project's drawings. It
 * reads the line, so it follows every way the text changes. Escape closes it
 * until the line no longer starts with `<`. While it is closed, a keystroke
 * costs it one look at the line's first character.
 */
export function componentPopup(host: ComponentPopupHost): Plugin {
  let open: { pos: number; choices: Choice[]; active: number; above: boolean | null; loading?: boolean } | null = null;
  let dismissed = false;
  let parts: ReturnType<typeof build> | null = null;
  let shownIn: EditorView | null = null;
  /** The files the list was last read with. */
  let files: readonly string[] | null = null;
  /** What the status says of the list. */
  let said = "";

  function build() {
    const popup = document.createElement("div");
    popup.className = "component-popup";
    popup.popover = "manual";
    const list = document.createElement("div");
    list.id = "component-popup-list";
    list.setAttribute("role", "listbox");
    // The keyboard stays in the text and moves the active row from there. A
    // list long enough to scroll still has to be focusable (axe).
    list.tabIndex = 0;
    const note = document.createElement("div");
    note.className = "component-popup-note";
    popup.append(list, note);
    // Read out when the list opens. Outside the popover, which is not rendered
    // while closed: a screen reader reads out a change to a status it knows,
    // so it is made as the text gets the keyboard, and not in a note only read.
    const status = document.createElement("div");
    status.className = "component-popup-status";
    // Without the status role, which a component in the note may use itself.
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    // The caret, and a phone's keyboard, stay in the text.
    popup.addEventListener("mousedown", (event) => event.preventDefault());
    popup.addEventListener("contextmenu", (event) => event.stopPropagation());
    const at = (event: Event) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[role=option]") : null;
      return row ? Number(row.dataset.index) : -1;
    };
    list.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "touch" && at(event) >= 0) activate(at(event), false);
    });
    list.addEventListener("click", (event) => {
      if (shownIn && at(event) >= 0) choose(shownIn, at(event));
    });
    (document.querySelector("main") ?? document.body).append(popup, status);
    return { popup, list, note, status };
  }

  function show(view: EditorView, pos: number, { label, choices, total, loading }: Found, keep: boolean) {
    shownIn = view;
    const { popup, list, note, status } = (parts ??= build());
    const opening = !open || list.getAttribute("aria-label") !== label;
    // Files that arrive while it is open leave the active row the active one.
    const was = keep ? open?.choices[open.active] : undefined;
    const active = was ? choices.findIndex((choice) => choice.element === was.element && choice.path === was.path) : 0;
    open = { pos, choices, active: 0, above: open?.above ?? null, loading };
    list.setAttribute("aria-label", label);
    list.hidden = !choices.length;
    list.replaceChildren(...choices.map((choice, index) => {
      const row = document.createElement("div");
      row.id = `component-popup-${index}`;
      row.dataset.index = String(index);
      row.setAttribute("role", "option");
      const name = document.createElement("span");
      name.textContent = choice.path ?? choice.element;
      row.append(name);
      if (choice.detail) {
        const detail = document.createElement("span");
        detail.className = "component-popup-detail";
        detail.textContent = choice.detail;
        row.append(" ", detail);
      }
      return row;
    }));
    const keys = "Tab or Enter to insert, Esc to keep typing";
    note.textContent = loading ? NOT_LOADED
      : !choices.length ? `No ${label.replace("Project ", "")} to choose from.`
      : total > choices.length ? `${choices.length} of ${total}. Keep typing to narrow the list.` : keys;
    note.classList.toggle("component-popup-keys", note.textContent === keys);
    // Read out as it opens, with the keys, and again when what it says changes.
    const count = [choices.length ? `${total} ${total === 1 ? "choice" : "choices"}.` : "", loading || !choices.length ? note.textContent : ""].filter(Boolean).join(" ");
    if (opening || said !== count) status.textContent = opening && choices.length ? `${count} ${keys}.` : count;
    said = count;
    if (!popup.matches(":popover-open")) {
      popup.showPopover();
      window.addEventListener("scroll", follow, true);
      window.addEventListener("resize", place);
      window.addEventListener("keydown", escape, true);
    }
    const { dom } = view;
    dom.setAttribute("aria-haspopup", "listbox");
    dom.setAttribute("aria-autocomplete", "list");
    if (choices.length) dom.setAttribute("aria-controls", list.id);
    else dom.removeAttribute("aria-controls");
    activate(Math.max(active, 0), false);
    place();
  }

  function hide() {
    if (!open || !parts) return;
    open = null;
    parts.popup.hidePopover();
    document.body.style.minHeight = "";
    parts.status.textContent = "";
    window.removeEventListener("scroll", follow, true);
    window.removeEventListener("resize", place);
    window.removeEventListener("keydown", escape, true);
    for (const name of ["aria-haspopup", "aria-autocomplete", "aria-controls", "aria-activedescendant"])
      shownIn?.dom.removeAttribute(name);
  }

  function activate(index: number, reveal: boolean) {
    if (!open || !parts) return;
    const { list } = parts;
    list.children[open.active]?.setAttribute("aria-selected", "false");
    open.active = index;
    const row = list.children[index] as HTMLElement | undefined;
    if (!row) {
      shownIn?.dom.removeAttribute("aria-activedescendant");
      return;
    }
    row.setAttribute("aria-selected", "true");
    shownIn?.dom.setAttribute("aria-activedescendant", row.id);
    if (!reveal) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + row.offsetHeight - list.clientHeight;
  }

  /** The text scrolled, not the list itself. */
  function follow(event: Event) {
    if (!(event.target instanceof Node && parts?.popup.contains(event.target))) place();
  }

  /** Escape closes it wherever the keyboard is, before the editor's own Escape, which lets Tab leave the text, and the frame's, which tells the app. */
  function escape(event: KeyboardEvent) {
    if (!open || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    dismissed = true;
    hide();
  }

  /**
   * Beside the typed line, all of it where it wraps: under it, or above it
   * where there is more room, or a touch keyboard covers what is under it.
   * Placed again as the page scrolls or the frame changes size, it changes
   * sides only when its own has no room left, and closes when its line has
   * left the frame or neither side has room for one row.
   */
  function place() {
    if (!open || !parts || !shownIn) return;
    const { popup, list } = parts;
    const line = (shownIn.nodeDOM(open.pos) as HTMLElement).getBoundingClientRect();
    if (line.bottom <= 0 || line.top >= innerHeight) {
      hide();
      return;
    }
    popup.style.maxHeight = "";
    const height = popup.offsetHeight;
    const enough = Math.min(height, ENOUGH);
    const below = innerHeight - line.bottom - GAP - EDGE;
    const above = line.top - GAP - EDGE;
    // An embedded note's frame is only as tall as its text, and grows with its body.
    const grows = document.documentElement.dataset.embeddedDocument !== undefined;
    const touch = matchMedia("(pointer: coarse)").matches;
    if (grows) open.above ??= above >= enough && (touch || height > below);
    else {
      // The side stays while it has room: a list that gets shorter does not jump.
      const side = open.above ?? touch;
      const room = side ? above : below;
      open.above = room >= (open.above === null && !touch ? height : enough) ? side : above > below;
    }
    const room = open.above ? above : below;
    const row = list.firstElementChild as HTMLElement | null;
    const least = row ? height - list.offsetHeight + row.offsetHeight : height;
    if (room < least && !(grows && !open.above)) {
      hide();
      return;
    }
    if (height > room) {
      popup.style.maxHeight = `${Math.max(room, 0)}px`;
      if (grows && !open.above) document.body.style.minHeight = `${Math.ceil(line.bottom + GAP + height + EDGE)}px`;
    }
    popup.style.top = open.above ? "auto" : `${line.bottom + GAP}px`;
    popup.style.bottom = open.above ? `${innerHeight - line.top + GAP}px` : "auto";
    popup.style.left = `${Math.max(EDGE, Math.min(line.left, innerWidth - popup.offsetWidth - EDGE))}px`;
    // Measuring at full height can reset the scroll position. Reveal the
    // chosen row after applying the height available in this frame.
    activate(open.active, true);
  }

  function choose(view: EditorView, index: number) {
    if (!open) return;
    const { pos, choices } = open;
    const { element, path } = choices[index];
    if (path === undefined && blockFiles(element, []) !== undefined) {
      // Its file is chosen next: with the name written out, the line asks for it.
      const line = view.state.doc.nodeAt(pos)!;
      view.dispatch(view.state.tr.insertText(`<${element} `, pos + 1, pos + 1 + line.content.size));
      return;
    }
    hide();
    host.insert(pos, element, path);
  }

  function read(view: EditorView, typing: boolean, keep = false) {
    files = host.paths();
    const { $from, empty } = view.state.selection;
    if ($from.parent.firstChild?.text?.[0] !== "<") {
      dismissed = false;
      hide();
      return;
    }
    const typed = typing && !dismissed && empty && view.editable && view.hasFocus() && $from.depth === 1 && $from.parentOffset === $from.parent.content.size
      ? typedComponent($from.parent)
      : null;
    const found = typed && componentChoices(typed, host);
    if (found) show(view, $from.before(), found, keep);
    else hide();
  }

  return new Plugin<boolean>({
    key: typingKey,
    state: {
      init: () => false,
      // Only typing opens the list: not a paste or a drop, a ticked task, a
      // moved caret or a new document. The form Markdown keeps of an edit
      // (fluidEditor.ts) is no typing of its own.
      apply: (tr, typing) => (tr.getMeta("nearest") ? typing : tr.docChanged ? tr.getMeta("uiEvent") === undefined : typing && !tr.selectionSet),
    },
    view: (view) => {
      // A new document replaces this view: an open list stays while its line does.
      read(view, open !== null, host.keepsChoice?.());
      return {
        update(view, before) {
          if (view.state.doc !== before.doc || !view.state.selection.eq(before.selection)) read(view, typingKey.getState(view.state) === true);
          else if (open && !view.editable) hide();
          // More of the files it waits for are here.
          else if (open && (open.loading || !open.choices.length) && files !== host.paths()) read(view, true, true);
        },
      };
    },
    props: {
      handleKeyDown(view, event) {
        if (!open?.choices.length || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
        const { active, choices } = open;
        if (event.key === "ArrowDown") activate((active + 1) % choices.length, true);
        else if (event.key === "ArrowUp") activate((active + choices.length - 1) % choices.length, true);
        else if (event.key === "Enter" || event.key === "Tab") choose(view, active);
        else return false;
        return true;
      },
      handleDOMEvents: {
        focus() {
          parts ??= build();
          return false;
        },
        // A click in the text is an Escape too: a phone has no such key.
        click() {
          if (open) dismissed = true;
          hide();
          return false;
        },
        blur() {
          hide();
          return false;
        },
      },
    },
  });
}
