// Packs the assistant packages and installs the tarballs into a scratch project,
// the way a consumer would. Then loads and type-checks every `exports` entry point.
// Needs the packages built first (`npm run build`).
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const PACKAGE_DIRS = ["assistant-sdk", "assistant-ui"];
const PACKAGE_JSON_EXPORT = "./package.json";
const OWN_PACKAGES_PATH_PREFIX = "node_modules/@mongodb-js/";
const NODE_MODULES_PATH_PREFIX = "node_modules/";
const TSC_ERROR_RE = /\berror TS\d+:/;
const SCRATCH_PREFIX = "assistant-packages-smoke-";
const TYPESCRIPT_VERSION = "^5";
const SDK_PACKAGE = "@mongodb-js/assistant-sdk";
const MIXED_FORMAT_SCRIPT = `
import { createRequire } from "node:module";
import * as esm from "${SDK_PACKAGE}";
const cjs = createRequire(import.meta.url)("${SDK_PACKAGE}");
const fetch = async () => new Response("");
for (const [clientFrom, assistantFrom] of [[esm, cjs], [cjs, esm]]) {
  const client = clientFrom.createAssistantClient({ surface: "docs", fetch });
  assistantFrom.createAssistant({ client }).newConversation();
}
console.log("mixed esm/cjs clients ok");
`;
const MCP_SDK_VERSION = "^1.29.0";
const ESBUILD_VERSION = "^0.25.0";
const REACT_VERSION = "^18";
// @via-ds/components has extensionless ESM imports that only resolve under a bundler,
// so these entry points are bundled with esbuild before being run.
const BUNDLER_ONLY_PACKAGES = ["@mongodb-js/assistant-ui"];
// Node16 resolution type-checks both the ESM (.mts) and CJS (.cts) type entries.
const NODE_TSC_ARGS = [
  "--noEmit",
  "--strict",
  "--target",
  "es2022",
  "--module",
  "node16",
  "--moduleResolution",
  "node16",
  "--skipLibCheck",
  "false",
  "typecheck.mts",
  "typecheck.cts",
];
// Bundler resolution is how assistant-ui is consumed, so it is checked here too. One run
// covers the import (.mts) and require (.cts) conditions; `module: preserve` allows both.
const BUNDLER_TSC_ARGS = [
  "--noEmit",
  "--strict",
  "--target",
  "es2022",
  "--module",
  "preserve",
  "--moduleResolution",
  "bundler",
  "--skipLibCheck",
  "false",
  "typecheck.bundler.mts",
  "typecheck.bundler.cts",
];

// Runs a command, echoing its output to stderr before rethrowing on failure.
interface RunOptions {
  command: string;
  args: string[];
  cwd: string;
}

function run({ command, args, cwd }: RunOptions): string {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    process.stderr.write(`${stdout ?? ""}${stderr ?? ""}`);
    throw error;
  }
}

// Runs tsc, ignoring errors in third-party declarations. Fails on errors in our
// packages, in the generated consumer files, or when no error line can be parsed.
function runTsc({ args, cwd }: Omit<RunOptions, "command">) {
  try {
    execFileSync("npx", ["tsc", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    const errorLines = `${stdout ?? ""}\n${stderr ?? ""}`
      .split("\n")
      .filter((line) => TSC_ERROR_RE.test(line));
    const blockingErrors = errorLines.filter(
      (line) =>
        line.startsWith(OWN_PACKAGES_PATH_PREFIX) ||
        !line.startsWith(NODE_MODULES_PATH_PREFIX)
    );
    if (errorLines.length === 0 || blockingErrors.length > 0) {
      process.stderr.write(
        `${stdout ?? ""}${stderr ?? ""}${
          blockingErrors.length > 0
            ? ""
            : "tsc failed with no parseable errors\n"
        }`
      );
      throw error;
    }
  }
}

function packPackage({
  packageDir,
  destination,
}: {
  packageDir: string;
  destination: string;
}): string {
  const output = run({
    command: "npm",
    args: ["pack", "--pack-destination", destination, "--json"],
    cwd: path.join(REPO_ROOT, "packages", packageDir),
  });
  return path.join(destination, JSON.parse(output)[0].filename);
}

async function readEntryPoints({
  projectDir,
}: {
  projectDir: string;
}): Promise<string[]> {
  const scope = path.join(projectDir, "node_modules", "@mongodb-js");
  const dirNames = await readdir(scope);
  const entryPoints = await Promise.all(
    dirNames.map(async (dirName) => {
      const { name, exports } = JSON.parse(
        await readFile(path.join(scope, dirName, "package.json"), "utf8")
      );
      return Object.keys(exports)
        .filter((subpath) => subpath !== PACKAGE_JSON_EXPORT)
        .map((subpath) => `${name}${subpath.slice(1)}`);
    })
  );
  return entryPoints.flat();
}

function isLoadable(specifier: string): boolean {
  return !BUNDLER_ONLY_PACKAGES.some((name) => specifier.startsWith(name));
}

// Bundles an import() and a require() of each specifier with esbuild, then runs the
// output in Node. Fails if the bundle throws or the package exports nothing.
interface EntryPointsOptions {
  projectDir: string;
  specifiers: string[];
}

async function loadBundled({ projectDir, specifiers }: EntryPointsOptions) {
  for (const [i, specifier] of specifiers.entries()) {
    const entries = {
      esm: [`bundle${i}.entry.mjs`, `import * as m from "${specifier}";`],
      cjs: [`bundle${i}.entry.cjs`, `const m = require("${specifier}");`],
    };
    for (const [format, [entry, importLine]] of Object.entries(entries)) {
      const outfile = `bundle${i}.${format}.out.${
        format === "esm" ? "mjs" : "cjs"
      }`;
      await writeFile(
        path.join(projectDir, entry),
        `${importLine}\nif (Object.keys(m).length === 0) throw new Error("no exports from ${specifier}");\nconsole.log("${format} bundled ok", "${specifier}");`
      );
      run({
        command: "npx",
        args: [
          "esbuild",
          entry,
          "--bundle",
          "--platform=node",
          `--format=${format}`,
          "--loader:.css=empty",
          `--outfile=${outfile}`,
        ],
        cwd: projectDir,
      });
      process.stdout.write(
        run({ command: "node", args: [outfile], cwd: projectDir })
      );
    }
  }
}

// A client built by one module format must work with createAssistant from the other.
async function checkMixedFormats({ projectDir }: { projectDir: string }) {
  await writeFile(path.join(projectDir, "mixed.mjs"), MIXED_FORMAT_SCRIPT);
  process.stdout.write(
    run({ command: "node", args: ["mixed.mjs"], cwd: projectDir })
  );
}

// Writes the files the checks run against: load scripts for Node and type-check
// files that import every entry point.
async function writeChecks({ projectDir, specifiers }: EntryPointsOptions) {
  const loadable = specifiers.filter(isLoadable);
  const toImports = (list: string[]) =>
    list
      .map(
        (specifier, i) => `import * as m${i} from "${specifier}";\nvoid m${i};`
      )
      .join("\n");
  const nodeImports = toImports(loadable);
  await Promise.all([
    writeFile(path.join(projectDir, "typecheck.mts"), nodeImports),
    writeFile(path.join(projectDir, "typecheck.cts"), nodeImports),
    writeFile(
      path.join(projectDir, "typecheck.bundler.mts"),
      toImports(specifiers)
    ),
    writeFile(
      path.join(projectDir, "typecheck.bundler.cts"),
      specifiers
        .map(
          (specifier, i) =>
            `import m${i} = require("${specifier}");\nvoid m${i};`
        )
        .join("\n")
    ),
    writeFile(
      path.join(projectDir, "load.mjs"),
      `for (const s of ${JSON.stringify(
        loadable
      )}) { await import(s); console.log("esm ok", s); }`
    ),
    writeFile(
      path.join(projectDir, "load.cjs"),
      `for (const s of ${JSON.stringify(
        loadable
      )}) { require(s); console.log("cjs ok", s); }`
    ),
  ]);
}

async function main() {
  const scratchDir = await mkdtemp(path.join(tmpdir(), SCRATCH_PREFIX));
  try {
    const tarballDir = path.join(scratchDir, "tarballs");
    const projectDir = path.join(scratchDir, "consumer");
    await Promise.all([mkdir(tarballDir), mkdir(projectDir)]);

    // 1. Pack and install into a fresh project. The MCP SDK is an optional peer of the
    // SDK; esbuild, TypeScript and React are test tooling.
    const tarballs = PACKAGE_DIRS.map((packageDir) =>
      packPackage({ packageDir, destination: tarballDir })
    );
    await writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "consumer", private: true })
    );
    run({
      command: "npm",
      args: [
        "install",
        "--engine-strict",
        ...tarballs,
        `typescript@${TYPESCRIPT_VERSION}`,
        `@modelcontextprotocol/sdk@${MCP_SDK_VERSION}`,
        `esbuild@${ESBUILD_VERSION}`,
        `react@${REACT_VERSION}`,
        `@types/react@${REACT_VERSION}`,
        `@types/react-dom@${REACT_VERSION}`,
        `react-dom@${REACT_VERSION}`,
      ],
      cwd: projectDir,
    });

    // 2. Load each entry point as ESM and CJS, bundling the ones Node cannot load.
    const specifiers = await readEntryPoints({ projectDir });
    await writeChecks({ projectDir, specifiers });

    for (const file of ["load.mjs", "load.cjs"]) {
      process.stdout.write(
        run({ command: "node", args: [file], cwd: projectDir })
      );
    }
    await checkMixedFormats({ projectDir });
    await loadBundled({
      projectDir,
      specifiers: specifiers.filter((s) => !isLoadable(s)),
    });
    // 3. Check that the published type declarations resolve and compile.
    runTsc({ args: NODE_TSC_ARGS, cwd: projectDir });
    runTsc({ args: BUNDLER_TSC_ARGS, cwd: projectDir });
    console.log(`types ok for ${specifiers.length} entry points`);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

main().then(() => {
  console.log("Smoke test completed successfully");
}).catch((err) => {
  console.error("Smoke test failed", err);
  process.exit(1);
});
