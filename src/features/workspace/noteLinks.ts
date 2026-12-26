/**
 * Where a link in a rendered note goes. A web or mail link opens outside the
 * app. A link without a scheme is a path in the project, relative to the
 * note's folder, or to the project's root when it starts with "/", and opens
 * in a tab. A link to a heading in the same note ("#...") stays in the note,
 * and any other scheme goes nowhere.
 */
export type NoteLink = { kind: "web"; url: string } | { kind: "file"; path: string } | { kind: "none" }

export function resolveNoteLink(href: string, notePath: string): NoteLink {
  const value = href.trim()
  if (value === "" || value.startsWith("#") || value.startsWith("//")) return { kind: "none" }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)
  if (scheme) {
    if (!["http", "https", "mailto"].includes(scheme[1].toLowerCase())) return { kind: "none" }
    try {
      return { kind: "web", url: new URL(value).href }
    } catch {
      return { kind: "none" }
    }
  }
  let path: string
  try {
    // A bare "%" stands for itself, as in a table, whose link has it encoded unless two letters or digits follow it.
    path = decodeURIComponent(value.split(/[?#]/)[0].replace(/%(?![\da-z]{2})/gi, "%25"))
  } catch {
    return { kind: "none" }
  }
  const file = fromFolder(path, notePath)
  return file ? { kind: "file", path: file } : { kind: "none" }
}

/** `path` read from the folder of the note, or from the project's root when it starts with "/". Null for the root itself, and above it. */
function fromFolder(path: string, notePath: string): string | null {
  const parts = path.startsWith("/") ? [] : notePath.split("/").slice(0, -1)
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(segment)
  }
  return parts.length > 0 ? parts.join("/") : null
}

/**
 * The project file a link names: the path itself, or, for a link written
 * without an extension, the note it means (".mdx", then ".md").
 */
export function linkedFile(path: string, files: readonly string[]): string | null {
  return fileAt(path, (candidate) => files.includes(candidate))
}

type HasFile = (path: string) => boolean

function fileAt(path: string, has: HasFile): string | null {
  if (has(path)) return path
  if (/\.[^/]+$/.test(path)) return null
  return [`${path}.mdx`, `${path}.md`].find(has) ?? null
}

/** The file a link opens. `root`: found from the project's root, not the note's folder. `short`: written without its extension. */
export type OpenedFile = { path: string; root: boolean; short: boolean }

/**
 * The project file a link in a note opens, for a click, a move and a delete
 * alike. Agents write paths from the project's root, as `<Drawing src>` takes
 * them, so when nothing is where the link says from the note's folder, it
 * means the file that is there from the root.
 */
export function openedFile(href: string, notePath: string, has: HasFile): OpenedFile | null {
  for (const owner of [notePath, ""]) {
    const link = resolveNoteLink(href, owner)
    const path = link.kind === "file" ? fileAt(link.path, has) : null
    if (path !== null) return { path, root: owner !== notePath, short: link.kind === "file" && path !== link.path }
  }
  return null
}

/** The file whose name is a link's path letter for letter, with its percent signs, where a click reads them as an encoding. */
export function literalFile(href: string, notePath: string, has: HasFile): string | null {
  const value = href.trim()
  if (!value.includes("%") || /^(?:#|\/\/|[a-z][a-z0-9+.-]*:)/i.test(value)) return null
  return [notePath, ""].map((owner) => fromFolder(value.split(/[?#]/)[0], owner)).find((path) => path !== null && has(path)) ?? null
}

/** A path as a link has it. Parentheses too, which could end a Markdown destination. */
export const linkSegments = (path: string): string[] =>
  path.split("/").map((segment) => encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29"))

/** The way from the folder of the file `owner` to `target`, both as `linkSegments` has them. */
export function relativeLink(owner: readonly string[], target: readonly string[]): string {
  const folder = owner.slice(0, -1)
  let shared = 0
  while (shared < folder.length && shared < target.length - 1 && folder[shared] === target[shared]) shared++
  return [...folder.slice(shared).map(() => ".."), ...target.slice(shared)].join("/")
}

/**
 * The path of a link that opened `was`, written again so that it opens the
 * file `to` from the note `owner`, in the way it was written: from the root,
 * with "./", or without the extension, where that still opens the file.
 */
export function rewrittenPath(href: string, was: OpenedFile, to: string, owner: string, has: HasFile): string {
  const value = href.trim()
  const target = linkSegments(to).join("/")
  const between = relativeLink(linkSegments(owner), linkSegments(to))
  const near = value.startsWith("./") && !between.startsWith("../") ? `./${between}` : between
  const styles = value.startsWith("/") ? [`/${target}`] : was.root ? [target, `/${target}`] : [near]
  const written = was.short ? [...styles.map((path) => path.replace(/\.mdx?$/, "")), ...styles] : styles
  // From the root with "/", a path means one file whatever is around the note.
  return written.find((path) => openedFile(path, owner, has)?.path === to) ?? `/${target}`
}
