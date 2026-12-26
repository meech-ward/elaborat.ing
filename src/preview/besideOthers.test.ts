import { describe, expect, test } from 'bun:test';
import { besideOthers } from './besideOthers';

const at = (marked: string) => ({ text: marked.replace('|', ''), place: marked.indexOf('|') });
const merged = (was: string, typed: string, now: string) => {
  const { text, place } = at(typed);
  const result = besideOthers(was, text, now, [place]);
  return `${result.text.slice(0, result.places[0])}|${result.text.slice(result.places[0])}`;
};

describe('text typed in a field someone else changed', () => {
  const cases: [string, string, string, string, string][] = [
    ['nothing changed there', 'one two', 'one mine| two', 'one two', 'one mine| two'],
    ['nothing typed there', 'one two', 'one| two', 'zero one two', 'zero one| two'],
    ['both add at one place', 'one', 'one mine|', 'one theirs', 'one mine| theirs'],
    ['both in one word', 'hello', 'helxy|lo', 'jello', 'jelxy|lo'],
    ['a line added above the one typed in', 'a\nb\n', 'a\nbmine|\n', 'new\na\nb\n', 'new\na\nbmine|\n'],
    ['a line added right above, with the caret at the line\'s start', 'a\nb', 'a\n|b', 'a\nnew\nb', 'a\nnew\n|b'],
    ['they take out what stood around it', 'one two three', 'one two mine| three', 'three', 'mine| three'],
    ['the person takes out what they kept', 'one two three', 'one |three', 'one two three four', 'one |three four'],
    ['all of it written again', 'abc', 'abcmine|', 'xyz', 'xyzmine|'],
  ];
  for (const [name, was, typed, now, result] of cases) test(name, () => {
    expect(merged(was, typed, now)).toBe(result);
  });

  test('every letter of both sides is there once, whatever they did', () => {
    let seed = 7;
    const next = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 2000; round++) {
      const was = 'abcdefghij\nklmnop'.slice(next(5), 6 + next(12));
      const change = (letters: string) => {
        let text = was;
        let added = '';
        for (let edit = 0; edit <= next(3); edit++) {
          const from = next(text.length + 1), to = Math.min(text.length, from + (next(3) ? 0 : next(4)));
          const insert = letters.slice(0, 1 + next(3));
          letters = letters.slice(insert.length);
          text = text.slice(0, from) + insert + text.slice(to);
          added += insert;
        }
        return { text, added: [...added].filter(letter => text.includes(letter)) };
      };
      const mine = change('ABCDEFGHIJKL'), theirs = change('0123456789!?');
      const { text } = besideOthers(was, mine.text, theirs.text);
      for (const letter of [...mine.added, ...theirs.added]) expect(text.split(letter).length - 1).toBe(1);
      for (const letter of was) if (mine.text.includes(letter) && theirs.text.includes(letter)) expect(text.split(letter).length - 1).toBe(1);
    }
  });
});
