import type { Page } from "@playwright/test"

/** Hold this device's file storage, so nothing the page stores finishes until `release`. */
export async function holdStorage(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(async () => {
    const releases: Array<() => void> = []
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(name)
        opening.onsuccess = () => resolve(opening.result)
        opening.onerror = () => reject(opening.error)
      })
      if (!db.objectStoreNames.contains("files")) {
        db.close()
        continue
      }
      const tx = db.transaction("files", "readwrite")
      const store = tx.objectStore("files")
      let held = true
      // A transaction lives while it has requests, and others on its store wait for it.
      const next = () => { if (held) store.count().onsuccess = next }
      await new Promise<void>((resolve) => { store.count().onsuccess = () => { resolve(); next() } })
      tx.oncomplete = () => db.close()
      releases.push(() => { held = false })
    }
    Object.assign(window, { releaseStorage: () => { for (const release of releases) release() } })
  })
  return () => page.evaluate(() => (window as unknown as { releaseStorage(): void }).releaseStorage())
}
