import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties } from "react"
import type { ChromeInsets } from "../../../shared/mobileChrome"
import { cornerControls, foldInsets } from "./mobileGeometry"

const unfolded = { top: 0, right: 0, bottom: 0, left: 0 }
export const WorkbenchPresentation = createContext({ installed: false, focus: false, folds: unfolded, topInset: 0, bottomInset: 0, textScale: 1, exitFocus: () => {} })
export const useWorkbenchPresentation = () => useContext(WorkbenchPresentation)

declare global { interface Window { __elaboratingGeometry?: ChromeInsets } }
export function useWorkbenchGeometry() {
  const [geometry, setGeometry] = useState<ChromeInsets | undefined>(() => window.__elaboratingGeometry)
  useEffect(() => {
    const changed = () => setGeometry(window.__elaboratingGeometry)
    window.addEventListener("elaborating:geometry:v1", changed)
    changed()
    return () => window.removeEventListener("elaborating:geometry:v1", changed)
  }, [])
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    // WKWebView can shrink innerHeight for the keyboard while 100dvh and
    // the workbench keep their full layout height. Measure the actual host.
    const resize = () => {
      const host = document.querySelector(".touch-source:not([hidden])") ?? document.querySelector(".wb-app")
      const bottom = host?.getBoundingClientRect().bottom ?? document.documentElement.clientHeight
      // The host rect already includes the page's keyboard-induced scroll.
      // Subtracting offsetTop again leaves the toolbar behind the keyboard.
      document.documentElement.style.setProperty("--visual-viewport-bottom", `${Math.max(0, bottom - viewport.height)}px`)
    }
    // On rotation WebKit can report the new keyboard height while the
    // workbench still has its portrait height. Measure again after layout.
    const workbench = document.querySelector(".wb-app")
    const observer = new ResizeObserver(resize)
    if (workbench) observer.observe(workbench)
    viewport.addEventListener("resize", resize)
    viewport.addEventListener("scroll", resize)
    resize()
    return () => {
      observer.disconnect()
      viewport.removeEventListener("resize", resize)
      viewport.removeEventListener("scroll", resize)
      document.documentElement.style.removeProperty("--visual-viewport-bottom")
    }
  }, [])
  const corners = geometry ? cornerControls(geometry) : null
  const folds = useMemo(() => geometry
    ? foldInsets(geometry.width ?? 0, geometry.height ?? 0, geometry.regions ?? [])
    : unfolded, [geometry])
  const style = Object.fromEntries([
    ...Object.entries(corners ?? {}).map(([name, value]) => [`--control-${name.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}`, `${value}px`]),
    ...Object.entries(geometry ? folds : {}).map(([name, value]) => [`--fold-${name}`, `${value}px`]),
  ]) as CSSProperties
  // UIKit places the buttons in the active pane. During a partial fold
  // that pane can be landscape even when the WebView is portrait.
  const width = (geometry?.width ?? 0) - folds.left - folds.right
  const height = (geometry?.height ?? 0) - folds.top - folds.bottom
  const sideControls = width >= 620 && height > 0 && height <= 540
  return { geometry, folds, style, sideControls }
}
