import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  distTag,
  dryRunPublish,
  extractReleaseNotes,
  loadNpmSemver,
  type Attestations,
  type Packument,
  parsePendingChangesets,
  provenanceCommit,
  publishAndRelease,
  readPreviousVersions,
  type ReleaseFiles,
  type ReleaseServices,
  type ReleaseState,
  selectPackages,
} from "./release.mts";

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
const ATTESTATIONS_URL = "https://registry.npmjs.org/-/npm/v1/attestations/x";
const RE_RUN_RE = /Use Re-run failed jobs/;
const NO_NOTES_RE = /has no notes for 1\.1\.0/;
const NO_TRAILER_RE = /no Pending-Changesets trailer/;
const STRANDED_RE =
  /@mongodb-js\/assistant-ui@1\.1\.0 arrived with 1 pending changesets/;
const SEMVER = loadNpmSemver();

function attestationsFrom(commit: string): Attestations {
  const statement = {
    predicate: {
      buildDefinition: {
        resolvedDependencies: [{ digest: { gitCommit: commit } }],
      },
    },
  };
  return {
    attestations: [
      {
        predicateType:
          "https://github.com/npm/attestation/tree/main/specs/publish/v0.1",
        bundle: { dsseEnvelope: { payload: "" } },
      },
      {
        predicateType: SLSA_PROVENANCE_V1,
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
          },
        },
      },
    ],
  };
}

function packument({
  versions = {},
  distTags = {},
}: {
  versions?: Record<string, string | undefined>;
  distTags?: Record<string, string>;
}): Packument {
  return {
    "dist-tags": distTags,
    versions: Object.fromEntries(
      Object.entries(versions).map(([version, commit]) => [
        version,
        commit ? { dist: { attestations: { url: ATTESTATIONS_URL } } } : {},
      ])
    ),
  };
}

function fakeServices({
  registry,
  provenance = SHA,
  releaseState = "missing",
  failing,
}: {
  registry?: Packument;
  provenance?: string;
  releaseState?: ReleaseState;
  failing?: keyof ReleaseServices;
}) {
  const calls: string[] = [];
  const services: ReleaseServices = {
    packument: async () => registry,
    attestations: async () => attestationsFrom(provenance),
    publish: ({ tarball, distTag, dryRun }) => {
      calls.push(
        `publish ${path.basename(tarball)} --tag ${distTag}${
          dryRun ? " --dry-run" : ""
        }`
      );
    },
    releaseState: () => releaseState,
    deleteRelease: (tag) => {
      calls.push(`delete ${tag}`);
    },
    createRelease: ({ tag, target, prerelease, notesFile, sbomFile }) => {
      calls.push(
        `release ${tag} at ${target}${
          prerelease ? " (prerelease)" : ""
        } with ${path.basename(notesFile)}, ${path.basename(sbomFile)}`
      );
    },
  };
  if (failing) {
    services[failing] = () => {
      throw new Error(`${failing} failed`);
    };
  }
  return { services, calls };
}

function releaseFiles(version: string): ReleaseFiles {
  return {
    name: "@mongodb-js/assistant-sdk",
    version,
    tarball: `mongodb-js-assistant-sdk-${version}.tgz`,
    notes: `assistant-sdk-${version}.md`,
    sbom: `assistant-sdk-${version}.cdx.json`,
  };
}

async function release({
  version,
  ...fake
}: { version: string } & Parameters<typeof fakeServices>[0]) {
  const { services, calls } = fakeServices(fake);
  const outcome = await publishAndRelease({
    files: releaseFiles(version),
    releaseDir: "/release",
    sha: SHA,
    services,
    semver: SEMVER,
  });
  return { outcome, calls };
}

describe("distTag", () => {
  it("uses latest for a release and the prerelease identifier otherwise", () => {
    assert.equal(distTag({ version: "1.2.3" }), "latest");
    assert.equal(distTag({ version: "1.0.0-next.0" }), "next");
    assert.equal(distTag({ version: "2.0.0-rc-1.4" }), "rc-1");
  });
});

describe("parsePendingChangesets", () => {
  it("reads the trailer", () => {
    assert.equal(parsePendingChangesets({ trailer: "0\n" }), 0);
    assert.equal(parsePendingChangesets({ trailer: "2" }), 2);
  });

  it("fails without the trailer", () => {
    assert.throws(
      () => parsePendingChangesets({ trailer: "\n" }),
      NO_TRAILER_RE
    );
  });
});

describe("extractReleaseNotes", () => {
  const changelog = [
    "# @mongodb-js/assistant-sdk",
    "",
    "## 1.1.0",
    "",
    "### Minor Changes",
    "",
    "- abc123: Add a thing",
    "",
    "## 1.0.0",
    "",
    "- def456: First",
    "",
  ].join("\n");

  it("returns one version's section", () => {
    assert.equal(
      extractReleaseNotes({ changelog, version: "1.1.0" }),
      "### Minor Changes\n\n- abc123: Add a thing\n"
    );
    assert.equal(
      extractReleaseNotes({ changelog, version: "1.0.0" }),
      "- def456: First\n"
    );
  });

  it("fails when the version has no notes", () => {
    assert.throws(
      () =>
        extractReleaseNotes({
          changelog: "## 1.1.0\n\n## 1.0.0\n",
          version: "1.1.0",
        }),
      NO_NOTES_RE
    );
    assert.throws(
      () =>
        extractReleaseNotes({ changelog: "## 1.0.0\n- x\n", version: "1.1.0" }),
      NO_NOTES_RE
    );
  });
});

describe("provenanceCommit", () => {
  it("reads the commit from the SLSA provenance", () => {
    assert.equal(
      provenanceCommit({ attestations: attestationsFrom(SHA) }),
      SHA
    );
  });

  it("returns undefined without SLSA provenance", () => {
    assert.equal(
      provenanceCommit({ attestations: { attestations: [] } }),
      undefined
    );
  });
});

describe("selectPackages", () => {
  const packages = [
    {
      dir: "packages/assistant-sdk",
      name: "@mongodb-js/assistant-sdk",
      version: "1.0.0",
    },
    {
      dir: "packages/assistant-ui",
      name: "@mongodb-js/assistant-ui",
      version: "1.1.0",
    },
  ];
  const previousVersions = {
    "@mongodb-js/assistant-sdk": "1.0.0",
    "@mongodb-js/assistant-ui": "1.1.0",
  };
  const { services } = fakeServices({
    registry: packument({ versions: { "1.0.0": SHA } }),
  });

  it("selects every package on a manual run", async () => {
    assert.deepEqual(
      await selectPackages({
        isPush: false,
        pendingChangesets: 3,
        packages,
        previousVersions: {},
        services,
      }),
      ["packages/assistant-sdk", "packages/assistant-ui"]
    );
  });

  it("selects nothing while changesets are pending", async () => {
    assert.deepEqual(
      await selectPackages({
        isPush: true,
        pendingChangesets: 1,
        packages,
        previousVersions,
        services,
      }),
      []
    );
  });

  it("fails when a version arrives while changesets are pending", async () => {
    await assert.rejects(
      selectPackages({
        isPush: true,
        pendingChangesets: 1,
        packages,
        previousVersions: {
          ...previousVersions,
          "@mongodb-js/assistant-ui": "1.0.0",
        },
        services,
      }),
      STRANDED_RE
    );
  });

  it("allows pending changesets on the first sync", async () => {
    assert.deepEqual(
      await selectPackages({
        isPush: true,
        pendingChangesets: 1,
        packages,
        previousVersions: {},
        services,
      }),
      []
    );
  });

  it("selects versions npm doesn't have", async () => {
    assert.deepEqual(
      await selectPackages({
        isPush: true,
        pendingChangesets: 0,
        packages,
        previousVersions: {
          ...previousVersions,
          "@mongodb-js/assistant-ui": "1.0.0",
        },
        services,
      }),
      ["packages/assistant-ui"]
    );
  });
});

describe("readPreviousVersions", () => {
  function gitRepo(): string {
    const cwd = mkdtempSync(path.join(tmpdir(), "release-test-"));
    git(cwd, "init", "--quiet");
    return cwd;
  }

  function git(cwd: string, ...args: string[]) {
    execFileSync("git", args, { cwd, stdio: "ignore" });
  }

  function commitPackage({
    cwd,
    dir,
    name,
    version,
  }: {
    cwd: string;
    dir: string;
    name: string;
    version: string;
  }) {
    mkdirSync(path.join(cwd, dir), { recursive: true });
    writeFileSync(
      path.join(cwd, dir, "package.json"),
      JSON.stringify({ name, version })
    );
    git(cwd, "add", ".");
    git(
      cwd,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "-m",
      `${name}@${version}`
    );
  }

  it("has no versions on the first sync", (t) => {
    const cwd = gitRepo();
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    commitPackage({
      cwd,
      dir: "packages/assistant-sdk",
      name: "@mongodb-js/assistant-sdk",
      version: "1.0.0",
    });

    assert.deepEqual(readPreviousVersions({ cwd }), {});
  });

  it("skips a package that the previous sync didn't have", (t) => {
    const cwd = gitRepo();
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    commitPackage({
      cwd,
      dir: "packages/assistant-sdk",
      name: "@mongodb-js/assistant-sdk",
      version: "1.0.0",
    });
    commitPackage({
      cwd,
      dir: "packages/assistant-ui",
      name: "@mongodb-js/assistant-ui",
      version: "1.0.0",
    });

    assert.deepEqual(readPreviousVersions({ cwd }), {
      "@mongodb-js/assistant-sdk": "1.0.0",
    });
  });
});

describe("publishAndRelease", () => {
  it("publishes a new version and releases it", async () => {
    assert.deepEqual(
      await release({
        version: "1.1.0",
        registry: packument({
          versions: { "1.0.0": SHA },
          distTags: { latest: "1.0.0" },
        }),
      }),
      {
        outcome: "released",
        calls: [
          "publish mongodb-js-assistant-sdk-1.1.0.tgz --tag latest",
          "release @mongodb-js/assistant-sdk@1.1.0 at " +
            `${SHA} with assistant-sdk-1.1.0.md, assistant-sdk-1.1.0.cdx.json`,
        ],
      }
    );
  });

  it("publishes the first version of a package", async () => {
    const { outcome, calls } = await release({ version: "1.0.0" });
    assert.equal(outcome, "released");
    assert.equal(
      calls[0],
      "publish mongodb-js-assistant-sdk-1.0.0.tgz --tag latest"
    );
  });

  it("publishes a prerelease under its identifier", async () => {
    assert.deepEqual(await release({ version: "1.0.0-next.0" }), {
      outcome: "released",
      calls: [
        "publish mongodb-js-assistant-sdk-1.0.0-next.0.tgz --tag next",
        `release @mongodb-js/assistant-sdk@1.0.0-next.0 at ${SHA} (prerelease) with ` +
          "assistant-sdk-1.0.0-next.0.md, assistant-sdk-1.0.0-next.0.cdx.json",
      ],
    });
  });

  it("never moves a dist-tag back", async () => {
    assert.deepEqual(
      await release({
        version: "1.0.0-next.10a",
        registry: packument({
          distTags: { next: "1.0.0-next.2a", latest: "0.9.0" },
        }),
      }),
      { outcome: "older-than-dist-tag", calls: [] }
    );
    assert.deepEqual(
      await release({
        version: "1.0.1",
        registry: packument({ distTags: { latest: "1.1.0" } }),
      }),
      { outcome: "older-than-dist-tag", calls: [] }
    );
  });

  it("does nothing once the version is published and released", async () => {
    assert.deepEqual(
      await release({
        version: "1.0.0",
        registry: packument({ versions: { "1.0.0": SHA } }),
        releaseState: "published",
      }),
      { outcome: "release-exists", calls: [] }
    );
  });

  it("releases a version this commit published", async () => {
    const { outcome, calls } = await release({
      version: "1.0.0",
      registry: packument({ versions: { "1.0.0": SHA } }),
    });
    assert.equal(outcome, "released");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith("release @mongodb-js/assistant-sdk@1.0.0"));
  });

  it("leaves a version another commit published to that commit", async () => {
    assert.deepEqual(
      await release({
        version: "1.0.0",
        registry: packument({ versions: { "1.0.0": OTHER_SHA } }),
        provenance: OTHER_SHA,
      }),
      { outcome: "published-by-another-commit", calls: [] }
    );
  });

  it("leaves a version published without provenance", async () => {
    assert.deepEqual(
      await release({
        version: "1.0.0",
        registry: packument({ versions: { "1.0.0": undefined } }),
      }),
      { outcome: "published-by-another-commit", calls: [] }
    );
  });

  it("replaces a draft a failed upload left", async () => {
    const { outcome, calls } = await release({
      version: "1.0.0",
      registry: packument({ versions: { "1.0.0": SHA } }),
      releaseState: "draft",
    });
    assert.equal(outcome, "released");
    assert.equal(calls[0], "delete @mongodb-js/assistant-sdk@1.0.0");
    assert.ok(calls[1].startsWith("release @mongodb-js/assistant-sdk@1.0.0"));
  });

  it("points at Re-run failed jobs when a GitHub step fails after publishing", async () => {
    await assert.rejects(
      release({ version: "1.1.0", failing: "releaseState" }),
      RE_RUN_RE
    );
    await assert.rejects(
      release({
        version: "1.1.0",
        releaseState: "draft",
        failing: "deleteRelease",
      }),
      RE_RUN_RE
    );
    await assert.rejects(
      release({ version: "1.1.0", failing: "createRelease" }),
      RE_RUN_RE
    );
  });

  it("points at Re-run failed jobs when it can't read a published version's provenance", async () => {
    await assert.rejects(
      release({
        version: "1.0.0",
        registry: packument({ versions: { "1.0.0": SHA } }),
        failing: "attestations",
      }),
      RE_RUN_RE
    );
  });
});

describe("dryRunPublish", () => {
  it("dry-runs the versions npm doesn't have, with their dist-tag", async () => {
    const { services, calls } = fakeServices({
      registry: packument({ versions: { "1.0.0": SHA } }),
    });
    await dryRunPublish({
      manifest: [releaseFiles("1.0.0"), releaseFiles("1.1.0-next.0")],
      releaseDir: "/release",
      services,
    });
    assert.deepEqual(calls, [
      "publish mongodb-js-assistant-sdk-1.1.0-next.0.tgz --tag next --dry-run",
    ]);
  });
});
