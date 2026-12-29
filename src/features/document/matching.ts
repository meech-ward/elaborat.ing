/**
 * The names or paths with the typed text in them, upper and lower case alike:
 * those that start with it, then those with a folder or a file name that does,
 * then the rest, each in order. An editor may show only the first few.
 */
export function matching(names: readonly string[], typed: string): string[] {
  const text = typed.toLowerCase();
  const groups: [string[], string[], string[]] = [[], [], []];
  for (const name of [...names].sort()) {
    const lower = name.toLowerCase();
    if (lower.startsWith(text)) groups[0].push(name);
    else if (lower.includes(`/${text}`)) groups[1].push(name);
    else if (lower.includes(text)) groups[2].push(name);
  }
  return groups.flat();
}
