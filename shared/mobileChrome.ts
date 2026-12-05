/** Optional native chrome. Older shells continue to render the shared header. */
export type ChromeAction = { id: string; label: string; disabled?: boolean; destructive?: boolean; checked?: boolean }
export type ChromeState = { scope: string; path: string; title: string; dirty: boolean; saveEnabled: boolean; actions: ChromeAction[] }
export type ChromeInsets = { top: number; bottom: number; left: number; right: number }
