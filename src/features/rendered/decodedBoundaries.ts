import { decodeString } from "micromark-util-decode-string";

/**
 * How much of `line`, a later line of a text or a code span, its quotes' marks
 * and its indentation take up: the parser leaves them out of `value`, what it
 * read from here on. They end where the rest of the line reads as `value`
 * does, which no other place in them can, as each leaves another length. So a
 * quote's own mark is told from a ">" in its text (`> \>`, or one after four
 * spaces, where it starts no quote).
 */
function linePrefix(line: string, value: string, code: boolean): number {
  const most = /^[ \t>]*/.exec(line)![0].length;
  const [, written, ending] = /^([^\r\n]*?)((?:[ \t]*(?:\r\n?|\n))?)$/.exec(/^[^\r\n]*(?:\r\n?|\n)?/.exec(line)![0])!;
  // A code span keeps the spaces before a line break, and reads the break as a space.
  const end = code ? ending.replace(/\r\n?|\n/, " ") : ending && "\n";
  for (let length = most; length > 0; length--) {
    const rest = written.slice(length);
    const read = (code ? rest : decodeString(rest)) + end;
    if (length <= written.length && (ending ? value.startsWith(read) : value === read)) return length;
  }
  return 0;
}

/** Decoded UTF-16 boundaries point only to complete source tokens. */
export function decodedBoundaries(
  raw: string,
  value: string,
  from: number,
  code: boolean,
): Array<number | null> {
  const result: Array<number | null> = Array(value.length + 1).fill(null);
  if (raw === value) {
    // Written as it reads, also where the parser reads no escapes (a web address).
    let at = 0;
    for (const character of value) {
      result[at] = from + at;
      at += character.length;
    }
    result[at] = from + at;
    return result;
  }
  let input = 0,
    output = 0;
  result[0] = from;
  while (input < raw.length) {
    const remaining = raw.slice(input);
    let token = remaining.startsWith("\r\n")
      ? "\r\n"
      : String.fromCodePoint(raw.codePointAt(input)!);
    if (!code)
      token =
        /^(?:\\[!-/:-@\[-`{-~]|&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]+);)/.exec(
          remaining,
        )?.[0] ?? token;
    let decoded = code
      ? token.replace(/\r\n?|\n/g, " ")
      : decodeString(token).replace(/\r\n?/g, "\n");
    // Spaces and tabs before a line break are absent from the parser's text
    // value too: they go with the line break, so text typed at the end of
    // the line is written before them.
    const suffix = !code && value[output] === "\n" ? /^[ \t]+(?:\r\n?|\n)/.exec(remaining)?.[0] : undefined;
    if (suffix) {
      token = suffix;
      decoded = "\n";
    }
    if (!value.startsWith(decoded, output))
      throw new Error("Cannot map decoded source text exactly");
    result[output] = from + input;
    input += token.length;
    output += decoded.length;
    if (/[\r\n]$/.test(token)) input += linePrefix(raw.slice(input), value.slice(output), code);
    result[output] = from + input;
  }
  if (output !== value.length)
    throw new Error("Decoded source length differs from its parser value");
  return result;
}
