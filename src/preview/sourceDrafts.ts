import type { ChildMessage } from '../features/rendered/protocol';
import { postToParent } from './parentPort';

export type DraftRegion = { from: number; to: number; expected: string };
/** A text the note shows, or a property, with what the note has there. */
export type FieldRegion = DraftRegion & { baseline?: string };
/** `saved`: the text as it is written, when that is not `value` (a table cell's outer spaces are on screen only, and half a number is not one yet). */
export type DraftValue = { value: string; start: number; end: number; focused: boolean; parked?: boolean; saved?: string };
export type EditAck = { cellText?: string; fromRevision: number; draftId?: number; patches: { from: number; to: number; insertLength: number; around?: [number, number] }[] };
export type DraftSlot = { index: number; element: string; supported: boolean };
type RangeEdit = Extract<ChildMessage, { kind: 'prose-edit' | 'prop-edit' }>;
type ComponentEdit = Extract<ChildMessage, { kind: 'component-value-edit' }>;
type Edit = RangeEdit | ComponentEdit;
/** `settled`: its text as the page last answered it, taken, refused (`refused`) or the same as the note's: nothing is on its way until it changes. */
type Draft = DraftRegion & DraftValue & { baseline: string; cell: boolean; settled?: string; refused?: boolean };
/** A text as it was sent, `sent` with the caret at `caret`, and as it is now, until the note made with it shows: it is in `from` to `to` there. */
type AcceptedDraft = Draft & { sent: string; caret: number; cellText?: string };
/** `follows`: what an edit of the same text, on its way before this one, wrote. This one goes where that is in the note made with it. */
type Pending = { message: Edit & { draftId: number }; submittedValue?: string; componentElement?: string; region?: DraftRegion; follows?: string; cell?: boolean };
/** A text a newer version of the note interrupted, unless it is still on screen in its field. */
type Interrupted = { value: string; expected?: string; reason: string; sent?: boolean };
const key = (region: DraftRegion) => `${region.from}:${region.to}:${region.expected}`;
const regionOf = (message: Edit): DraftRegion | undefined => 'from' in message ? message : undefined;
const pendingRegion = (pending: Pending): DraftRegion | undefined => pending.region ?? regionOf(pending.message);
type Range = Pick<DraftRegion, 'from' | 'to'>;
const inside = (region: Range, outer: Range) => region.from >= outer.from && region.to <= outer.to;
/** Whether `region` of the new note holds a text just written to `range` of it: the very range, `written` in it (a title, with the name it was given), or, with nothing written, the space around that place (a component's, for its next text). */
const holds = (region: Range, range: Range, baseline: string | undefined, written: string) =>
  (region.from === range.from && region.to === range.to) || (baseline === written && (inside(region, range) || (!written && inside(range, region))));
const landedRegion = (regions: readonly FieldRegion[], range: Range, written: string) =>
  regions.find(region => holds(region, range, region.baseline, written));

const unsaved = (draft: Draft) => (draft.saved ?? draft.value) !== draft.baseline;
/** The note never got the draft's text. One it took can read differently there, without a space at a line's end. */
const missing = (draft: Draft) => unsaved(draft) && (draft.value !== draft.settled || !!draft.refused);

/** Coordinates are in the old source. Overlap never grants a new edit range. */
export function rebaseDraftRegion(region: DraftRegion, patches: EditAck['patches']): DraftRegion | null {
  let shift = 0;
  for (const patch of patches) {
    if (patch.to <= region.from) shift += patch.insertLength - (patch.to - patch.from);
    else if (patch.from < region.to) return null;
  }
  return { ...region, from: region.from + shift, to: region.to + shift };
}

/** Drafts are not authority. Only fresh compiled regions release rebased edits. */
export class SourceDraftStore {
  private session = '';
  private revision = -1;
  private drafts = new Map<string, Draft>();
  private pending: Pending[] = [];
  private accepted: AcceptedDraft | null = null;
  private interrupted: Interrupted[] = [];
  private reportedPending = false;
  /** What the page does with an edit now: takes it, takes it once a newer version of the note shows, or refuses it (the note is read-only). */
  private takes: 'edits' | 'later' | 'none' = 'edits';
  private flight: Pending | null = null;
  private rendering = false;
  private nextDraftId = 0;
  private slots: readonly DraftSlot[] = [];
  readonly recovery: { value: string; reason: string }[] = [];

  /**
   * `noteSends`: an edit of the note's own text (a tick, typed prose) is on its
   * way. The page would refuse one of a field made for the version before it,
   * so that waits for the answer.
   */
  constructor(
    private readonly send: (message: Edit) => void,
    private readonly pendingChanged: (pending: boolean) => void = () => {},
    private readonly noteSends: () => boolean = () => false,
  ) {}

  capture(region: DraftRegion, { value, start, end, focused, saved, parked }: DraftValue, baseline: string, cell = false) {
    const id = key(region), { from, to, expected } = region, { accepted } = this;
    // The note can read a text just taken as another one, without the space that starts a line of it.
    const { settled, refused } = this.drafts.get(id) ?? (accepted && !cell && holds(region, accepted, baseline, accepted.baseline) ? accepted : {});
    if (value === baseline && !focused) this.drafts.delete(id);
    else this.drafts.set(id, { from, to, expected, value, start, end, focused, saved, parked, baseline, cell, settled, refused });
    if (!this.rendering) this.reportPending();
  }

  /** The text typed for `region`, also when the note made with it is just being drawn: there it is known by the text saved, `baseline`. */
  get(region: DraftRegion, baseline?: string): DraftValue | undefined {
    const accepted = this.accepted;
    return this.drafts.get(key(region)) ?? (accepted && !accepted.cell && holds(region, accepted, baseline, accepted.baseline) ? accepted : undefined);
  }

  /** The text last sent for `region`, while that is on its way to the note or waits to go. */
  going(region: DraftRegion): string | undefined {
    const same = (entry: Pending) => { const other = pendingRegion(entry); return !!other && key(other) === key(region); };
    return (this.pending.find(same) ?? (this.flight && same(this.flight) ? this.flight : undefined))?.submittedValue;
  }

  /** Only the fresh compiled leaf can adopt the caret and text typed during its own save. */
  cell(region: DraftRegion, baseline: string): DraftValue | undefined {
    const cell = this.accepted;
    if (cell?.cell && cell.from === region.from && cell.to === region.to && cell.baseline === baseline) {
      const { value, start, end, focused, saved, parked, baseline } = cell;
      this.drafts.set(key(region), { ...region, value, start, end, focused, saved, parked, baseline, cell: true });
      this.accepted = null;
    }
    return this.get(region);
  }

  private retain(value: string | undefined, reason: string) {
    if (value !== undefined && !this.recovery.some(item => item.value === value && item.reason === reason))
      this.recovery.push({ value, reason });
  }

  private retainDraft(draft: Draft, reason: string) {
    if (missing(draft)) this.retain(draft.value, reason);
  }

  /**
   * The accepted text no single text of the new note is: a cell typed with
   * formatting or an address in it, or a component's text typed as several
   * paragraphs, which are texts of their own. `regions`: the texts there are.
   * Given once, before `finishRender`.
   */
  takeSplit(regions: readonly FieldRegion[] = []): AcceptedDraft | null {
    const text = this.accepted;
    if (!text || (!text.cell && landedRegion(regions, text, text.baseline))) return null;
    this.accepted = null;
    return text;
  }

  /** Whether `region` is a part of the text just accepted, which the new note has as several. */
  splits(region: DraftRegion): boolean { return !!this.accepted && !this.accepted.cell && inside(region, this.accepted); }

  /** The new note has no place for a text's newer letters. */
  lose(draft: Draft) { this.retainDraft(draft, draft.cell ? 'The updated document no longer exposes the same table text.' : 'The updated document no longer exposes the same editable text.'); }

  /** Said before the render it holds for. */
  setTakes(takes: SourceDraftStore['takes']) { this.takes = takes; }

  /** An edit is on its way to the note, or waits to go. */
  get busy(): boolean { return this.flight !== null || this.pending.length > 0; }

  /** The page is being drawn again: a field that loses the keyboard now is taken out, not left. */
  get drawing(): boolean { return this.rendering; }

  /** A change made elsewhere came while something typed was not in the note yet. */
  get wasInterrupted(): boolean { return this.interrupted.length > 0; }

  /** And some of it was on its way. */
  get sendsAgain(): boolean { return this.interrupted.some(item => item.sent); }

  /** The edit in flight changed nothing or was refused: the next goes. Returns that edit, or null when it was not in flight. */
  settle(draftId: number, outcome: 'noop' | 'rejected', reason?: string): Edit | null {
    const settled = this.flight;
    if (settled?.message.draftId !== draftId) return null;
    const region = pendingRegion(settled), draft = region && this.drafts.get(key(region));
    // Text still in its open field is not lost: it goes again once more is typed, or the field is left.
    const open = draft && !draft.cell && draft.focused;
    if (draft) {
      draft.settled = settled.submittedValue;
      draft.refused = outcome === 'rejected';
    }
    if (!open && outcome === 'rejected') this.retain(settled.submittedValue, reason ?? 'Source refused the edit.');
    if (draft && !open && draft.value === settled.submittedValue && (outcome === 'noop' || draft.cell))
      this.drafts.delete(key(draft));
    this.flight = null;
    // An edit the page could not show has already been called over there, with everything here.
    if (outcome === 'rejected') this.reportPending(true);
    this.flush();
    return settled.message;
  }

  queue(message: Edit, submittedValue?: string, sourceRegion?: DraftRegion, cell = false) {
    const value = submittedValue ?? ('value' in message ? message.value : undefined);
    if (message.session !== this.session || message.revision !== this.revision) {
      this.retain(value, 'The source changed before this edit could be submitted.');
      return;
    }
    const region = sourceRegion ?? regionOf(message);
    const existing = this.pending.findIndex(item => {
      const other = pendingRegion(item);
      if (region && other) return key(other) === key(region);
      return message.kind === 'component-value-edit' && item.message.kind === 'component-value-edit' && message.slot === item.message.slot && message.prop === item.message.prop;
    });
    const component = message.kind === 'component-value-edit' ? this.slots.find(slot => slot.index === message.slot && slot.supported) : undefined;
    const entry = { message: { ...message, draftId: ++this.nextDraftId }, submittedValue: value, componentElement: component?.element, region: sourceRegion, cell };
    if (existing >= 0) this.pending[existing] = entry;
    // A cell correction restored while drawing can only use this revision's
    // accepted range. The other cells can follow its patch normally.
    else if (cell && this.rendering) this.pending.unshift(entry);
    else this.pending.push(entry);
    this.flush();
  }

  /** Whether the render is of the note as an edit from here left it, with nothing else changed, and whether that was code or a component's text (`text`). */
  beginRender(session: string, revision: number, ack?: EditAck, slots: readonly DraftSlot[] = []): 'text' | 'edit' | null {
    this.rendering = true;
    this.slots = slots;
    let own: 'text' | 'edit' | null = null;
    if (session === this.session && revision === this.revision) return own;
    const chained = session === this.session && revision === this.revision + 1 && ack?.fromRevision === this.revision;
    if (!chained || !ack) {
      const reason = 'A source update interrupted this draft.';
      for (const draft of this.drafts.values()) if (missing(draft)) this.interrupted.push({ value: draft.value, expected: draft.expected, reason });
      for (const entry of [...this.pending, ...(this.flight ? [this.flight] : [])])
        if (entry.submittedValue !== undefined) this.interrupted.push({ value: entry.submittedValue, expected: pendingRegion(entry)?.expected, reason, sent: true });
      this.drafts.clear(); this.pending = []; this.flight = null;
    } else {
      const submitted = this.flight?.message.draftId === ack.draftId ? this.flight : null;
      own = submitted?.message.kind === 'prose-edit' && !submitted.cell ? 'text' : 'edit';
      if (this.flight && !submitted) this.retain(this.flight.submittedValue, 'Another source edit interrupted this submission.');
      const submittedRegion = submitted && pendingRegion(submitted);
      const [patch, ...others] = ack.patches;
      const written = submitted ? ('value' in submitted.message ? submitted.message.value : submitted.submittedValue ?? '') : '';
      // Where the text just accepted is in the new note.
      const [before, after] = patch?.around ?? [0, 0];
      const landed = submittedRegion && patch && !others.length && patch.from === submittedRegion.from && patch.to === submittedRegion.to
        ? { from: patch.from + before, to: patch.from + patch.insertLength - after } : undefined;
      const rebased = new Map<string, Draft>();
      for (const draft of this.drafts.values()) {
        if (submittedRegion && key(draft) === key(submittedRegion)) {
          const sent = submitted.submittedValue ?? written;
          // A cell's text goes on in the new note, and so does that of a field that still has the keyboard, or was left with more to send.
          if (landed && (draft.cell ? submitted.message.kind === 'prose-edit' : draft.focused || (draft.value !== sent && this.going(draft) === draft.value))) {
            this.accepted = { ...draft, ...landed,
              cellText: submitted.message.kind === 'prose-edit' && submitted.message.shortcut ? ack.cellText ?? written : undefined,
              settled: draft.cell ? undefined : sent, refused: false, baseline: written, sent, caret: (submitted.message.kind === 'prose-edit' ? submitted.message.caret : undefined) ?? sent.length };
            continue;
          }
          if (draft.value === submitted.submittedValue) continue;
        }
        const region = rebaseDraftRegion(draft, ack.patches);
        if (region) rebased.set(key(region), { ...draft, ...region });
        else this.retainDraft(draft, 'A source change overlaps this draft.');
      }
      this.drafts = rebased;
      this.pending = this.pending.flatMap<Pending>(entry => {
        const message = entry.message;
        const was = pendingRegion(entry);
        const follows = !!landed && !!was && key(was) === key(submittedRegion!);
        if (follows && message.kind !== 'component-value-edit')
          return [{ ...entry, follows: written, message: { ...message, ...landed, revision } }];
        if (message.kind === 'component-value-edit') {
          const sameSlot = slots.some(slot => slot.index === message.slot && slot.supported && slot.element === entry.componentElement);
          if (follows && sameSlot) return [{ ...entry, region: undefined, message: { ...message, revision } }];
          const literalAck = submitted && !(submitted.message.kind === 'prose-edit' && submitted.message.shortcut);
          const mapped = entry.region && rebaseDraftRegion(entry.region, ack.patches);
          if (sameSlot && literalAck && (!entry.region || mapped)) return [{ ...entry, region: mapped ?? undefined, message: { ...message, revision } }];
          this.retain(entry.submittedValue, 'The component changed before its queued edit could be matched.');
          return [];
        }
        const region = regionOf(entry.message);
        const rebasedRegion = region && rebaseDraftRegion(region, ack.patches);
        if (!rebasedRegion) {
          this.retain(entry.submittedValue, 'This queued edit could not be matched to unchanged source.');
          return [];
        }
        return [{ ...entry, message: { ...entry.message, ...rebasedRegion, revision } as RangeEdit & { draftId: number } }];
      });
      this.flight = null;
    }
    this.session = session; this.revision = revision;
    return own;
  }

  finishRender(regions: readonly FieldRegion[]) {
    const accepted = this.accepted;
    if (accepted) {
      const region = accepted.cell ? undefined : landedRegion(regions, accepted, accepted.baseline);
      if (!region) this.lose(accepted);
      // What its field holds now, if that is on the page, was captured there.
      else if (!this.drafts.has(key(region))) this.capture(region, accepted, region.baseline ?? accepted.baseline);
    }
    this.accepted = null;
    for (const { value, expected, reason } of this.interrupted.splice(0)) {
      // It is in the note, or still in its field, where the note is as it was, and goes again.
      const kept = regions.some(region => region.baseline === value) ||
        [...this.drafts.values()].some(draft => draft.value === value && draft.expected === expected);
      if (!kept) this.retain(value, reason);
    }
    const available = new Set(regions.map(key));
    for (const [id, draft] of this.drafts) {
      if (available.has(id)) continue;
      // An edit already sent is the app's to answer (settle, beginRender), whether its editor is still open or not.
      const sent = this.flight && pendingRegion(this.flight);
      if (!sent || key(sent) !== id || this.flight?.submittedValue !== draft.value)
        this.retainDraft(draft, 'The updated document no longer exposes the same editable text.');
      this.drafts.delete(id);
    }
    this.pending = this.pending.flatMap(entry => {
      const message = entry.message;
      if (message.kind === 'component-value-edit') {
        if ((!entry.region || available.has(key(entry.region))) && this.slots.some(slot => slot.index === message.slot && slot.supported && slot.element === entry.componentElement)) return [entry];
        this.retain(entry.submittedValue, 'The updated document no longer exposes the same component.');
        return [];
      }
      const region = entry.follows === undefined ? regions.find(other => key(other) === key(message)) : landedRegion(regions, message, entry.follows);
      if (region) return [{ ...entry, follows: undefined, message: { ...message, from: region.from, to: region.to, expected: region.expected } }];
      this.retain(entry.submittedValue, 'The updated document no longer exposes the same editable text.');
      return [];
    });
    this.rendering = false;
    this.flush();
  }

  private reportPending(again = false) {
    // Text in a field is on its way too: it goes after a pause, with Save, or once the field is left.
    const pending = !!this.flight || !!this.pending.length || (this.takes !== 'none' &&
      [...this.drafts.values()].some(draft => unsaved(draft) && draft.value !== draft.settled));
    if (pending !== this.reportedPending || again) this.pendingChanged(pending);
    this.reportedPending = pending;
  }

  private flush() {
    this.reportPending();
    if (this.rendering || this.takes === 'later' || this.flight || !this.pending.length || this.noteSends()) return;
    this.flight = this.pending.shift()!;
    const region = pendingRegion(this.flight), draft = region && this.drafts.get(key(region));
    this.send(draft && !draft.cell && draft.focused ? { ...this.flight.message, open: true } : this.flight.message);
  }
}

let browserSession = '', browserRevision = -1;
let note = { resume: () => {}, sending: false };
/** The editor of the note's own text: its edits and those of the texts inside tables and components take turns (`sourceDraftsBusy`). */
export function takeTurnsWith(editor: typeof note) { note = editor; }
export const sourceDraftsBusy = () => store.busy;
const store = new SourceDraftStore(
  message => postToParent(message),
  pending => {
    if (browserRevision >= 0) postToParent({ kind: 'source-draft-pending', session: browserSession, revision: browserRevision, pending });
  },
  () => note.sending,
);
const selector = '[data-authoring-from][data-authoring-to][data-authoring-expected][data-authoring-value]';
/** The note's code blocks: also with its editor closed, code typed in one may be on its way. */
const codeRegions = new Set<FieldRegion>();
/** A code block is on the page, until what this returns is called. */
export function addCodeRegion(region: FieldRegion): () => void {
  codeRegions.add(region);
  return () => codeRegions.delete(region);
}
/** What sends the text of each field to the note, with the field still open. */
const fieldSends = new WeakMap<Element, () => void>();
export function onSendField(field: Element, send: () => void) { fieldSends.set(field, send); }
export function sendField(field: Element) { fieldSends.get(field)?.(); }
/** One of the app's keys, such as Save's, was pressed: what the field with the keyboard holds goes to the note first. */
export function sendOpenField() {
  if (document.activeElement) sendField(document.activeElement);
}
/** The page is being drawn again: a field that loses the keyboard now was taken out, not left, and its text is kept (`captureSourceDrafts`). */
export const drawingSourceDrafts = () => store.drawing;

// Only for a cell split by a shortcut while the person was correcting
// it. Its next render replaces this temporary field with compiled leaves.
const covered = new WeakSet<HTMLElement>();
const corrections = new WeakMap<HTMLElement, DraftRegion & { revision: number; baseline: string }>();
export function cellCorrection(element: HTMLElement) {
  const correction = corrections.get(element);
  return correction?.revision === browserRevision ? correction : undefined;
}

function regionOfElement(element: HTMLElement): DraftRegion | null {
  if (covered.has(element)) return null;
  const corrected = cellCorrection(element);
  if (corrected) return corrected;
  const from = Number(element.dataset.authoringFrom), to = Number(element.dataset.authoringTo);
  const expected = element.dataset.authoringExpected;
  return expected !== undefined && Number.isInteger(from) && from >= 0 && Number.isInteger(to) && to >= from ? { from, to, expected } : null;
}

/** `text`, typed in `field` and taken back there, with the place in the note it was typed for. */
export function takenText(field: HTMLElement, text: string): (DraftRegion & { value: string }) | null {
  const region = field.isConnected ? regionOfElement(field) : null;
  return region && { ...region, value: isInput(field) ? text : writtenText(field, text) };
}

/** Where the caret, or each end of the selection, is in the text of `element`. */
export function selectionOf(element: HTMLElement): Pick<DraftValue, 'start' | 'end'> {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
    return { start: element.selectionStart ?? 0, end: element.selectionEnd ?? 0 };
  const selection = window.getSelection();
  const offset = (node: Node | null, position: number) => {
    if (!node || !element.contains(node)) return 0;
    const range = document.createRange(); range.selectNodeContents(element); range.setEnd(node, position);
    return range.toString().length;
  };
  return { start: offset(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0), end: offset(selection?.focusNode ?? null, selection?.focusOffset ?? 0) };
}

/** A component's text without the line breaks typed at its ends: its tag there closes on the text's own line, or the text would not be the component's. */
function withoutOuterBreaks(text: string, was: string): string {
  // Keep existing word separators on either side of the added breaks.
  // New padding inside **marks** would prevent Markdown closing them.
  const start = /^\s*\n/.test(was) ? text : text.replace(/^[ \t]*(?:\r?\n[ \t]*)+/, spaces =>
    spaces.replace(/\r?\n/g, '').slice(0, /^[ \t]*/.exec(was)![0].length));
  return /\n\s*$/.test(was) ? start : start.replace(/(?:[ \t]*\r?\n)+[ \t]*$/, spaces =>
    spaces.replace(/\r?\n/g, '').slice(0, /[ \t]*$/.exec(was)![0].length));
}

/** The number typed in a number's field, or null while it is not one yet. */
export function typedNumber(text: string): number | null {
  return text.trim() && Number.isFinite(Number(text)) ? Number(text) : null;
}

/**
 * What the note gets of the text typed in `element`: all of it, but for the
 * spaces at the outer ends of a table's cell, which Markdown does not keep,
 * and the line breaks at the ends of a component's text. They stay on
 * screen, for the words that follow them.
 */
export function writtenText(element: HTMLElement, text = element.textContent ?? ''): string {
  const cell = element.hasAttribute('data-authoring-cell') && element.closest('td,th');
  if (!cell) return element.dataset.authoringExpected === undefined ? text : withoutOuterBreaks(text, element.dataset.authoringValue ?? '');
  // While correcting a shortcut this one field stands for the entire cell.
  if (cellCorrection(element)) return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  // A checkbox or empty anchor still occupies a place beside the words.
  // Empty editing fields, including fragments hidden by a correction, do not.
  const hasNeighbour = (side: 'previousSibling' | 'nextSibling') => {
    for (let part: Node | null = element; part && part !== cell; part = part.parentNode) {
      for (let other = part[side]; other; other = other[side]) {
        if (other instanceof HTMLElement && other.hidden) continue;
        if (other instanceof Element && !other.hasAttribute('data-authoring-cell')) return true;
        if (other.nodeType !== Node.COMMENT_NODE && other.textContent?.trim()) return true;
      }
    }
    return false;
  };
  // A sanitized HTML anchor can be absent from the DOM altogether.
  const original = element.dataset.authoringValue ?? '';
  const first = !/^[ \t]/.test(original) && !hasNeighbour('previousSibling');
  const last = !/[ \t]$/.test(original) && !hasNeighbour('nextSibling');
  return text.replace(first ? /^[ \t\r\n]+/ : '', '').replace(last ? /[ \t\r\n]+$/ : '', '');
}

const isInput = (element: HTMLElement): element is HTMLInputElement | HTMLTextAreaElement => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;

// The frame can lose focus before an edit lands. Keep the selection for
// the replacement field, without taking the keyboard back from the parent.
export const parkedCells = new WeakMap<HTMLElement, { start: number; end: number }>();

export function captureSourceDraft(element: HTMLElement) {
  const region = regionOfElement(element);
  if (!region) return;
  const baseline = cellCorrection(element)?.baseline ?? element.dataset.authoringValue ?? '';
  const cell = element.hasAttribute('data-authoring-cell');
  const focused = document.hasFocus() && document.activeElement === element;
  const typed = isInput(element) ? element.value : element.textContent ?? '';
  const saved = !isInput(element) ? writtenText(element) : element.hasAttribute('data-authoring-number') ? String(typedNumber(typed) ?? baseline) : undefined;
  const parked = cell && !document.hasFocus() ? parkedCells.get(element) : undefined;
  store.capture(region, { value: cell && !focused && !parked ? saved! : typed, ...(parked ?? selectionOf(element)), focused, saved, parked: !!parked }, baseline, cell);
}

/**
 * Put the caret, and what was typed since the text was sent, in the text of
 * the new note they belong to: the text is now several, a cell's with
 * formatting or a component's in paragraphs. False when there is none.
 */
function restoreSplit({ from, to, sent, caret, value, start, focused, baseline, cell }: AcceptedDraft): boolean {
  const before = sent.slice(0, caret), after = sent.slice(caret);
  if (value.length < sent.length || !value.startsWith(before) || !value.endsWith(after)) return false;
  const typed = value.slice(caret, value.length - after.length);
  if (!typed && !focused) return true;
  const fields = [...document.querySelectorAll<HTMLElement>(selector)].filter(element => {
    const region = regionOfElement(element);
    return element.isContentEditable && region !== null && region.from >= from && region.to <= to;
  });
  if (!fields.length) return false;
  const texts = fields.map(field => field.dataset.authoringValue ?? '');
  let index = texts.length - 1, at: number;
  if (cell) {
    texts[index] += sent.slice(sent.lastIndexOf(baseline) + baseline.length);
    // The place as far from the end as it was: the marks of formatting before it are gone.
    let left = after.length;
    while (index > 0 && left > texts[index].length) left -= texts[index--].length;
    at = Math.max(0, texts[index].length - left);
    // A correction before the shortcut also has delimiters *after*
    // its caret. Count from the start of that surviving text instead.
    let offset = 0;
    for (let i = 0; i < texts.length && caret < sent.length; i++) {
      const found = sent.indexOf(texts[i], offset);
      if (found < 0) break;
      offset = found + texts[i].length;
      if (found <= caret && caret <= offset) {
        index = i;
        at = caret - found;
        break;
      }
    }
  } else {
    // The paragraph the caret was in, or the one after the line breaks it was between.
    let end = 0;
    const starts = texts.map(text => { const found = sent.indexOf(text, end); if (found >= 0) end = found + text.length; return Math.max(found, 0); });
    while (index > 0 && starts[index] > caret && starts[index - 1] + texts[index - 1].length >= caret) index--;
    while (index > 0 && starts[index] > caret) index--;
    at = Math.min(Math.max(0, caret - starts[index]), texts[index].length);
  }
  const field = fields[index];
  field.textContent = texts[index].slice(0, at) + typed + texts[index].slice(at);
  if (focused) {
    field.focus();
    const node = field.firstChild ?? field.appendChild(document.createTextNode(''));
    const place = Math.min(at + Math.max(0, Math.min(start - caret, typed.length)), node.textContent!.length);
    window.getSelection()?.collapse(node, place);
  }
  // As if typed there: it is saved as what is typed there is.
  if (field.textContent !== field.dataset.authoringValue) field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  return true;
}

/** Restore a correction of the original shortcut, including its delimiters.
 * Only this exact accepted range can be written as one field again. */
function restoreCellCorrection(draft: AcceptedDraft, regions: FieldRegion[]): boolean {
  const { from, to, sent, value, focused, start, end, cellText } = draft;
  if (!draft.cell || cellText === undefined || cellText.length !== to - from || value === sent) return false;
  const fields = [...document.querySelectorAll<HTMLElement>(selector)].filter(element => {
    const region = regionOfElement(element);
    return element.isContentEditable && region && inside(region, draft) && element.hasAttribute('data-authoring-cell');
  });
  const [field, ...others] = fields;
  if (!field || others.some(other => other.closest('td,th') !== field.closest('td,th'))) return false;
  const region = { from, to, expected: cellText, baseline: sent, revision: browserRevision };
  corrections.set(field, region);
  regions.push(region);
  for (const other of others) {
    // A suppressed fragment is part of the corrected text. Capturing its
    // empty display as a separate deletion would create a recovery draft.
    covered.add(other);
    other.textContent = '';
    other.hidden = true;
  }
  field.textContent = value;
  if (focused) {
    field.focus();
    window.getSelection()?.setBaseAndExtent(...placeIn(field, start), ...placeIn(field, end));
  }
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
  if (!focused || store.busy) sendField(field);
  return true;
}

/** What is typed in every field on the page, as it is about to be drawn again. */
export function captureSourceDrafts() {
  for (const element of document.querySelectorAll<HTMLElement>(selector))
    if (element.isContentEditable || isInput(element)) captureSourceDraft(element);
}

/** What was typed for `region` and is not in the note's text there, `baseline`, or only just. */
export function getSourceDraft(region: DraftRegion, baseline: string): DraftValue | undefined { return store.get(region, baseline); }
/** The text last sent for `region`, until the page has answered it. */
export function goingSourceDraft(region: DraftRegion): string | undefined { return store.going(region); }

/** A focused draft for a region that has just appeared, holding `value` with the caret at its end. */
export function startSourceDraft(region: DraftRegion, value: string, baseline: string) {
  if (!store.get(region)) store.capture(region, { value, start: value.length, end: value.length, focused: true }, baseline);
}

/** The place `offset` letters into `element`'s text. */
export function placeIn(element: HTMLElement, offset: number): [Node, number] {
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = texts.nextNode(), left = offset;
  while (node && left > node.textContent!.length) {
    left -= node.textContent!.length;
    const next = texts.nextNode();
    if (!next) return [node, node.textContent!.length];
    node = next;
  }
  return node ? [node, left] : [element, 0];
}

/**
 * Put what was typed for `element`, its caret and the keyboard back in it.
 * Whether that is more than the note has, or undefined when nothing was typed
 * for it. What is as it was stays untouched, so the browser can still undo it.
 */
export function restoreSourceDraft(element: HTMLElement): boolean | undefined {
  const region = regionOfElement(element);
  const baseline = element.dataset.authoringValue ?? '';
  const draft = region && (element.hasAttribute('data-authoring-cell') ? store.cell(region, baseline) : store.get(region, baseline));
  if (!draft) {
    // The text that was typed here is several texts of the note now: this one is its own part of it.
    if (region && store.splits(region) && element.textContent !== baseline) element.textContent = baseline;
    return;
  }
  if (isInput(element)) {
    if (element.value !== draft.value) element.value = draft.value;
  } else if (element.textContent !== draft.value) element.textContent = draft.value;
  if (draft.parked) parkedCells.set(element, { start: draft.start, end: draft.end });
  if (draft.focused) {
    const now = document.activeElement === element ? selectionOf(element) : null;
    if (now?.start !== draft.start || now.end !== draft.end) {
      element.focus();
      if (isInput(element)) element.setSelectionRange(draft.start, draft.end);
      else {
        if (!element.firstChild) element.appendChild(document.createTextNode(''));
        window.getSelection()?.setBaseAndExtent(...placeIn(element, draft.start), ...placeIn(element, draft.end));
      }
    }
  }
  return (draft.saved ?? draft.value) !== baseline;
}

/**
 * A render begins. `takes`: what the page does with an edit once it shows.
 * Returns the edit from here that alone made this version of the note, when
 * one did: `text` when it was code or a component's text, typed in place.
 */
export function setSourceDraftContext(session: string, revision: number, takes: 'edits' | 'later' | 'none', ack?: EditAck, slots: readonly DraftSlot[] = []): 'text' | 'edit' | null {
  browserSession = session; browserRevision = revision;
  store.setTakes(takes);
  return store.beginRender(session, revision, ack, slots);
}
/** `cell`: a table's, whose text is made anew with the table. */
export function queueRangeEdit(message: RangeEdit, submittedValue?: string, cell = false) { store.queue(message, submittedValue, undefined, cell); renderRecoveryNotice(); }
export function queueComponentValueEdit(message: ComponentEdit, region?: DraftRegion) { store.queue(message, message.value, region); renderRecoveryNotice(); }
/** The page's answer to a draft's edit that changed nothing or was refused; returns that edit, or null. */
export function settleSourceDraft(draftId: number, outcome: 'noop' | 'rejected', reason?: string) {
  const settled = store.settle(draftId, outcome, reason);
  renderRecoveryNotice();
  if (!store.busy) note.resume();
  return settled;
}

/** The render is on the page. `props`: the properties its components let the person change. */
export function finishSourceDraftRender(props: readonly FieldRegion[] = []) {
  // A change made elsewhere: what is typed in a field still on screen is for
  // this version of the note now, and goes again, but for what is still being
  // typed, unless some of that was on its way.
  const interrupted = store.wasInterrupted, again = store.sendsAgain;
  if (interrupted) captureSourceDrafts();
  const regions = [...props, ...codeRegions, ...[...document.querySelectorAll<HTMLElement>(selector)].flatMap(element => {
    const region = regionOfElement(element); return region ? [{ ...region, baseline: element.dataset.authoringValue }] : [];
  })];
  const split = store.takeSplit(regions);
  if (split && !restoreSplit(split) && !restoreCellCorrection(split, regions)) store.lose(split);
  store.finishRender(regions);
  if (interrupted) for (const element of document.querySelectorAll(selector)) if (again || element !== document.activeElement) sendField(element);
  renderRecoveryNotice();
  if (!store.busy) note.resume();
}

function renderRecoveryNotice() {
  if (!store.recovery.length) return;
  let notice = document.getElementById('source-draft-recovery');
  if (!notice) { notice = document.createElement('details'); notice.id = 'source-draft-recovery'; document.body.appendChild(notice); }
  notice.replaceChildren();
  const title = document.createElement('summary'); title.textContent = 'An edit was interrupted. Recover your retained draft'; notice.appendChild(title);
  for (const draft of store.recovery) {
    const label = document.createElement('p'); label.textContent = draft.reason;
    const text = document.createElement('textarea'); text.readOnly = true; text.value = draft.value; text.setAttribute('aria-label', 'Retained draft');
    notice.append(label, text);
  }
}
