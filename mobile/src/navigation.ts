import { classifyLink } from "./links"

export type NavigationIntent = { action: "open"; url: string; replace?: boolean } | { action: "reload" }

/** The installed app can open a deployment from before the navigation adapter shipped. */
export function navigationScript(origin: string, intent: NavigationIntent) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)}) return;
    const detail = ${JSON.stringify(intent)};
    const event = new CustomEvent("elaborating:navigate:v1", { detail, cancelable: true });
    if (!window.dispatchEvent(event)) return;
    if (location.pathname.startsWith("/projects/")) {
      alert("Return to Projects before using this action with this version of the workbench.");
      return;
    }
    if (detail.action === "reload") location.reload();
    else location.assign(detail.url);
  })(); true;`
}

/** Follow one router entry, including links opened without a tap inside the WebView. */
export function historyBackScript(origin: string, path: string) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || location.pathname !== ${JSON.stringify(path)}) return;
    const index = history.state?.__TSR_index;
    if (Number.isSafeInteger(index) && index > 0) history.back();
  })(); true;`
}

/** Report SPA history on both engines. Auth query strings and fragments stay inside the workbench. */
export function historyScript(origin: string, capability: string) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)}) return;
    const index = () => Number.isSafeInteger(history.state?.__TSR_index) ? history.state.__TSR_index : 0;
    let furthest = index();
    const paths = new Map([[index(), location.pathname]]);
    const report = () => window.ReactNativeWebView.postMessage(JSON.stringify({
      type: "history", capability: ${JSON.stringify(capability)}, path: location.pathname,
      back: index() > 0, forward: index() < furthest, backPath: paths.get(index() - 1) ?? null
    }));
    for (const method of ["pushState", "replaceState"]) {
      const original = history[method];
      history[method] = function(...args) {
        const result = original.apply(this, args);
        if (method === "pushState") {
          furthest = index();
          for (const key of paths.keys()) if (key >= index()) paths.delete(key);
        }
        paths.set(index(), location.pathname);
        report();
        return result;
      };
    }
    addEventListener("popstate", report);
    report();
  })(); true;`
}

export function oauthReturn(raw: string, authOrigin: string, workspace: string): string | null {
  try {
    const provider = new URL(raw)
    if (provider.origin !== authOrigin || provider.pathname !== "/auth/v1/authorize" || provider.username || provider.password) return null
    const redirect = provider.searchParams.get("redirect_to")
    if (!redirect || classifyLink(redirect, workspace) !== "workbench" || new URL(redirect).pathname !== "/sign-in") return null
    return workspace + "/sign-in"
  } catch { return null }
}
