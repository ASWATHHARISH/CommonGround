import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:5188";
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 75_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    timezoneId: "Asia/Kolkata",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
  },
  // Never reuse a personal workspace. A fresh run has no seed data, no
  // persistent accounts, and no model access even if configured elsewhere.
  webServer: {
    command: "CG_TEST=1 PORT=5188 pnpm dev",
    env: { CG_LIVE_REVIEW: "0" },
    url: baseURL,
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
