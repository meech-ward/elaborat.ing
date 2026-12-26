/** An object of the note on screen (a drawing, table, component or code block): its id, and React's key for it. */
export type IslandKey = { id: string; name: string; key: string };

/**
 * What tells an object from the note's others: its id, which numbers the
 * objects with the same source in order (fluidProjection.ts), and how many of
 * those there are. One more or one fewer of them renames them all, rather
 * than giving each the state of the one before it.
 */
function names(ids: readonly string[]): string[] {
  const source = (id: string) => id.slice(0, id.lastIndexOf(":"));
  const equal = new Map<string, number>();
  for (const id of ids) equal.set(source(id), (equal.get(source(id)) ?? 0) + 1);
  return ids.map((id) => (equal.get(source(id)) === 1 ? id : `${id}/${equal.get(source(id))}`));
}

/**
 * React's key for each object of a new version of the note, after the version
 * `shown`. An object whose source did not change keeps its key, and with it
 * its state. One whose source changed starts again. But not when the whole
 * change is text typed in one of them (`typedIn`): then every object is the
 * one that was in its place, so the field being typed in, an open tab and a
 * counter's number stay.
 */
export function islandKeys(shown: readonly IslandKey[], ids: readonly string[], typedIn: boolean): IslandKey[] {
  const named = names(ids);
  if (typedIn && shown.length === ids.length) return ids.map((id, index) => ({ id, name: named[index], key: shown[index].key }));
  const kept = new Map(shown.map(({ name, key }) => [name, key]));
  const used = new Set(kept.values());
  return ids.map((id, index) => {
    const name = named[index];
    let key = kept.get(name);
    if (key === undefined) {
      // An object typed in since it had this name still has it as its key.
      for (key = name; used.has(key); ) key += "+";
      used.add(key);
    }
    return { id, name, key };
  });
}
