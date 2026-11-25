import { workbenchLink } from "./links"

interface LinkSource {
  subscribe: (receive: (url: string) => void) => () => void
  getInitial: () => Promise<string | null | undefined>
  getRetained: () => string | null
  clearRetained: () => void
}

/** iOS can deliver a link after scene connection but before the RN listener exists. */
export function listenForWorkspaceLinks(origin: string, source: LinkSource,
  start: (url: string) => void, open: (url: string) => void) {
  let listening = true
  let started = false
  let latest: string | null = null
  const remove = source.subscribe(raw => {
    if (!listening) return
    if (source.getRetained() === raw) source.clearRetained()
    const url = workbenchLink(raw, origin)
    if (!url) return
    if (started) open(url)
    else latest = url
  })
  // Reading RN's launch options after subscribing covers cold launches. Expo
  // also retains links that iOS forwarded before JS could start listening.
  void source.getInitial().catch(() => null).then(cold => {
    if (!listening) return
    const retained = source.getRetained()
    if (retained !== null) source.clearRetained()
    const url = latest ?? workbenchLink(retained, origin) ?? workbenchLink(cold ?? null, origin) ?? origin + "/"
    latest = null
    started = true
    start(url)
  })
  return () => { listening = false; remove() }
}
