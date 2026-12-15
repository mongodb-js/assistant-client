import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const PACKAGES_DIR = resolve(__dirname, "../..");

// Order matters: subpaths must precede the bare package name.
// Without this, we will need to have packages built before running the playground.
const SOURCE_ALIASES = [
  {
    find: "@mongodb-js/assistant-sdk/mcp",
    replacement: resolve(PACKAGES_DIR, "assistant-sdk/src/fromMcpClient.ts"),
  },
  {
    find: "@mongodb-js/assistant-sdk/testing",
    replacement: resolve(PACKAGES_DIR, "assistant-sdk/src/testing/index.ts"),
  },
  {
    find: "@mongodb-js/assistant-sdk",
    replacement: resolve(PACKAGES_DIR, "assistant-sdk/src/index.ts"),
  },
  {
    find: "@mongodb-js/assistant-protocol",
    replacement: resolve(PACKAGES_DIR, "assistant-protocol/src/index.ts"),
  },
];

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  resolve: { alias: SOURCE_ALIASES },
});
