import { defineConfig, devices } from "@playwright/test"
import { fileURLToPath } from "node:url"
import { APP_URL } from "../browser/urls.ts"

function phone(name: string, device: string) {
  const profile = devices[device]
  return { name, use: { ...profile, userAgent: profile.userAgent + " ElaboratingMobile/1" } }
}

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "../../test-results/mobile",
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { ignoreHTTPSErrors: true, serviceWorkers: "block", trace: "retain-on-failure" },
  projects: [
    phone("iphone-webkit", "iPhone 15"),
    phone("android-chromium", "Pixel 7"),
    ...[phone("iphone-webkit-shared", "iPhone 15"), phone("android-chromium-shared", "Pixel 7")].map(project => ({
      ...project, testDir: "../browser", grep: /@mobile-parity\b/,
    })),
  ],
  webServer: [{
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${new URL(APP_URL).port} --strictPort`,
    url: APP_URL,
    reuseExistingServer: false,
  }, {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: "node tests/mobile/https-server.ts",
    url: `https://127.0.0.1:${Number(new URL(APP_URL).port) + 3}/health`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
  }],
})
