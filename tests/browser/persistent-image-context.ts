import { test } from "./fixtures.ts"

// The installed app keeps its IndexedDB in a persistent WKWebsiteDataStore.
// WebKit's ephemeral store rejects Blob writes, including project images.
export const persistentImageTest = test.extend({
  context: async ({ playwright, browserName, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, ignoreHTTPSErrors, serviceWorkers }, runTest) => {
    const context = await playwright[browserName].launchPersistentContext("", {
      viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, ignoreHTTPSErrors, serviceWorkers,
    })
    try { await runTest(context) } finally { await context.close() }
  },
})
