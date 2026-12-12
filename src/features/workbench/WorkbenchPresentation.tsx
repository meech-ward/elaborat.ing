import { createContext, useContext, useEffect, useState, type CSSProperties } from "react"
import type { ChromeInsets } from "../../../shared/mobileChrome"
import { cornerControls, foldInsets } from "./mobileGeometry"

export const WorkbenchPresentation = createContext({ focus: false, topInset: 0, bottomInset: 0, textScale: 1, exitFocus: () => {} })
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
    viewport.addEventListener("resize", resize)
    viewport.addEventListener("scroll", resize)
    resize()
    return () => { viewport.removeEventListener("resize", resize); viewport.removeEventListener("scroll", resize); document.documentElement.style.removeProperty("--visual-viewport-bottom") }
  }, [])
  const corners = geometry ? cornerControls(geometry) : null
  const folds = geometry ? foldInsets(geometry.width ?? 0, geometry.height ?? 0, geometry.regions ?? []) : null
  const style = Object.fromEntries([
    ...Object.entries(corners ?? {}).map(([name, value]) => [`--control-${name.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}`, `${value}px`]),
    ...Object.entries(folds ?? {}).map(([name, value]) => [`--fold-${name}`, `${value}px`]),
  ]) as CSSProperties
  return { geometry, style }
}
