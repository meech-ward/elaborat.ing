import { useSyncExternalStore } from "react";
import { foldInsets } from "./mobileGeometry";

export const compactWorkbenchQuery = "(max-width: 650px), (pointer: coarse) and (max-height: 500px)";

// Every compact-aware view shares one browser query and one listener.
// Subscribers only choose presentation; no session or project state lives here.
let query: MediaQueryList | undefined;
const listeners = new Set<() => void>();
const media = () => query ??= window.matchMedia(compactWorkbenchQuery);
const changed = () => { for (const listener of listeners) listener(); };
export function isCompactWorkbench() {
  // A native project browser owns the file hierarchy even in a wide iPad window.
  if (document.documentElement.dataset.nativeEditorLayout === "1") return true;
  if (media().matches) return true;
  const geometry = window.__elaboratingGeometry;
  if (!geometry) return false;
  // WebKit can keep the wide media query through the next frame. The
  // native pane dimensions arrive with the controls that use them.
  const width = geometry.width ?? window.innerWidth;
  const height = geometry.height ?? window.innerHeight;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  if (width <= 650 || (coarse && height <= 500)) return true;
  if (!geometry.regions?.some(region => region.kind === "division")) return false;
  const fold = foldInsets(width, height, geometry.regions);
  // A partial fold can leave a phone-sized pane inside a wide window.
  // Choose presentation for that usable pane, preserving the mounted editor.
  const usableWidth = width - Math.max(fold.left, geometry.left) - Math.max(fold.right, geometry.right);
  const usableHeight = height - Math.max(fold.top, geometry.top) - Math.max(fold.bottom, geometry.bottom);
  return usableWidth <= 650 || (coarse && usableHeight <= 500);
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    media().addEventListener("change", changed);
    window.addEventListener("elaborating:geometry:v1", changed);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      media().removeEventListener("change", changed);
      window.removeEventListener("elaborating:geometry:v1", changed);
    }
  };
}
export function useCompactWorkbench() {
  return useSyncExternalStore(subscribe, isCompactWorkbench, () => false);
}

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}
export function useWorkbenchOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}

