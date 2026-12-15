import { defineConfig, devices } from "@playwright/test";

const PORT = 5198;
/** For browsers installed outside Playwright's cache, as in some sandboxes. */
const CHROMIUM_EXECUTABLE_PATH =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

/**
  Chromium only (`longtask` entries aren't exposed in Firefox/WebKit), one
  worker, no retries: retries and parallel workers would mask the timing
  noise this benchmark exists to catch.
 */
export default defineConfig({
  testDir: "./",
  testMatch: "*.bench.ts",
  workers: 1,
  retries: 0,
  reporter: process.env.CI
    ? [["line"], ["json", { outputFile: "test-results/benchmark-report.json" }]]
    : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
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
  ],
});
