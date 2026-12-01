import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end journeys against a running Compose stack (nginx web + API + Postgres), seeded with
 * the synthetic demo data and with a model registered. See TESTING.md §4.
 *
 *   E2E_BASE_URL       the web app (default http://127.0.0.1:8090)
 *   E2E_CREDENTIALS    the seed's credentials file (default ../.local/e2e-credentials.txt)
 */
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // In CI, failures also become GitHub annotations (readable without access to the logs).
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:8090",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-ZA",
    timezoneId: "Africa/Johannesburg",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
});
