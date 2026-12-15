import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SDK_PACKAGE_NAME, SDK_VERSION } from "./version.js";

it("matches the package name and version", () => {
  const { name, version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  );
  expect(SDK_VERSION).toBe(version);
  expect(SDK_PACKAGE_NAME).toBe(name);
});
