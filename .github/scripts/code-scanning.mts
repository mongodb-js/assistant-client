// Fails if CodeQL's results for $GITHUB_SHA include an alert that isn't dismissed, whatever its severity and even once a
// later commit fixes it. Compass's SBOM tooling checks a release's tagged commit the same way.
// Usage: node .github/scripts/code-scanning.mts
import { execFileSync } from "node:child_process";

const GITHUB_API_URL = "https://api.github.com/";
const DISMISSED = "dismissed";
const MAX_GH_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface Alert {
  state: string;
  html_url: string;
}

/**
  Code scanning's analyses and alerts for one commit.
 */
export interface CodeScanning {
  analysisIds(): string[];
  alertUrls(analysisId: string): string[];
  alert(url: string): Alert;
}

/**
  Lists the alerts of this commit's results that aren't dismissed. Fails if the commit has no analyses, such as while
  code scanning is off.
 */
export function findUndismissedAlerts({
  codeScanning,
}: {
  codeScanning: CodeScanning;
}): Alert[] {
  const analysisIds = codeScanning.analysisIds();
  if (analysisIds.length === 0) {
    throw new Error("Code scanning has no analyses for this commit.");
  }
  const urls = new Set(analysisIds.flatMap((id) => codeScanning.alertUrls(id)));
  return [...urls]
    .map((url) => codeScanning.alert(url))
    .filter((alert) => alert.state !== DISMISSED);
}

function ghApi(args: string[]): string {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    maxBuffer: MAX_GH_OUTPUT_BYTES,
  });
}

function lines(output: string): string[] {
  return output.split("\n").filter(Boolean);
}

function liveCodeScanning({
  repository,
  ref,
  sha,
}: {
  repository: string;
  ref: string;
  sha: string;
}): CodeScanning {
  return {
    analysisIds: () =>
      lines(
        ghApi([
          "--paginate",
          `repos/${repository}/code-scanning/analyses?ref=${encodeURIComponent(
            ref
          )}&per_page=100`,
          "--jq",
          `.[] | select(.commit_sha == "${sha}") | .id`,
        ])
      ),
    alertUrls: (analysisId) =>
      lines(
        ghApi([
          "-H",
          "Accept: application/sarif+json",
          `repos/${repository}/code-scanning/analyses/${analysisId}`,
          "--jq",
          '.runs[].results[]?.properties["github/alertUrl"] // empty',
        ])
      ),
    alert: (url) => JSON.parse(ghApi([url.replace(GITHUB_API_URL, "")])),
  };
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GITHUB_REF, GITHUB_SHA } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_REF || !GITHUB_SHA) {
    throw new Error(
      "GITHUB_REPOSITORY, GITHUB_REF, and GITHUB_SHA must be set"
    );
  }
  const alerts = findUndismissedAlerts({
    codeScanning: liveCodeScanning({
      repository: GITHUB_REPOSITORY,
      ref: GITHUB_REF,
      sha: GITHUB_SHA,
    }),
  });
  for (const alert of alerts) {
    console.log(`${alert.state} ${alert.html_url}`);
  }
  if (alerts.length > 0) {
    console.log(
      `::error::Code scanning alerts at ${GITHUB_SHA} that aren't dismissed block the release. Dismiss false positives with a reason; fix real ones in a later version.`
    );
    process.exit(1);
  }
}
