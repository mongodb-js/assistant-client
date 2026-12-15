import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const IMPORT_RE = /^\s*(?:import|export)\s[^;]*?from\s+"([^"]+)";/gms;
const JS_EXTENSION_RE = /\.js$/;
const MCP_SDK_PREFIX = "@modelcontextprotocol/sdk";

/** Every module specifier reachable from `entry`, following relative imports. */
function collectImports(entry: string): Set<string> {
  const seen = new Set<string>();
  const specifiers = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(
      IMPORT_RE
    )) {
      specifiers.add(specifier);
      if (specifier.startsWith(".")) {
        visit(
          resolve(dirname(file), specifier.replace(JS_EXTENSION_RE, ".ts"))
        );
      }
    }
  };
  visit(resolve(SRC_DIR, entry));
  return specifiers;
}

describe("entry points", () => {
  it("keeps the MCP SDK out of the main entry", () => {
    const imports = [...collectImports("index.ts")];
    expect(imports.filter((name) => name.startsWith(MCP_SDK_PREFIX))).toEqual(
      []
    );
  });

  it("loads the MCP SDK from the mcp entry", () => {
    const imports = [...collectImports("fromMcpClient.ts")];
    expect(imports.some((name) => name.startsWith(MCP_SDK_PREFIX))).toBe(true);
  });
});
