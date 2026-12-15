import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Alert, findUndismissedAlerts } from "./code-scanning.mts";

const NO_ANALYSES_RE = /no analyses/;

function codeScanning({
  analyses,
  alerts,
}: {
  analyses: Record<string, string[]>;
  alerts: Record<string, Alert>;
}) {
  const fetched: string[] = [];
  return {
    fetched,
    codeScanning: {
      analysisIds: () => Object.keys(analyses),
      alertUrls: (id: string) => analyses[id],
      alert: (url: string) => {
        fetched.push(url);
        return alerts[url];
      },
    },
  };
}

describe("findUndismissedAlerts", () => {
  it("fails when the commit has no analyses", () => {
    assert.throws(
      () => findUndismissedAlerts(codeScanning({ analyses: {}, alerts: {} })),
      NO_ANALYSES_RE
    );
  });

  it("passes when every alert is dismissed", () => {
    assert.deepEqual(
      findUndismissedAlerts(
        codeScanning({
          analyses: { "1": ["alerts/1"], "2": [] },
          alerts: { "alerts/1": { state: "dismissed", html_url: "1" } },
        })
      ),
      []
    );
  });

  it("returns open and fixed alerts, checking each once", () => {
    const { codeScanning: scanning, fetched } = codeScanning({
      analyses: {
        "1": ["alerts/1", "alerts/2"],
        "2": ["alerts/2", "alerts/3"],
      },
      alerts: {
        "alerts/1": { state: "open", html_url: "1" },
        "alerts/2": { state: "dismissed", html_url: "2" },
        "alerts/3": { state: "fixed", html_url: "3" },
      },
    });
    assert.deepEqual(findUndismissedAlerts({ codeScanning: scanning }), [
      { state: "open", html_url: "1" },
      { state: "fixed", html_url: "3" },
    ]);
    assert.deepEqual(fetched, ["alerts/1", "alerts/2", "alerts/3"]);
  });
});
