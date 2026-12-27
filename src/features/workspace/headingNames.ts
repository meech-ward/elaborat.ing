/**
 * The heading of a note a link to "#id" names, by GitHub's rule, as other
 * Markdown renderers have it: the heading's text in small letters without its
 * punctuation, with a hyphen for each space, and a number after a repeated one.
 */
export function headingFor<Heading extends { textContent: string | null }>(headings: Iterable<Heading>, id: string): Heading | undefined {
  const seen = new Map<string, number>();
  for (const heading of headings) {
    const name = (heading.textContent ?? "").trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
    let own = name;
    while (seen.has(own)) {
      const times = seen.get(name)! + 1;
      seen.set(name, times);
      own = `${name}-${times}`;
    }
    seen.set(own, 0);
    if (own === id.toLowerCase()) return heading;
  }
}

/** What a link names after its "#", such as a heading of the file it opens. Null when it names nothing. */
export function linkedId(href: string): string | null {
  const at = href.indexOf("#");
  const id = at === -1 ? "" : href.slice(at + 1).trim();
  if (!id) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id; // As written.
  }
}
