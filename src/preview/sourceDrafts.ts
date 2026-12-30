import type { ChildMessage } from '../features/rendered/protocol';
import { postToParent } from './parentPort';
import { besideOthers } from './besideOthers';

export type DraftRegion = { from: number; to: number; expected: string };
/** A text the note shows, or a property, with what the note has there. */
export type FieldRegion = DraftRegion & { baseline?: string };
/** `saved`: the text as it is written, when that is not `value` (a table cell's outer spaces are on screen only, and half a number is not one yet). `number`: it is one. `code`: its editor stays open through the versions of the note made with what is typed in it, and so do its steps of undo. */
export type DraftValue = { value: string; start: number; end: number; focused: boolean; parked?: boolean; saved?: string; number?: boolean; code?: boolean };
/** `others`: the changes are someone else's, taken while nothing typed here is on its way (`fluid.over`). `undone`: undo or redo asked for here made them. */
export type EditAck = {
  fromRevision: number; draftId?: number; patches: { from: number; to: number; insertLength: number; around?: [number, number] }[];
  others?: boolean; undone?: boolean; cellText?: string;
};
export type DraftSlot = { index: number; element: string; supported: boolean };
type RangeEdit = Extract<ChildMessage, { kind: 'prose-edit' | 'prop-edit' }>;
type ComponentEdit = Extract<ChildMessage, { kind: 'component-value-edit' }>;
type Edit = RangeEdit | ComponentEdit;
/** `settled`: its text as the page last answered it, taken, refused (`refused`) or the same as the note's: nothing is on its way until it changes. */
type Draft = DraftRegion & DraftValue & { baseline: string; cell: boolean; settled?: string; refused?: boolean; steps?: Steps };
type Place = Pick<DraftValue, 'value' | 'start' | 'end'>;
/** What Undo and Redo of the text typed since it was last sent go back to, and when a letter last came. */
type Steps = { undo: Place[]; redo: Place[]; at: number };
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

/** A pause this long ends a step of undo. */
const STEP_MS = 1000;
/** How many of its steps a text keeps. */
const MAX_STEPS = 100;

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

/**
 * What is left of `region` of the old source in the new one, when someone
 * else's changes touch it: from the first letter they left to the last, and
 * what they put there when they left none. Null when they do not touch it. A
 * text of the new note that holds all of it is the one it was. `gone`: it was
 * taken out with what is around it, and no text there is this one.
 */
function leftOf({ from, to }: DraftRegion, patches: EditAck['patches']): { from: number; to: number; gone?: boolean } | null {
  let shift = 0, before = 0, start = from, touched = false;
  let end: number | null = null;
  for (const patch of patches) {
    const at = patch.from + shift;
    shift += patch.insertLength - (patch.to - patch.from);
    if (patch.to >= from && patch.from <= to) {
      touched = true;
      if (patch.from <= from && patch.to >= to && (patch.from < from || patch.to > to) && !patch.insertLength) return { from: at, to: at, gone: true };
      if (patch.to >= to) end ??= at;
    }
    if (patch.from <= from) start = patch.to >= from ? at + patch.insertLength : from + shift;
    if (patch.to < to) before = shift;
  }
  if (!touched) return null;
  end ??= to + before;
  return { from: Math.min(start, end), to: Math.max(start, end) };
}

/** Where in the new source each change put something. */
function insertedBy(patches: EditAck['patches']): { from: number; to: number }[] {
  let shift = 0;
  return patches.flatMap(({ from, to, insertLength }) => {
    const at = from + shift;
    shift += insertLength - (to - from);
    return insertLength ? [{ from: at, to: at + insertLength }] : [];
  });
}

/** Where in the new source the part of a text is that the person changed, or else their caret. Null when its letters are not the source's own (an escaped one is two). */
function typedIn(draft: Draft, patches: EditAck['patches']): { from: number; to: number } | null {
  const { from, to, expected, baseline, value, start } = draft;
  if (expected !== baseline) return null;
  let head = 0, tail = 0;
  if (value === baseline) tail = value.length - (head = start);
  else {
    while (head < baseline.length && baseline[head] === value[head]) head++;
    while (tail < baseline.length - head && tail < value.length - head && baseline.at(-1 - tail) === value.at(-1 - tail)) tail++;
  }
  const typed = { from: from + head, to: to - tail, expected };
  return leftOf(typed, patches) ?? rebaseDraftRegion(typed, patches);
}

/** How far from an empty text, in characters, one can be that someone wrote in its place: past the spaces of a table's cell. */
const BESIDE = 2;

/** Drafts are not authority. Only fresh compiled regions release rebased edits. */
export class SourceDraftStore {
  private session = '';
  private revision = -1;
  private drafts = new Map<string, Draft>();
  private pending: Pending[] = [];
  private accepted: AcceptedDraft | null = null;
  /** Texts someone else changed while the person was in them: the new note's text that holds `from` to `to` takes over what was typed. */
  private beside: (Draft & { typedAt: { from: number; to: number } | null; gone?: boolean })[] = [];
  /** Where someone else's changes put something, while the note made with them is drawn. */
  private inserted: { from: number; to: number }[] | null = null;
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

  capture(region: DraftRegion, { value, start, end, focused, saved, parked, number, code }: DraftValue, baseline: string, cell = false) {
    const id = key(region), { from, to, expected } = region, { accepted } = this;
    // The note can read a text just taken as another one, without the space that starts a line of it.
    const taken = accepted && !cell && holds(region, accepted, baseline, accepted.baseline) ? accepted : undefined;
    const draft = this.drafts.get(id), { settled, refused } = draft ?? taken ?? {};
    if (value === baseline && !focused) this.drafts.delete(id);
    else {
      const steps = this.stepsOf(draft ?? (taken?.code ? taken : undefined), value, start, baseline);
      this.drafts.set(id, { from, to, expected, value, start, end, focused, saved, parked, number, code, baseline, cell, settled, refused, steps });
    }
    if (!this.rendering) this.reportPending();
  }

  /** The steps of undo of a text that is `value` now, with the caret at `start`. */
  private stepsOf(was: Draft | undefined, value: string, start: number, baseline: string): Steps | undefined {
    const before = was?.value ?? baseline;
    if (value === before) return was?.steps;
    const now = performance.now(), { undo = [], at = -Infinity } = was?.steps ?? {};
    if (undo.length && now - at < STEP_MS && !was?.steps?.redo.length) return { undo, redo: [], at: now };
    // As far from the end as it is now: nothing after the caret changed.
    const caret = Math.max(0, before.length - (value.length - start));
    return { undo: [...undo.slice(1 - MAX_STEPS), { value: before, start: caret, end: caret }], redo: [], at: now };
  }

  /** Undo or Redo of what was typed for `region` since it was last sent. Null when there is none. */
  step(region: DraftRegion, direction: 'undo' | 'redo'): Place | null {
    const draft = this.drafts.get(key(region)), steps = draft?.steps, next = steps?.[direction].at(-1);
    if (!draft || !steps || !next) return null;
    const other = direction === 'undo' ? 'redo' : 'undo';
    const { value, start, end } = draft;
    this.drafts.set(key(region), { ...draft, ...next, saved: undefined,
      steps: { at: -Infinity, [direction]: steps[direction].slice(0, -1), [other]: [...steps[other], { value, start, end }] } as Steps });
    return next;
  }

  /** The text typed for `region`, also when the note made with it is just being drawn: there it is known by the text saved, `baseline`. */
  get(region: DraftRegion, baseline?: string): DraftValue | undefined {
    const accepted = this.accepted;
    if (baseline !== undefined) this.takeBeside(region, baseline, false);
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
    this.takeBeside(region, baseline, true);
    return this.get(region);
  }

  /** What was typed in a text someone else changed goes on in that text, `baseline` in the new note, beside what they wrote. */
  private takeBeside(region: DraftRegion, baseline: string, cell: boolean) {
    const draft = this.beside.find(draft => draft.cell === cell && (draft.gone
      // A component or code that moved, with all that is in it.
      ? !cell && draft.baseline.trim() && draft.baseline === baseline && this.inserted?.some(range => inside(region, range))
      : inside(draft, region)));
    if (draft) this.place(draft, region, baseline);
  }

  /**
   * The texts someone else's changes left without a field, each for one of
   * the new note's `regions`: the one where the person typed, of a text that
   * is several now by the formatting a part of it was given; one that took in
   * what is beside the old one; and one that says the same in what the change
   * put elsewhere (a table's row that moved). `regions`: the texts of tables'
   * cells there are, or the others, of `all`. Returns the ones that took over.
   */
  placeByTyping(regions: readonly FieldRegion[], cell: boolean, all = regions): FieldRegion[] {
    const { inserted } = this;
    if (!inserted) return [];
    const shown = new Set(all.map(key));
    for (const [id, draft] of this.drafts) {
      if (draft.cell !== cell || !(draft.focused || unsaved(draft)) || shown.has(id)) continue;
      this.drafts.delete(id);
      this.beside.push({ ...draft, typedAt: typedIn(draft, []) });
    }
    const only = (found: FieldRegion[]) => found.length === 1 ? found[0] : undefined;
    return this.beside.filter(draft => draft.cell === cell && (draft.focused || unsaved(draft))).flatMap(draft => {
      const { typedAt, gone, from, to } = draft;
      const free = regions.filter(region => !this.drafts.has(key(region)));
      const near = (region: FieldRegion) => region.to >= from - BESIDE && region.from <= to + BESIDE;
      const region = (!gone && ((typedAt && free.find(region => inside(typedAt, region))) || free.find(region => inside(draft, region))))
        || (draft.baseline.trim() && only(free.filter(region => region.baseline === draft.baseline && inserted.some(range => inside(region, range)))))
        || (!draft.baseline && only(free.filter(region => near(region) && inserted.some(range => region.from <= range.to && region.to >= range.from))))
        || (gone && only(free.filter(region => (region.baseline ?? region.expected) === '' && near(region))))
        || (!gone && free.findLast(region => inside(region, draft)));
      if (region) this.place(draft, region, region.baseline ?? region.expected);
      return region ? [region] : [];
    });
  }

  /** What no text of the new note took over that someone else changed: `land` puts it elsewhere, and says whether it did. */
  landRest(land: (draft: Draft) => boolean) {
    if (this.inserted) this.beside = this.beside.filter(draft => !draft.focused || !land(draft));
  }

  private place(taken: SourceDraftStore['beside'][number], region: DraftRegion, baseline: string) {
    this.beside = this.beside.filter(other => other !== taken);
    const { value, saved, start, end, steps, focused, number, code, cell } = taken;
    const { text, places } = besideOthers(taken.baseline, value, baseline, [start, end]);
    const beside = (places: Place[]) => places.map(place => {
      const moved = besideOthers(taken.baseline, place.value, baseline, [place.start, place.end]);
      return { value: moved.text, start: moved.places[0], end: moved.places[1] };
    });
    // Half a number of each is no number: the person's own is kept.
    const own = number && value !== taken.baseline;
    this.drafts.set(key(region), { from: region.from, to: region.to, expected: region.expected, baseline, focused, number, code, cell,
      steps: steps && { ...steps, undo: beside(steps.undo), redo: beside(steps.redo) },
      ...(own ? { value, saved, start, end } : { value: text, start: places[0], end: places[1],
        saved: saved === undefined ? undefined : besideOthers(taken.baseline, saved, baseline).text }) });
  }

  /**
   * Whether changes someone else made to the note on screen touch a text with
   * something typed in it that the note has not. Not one they took out, which
   * the note has no place for now, and not a number: two put
   * together would be another one, and the person's own is kept.
   */
  touched(patches: EditAck['patches']): boolean {
    return [...this.drafts.values()].some(draft => {
      const left = !draft.number && unsaved(draft) && draft.value !== draft.settled ? leftOf(draft, patches) : null;
      return left !== null && !left.gone;
    });
  }

  private retain(value: string | undefined, reason: string) {
    if (value !== undefined && !this.recovery.some(item => item.value === value))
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
    // Undo of what is sent is the note's.
    const draft = region && this.drafts.get(key(region));
    if (draft && !draft.code) draft.steps = undefined;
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
    this.inserted = null;
    let own: 'text' | 'edit' | null = null;
    if (session === this.session && revision === this.revision) return own;
    const chained = session === this.session && (revision === this.revision + 1 || ack?.others) && ack?.fromRevision === this.revision;
    if (chained && ack?.others && !this.busy) {
      const kept = new Map<string, Draft>();
      this.inserted = insertedBy(ack.patches);
      for (const draft of this.drafts.values()) {
        // The keyboard goes where undo went, not back to a field with nothing in it that the note has not.
        if (ack.undone && !missing(draft)) continue;
        const left = leftOf(draft, ack.patches);
        const region = left ? null : rebaseDraftRegion(draft, ack.patches);
        if (left) this.beside.push({ ...draft, ...left, typedAt: typedIn(draft, ack.patches) });
        else if (region) kept.set(key(region), { ...draft, ...region });
      }
      this.drafts = kept;
    } else if (!chained || !ack) {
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
              settled: draft.cell ? undefined : sent, refused: false, steps: draft.code ? draft.steps : undefined, baseline: written, sent,
              caret: (submitted.message.kind === 'prose-edit' ? submitted.message.caret : undefined) ?? sent.length };
            continue;
          }
          if (draft.value === submitted.submittedValue) continue;
        }
        const region = rebaseDraftRegion(draft, ack.patches);
        if (region) rebased.set(key(region), { ...draft, ...region, steps: draft.code ? draft.steps : undefined });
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
      else if (!this.drafts.has(key(region))) {
        this.capture(region, accepted, region.baseline ?? accepted.baseline);
        const draft = this.drafts.get(key(region));
        if (draft && accepted.code) draft.steps = accepted.steps;
      }
    }
    this.accepted = null;
    for (const { value, expected, reason } of this.interrupted.splice(0)) {
      // It is in the note, or still in its field, where the note is as it was, and goes again.
      const kept = regions.some(region => region.baseline === value) ||
        [...this.drafts.values()].some(draft => draft.value === value && draft.expected === expected);
      if (!kept) this.retain(value, reason);
    }
    // No text of the new note is the one it was typed in: the person gets it back in the notice.
    for (const draft of this.beside.splice(0)) this.lose(draft);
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
    this.inserted = null;
    this.flush();
  }

  /** What is drawn now is someone else's change of the note. */
  get drawingOthers(): boolean { return this.rendering && this.inserted !== null; }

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
/** What each of the last versions of the note changed in the one before it, `from`, while that is known. */
let trail: { from: number; patches: EditAck['patches'] }[] = [];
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
/** What waits until the note shows all that was typed in its fields. */
const waiting: (() => void)[] = [];
/** Do `next` then, once what is being done now is over. */
export function onceSent(next: () => void) {
  waiting.push(next);
  goOn();
}
const goOn = () => queueMicrotask(() => {
  while (!store.busy && waiting.length) waiting.shift()!();
});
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
/** And someone else's change of the note is why. */
export const drawingOthersChange = () => store.drawingOthers;

/**
 * Whether Undo in a field is ours to do, by the steps its draft keeps. The
 * browser's own knows nothing of a field that was made anew with what was
 * typed in it, as every newer version of a live note does. In WebKit it goes
 * on with what was typed elsewhere in the note, as one list for the page.
 */
export const ownsFieldUndo = () => sawOthersChange || /Apple Computer/.test(navigator.vendor);
let sawOthersChange = false;
/** Undo or Redo of what was typed in `element` since it was last sent. False when there is none. */
export function stepField(element: HTMLElement, direction: 'undo' | 'redo'): boolean {
  captureSourceDraft(element);
  const region = regionOfElement(element), place = region && store.step(region, direction);
  if (!place) return false;
  if (isInput(element)) {
    // Not by the property React watches, or it would not see a change.
    Object.getOwnPropertyDescriptor(element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')!.set!.call(element, place.value);
    element.setSelectionRange(place.start, place.end);
  } else {
    element.textContent = place.value;
    if (!element.firstChild) element.appendChild(document.createTextNode(''));
    window.getSelection()?.setBaseAndExtent(...placeIn(element, place.start), ...placeIn(element, place.end));
  }
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: direction === 'undo' ? 'historyUndo' : 'historyRedo' }));
  return true;
}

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

/** Where a text on the page is in the note, and in which version of it. */
export type TextPlace = { from: number; to: number; revision: number };
export function textPlace(element: HTMLElement): TextPlace | null {
  const region = regionOfElement(element);
  return region && { from: region.from, to: region.to, revision: browserRevision };
}

/**
 * What shows the text of `place` now, wherever the changes made since moved
 * it. Null when it was taken out, and undefined when the note was made anew
 * since, by changes that are not known.
 */
export function textNow({ from, to, revision }: TextPlace): HTMLElement | null | undefined {
  if (revision !== browserRevision && !trail.some(step => step.from === revision)) return undefined;
  let place: Range | null = { from, to };
  for (const step of trail) {
    if (!place || step.from < revision) continue;
    const region: DraftRegion = { ...place, expected: '' }, left = leftOf(region, step.patches);
    place = left ? (left.gone ? null : left) : rebaseDraftRegion(region, step.patches);
  }
  return (place && [...document.querySelectorAll<HTMLElement>(selector)].find(element => {
    const region = regionOfElement(element);
    return region !== null && (inside(region, place) || inside(place, region));
  })) ?? null;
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
  store.capture(region, { value: cell && !focused && !parked ? saved! : typed, ...(parked ?? selectionOf(element)), focused, saved, parked: !!parked,
    number: element.hasAttribute('data-authoring-number'), code: element instanceof HTMLTextAreaElement }, baseline, cell);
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

/**
 * Someone else changed a text the person is typing in: what is typed there
 * goes to the note first, which puts the two together. False when nothing
 * is on its way: a cell sends its text itself, once it is typed.
 */
export function sendTouchedField(patches: EditAck['patches']): boolean {
  captureSourceDrafts();
  if (store.touched(patches)) sendOpenField();
  return store.busy;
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
  if (session !== browserSession || revision !== browserRevision)
    trail = session === browserSession && ack?.fromRevision === browserRevision ? [...trail.slice(-MAX_STEPS), { from: browserRevision, patches: ack.patches }] : [];
  // What waits was done in the note before.
  if (session !== browserSession) waiting.length = 0;
  browserSession = session; browserRevision = revision;
  store.setTakes(takes);
  if (ack?.others) sawOthersChange = true;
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
  goOn();
  return settled;
}

/** What a field held that someone else took out, or made the note's own text: `baseline` is what the note had of it. */
export type LostField = Pick<Draft, 'value' | 'baseline' | 'start' | 'end'>;
/**
 * The render is on the page. `props`: the properties its components let the
 * person change. `land`: where typing goes on that lost its field; it says
 * whether what was typed there and not sent went along.
 */
export function finishSourceDraftRender(props: readonly FieldRegion[] = [], land: (field: LostField) => boolean = () => false) {
  // A change made elsewhere: what is typed in a field still on screen is for
  // this version of the note now, and goes again, but for what is still being
  // typed, unless some of that was on its way.
  const interrupted = store.wasInterrupted, again = store.sendsAgain;
  if (interrupted) captureSourceDrafts();
  const regions = [...props, ...codeRegions, ...[...document.querySelectorAll<HTMLElement>(selector)].flatMap(element => {
    const region = regionOfElement(element); return region ? [{ ...region, baseline: element.dataset.authoringValue }] : [];
  })];
  for (const cell of [true, false]) {
    const fields = [...document.querySelectorAll<HTMLElement>(selector)].filter(element => element.hasAttribute('data-authoring-cell') === cell);
    const texts: FieldRegion[] = fields.map(element => ({ ...regionOfElement(element)!, baseline: element.dataset.authoringValue }));
    for (const region of store.placeByTyping(texts, cell, regions)) {
      const field = fields[texts.indexOf(region)];
      // As if typed there: it is saved as what is typed there is.
      if (restoreSourceDraft(field)) field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    }
  }
  store.landRest(land);
  const split = store.takeSplit(regions);
  if (split && !restoreSplit(split) && !restoreCellCorrection(split, regions)) store.lose(split);
  store.finishRender(regions);
  if (interrupted) for (const element of document.querySelectorAll(selector)) if (again || element !== document.activeElement) sendField(element);
  renderRecoveryNotice();
  if (!store.busy) note.resume();
  goOn();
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
