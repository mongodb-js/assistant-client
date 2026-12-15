import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    fromMcpClient: "src/fromMcpClient.ts",
    "testing/index": "src/testing/index.ts",
  },
  format: ["esm", "cjs"],
  // @mongodb-js/assistant-protocol is unpublished and must stay inlined,
  // regardless of which dependency field it's declared under.
  deps: { alwaysBundle: ["@mongodb-js/assistant-protocol"] },
  outDir: "build",
  tsconfig: "tsconfig.build.json",
  dts: { compilerOptions: { declarationMap: false } },
  sourcemap: false,
  hash: false,
  clean: true,
});
