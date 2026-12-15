// Generates an API Extractor report for every entry point of the assistant packages.
// Locally (or with `--update`) the reports are updated; in CI (`CI=true`) any difference fails the run.
import {
  Extractor,
  ExtractorConfig,
  ExtractorLogLevel,
} from "@microsoft/api-extractor";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const PACKAGE_DIRS = ["assistant-sdk", "assistant-ui"];
const PACKAGE_JSON_EXPORT = "./package.json";
const ROOT_EXPORT = ".";
const ROOT_REPORT_NAME = "index";
const REPORT_DIR = "api";
const REPORT_SUFFIX = ".api.md";
const TEMP_PREFIX = "assistant-api-report-";
const UPDATE_REPORTS_COMMAND = [
  "npx lerna run build --scope='{@mongodb-js/assistant-sdk,@mongodb-js/assistant-ui}' --include-dependencies",
  "npm run api-report:assistant-packages",
].join(" && ");
const UPDATE_FLAG = "--update";
const IS_LOCAL_BUILD =
  process.env.CI !== "true" || process.argv.includes(UPDATE_FLAG);
const TSCONFIG_FILE = "tsconfig.build.json";
const MISSING_RELEASE_TAG_MESSAGE_ID = "ae-missing-release-tag";

interface PackageExports {
  [subpath: string]: { import: { types: string } };
}

function reportFileNameFor(subpath: string): string {
  const name =
    subpath === ROOT_EXPORT
      ? ROOT_REPORT_NAME
      : subpath.slice(`${ROOT_EXPORT}/`.length).replaceAll("/", "-");
  return `${name}${REPORT_SUFFIX}`;
}

// Reports for entry points no longer in `exports` are deleted locally and fail CI.
function removeObsoleteReports({
  packageDir,
  expectedFileNames,
}: {
  packageDir: string;
  expectedFileNames: Set<string>;
}): boolean {
  const reportFolder = path.join(REPO_ROOT, "packages", packageDir, REPORT_DIR);
  if (!existsSync(reportFolder)) {
    return true;
  }
  const obsolete = readdirSync(reportFolder).filter(
    (file) => file.endsWith(REPORT_SUFFIX) && !expectedFileNames.has(file)
  );
  for (const file of obsolete) {
    if (IS_LOCAL_BUILD) {
      rmSync(path.join(reportFolder, file));
      console.warn(`Removed obsolete report ${packageDir}/${REPORT_DIR}/${file}`);
    } else {
      console.error(`Obsolete report ${packageDir}/${REPORT_DIR}/${file}`);
    }
  }
  return IS_LOCAL_BUILD || obsolete.length === 0;
}

function extractEntry({
  packageDir,
  subpath,
  typesPath,
}: {
  packageDir: string;
  subpath: string;
  typesPath: string;
}): boolean {
  const packagePath = path.join(REPO_ROOT, "packages", packageDir);
  const reportFolder = path.join(packagePath, REPORT_DIR);
  mkdirSync(reportFolder, { recursive: true });
  const config = ExtractorConfig.prepare({
    configObject: {
      projectFolder: packagePath,
      mainEntryPointFilePath: path.join(packagePath, typesPath),
      compiler: {
        tsconfigFilePath: path.join(packagePath, TSCONFIG_FILE),
      },
      apiReport: {
        enabled: true,
        includeForgottenExports: true,
        reportFileName: reportFileNameFor(subpath),
        reportFolder,
        reportTempFolder: mkdtempSync(path.join(tmpdir(), TEMP_PREFIX)),
      },
      docModel: { enabled: false },
      dtsRollup: { enabled: false },
      tsdocMetadata: { enabled: false },
      messages: {
        extractorMessageReporting: {
          [MISSING_RELEASE_TAG_MESSAGE_ID]: {
            logLevel: ExtractorLogLevel.None,
          },
        },
      },
    },
    configObjectFullPath: undefined,
    packageJsonFullPath: path.join(packagePath, "package.json"),
  });
  return Extractor.invoke(config, { localBuild: IS_LOCAL_BUILD }).succeeded;
}

function main() {
  let succeeded = true;
  for (const packageDir of PACKAGE_DIRS) {
    const { exports } = JSON.parse(
      readFileSync(
        path.join(REPO_ROOT, "packages", packageDir, "package.json"),
        "utf8"
      )
    ) as { exports: PackageExports };
    const entries = Object.entries(exports).filter(
      ([subpath]) => subpath !== PACKAGE_JSON_EXPORT
    );
    for (const [subpath, { import: importExport }] of entries) {
      succeeded =
        extractEntry({ packageDir, subpath, typesPath: importExport.types }) &&
        succeeded;
    }
    succeeded =
      removeObsoleteReports({
        packageDir,
        expectedFileNames: new Set(
          entries.map(([subpath]) => reportFileNameFor(subpath))
        ),
      }) && succeeded;
  }
  if (!succeeded && !IS_LOCAL_BUILD) {
    console.error(
      `\nThe public API of an assistant package changed. If this is intended, run \`${UPDATE_REPORTS_COMMAND}\` locally and commit the updated reports in packages/*/api.`
    );
  }
  process.exit(succeeded ? 0 : 1);
}

main();
