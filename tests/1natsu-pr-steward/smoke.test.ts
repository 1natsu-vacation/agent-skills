import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const WATCH_PR_SOURCE_DIR = path.resolve(
  import.meta.dir,
  "../../skills/1natsu-pr-steward/scripts/watch-pr",
);

function createFakeGh(
  binDir: string,
  stateFile: string,
  logFile: string,
): void {
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const scenario = process.env.FAKE_GH_SCENARIO || "ready";
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + "\\n");

if (args[0] === "pr" && args[1] === "view") {
  if (scenario === "auth-fail") {
    process.stderr.write("HTTP 401: Bad credentials\\n");
    process.exit(1);
  }
  const host = scenario === "ghes-wait-then-ready" ? "ghe.example.com" : "github.com";
  const facts = {
    number: 76,
    url: "https://" + host + "/owner/repo/pull/76",
    state: scenario === "merged" ? "MERGED" : scenario === "closed" ? "CLOSED" : "OPEN",
    isDraft: scenario === "draft",
    mergeable: scenario === "conflict" ? "CONFLICTING" : "MERGEABLE",
    mergeStateStatus: scenario === "conflict" ? "DIRTY" : scenario === "draft" ? "DRAFT" : "CLEAN",
    reviewDecision: "",
    baseRefOid: "base",
    potentialMergeCommit: null,
    headRefOid: "deadbeef1234",
    headRefName: "feat/cjs-smoke",
    baseRefName: "main",
    author: { login: "alice", is_bot: false },
    mergedAt: scenario === "merged" ? "2026-12-08T00:00:00Z" : null,
    headRepository: { name: "repo" },
    headRepositoryOwner: { login: "owner" },
  };
  process.stdout.write(JSON.stringify(facts) + "\\n");
  process.exit(0);
}

if (args[0] === "api" && args[1] === "user") {
  if (scenario === "user-403") {
    process.stderr.write("gh: Resource not accessible by integration\\n");
    process.exit(1);
  }
  const login = scenario === "not-author" ? "bob" : "alice";
  process.stdout.write(JSON.stringify({ login }) + "\\n");
  process.exit(0);
}

if (args[0] === "api" && args[1] === "graphql") {
  const joined = args.join(" ");
  if (joined.includes("ReviewThreads")) {
    let nodes = [];
    if (scenario === "thread") {
      nodes = [{
        id: "PRRT_1",
        isResolved: false,
        isOutdated: false,
        path: "src/app.ts",
        line: 12,
        comments: {
          totalCount: 1,
          nodes: [{ body: "fix bug", createdAt: "2026-12-08T00:00:00Z", authorAssociation: "MEMBER", author: { __typename: "User", login: "bob" } }],
        },
        lastComments: {
          nodes: [{ body: "fix bug", createdAt: "2026-12-08T00:00:00Z", authorAssociation: "MEMBER", author: { __typename: "User", login: "bob" } }],
        },
      }];
    } else if (scenario === "awaiting-resolution") {
      nodes = [{
        id: "PRRT_bot_replied",
        isResolved: false,
        isOutdated: false,
        path: "src/app.ts",
        line: 12,
        comments: {
          totalCount: 2,
          nodes: [{ body: "fix bug", createdAt: "2026-12-08T00:00:00Z", authorAssociation: "NONE", author: { __typename: "Bot", login: "coderabbitai" } }],
        },
        lastComments: {
          nodes: [{ body: "fixed in abc", createdAt: "2026-12-08T00:05:00Z", authorAssociation: "OWNER", author: { __typename: "User", login: "alice" } }],
        },
      }];
    }
    process.stdout.write(JSON.stringify({
      data: { repository: { pullRequest: { reviews: { totalCount: 1 }, comments: { totalCount: 0 }, reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } }
    }) + "\\n");
    process.exit(0);
  }
  if (joined.includes("CheckRollup")) {
    let checkStatus = "COMPLETED";
    let conclusion = "SUCCESS";
    let rollupState = "SUCCESS";
    if (scenario === "wait-then-ready" || scenario === "ghes-wait-then-ready" || scenario === "always-pending") {
      const count = fs.existsSync(${JSON.stringify(stateFile)})
        ? Number(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"))
        : 0;
      fs.writeFileSync(${JSON.stringify(stateFile)}, String(count + 1));
      if (count < 2 || scenario === "always-pending") {
        checkStatus = "IN_PROGRESS";
        conclusion = null;
        rollupState = "PENDING";
      }
    }
    const nodes = [{
      __typename: "CheckRun", id: "c", isRequired: false, name: "review",
      status: checkStatus, conclusion, detailsUrl: "https://github.com/owner/repo/runs/1", title: "OK",
    }];
    if (scenario === "wait-then-ready" || scenario === "always-pending") {
      rollupState = "FAILURE";
      nodes.unshift({
        __typename: "CheckRun", id: "scan", isRequired: false, name: "Analyze",
        status: "COMPLETED", conclusion: "CANCELLED",
      });
    }
    process.stdout.write(JSON.stringify({
      data: {
        repository: {
          object: {
            statusCheckRollup: {
              state: rollupState,
              contexts: {
                totalCount: nodes.length, checkRunCount: nodes.length, statusContextCount: 0,
                checkRunCountsByState: null, statusContextCountsByState: null,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes,
              },
            },
          },
        },
      },
    }) + "\\n");
    process.exit(0);
  }
}
process.stderr.write("unexpected gh args: " + args.join(" ") + "\\n");
process.exit(2);
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

function readCalls(logFile: string): string[][] {
  return readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as string[]);
}

describe("isolated CommonJS package smoke (Node & Bun)", () => {
  for (const runtime of ["node", "bun"] as const) {
    it(`executes copied .mts bundle under type=commonjs with ${runtime} across exit codes 0,2,3,4,5,7,64 and GHES`, () => {
      const workDir = mkdtempSync(
        path.join(tmpdir(), `watch-pr-cjs-${runtime}-`),
      );
      const binDir = mkdtempSync(
        path.join(tmpdir(), `watch-pr-bin-${runtime}-`),
      );
      try {
        writeFileSync(
          path.join(workDir, "package.json"),
          JSON.stringify({
            name: "cjs-consumer",
            private: true,
            type: "commonjs",
          }),
        );
        const copiedDir = path.join(workDir, "vendor", "watch-pr");
        cpSync(WATCH_PR_SOURCE_DIR, copiedDir, { recursive: true });
        const copiedEntry = path.join(copiedDir, "watch-pr.mts");
        const stateFile = path.join(binDir, "poll-count.txt");
        const logFile = path.join(binDir, "gh-calls.jsonl");
        createFakeGh(binDir, stateFile, logFile);

        const run = (argv: readonly string[], scenario = "ready") => {
          rmSync(stateFile, { force: true });
          rmSync(logFile, { force: true });
          return spawnSync(runtime, [copiedEntry, ...argv], {
            cwd: workDir,
            encoding: "utf8",
            timeout: 15_000,
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH ?? ""}`,
              FAKE_GH_SCENARIO: scenario,
            },
          });
        };

        const help = run(["--help"]);
        expect(help.error).toBeUndefined();
        expect(help.status).toBe(0);
        expect(help.stdout).toContain("Usage: watch-pr.mts");

        const bad = run(["--repo", "owner/repo"]);
        expect(bad.status).toBe(64);
        expect(bad.stdout).toBe("");
        expect(bad.stderr).toContain("--repo requires --pr");

        const once = run(["--once", "--pr", "76"]);
        expect(once.status).toBe(0);
        const onceJson = JSON.parse(once.stdout);
        expect(onceJson).toMatchObject({
          schemaVersion: 3,
          kind: "READY",
          mode: "once",
          terminal: true,
          exitCode: 0,
          pr: {
            headRepo: { host: "github.com", owner: "owner", repo: "repo" },
          },
          reasons: [],
        });
        expect("outcome" in onceJson).toBe(false);

        const onceWaiting = run(["--once", "--pr", "76"], "always-pending");
        expect(onceWaiting.status).toBe(6);
        expect(JSON.parse(onceWaiting.stdout)).toMatchObject({
          schemaVersion: 3,
          kind: "WAITING",
          mode: "once",
          terminal: true,
          exitCode: 6,
          reasons: ["checks:pending"],
        });
        expect(JSON.parse(onceWaiting.stdout).tracks.checks).toMatchObject({
          pending: [{ name: "review" }],
          cancelled: [{ name: "Analyze", requirement: "optional" }],
        });
        const onceCalls = readCalls(logFile);
        expect(
          onceCalls
            .filter((a) => a[0] === "api")
            .every((a) => {
              const hostFlagIdx = a.indexOf("--hostname");
              return hostFlagIdx !== -1 && a[hostFlagIdx + 1] === "github.com";
            }),
        ).toBe(true);
        expect(
          onceCalls.filter((a) => a[0] === "api" && a[1] === "user"),
        ).toHaveLength(1);

        const oncePretty = run(["--once", "--pr", "76", "--pretty"]);
        expect(oncePretty.status).toBe(0);
        expect(oncePretty.stdout).toContain(
          "| [#76](https://github.com/owner/repo/pull/76) |",
        );

        const watch = run(
          ["--watch", "--pr", "76", "--interval", "0.05"],
          "wait-then-ready",
        );
        expect(watch.status).toBe(0);
        const events = watch.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(readFileSync(stateFile, "utf8")).toBe("4");
        expect(events.map((e) => [e.sequence, e.kind])).toEqual([
          [1, "WAITING"],
          [2, "READY"],
        ]);
        expect(
          readCalls(logFile).filter((a) => a[0] === "api" && a[1] === "user"),
        ).toHaveLength(1);

        expect(events[1].tracks.checks).toMatchObject({
          pending: [],
          cancelled: [{ name: "Analyze", requirement: "optional" }],
        });
        const ghesWatch = run(
          [
            "--watch",
            "--pr",
            "76",
            "-R",
            "ghe.example.com/owner/repo",
            "--interval",
            "0.05",
          ],
          "ghes-wait-then-ready",
        );
        expect(ghesWatch.status).toBe(0);
        const ghesCalls = readCalls(logFile);
        const ghesApiCalls = ghesCalls.filter((a) => a[0] === "api");
        expect(ghesApiCalls.length).toBeGreaterThanOrEqual(5);
        expect(
          ghesApiCalls.every((a) => {
            const hostFlagIdx = a.indexOf("--hostname");
            return (
              hostFlagIdx !== -1 && a[hostFlagIdx + 1] === "ghe.example.com"
            );
          }),
        ).toBe(true);
        expect(
          ghesCalls.filter((a) => a[0] === "api" && a[1] === "user"),
        ).toHaveLength(1);

        expect(run(["--watch", "--pr", "76"], "merged").status).toBe(0);
        expect(run(["--watch", "--pr", "76"], "conflict").status).toBe(2);
        expect(run(["--watch", "--pr", "76"], "thread").status).toBe(2);
        expect(
          run(["--watch", "--pr", "76"], "awaiting-resolution").status,
        ).toBe(3);
        expect(run(["--watch", "--pr", "76"], "draft").status).toBe(3);
        expect(run(["--watch", "--pr", "76"], "not-author").status).toBe(3);
        expect(run(["--watch", "--pr", "76"], "user-403").status).toBe(3);
        expect(run(["--watch", "--pr", "76"], "closed").status).toBe(4);
        expect(
          run(
            ["--watch", "--pr", "76", "--timeout", "0.05", "--interval", "0.5"],
            "always-pending",
          ).status,
        ).toBe(5);
        expect(run(["--once", "--pr", "76"], "auth-fail").status).toBe(7);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
        rmSync(binDir, { recursive: true, force: true });
      }
    }, 160_000);
  }
});
