import { defineConfig } from "vitest/config";

const VIA_PACKAGES_RE = /@via-ds\//;

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    // Via's dependencies import ESM paths without extensions, which only a bundler resolves.
    server: { deps: { inline: [VIA_PACKAGES_RE] } },
  },
});
