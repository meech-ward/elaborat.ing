import type { ChildMessage } from '../features/rendered/protocol';
import { postToParent } from './parentPort';

export type DraftRegion = { from: number; to: number; expected: string };
/** `saved`: the text as it is written, when that is not `value` (a table cell's outer spaces are on screen only). */
export type DraftValue = { value: string; start: number; end: number; focused: boolean; saved?: string };
export type EditAck = { fromRevision: number; draftId?: number; patches: { from: number; to: number; insertLength: number }[] };
export type DraftSlot = { index: number; element: string; supported: boolean };
type RangeEdit = Extract<ChildMessage, { kind: 'prose-edit' | 'prop-edit' }>;
type ComponentEdit = Extract<ChildMessage, { kind: 'component-value-edit' }>;
type Edit = RangeEdit | ComponentEdit;
type Draft = DraftRegion & DraftValue & { baseline: string; cell: boolean };
/** A cell's text as it was sent, `sent` with the caret at `caret`, and as it is now, until the table made for it shows. */
type AcceptedCell = Draft & { sent: string; caret: number };
type Pending = { message: Edit & { draftId: number }; submittedValue?: string; componentElement?: string; region?: DraftRegion };
const key = (region: DraftRegion) => `${region.from}:${region.to}:${region.expected}`;
const regionOf = (message: Edit): DraftRegion | undefined => 'from' in message ? message : undefined;
const pendingRegion = (pending: Pending): DraftRegion | undefined => pending.region ?? regionOf(pending.message);

const unsaved = (draft: Draft) => (draft.saved ?? draft.value) !== draft.baseline;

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
  private acceptedCell: AcceptedCell | null = null;
  private reportedPending = false;
  private flight: Pending | null = null;
  private rendering = false;
  private nextDraftId = 0;
  private slots: readonly DraftSlot[] = [];
  readonly recovery: { value: string; reason: string }[] = [];

  constructor(private readonly send: (message: Edit) => void, private readonly pendingChanged: (pending: boolean) => void = () => {}) {}

  capture(region: DraftRegion, draft: DraftValue, baseline: string, cell = false) {
    if (draft.value === baseline && !draft.focused) this.drafts.delete(key(region));
    else this.drafts.set(key(region), { ...region, ...draft, baseline, cell });
    if (cell && !this.rendering) this.reportPending();
  }

  get(region: DraftRegion): DraftValue | undefined { return this.drafts.get(key(region)); }

  /** Only the fresh compiled leaf can adopt the caret and text typed during its own save. */
  cell(region: DraftRegion, baseline: string): DraftValue | undefined {
    const cell = this.acceptedCell;
    if (cell && cell.from === region.from && cell.to === region.to && cell.baseline === baseline) {
      const { value, start, end, focused, saved, baseline } = cell;
      this.drafts.set(key(region), { ...region, value, start, end, focused, saved, baseline, cell: true });
      this.acceptedCell = null;
    }
    return this.get(region);
  }

  private retain(value: string | undefined, reason: string) {
    if (value !== undefined && !this.recovery.some(item => item.value === value && item.reason === reason))
      this.recovery.push({ value, reason });
  }

  private retainDraft(draft: Draft, reason: string) {
    if (unsaved(draft)) this.retain(draft.value, reason);
  }

  /**
   * The accepted text of a cell no single text of the new table is: it was
   * typed with formatting or an address in it, which are texts of their own.
   * Given once, before `finishRender`.
   */
  takeCell(): AcceptedCell | null {
    const cell = this.acceptedCell;
    this.acceptedCell = null;
    return cell;
  }

  /** The new table has no place for a cell's newer text. */
  lose(cell: Draft) { this.retainDraft(cell, 'The updated document no longer exposes the same table text.'); }

  /** An edit is on its way to the note, or waits to go. */
  get busy(): boolean { return this.flight !== null || this.pending.length > 0; }

  /** The edit in flight changed nothing or was refused: the next goes. Returns that edit, or null when it was not in flight. */
  settle(draftId: number, outcome: 'noop' | 'rejected', reason?: string): Edit | null {
    const settled = this.flight;
    if (settled?.message.draftId !== draftId) return null;
    if (outcome === 'rejected') this.retain(settled.submittedValue, reason ?? 'Source refused the edit.');
    const region = pendingRegion(settled), draft = region && this.drafts.get(key(region));
    if (draft && draft.value === settled.submittedValue && (outcome === 'noop' || draft.cell))
      this.drafts.delete(key(draft));
    this.flight = null;
    this.flush();
    return settled.message;
  }

  queue(message: Edit, submittedValue?: string, sourceRegion?: DraftRegion) {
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
    const entry = { message: { ...message, draftId: ++this.nextDraftId }, submittedValue: value, componentElement: component?.element, region: sourceRegion };
    if (existing >= 0) this.pending[existing] = entry;
    else this.pending.push(entry);
    this.flush();
  }

  /** Whether the render is of the note as an edit from here left it, with nothing else changed. */
  beginRender(session: string, revision: number, ack?: EditAck, slots: readonly DraftSlot[] = []): boolean {
    this.rendering = true;
    this.slots = slots;
    if (session === this.session && revision === this.revision) return false;
    const chained = session === this.session && revision === this.revision + 1 && ack?.fromRevision === this.revision;
    if (!chained || !ack) {
      for (const draft of this.drafts.values()) this.retainDraft(draft, 'A source update interrupted this draft.');
      for (const entry of [...this.pending, ...(this.flight ? [this.flight] : [])])
        this.retain(entry.submittedValue, 'A source update interrupted this draft.');
      this.drafts.clear(); this.pending = []; this.flight = null;
    } else {
      const submitted = this.flight?.message.draftId === ack.draftId ? this.flight : null;
      if (this.flight && !submitted) this.retain(this.flight.submittedValue, 'Another source edit interrupted this submission.');
      const submittedRegion = submitted && pendingRegion(submitted);
      const rebased = new Map<string, Draft>();
      for (const draft of this.drafts.values()) {
        if (submittedRegion && key(draft) === key(submittedRegion)) {
          const patch = ack.patches.length === 1 ? ack.patches[0] : undefined;
          if (draft.cell && submitted?.message.kind === 'prose-edit' &&
              patch?.from === draft.from && patch.to === draft.to) {
            const sent = submitted.submittedValue ?? submitted.message.value;
            this.acceptedCell = { ...draft, to: patch.from + patch.insertLength, baseline: submitted.message.value, sent, caret: submitted.message.caret ?? sent.length };
            continue;
          }
          if (draft.value === submitted?.submittedValue) continue;
        }
        const region = rebaseDraftRegion(draft, ack.patches);
        if (region) rebased.set(key(region), { ...draft, ...region });
        else this.retainDraft(draft, 'A source change overlaps this draft.');
      }
      this.drafts = rebased;
      this.pending = this.pending.flatMap<Pending>(entry => {
        const message = entry.message;
        if (message.kind === 'component-value-edit') {
          const sameSlot = slots.some(slot => slot.index === message.slot && slot.supported && slot.element === entry.componentElement);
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
    return chained && !!ack;
  }

  finishRender(regions: readonly DraftRegion[]) {
    const cell = this.takeCell();
    if (cell) this.lose(cell);
    const available = new Set(regions.map(key));
    for (const [id, draft] of this.drafts) {
      if (available.has(id)) continue;
      // An edit already sent is the app's to answer (settle, beginRender), whether its editor is still open or not.
      const sent = this.flight && pendingRegion(this.flight);
      if (!sent || key(sent) !== id || this.flight?.submittedValue !== draft.value)
        this.retainDraft(draft, 'The updated document no longer exposes the same editable text.');
      this.drafts.delete(id);
    }
    this.pending = this.pending.filter(entry => {
      const message = entry.message;
      if (message.kind === 'component-value-edit') {
        if ((!entry.region || available.has(key(entry.region))) && this.slots.some(slot => slot.index === message.slot && slot.supported && slot.element === entry.componentElement)) return true;
        this.retain(entry.submittedValue, 'The updated document no longer exposes the same component.');
        return false;
      }
      const region = regionOf(entry.message);
      if (region && available.has(key(region))) return true;
      this.retain(entry.submittedValue, 'The updated document no longer exposes the same editable text.');
      return false;
    });
    this.rendering = false;
    this.flush();
  }

  private reportPending() {
    const pending = !!this.flight || !!this.pending.length ||
      [...this.drafts.values()].some(draft => draft.cell && unsaved(draft));
    if (pending !== this.reportedPending) this.pendingChanged(pending);
    this.reportedPending = pending;
  }

  private flush() {
    this.reportPending();
    if (this.rendering || this.flight || !this.pending.length) return;
    this.flight = this.pending.shift()!;
    this.send(this.flight.message);
  }
}

let browserSession = '', browserRevision = -1;
let onIdle = () => {};
/** `idle` runs when no edit of a text inside a table or a component is on its way any more (`sourceDraftsBusy`). */
export function onSourceDraftsIdle(idle: () => void) { onIdle = idle; }
export const sourceDraftsBusy = () => store.busy;
const store = new SourceDraftStore(
  message => postToParent(message),
  pending => {
    if (browserRevision >= 0) postToParent({ kind: 'source-draft-pending', session: browserSession, revision: browserRevision, pending });
  },
);
const selector = '[data-authoring-from][data-authoring-to][data-authoring-expected][data-authoring-value]';
/** The note's code blocks: also with its editor closed, code typed in one may be on its way. */
const codeRegions = new Set<DraftRegion>();
/** A code block is on the page, until what this returns is called. */
export function addCodeRegion(region: DraftRegion): () => void {
  codeRegions.add(region);
  return () => codeRegions.delete(region);
}

function regionOfElement(element: HTMLElement): DraftRegion | null {
  const from = Number(element.dataset.authoringFrom), to = Number(element.dataset.authoringTo);
  const expected = element.dataset.authoringExpected;
  return expected !== undefined && Number.isInteger(from) && from >= 0 && Number.isInteger(to) && to >= from ? { from, to, expected } : null;
}

function selectionOf(element: HTMLElement): Pick<DraftValue, 'start' | 'end'> {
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

/**
 * What the note gets of the text typed in `element`: all of it, but for the
 * spaces at the outer ends of a table's cell, which Markdown does not keep.
 * They stay on screen, for the words that follow them.
 */
export function writtenText(element: HTMLElement): string {
  const text = element.textContent ?? '';
  const cell = element.hasAttribute('data-authoring-cell') && element.closest('td,th');
  if (!cell) return text;
  const beside = document.createRange();
  beside.selectNodeContents(cell);
  beside.setEndBefore(element);
  const first = !beside.toString().trim();
  beside.selectNodeContents(cell);
  beside.setStartAfter(element);
  const last = !beside.toString().trim();
  return text.replace(first ? /^[ \t\r\n]+/ : '', '').replace(last ? /[ \t\r\n]+$/ : '', '');
}

export function captureSourceDraft(element: HTMLElement) {
  const region = regionOfElement(element);
  if (!region) return;
  const cell = element.hasAttribute('data-authoring-cell');
  const focused = document.hasFocus() && document.activeElement === element;
  const saved = cell ? writtenText(element) : undefined;
  const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : saved !== undefined && !focused ? saved : element.textContent ?? '';
  store.capture(region, { value, ...selectionOf(element), focused, saved }, element.dataset.authoringValue ?? '', cell);
}

/** Put a cell's caret, and what was typed since the cell was sent, in the text of the new table they belong to. False when there is none. */
function restoreCell({ from, to, sent, caret, value, start, focused, baseline }: AcceptedCell): boolean {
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
  texts[texts.length - 1] += sent.slice(sent.lastIndexOf(baseline) + baseline.length);
  // The place as far from the end as it was: the marks of formatting before it are gone.
  let index = texts.length - 1, left = after.length;
  while (index > 0 && left > texts[index].length) left -= texts[index--].length;
  const field = fields[index], at = Math.max(0, texts[index].length - left);
  field.textContent = texts[index].slice(0, at) + typed + texts[index].slice(at);
  if (focused) {
    field.focus();
    const node = field.firstChild ?? field.appendChild(document.createTextNode(''));
    const place = Math.min(at + Math.max(0, Math.min(start - caret, typed.length)), node.textContent!.length);
    window.getSelection()?.collapse(node, place);
  }
  // As if typed there: it is saved after a pause.
  if (field.textContent !== field.dataset.authoringValue) field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  return true;
}

export function captureDraftsBeforeRender() {
  for (const element of document.querySelectorAll<HTMLElement>(selector))
    if (element.isContentEditable || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) captureSourceDraft(element);
}

export function getSourceDraft(region: DraftRegion): DraftValue | undefined { return store.get(region); }

/** A focused draft for a region that has just appeared, holding `value` with the caret at its end. */
export function startSourceDraft(region: DraftRegion, value: string, baseline: string) {
  if (!store.get(region)) store.capture(region, { value, start: value.length, end: value.length, focused: true }, baseline);
}

export function restoreSourceDraft(element: HTMLElement) {
  const region = regionOfElement(element);
  const baseline = element.dataset.authoringValue ?? '';
  const draft = region && (element.hasAttribute('data-authoring-cell') ? store.cell(region, baseline) : store.get(region));
  if (!draft) return;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.value = draft.value;
    if (draft.focused) { element.focus(); element.setSelectionRange(draft.start, draft.end); }
  } else {
    element.textContent = draft.value;
    if (draft.focused) {
      element.focus();
      const node = element.firstChild ?? element.appendChild(document.createTextNode(''));
      window.getSelection()?.setBaseAndExtent(node, Math.min(draft.start, draft.value.length), node, Math.min(draft.end, draft.value.length));
    }
  }
  return (draft.saved ?? draft.value) !== baseline;
}

export function setSourceDraftContext(session: string, revision: number, ack?: EditAck, slots: readonly DraftSlot[] = []): boolean {
  browserSession = session; browserRevision = revision;
  return store.beginRender(session, revision, ack, slots);
}
export function queueRangeEdit(message: RangeEdit, submittedValue?: string) { store.queue(message, submittedValue); renderRecoveryNotice(); }
export function queueComponentValueEdit(message: ComponentEdit, region?: DraftRegion) { store.queue(message, message.value, region); renderRecoveryNotice(); }
/** The page's answer to a draft's edit that changed nothing or was refused; returns that edit, or null. */
export function settleSourceDraft(draftId: number, outcome: 'noop' | 'rejected', reason?: string) {
  const settled = store.settle(draftId, outcome, reason);
  renderRecoveryNotice();
  if (!store.busy) onIdle();
  return settled;
}

export function finishSourceDraftRender(extraRegions: readonly DraftRegion[] = []) {
  const cell = store.takeCell();
  if (cell && !restoreCell(cell)) store.lose(cell);
  store.finishRender([...extraRegions, ...codeRegions, ...[...document.querySelectorAll<HTMLElement>(selector)].flatMap(element => {
    const region = regionOfElement(element); return region ? [region] : [];
  })]);
  renderRecoveryNotice();
  if (!store.busy) onIdle();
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
