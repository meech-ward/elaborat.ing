import { defineConfig, devices } from "@playwright/test"
import { fileURLToPath } from "node:url"
import { APP_URL } from "../browser/urls.ts"

// The app's production build in real browsers against a real Supabase stack
// (.github/workflows/live-stack.yml starts one, and builds the app for it).
// One test at a time: they measure delays, and the switch for live editing is
// one row for the whole database.
export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/live-stack",
  globalSetup: "./warm-up.ts",
  forbidOnly: !!process.env.CI,
  workers: 1,
  fullyParallel: false,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  use: { trace: { mode: "retain-on-failure", screenshots: false }, serviceWorkers: "block" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Form history is off for the reason in the browser tests' own config.
    { name: "firefox", use: { ...devices["Desktop Firefox"], launchOptions: { firefoxUserPrefs: { "browser.formfill.enable": false } } } },
  ],
  webServer: {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: `npx vite preview --host 127.0.0.1 --port ${new URL(APP_URL).port} --strictPort`,
    url: APP_URL,
    reuseExistingServer: false,
  },
})
