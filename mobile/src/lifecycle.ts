import { MOBILE_BACKGROUND, MOBILE_FOREGROUND, MOBILE_FORGET, MOBILE_FORGET_PREFIX } from "../../shared/mobileLifecycle"
import * as z from "zod/mini"

const cleanup = z.object({ type: z.literal("forget-account"), capability: z.string(), partition: z.string().check(z.maxLength(2048)) })
export function forgottenPartition(raw: unknown, capability: string): string | null {
  const report = cleanup.safeParse(raw)
  if (!report.success || report.data.capability !== capability) return null
  try {
    const [endpoint, user] = z.tuple([z.string(), z.uuid()]).parse(JSON.parse(report.data.partition))
    const url = new URL(endpoint)
    return url.protocol === "https:" && endpoint === url.origin && report.data.partition === JSON.stringify([endpoint, user])
      ? report.data.partition : null
  } catch { return null }
}

export function cleanupScript(origin: string, capability: string) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const prefix = ${JSON.stringify(MOBILE_FORGET_PREFIX)};
    const send = partition => window.ReactNativeWebView.postMessage(JSON.stringify({type:"forget-account", capability:${JSON.stringify(capability)}, partition}));
    window.addEventListener(${JSON.stringify(MOBILE_FORGET)}, e => { if (typeof e.detail === "string") send(e.detail); });
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) send(key.slice(prefix.length));
      }
    } catch {}
  })(); true;`
}

export function cleanupAcknowledgment(origin: string, partition: string) {
  return `if (window === top && location.origin === ${JSON.stringify(origin)}) { try { localStorage.removeItem(${JSON.stringify(MOBILE_FORGET_PREFIX + partition)}); } catch {} } true;`
}

export function lifecycleScript(origin: string, foreground: boolean) {
  const event = foreground ? MOBILE_FOREGROUND : MOBILE_BACKGROUND
  return `if (window === top && location.origin === ${JSON.stringify(origin)}) window.dispatchEvent(new Event(${JSON.stringify(event)})); true;`
}

export function appearanceScript(origin: string, capability: string) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const root = document.documentElement;
    const update = () => {
      const mode = root.getAttribute("data-appearance-mode") || "system";
      window.ReactNativeWebView.postMessage(JSON.stringify({type:"appearance", capability:${JSON.stringify(capability)}, mode}));
    };
    new MutationObserver(update).observe(root, {attributes:true, attributeFilter:["data-appearance-mode"]});
    update();
  })(); true;`
}

export function reducedTransparencyScript(origin: string, reduced: boolean | null) {
  return `(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView || ${reduced === null}) return;
    document.documentElement.dataset.nativeReduceTransparency = ${JSON.stringify(reduced ? "1" : "0")};
  })(); true;`
}
