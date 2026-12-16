// Steps of the release workflow. Usage: node .github/scripts/release.mts <select|pack|dry-run|publish>
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";

const PUBLISHED_PACKAGES = ["packages/assistant-sdk", "packages/assistant-ui"];
const REGISTRY_URL = "https://registry.npmjs.org";
const HTTP_NOT_FOUND = 404;
const LATEST = "latest";
const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
const PENDING_CHANGESETS_TRAILER = "Pending-Changesets";
const PENDING_CHANGESETS_RE = /^\d+$/;
const MANIFEST = "release.json";
const GENERATED_SBOM = "sbom.cdx.json";
const CHANGELOG = "CHANGELOG.md";
const VERSION_HEADING_PREFIX = "## ";
const RELEASE_NOT_FOUND = "release not found";
const PUSH_EVENT = "push";
const PREVIOUS_COMMIT = "HEAD~1";

export interface Packument {
  "dist-tags": Record<string, string>;
  versions: Record<string, { dist?: { attestations?: { url: string } } }>;
}

export interface Attestations {
  attestations: {
    predicateType: string;
    bundle: { dsseEnvelope: { payload: string } };
  }[];
}

interface ProvenanceStatement {
  predicate: {
    buildDefinition: {
      resolvedDependencies: { digest: { gitCommit?: string } }[];
    };
  };
}

export interface PackageInfo {
  dir: string;
  name: string;
  version: string;
}

/**
  A tarball the build job packed, and the release notes and SBOM it wrote for it, as file names in the release directory.
 */
export interface ReleaseFiles {
  name: string;
  version: string;
  tarball: string;
  notes: string;
  sbom: string;
}

export type ReleaseState = "missing" | "draft" | "published";

export interface Semver {
  gt(a: string, b: string): boolean;
}

/**
  The npm registry and GitHub releases.
 */
export interface ReleaseServices {
  packument(name: string): Promise<Packument | undefined>;
  attestations(url: string): Promise<Attestations>;
  publish(args: { tarball: string; distTag: string; dryRun: boolean }): void;
  releaseState(tag: string): ReleaseState;
  deleteRelease(tag: string): void;
  createRelease(args: {
    tag: string;
    target: string;
    prerelease: boolean;
    notesFile: string;
    sbomFile: string;
  }): void;
}

export type ReleaseOutcome =
  | "released"
  | "release-exists"
  | "older-than-dist-tag"
  | "published-by-another-commit";

/**
  Picks the dist-tag as `changeset publish` does: the prerelease identifier (`next` for 1.0.0-next.0), or `latest`.
  npm refuses to publish a prerelease without one.
 */
export function distTag({ version }: { version: string }): string {
  const dash = version.indexOf("-");
  return dash === -1 ? LATEST : version.slice(dash + 1).split(".")[0];
}

export function parsePendingChangesets({
  trailer,
}: {
  trailer: string;
}): number {
  const value = trailer.trim();
  if (!PENDING_CHANGESETS_RE.test(value)) {
    throw new Error(
      `HEAD has no ${PENDING_CHANGESETS_TRAILER} trailer, so the sync didn't push it.`
    );
  }
  return Number(value);
}

export function extractReleaseNotes({
  changelog,
  version,
}: {
  changelog: string;
  version: string;
}): string {
  const lines = changelog.split("\n");
  const start = lines.indexOf(`${VERSION_HEADING_PREFIX}${version}`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith(VERSION_HEADING_PREFIX)
  );
  const notes =
    start === -1
      ? ""
      : lines
          .slice(start + 1, end === -1 ? undefined : end)
          .join("\n")
          .trim();
  if (!notes) {
    throw new Error(`${CHANGELOG} has no notes for ${version}`);
  }
  return `${notes}\n`;
}

/**
  Reads the commit that npm's SLSA provenance says a version was built from.
 */
export function provenanceCommit({
  attestations,
}: {
  attestations: Attestations;
}): string | undefined {
  const payload = attestations.attestations.find(
    (attestation) => attestation.predicateType === SLSA_PROVENANCE_V1
  )?.bundle.dsseEnvelope.payload;
  if (!payload) {
    return undefined;
  }
  const statement: ProvenanceStatement = JSON.parse(
    Buffer.from(payload, "base64").toString("utf8")
  );
  return statement.predicate.buildDefinition.resolvedDependencies[0]?.digest
    .gitCommit;
}

/**
  Lists the package directories to release. Manual runs pack every package for the dry run. Pushes release nothing
  while changesets are pending, because the versions wouldn't match the code.
  Fails if this commit changes a version while changesets are pending, because nothing would ever release that version:
  the sync skipped the commit that versioned it, or a changeset merged alongside the version PR.
 */
export async function selectPackages({
  isPush,
  pendingChangesets,
  packages,
  previousVersions,
  services,
}: {
  isPush: boolean;
  pendingChangesets: number;
  packages: PackageInfo[];
  /** Versions at the mirror's previous commit, by package name. */
  previousVersions: Record<string, string>;
  services: ReleaseServices;
}): Promise<string[]> {
  if (!isPush) {
    return packages.map(({ dir }) => dir);
  }
  if (pendingChangesets > 0) {
    const stranded = packages
      .filter(
        ({ name, version }) =>
          previousVersions[name] !== undefined &&
          previousVersions[name] !== version
      )
      .map(({ name, version }) => `${name}@${version}`);
    if (stranded.length > 0) {
      throw new Error(
        `${stranded.join(
          ", "
        )} arrived with ${pendingChangesets} pending changesets, so it won't be released. The sync skipped the commit that versioned it, or a changeset merged alongside the version PR. Merge the next version PR to release these changes.`
      );
    }
    console.log(
      `The source commit has ${pendingChangesets} pending changesets, so its versions don't match its code. Nothing to release.`
    );
    return [];
  }
  const selected: string[] = [];
  for (const { dir, name, version } of packages) {
    const packument = await services.packument(name);
    if (!packument?.versions[version]) {
      console.log(`Releasing ${name}@${version}`);
      selected.push(dir);
    }
  }
  return selected;
}

/**
  Publishes a packed version unless npm has it, then tags and releases it on GitHub with its notes and SBOM.
  Safe to re-run: it skips what's done, and replaces a draft that a failed upload left.
  Never moves a dist-tag back, and only releases a version from the commit that published it, so its tag, SBOM, and
  provenance agree.
 */
export async function publishAndRelease({
  files,
  releaseDir,
  sha,
  services,
  semver,
}: {
  files: ReleaseFiles;
  releaseDir: string;
  sha: string;
  services: ReleaseServices;
  semver: Semver;
}): Promise<ReleaseOutcome> {
  const tag = `${files.name}@${files.version}`;
  const tagName = distTag({ version: files.version });
  const packument = await services.packument(files.name);
  const published = packument?.versions[files.version];

  if (published) {
    console.log(`${tag} is already on npm`);
  } else {
    const current = packument?.["dist-tags"][tagName];
    if (current && semver.gt(current, files.version)) {
      console.log(
        `::warning::Skipping ${tag}, because npm's ${tagName} tag is already on ${current}.`
      );
      return "older-than-dist-tag";
    }
    services.publish({
      tarball: path.join(releaseDir, files.tarball),
      distTag: tagName,
      dryRun: false,
    });
  }

  try {
    return await releaseOnGitHub({
      files,
      releaseDir,
      sha,
      services,
      tag,
      prerelease: tagName !== LATEST,
      published,
    });
  } catch (error) {
    throw new Error(
      `${tag} is on npm, but its GitHub release didn't finish. Use Re-run failed jobs: Re-run all jobs skips versions already on npm.`,
      { cause: error }
    );
  }
}

async function releaseOnGitHub({
  files,
  releaseDir,
  sha,
  services,
  tag,
  prerelease,
  published,
}: {
  files: ReleaseFiles;
  releaseDir: string;
  sha: string;
  services: ReleaseServices;
  tag: string;
  prerelease: boolean;
  /** npm's data for the version if it was on npm before this run. */
  published: Packument["versions"][string] | undefined;
}): Promise<ReleaseOutcome> {
  const state = services.releaseState(tag);
  if (state === "published") {
    console.log(`The ${tag} release already exists`);
    return "release-exists";
  }
  if (published) {
    const url = published.dist?.attestations?.url;
    const commit = url
      ? provenanceCommit({ attestations: await services.attestations(url) })
      : undefined;
    if (commit !== sha) {
      console.log(
        `::warning::${tag} was published from ${
          commit ?? "another commit"
        }. Re-run that commit's failed jobs to release it.`
      );
      return "published-by-another-commit";
    }
  }
  if (state === "draft") {
    services.deleteRelease(tag);
  }
  services.createRelease({
    tag,
    target: sha,
    prerelease,
    notesFile: path.join(releaseDir, files.notes),
    sbomFile: path.join(releaseDir, files.sbom),
  });
  return "released";
}

/**
  Publishes with `--dry-run` the packed versions that npm doesn't have. npm refuses a dry run of a published version.
 */
export async function dryRunPublish({
  manifest,
  releaseDir,
  services,
}: {
  manifest: ReleaseFiles[];
  releaseDir: string;
  services: ReleaseServices;
}) {
  for (const files of manifest) {
    const packument = await services.packument(files.name);
    if (packument?.versions[files.version]) {
      console.log(
        `${files.name}@${files.version} is already on npm, so it's packed but not dry-run published`
      );
      continue;
    }
    services.publish({
      tarball: path.join(releaseDir, files.tarball),
      distTag: distTag({ version: files.version }),
      dryRun: true,
    });
  }
}

function run(command: string, args: string[], cwd?: string) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function isReleaseNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "stderr" in error &&
    String(error.stderr).includes(RELEASE_NOT_FOUND)
  );
}

async function fetchJson<T>(url: string): Promise<T | undefined> {
  const response = await fetch(url);
  if (response.status === HTTP_NOT_FOUND) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.json() as Promise<T>;
}

const LIVE_SERVICES: ReleaseServices = {
  // Only a 404 means a package isn't on npm, so a registry outage can't make a published version look unpublished.
  // The registry's CDN caches package data for 5 minutes, so a unique query string reads it fresh after a publish.
  packument: (name) =>
    fetchJson<Packument>(
      `${REGISTRY_URL}/${name.replaceAll("/", "%2f")}?fresh=${Date.now()}`
    ),
  async attestations(url) {
    const attestations = await fetchJson<Attestations>(url);
    if (!attestations) {
      throw new Error(`${url} returned ${HTTP_NOT_FOUND}`);
    }
    return attestations;
  },
  publish({ tarball, distTag, dryRun }) {
    execFileSync(
      "npm",
      [
        "publish",
        tarball,
        "--tag",
        distTag,
        dryRun ? "--dry-run" : "--provenance",
      ],
      { stdio: "inherit" }
    );
  },
  releaseState(tag) {
    try {
      const isDraft = run("gh", [
        "release",
        "view",
        tag,
        "--json",
        "isDraft",
        "--jq",
        ".isDraft",
      ]).trim();
      return isDraft === "true" ? "draft" : "published";
    } catch (error) {
      if (isReleaseNotFound(error)) {
        return "missing";
      }
      throw error;
    }
  },
  deleteRelease(tag) {
    run("gh", ["release", "delete", tag, "--yes"]);
  },
  // gh creates the release as a draft, and publishes it once the SBOM uploads.
  createRelease({ tag, target, prerelease, notesFile, sbomFile }) {
    execFileSync(
      "gh",
      [
        "release",
        "create",
        tag,
        "--target",
        target,
        "--title",
        tag,
        // Two packages share this repository, so neither release is its latest.
        "--latest=false",
        ...(prerelease ? ["--prerelease"] : []),
        "--notes-file",
        notesFile,
        sbomFile,
      ],
      { stdio: "inherit" }
    );
  },
};

/**
  Loads the semver module that npm bundles, so versions compare as npm compares them without installing anything.
 */
export function loadNpmSemver(): Semver {
  const npmRoot = run("npm", ["root", "-g"]).trim();
  return createRequire(import.meta.url)(
    path.join(npmRoot, "npm", "node_modules", "semver")
  );
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readPackage(dir: string): PackageInfo {
  const { name, version } = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf8")
  );
  return { dir, name, version };
}

/**
  Reads the published packages' versions at HEAD~1, the mirror's previous sync. The first sync has none, and a package
  added since has none.
 */
export function readPreviousVersions({
  cwd,
}: {
  cwd: string;
}): Record<string, string> {
  const exists = (spec: string) => {
    try {
      run("git", ["cat-file", "-e", spec], cwd);
      return true;
    } catch {
      return false;
    }
  };
  if (!exists(PREVIOUS_COMMIT)) {
    return {};
  }
  return Object.fromEntries(
    PUBLISHED_PACKAGES.map((dir) => `${PREVIOUS_COMMIT}:${dir}/package.json`)
      .filter(exists)
      .map((spec) => {
        const { name, version } = JSON.parse(run("git", ["show", spec], cwd));
        return [name, version];
      })
  );
}

function readManifest(releaseDir: string): ReleaseFiles[] {
  return JSON.parse(readFileSync(path.join(releaseDir, MANIFEST), "utf8"));
}

function pack({ dirs, releaseDir }: { dirs: string[]; releaseDir: string }) {
  mkdirSync(releaseDir, { recursive: true });
  const manifest: ReleaseFiles[] = dirs.map((dir) => {
    const { name, version } = readPackage(dir);
    const basename = `${path.basename(dir)}-${version}`;
    const [{ filename }]: { filename: string }[] = JSON.parse(
      run("npm", [
        "pack",
        "--workspace",
        dir,
        "--pack-destination",
        releaseDir,
        "--json",
      ])
    );
    execFileSync("npm", ["run", "--silent", "sbom:generate"], {
      stdio: "inherit",
      env: { ...process.env, SBOM_PACKAGE: path.basename(dir) },
    });
    const files: ReleaseFiles = {
      name,
      version,
      tarball: filename,
      notes: `${basename}.md`,
      sbom: `${basename}.cdx.json`,
    };
    renameSync(GENERATED_SBOM, path.join(releaseDir, files.sbom));
    writeFileSync(
      path.join(releaseDir, files.notes),
      extractReleaseNotes({
        changelog: readFileSync(path.join(dir, CHANGELOG), "utf8"),
        version,
      })
    );
    return files;
  });
  writeFileSync(
    path.join(releaseDir, MANIFEST),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
}

async function main(command: string | undefined) {
  const releaseDir = path.join(
    requiredEnv("RUNNER_TEMP"),
    requiredEnv("RELEASE_ARTIFACT")
  );
  switch (command) {
    case "select": {
      const isPush = requiredEnv("GITHUB_EVENT_NAME") === PUSH_EVENT;
      const pendingChangesets = isPush
        ? parsePendingChangesets({
            trailer: run("git", [
              "log",
              "-1",
              `--format=%(trailers:key=${PENDING_CHANGESETS_TRAILER},valueonly)`,
            ]),
          })
        : 0;
      const dirs = await selectPackages({
        isPush,
        pendingChangesets,
        packages: PUBLISHED_PACKAGES.map(readPackage),
        previousVersions: isPush
          ? readPreviousVersions({ cwd: process.cwd() })
          : {},
        services: LIVE_SERVICES,
      });
      appendFileSync(
        requiredEnv("GITHUB_OUTPUT"),
        `packages=${dirs.join(" ")}\n`
      );
      return;
    }
    case "pack":
      pack({ dirs: requiredEnv("PACKAGES").split(" "), releaseDir });
      return;
    case "dry-run":
      await dryRunPublish({
        manifest: readManifest(releaseDir),
        releaseDir,
        services: LIVE_SERVICES,
      });
      return;
    case "publish": {
      const semver = loadNpmSemver();
      for (const files of readManifest(releaseDir)) {
        await publishAndRelease({
          files,
          releaseDir,
          sha: requiredEnv("GITHUB_SHA"),
          services: LIVE_SERVICES,
          semver,
        });
      }
      return;
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  try {
    await main(positionals[0]);
  } catch (error) {
    console.log(
      `::error::${error instanceof Error ? error.message : String(error)}`
    );
    throw error;
  }
}
