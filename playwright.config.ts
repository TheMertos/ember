import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: { ...devices["Desktop Chrome"], ignoreHTTPSErrors: true, locale: "en-US", trace: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], ignoreHTTPSErrors: true } }],
});
