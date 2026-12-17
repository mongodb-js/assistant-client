import { defineConfig, devices } from "@playwright/test";

const PORT = 5199;
/**
  CI runners have 2 vCPUs, so Playwright would default to 1 worker. Tests
  mostly wait on the fake server, so 2 workers finish sooner.
 */
const CI_WORKERS = 2;
/** For browsers installed outside Playwright's cache, as in some sandboxes. */
const CHROMIUM_EXECUTABLE_PATH =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? CI_WORKERS : undefined,
  reporter: process.env.CI
    ? [["line"], ["html", { outputFolder: "playwright-report", open: "never" }]]
    : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Tracing every test makes CI runs about 1.5x slower.
    trace: process.env.CI ? "on-first-retry" : "retain-on-failure",
  },
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: CHROMIUM_EXECUTABLE_PATH
          ? { executablePath: CHROMIUM_EXECUTABLE_PATH }
          : {},
      },
    },
    { name: "firefox", use: devices["Desktop Firefox"] },
    { name: "webkit", use: devices["Desktop Safari"] },
  ],
});
