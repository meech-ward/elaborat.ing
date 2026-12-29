import { insertionRank, type TextChange } from '../../shared/text-merge';

/** The most pairs of letters two texts are compared by; past it, what differs counts as one change. */
const MAX_PAIRS = 250_000;

/** What turns `before` into `after`, letter by letter: neither side's letters are ever taken for the other's. */
function letterChanges(before: string, after: string): TextChange[] {
  let head = 0, tail = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const old = before.slice(head, before.length - tail), text = after.slice(head, after.length - tail);
  if (!old && !text) return [];
  if (!old || !text || old.length * text.length > MAX_PAIRS) return [{ from: head, to: head + old.length, insert: text }];
  const width = text.length + 1, kept = new Uint16Array((old.length + 1) * width);
  for (let a = old.length - 1; a >= 0; a--)
    for (let b = text.length - 1; b >= 0; b--)
      kept[a * width + b] = old[a] === text[b] ? kept[(a + 1) * width + b + 1] + 1 : Math.max(kept[(a + 1) * width + b], kept[a * width + b + 1]);
  const changes: TextChange[] = [];
  const change = (at: number, removed: number, insert: string) => {
    const last = changes.at(-1);
    if (last?.to === at) { last.to += removed; last.insert += insert; } else changes.push({ from: at, to: at + removed, insert });
  };
  let a = 0, b = 0;
  while (a < old.length || b < text.length) {
    if (a < old.length && b < text.length && old[a] === text[b]) { a++; b++; }
    else if (b < text.length && (a === old.length || kept[a * width + b + 1] >= kept[(a + 1) * width + b])) change(head + a, 0, text[b++]);
    else change(head + a++, 1, '');
  }
  return changes;
}

/**
 * What was typed in a field while someone else changed the text it shows:
 * `was`, which the person made `typed` and the other made `now`. Every letter
 * either side added is in the result once, and what either took out is gone.
 * `places` are carets in `typed`, and stay beside the letter before them, or
 * below whole lines added above theirs.
 */
export function besideOthers(was: string, typed: string, now: string, places: readonly number[] = []): { text: string; places: number[] } {
  const mine = letterChanges(was, typed), theirs = letterChanges(was, now);
  let text = '', at = 0;
  /** Where each place in `typed` is in `text`. */
  const moved = new Uint32Array(typed.length + 1);
  const type = (letters: string) => { for (const unit of letters.split('')) { text += unit; moved[++at] = text.length; } };
  let m = 0, t = 0;
  for (let i = 0; i <= was.length; i++) {
    const own = mine[m]?.from === i ? mine[m] : null, other = theirs[t]?.from === i ? theirs[t] : null;
    const above = other !== null && other.from === other.to && insertionRank(other.insert, i === 0 || was[i - 1] === '\n') === 0;
    if (other && above) { text += other.insert; moved[at] = text.length; }
    if (own) type(own.insert);
    if (other && !above) text += other.insert;
    if (i === was.length) break;
    // One that ends here is over; what it took out was before this letter.
    while (mine[m] && mine[m].to <= i) m++;
    while (theirs[t] && theirs[t].to <= i) t++;
    const gone = mine[m] && mine[m].from <= i, taken = theirs[t] && theirs[t].from <= i;
    if (!gone && !taken) type(was[i]);
    else if (!gone) moved[++at] = text.length;
  }
  return { text, places: places.map(place => moved[Math.max(0, Math.min(place, typed.length))]) };
}
