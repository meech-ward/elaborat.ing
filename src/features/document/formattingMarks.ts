/** The marks that format the text typed between two of them, longest first. */
const MARKS = ["`", "**", "__", "~~", "*", "_"] as const;
const WORD = /[\p{L}\p{N}]/u;
/** Text that ends in a web address: marks typed on are the address's own characters. */
const IN_ADDRESS = /(?:https?:\/\/|www\.)[^\s<]*$/i;

/**
 * Whether a formatting mark at `at` in `text` can start formatting. As in
 * Markdown, an underscore inside a word is a character of the word
 * (`MY_ENV_VAR`), and in a web address every mark is the address's own.
 */
export function opensFormatting(text: string, at: number, mark: string): boolean {
  if (mark === "`") return true;
  const before = text.slice(0, at);
  return !(mark[0] === "_" && WORD.test(before.replace(/_+$/, "").slice(-1))) && !IN_ADDRESS.test(before);
}

/** The formatting that starts at `at` in `text`, with the place of its closing mark; null when none does. */
export function formattingAt(text: string, at: number): { mark: string; end: number } | null {
  const mark = MARKS.find((mark) => text.startsWith(mark, at));
  if (!mark || !opensFormatting(text, at, mark)) return null;
  let end = text.indexOf(mark, at + mark.length);
  // One held literal by a backslash, or an underscore inside a word, closes nothing.
  while (end >= 0 && (text[end - 1] === "\\" || (mark[0] === "_" && WORD.test(text.charAt(end + mark.length)))))
    end = text.indexOf(mark, end + mark.length);
  const inner = end < 0 ? "" : text.slice(at + mark.length, end);
  return inner && !/\n/.test(inner) && !/^\s|\s$/.test(inner) ? { mark, end } : null;
}

/** Whether any of `text` is typed as formatting. */
export function hasFormatting(text: string): boolean {
  for (let at = 0; at < text.length; at += text[at] === "\\" ? 2 : 1) if (formattingAt(text, at)) return true;
  return false;
}
