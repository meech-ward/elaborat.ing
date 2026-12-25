import { decodeString } from "micromark-util-decode-string";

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
    if (
      !value.startsWith(decoded, output) &&
      output > 0 &&
      value[output - 1] === "\n"
    ) {
      // Markdown container prefixes are absent from the parser's text value.
      const prefix = /^(?:[ \t]*>[ \t]?)+|^[ \t]+/.exec(remaining)?.[0];
      if (prefix) {
        input += prefix.length;
        result[output] = from + input;
        continue;
      }
    }
    if (!value.startsWith(decoded, output))
      throw new Error("Cannot map decoded source text exactly");
    result[output] = from + input;
    input += token.length;
    output += decoded.length;
    result[output] = from + input;
  }
  if (output !== value.length)
    throw new Error("Decoded source length differs from its parser value");
  return result;
}
