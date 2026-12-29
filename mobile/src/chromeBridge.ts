import * as z from "zod/mini"
import type { ChromeInsets, ChromeState } from "../../shared/mobileChrome"
import { classifyLink } from "./links"
const state = z.object({ scope: z.uuid(), path: z.string().check(z.maxLength(8192)), title: z.string().check(z.maxLength(8192)), dirty: z.boolean(), saveEnabled: z.boolean(),
  actions: z.array(z.object({ id: z.string().check(z.maxLength(100)), label: z.string().check(z.maxLength(1000)), disabled: z.optional(z.boolean()), destructive: z.optional(z.boolean()), checked: z.optional(z.boolean()) })).check(z.maxLength(200)),
}) satisfies z.ZodMiniType<ChromeState>
const report = z.union([
  z.object({ type: z.literal("chrome-state"), capability: z.string(), state: z.nullable(state) }),
  z.object({ type: z.literal("chrome-focus"), capability: z.string(), focused: z.boolean() }),
])
export function readChromeReport(origin: string, capability: string, url: string, raw: string) {
  if (raw.length > 256_000 || classifyLink(url, origin) !== "workbench") return null
  try { const parsed = report.safeParse(JSON.parse(raw)); return parsed.success && parsed.data.capability === capability ? parsed.data : null } catch { return null }
}
export function chromeInstallScript(origin: string, capability: string, insets: ChromeInsets) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    document.documentElement.dataset.nativeChrome = '1';
    const emit = report => window.ReactNativeWebView.postMessage(JSON.stringify({...report, capability:${JSON.stringify(capability)}}));
    if (!window.__elaboratingChromeInstalled) {
      window.__elaboratingChromeInstalled = true;
      addEventListener('elaborating:chrome-state:v1', event => emit({type:'chrome-state', state:event.detail}));
      addEventListener('elaborating:chrome-focus:v1', event => emit({type:'chrome-focus', focused:!!event.detail}));
    }
    const insets = ${JSON.stringify(insets)};
    for (const edge of ['top','bottom','left','right']) document.documentElement.style.setProperty('--native-'+edge, Math.max(0,insets[edge])+'px');
    dispatchEvent(new Event('elaborating:chrome-probe:v1'));
  })(); true;`
}
export function chromeCommandScript(origin: string, scope: string, id: string) {
  return `(() => { if (window === top && location.origin === ${JSON.stringify(origin)}) dispatchEvent(new CustomEvent('elaborating:chrome-command:v1', {detail:${JSON.stringify({scope,id})}})); })(); true;`
}
