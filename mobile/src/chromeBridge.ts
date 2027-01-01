import * as z from "zod/mini"
import type { ChromeInsets, ChromeState } from "../../shared/mobileChrome"
import { classifyLink } from "./links"
const state = z.object({ scope: z.uuid(), path: z.string().check(z.maxLength(8192)), title: z.string().check(z.maxLength(8192)), dirty: z.boolean(), saveEnabled: z.boolean(),
  actions: z.array(z.object({ id: z.string().check(z.maxLength(100)), label: z.string().check(z.maxLength(1000)), disabled: z.optional(z.boolean()), destructive: z.optional(z.boolean()), checked: z.optional(z.boolean()) })).check(z.maxLength(200)),
  surface: z.optional(z.enum(["document", "canvas"])),
  status: z.optional(z.string().check(z.maxLength(120))),
  sourceInput: z.optional(z.boolean()),
  canInsert: z.optional(z.boolean()),
  filesDestination: z.optional(z.boolean()),
}) satisfies z.ZodMiniType<ChromeState>
const report = z.union([
  z.object({ type: z.literal("chrome-overlay"), capability: z.string(), open: z.boolean(), focused: z.boolean() }),
  z.object({ type: z.literal("chrome-state"), capability: z.string(), state: z.nullable(state) }),
  z.object({ type: z.literal("chrome-focus"), capability: z.string(), focused: z.boolean() }),
  z.object({ type: z.literal("chrome-scroll"), capability: z.string(), hidden: z.boolean() }),
])
export function readChromeReport(origin: string, capability: string, url: string, raw: string) {
  if (raw.length > 256_000 || classifyLink(url, origin) !== "workbench") return null
  try { const parsed = report.safeParse(JSON.parse(raw)); return parsed.success && parsed.data.capability === capability ? parsed.data : null } catch { return null }
}
export function chromeInstallScript(origin: string, capability: string, insets: ChromeInsets, nativeNavigation = true) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    document.documentElement.dataset.nativeSurface = '1';
    document.documentElement.dataset.nativeEdgeControls = ${JSON.stringify(nativeNavigation ? '1' : '0')};
    document.documentElement.dataset.nativeProjectBrowser = ${JSON.stringify(nativeNavigation ? '1' : '0')};
    document.documentElement.dataset.nativeChrome = ${JSON.stringify(nativeNavigation ? "1" : "0")};
    const emit = report => window.ReactNativeWebView.postMessage(JSON.stringify({...report, capability:${JSON.stringify(capability)}}));
    if (!window.__elaboratingChromeInstalled) {
      window.__elaboratingChromeInstalled = true;
      addEventListener('elaborating:chrome-state:v1', event => emit({type:'chrome-state', state:event.detail}));
      addEventListener('elaborating:chrome-focus:v1', event => emit({type:'chrome-focus', focused:!!event.detail}));
      addEventListener('elaborating:canvas-overlay:v1', event => emit({type:'chrome-overlay', open:!!event.detail?.open, focused:!!event.detail?.focused}));
      addEventListener('elaborating:chrome-scroll:v1', event => emit({type:'chrome-scroll', hidden:!!event.detail}));
    }
    const insets = ${JSON.stringify(insets)};
    const textScale = Math.max(0.5, Math.min(4, insets.textScale || 1));
    document.documentElement.style.setProperty('--native-text-scale', String(textScale));
    document.documentElement.style.fontSize = (16 * textScale) + 'px';
    for (const edge of ['top','bottom','left','right']) document.documentElement.style.setProperty('--native-'+edge, Math.max(0,insets[edge])+'px');
    for (const edge of ['top','bottom','left','right']) document.documentElement.style.setProperty('--safe-'+edge, Math.max(0,(insets.safe || insets)[edge])+'px');
    window.__elaboratingGeometry = insets;
    dispatchEvent(new CustomEvent('elaborating:geometry:v1', {detail:insets}));
    dispatchEvent(new Event('elaborating:chrome-probe:v1'));
  })(); true;`
}
export function exitFocusScript(origin: string) {
  return `(() => { if (window === top && location.origin === ${JSON.stringify(origin)}) dispatchEvent(new Event('elaborating:exit-focus:v1')); })(); true;`
}
export function chromeCommandScript(origin: string, scope: string, id: string) {
  return `(() => { if (window === top && location.origin === ${JSON.stringify(origin)}) dispatchEvent(new CustomEvent('elaborating:chrome-command:v1', {detail:${JSON.stringify({scope,id})}})); })(); true;`
}

export function canvasBackScript(origin: string) {
  return `(() => { if (window === top && location.origin === ${JSON.stringify(origin)}) dispatchEvent(new Event('elaborating:canvas-back:v1')); })(); true;`
}
