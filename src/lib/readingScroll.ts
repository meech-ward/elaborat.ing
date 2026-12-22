// WebKit reports positions beyond both ends during a bounce. Its return to
// the last line must not look like a new gesture to the navigation bar.
export function readingScroll({ scrollTop, scrollHeight, clientHeight }: Pick<Element, "scrollTop" | "scrollHeight" | "clientHeight">) {
  return Math.max(0, Math.min(scrollTop, scrollHeight - clientHeight))
}
