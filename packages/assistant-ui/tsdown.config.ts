import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  outDir: "build",
  tsconfig: "tsconfig.build.json",
  dts: { compilerOptions: { declarationMap: false } },
  sourcemap: false,
  hash: false,
  clean: true,
});
