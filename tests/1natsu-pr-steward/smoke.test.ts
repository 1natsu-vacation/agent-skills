import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const WATCH_PR_SOURCE_DIR = path.resolve(
  import.meta.dir,
  "../../skills/1natsu-pr-steward/scripts/watch-pr"
);

function createFakeGh(binDir: string, stateFile: string, logFile: string): void {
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
  const host = scenario === "ghes-wait-then-ready" || scenario === "ghes-collab-wait-then-ready" ? "ghe.example.com" : "github.com";
  const facts = {
    number: 76,
    url: "https://" + host + "/owner/repo/pull/76",
    state: scenario === "merged" ? "MERGED" : "OPEN",
    isDraft: scenario === "draft",
    mergeable: scenario === "conflict" ? "CONFLICTING" : "MERGEABLE",
    mergeStateStatus: scenario === "conflict" ? "DIRTY" : scenario === "draft" ? "DRAFT" : "CLEAN",
    reviewDecision: "",
    headRefOid: "deadbeef1234",
    headRefName: "feat/cjs-smoke",
    baseRefName: "main",
    author: { login: "alice", is_bot: false },
    mergedAt: scenario === "merged" ? "2026-12-08T00:00:00Z" : null,
  };
  process.stdout.write(JSON.stringify(facts) + "\\n");
  process.exit(0);
}

if (args[0] === "api" && args[1] === "user") {
  if (scenario === "collab-user-403") {
    process.stderr.write("gh: Resource not accessible by integration\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ login: "bob" }) + "\\n");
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
    } else if (
      scenario === "collab-wait-then-ready" ||
      scenario === "ghes-collab-wait-then-ready" ||
      scenario === "collab-third-party-thread" ||
      scenario === "collab-user-403"
    ) {
      const replier = scenario === "collab-third-party-thread" ? "carol" : "bob";
      nodes = [{
        id: "PRRT_bot_collab",
        isResolved: false,
        isOutdated: false,
        path: "src/app.ts",
        line: 12,
        comments: {
          totalCount: 2,
          nodes: [{ body: "fix bug", createdAt: "2026-12-08T00:00:00Z", authorAssociation: "NONE", author: { __typename: "Bot", login: "coderabbitai" } }],
        },
        lastComments: {
          nodes: [{ body: "fixed in abc", createdAt: "2026-12-08T00:05:00Z", authorAssociation: "COLLABORATOR", author: { __typename: "User", login: replier } }],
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
    if (
      scenario === "wait-then-ready" ||
      scenario === "ghes-wait-then-ready" ||
      scenario === "collab-wait-then-ready" ||
      scenario === "ghes-collab-wait-then-ready"
    ) {
      const count = fs.existsSync(${JSON.stringify(stateFile)})
        ? Number(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"))
        : 0;
      fs.writeFileSync(${JSON.stringify(stateFile)}, String(count + 1));
      if (count === 0) {
        checkStatus = "IN_PROGRESS";
        conclusion = null;
        rollupState = "PENDING";
      }
    }
    process.stdout.write(JSON.stringify({
      data: {
        repository: {
          object: {
            statusCheckRollup: {
              state: rollupState,
              contexts: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ __typename: "CheckRun", name: "ci", status: checkStatus, conclusion, detailsUrl: "https://github.com/owner/repo/runs/1", title: "OK" }],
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

describe("isolated CommonJS package smoke (Node & Bun)", () => {
  for (const runtime of ["node", "bun"] as const) {
    it(`executes copied .mts bundle under type=commonjs with ${runtime}`, () => {
      const workDir = mkdtempSync(path.join(tmpdir(), `watch-pr-cjs-${runtime}-`));
      const binDir = mkdtempSync(path.join(tmpdir(), `watch-pr-bin-${runtime}-`));
      try {
        writeFileSync(
          path.join(workDir, "package.json"),
          JSON.stringify({ name: "cjs-consumer", private: true, type: "commonjs" })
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
        expect(JSON.parse(once.stdout)).toMatchObject({
          kind: "SNAPSHOT",
          mode: "once",
          exitCode: 0,
          decision: { kind: "ready" },
        });
        const ghCalls = require("node:fs")
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l: string) => JSON.parse(l) as string[]);
        expect(ghCalls.filter((a: string[]) => a[0] === "api").every((a: string[]) => !a.includes("--hostname"))).toBe(true);
        expect(ghCalls.filter((a: string[]) => a[0] === "api" && a[1] === "user")).toHaveLength(0);

        const oncePretty = run(["--once", "--pr", "76", "--pretty"]);
        expect(oncePretty.status).toBe(0);
        expect(oncePretty.stdout).toContain("| [#76](https://github.com/owner/repo/pull/76) |");

        const watch = run(["--watch", "--pr", "76", "--interval", "0.05"], "wait-then-ready");
        expect(watch.status).toBe(0);
        const events = watch.stdout.trim().split("\n").map((line) => JSON.parse(line));
        expect(events.map((e) => e.kind)).toEqual(["WAITING", "READY"]);

        const ghesWatch = run(["--watch", "--pr", "76", "-R", "ghe.example.com/owner/repo", "--interval", "0.05"], "ghes-wait-then-ready");
        expect(ghesWatch.status).toBe(0);
        const ghesCalls = require("node:fs")
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l: string) => JSON.parse(l) as string[]);
        const ghesApiCalls = ghesCalls.filter((a: string[]) => a[0] === "api");
        expect(ghesApiCalls.length).toBeGreaterThanOrEqual(4);
        expect(
          ghesApiCalls.every((a: string[]) => {
            const hostFlagIdx = a.indexOf("--hostname");
            return hostFlagIdx !== -1 && a[hostFlagIdx + 1] === "ghe.example.com";
          })
        ).toBe(true);
        const ghesViewCalls = ghesCalls.filter((a: string[]) => a[0] === "pr" && a[1] === "view");
        expect(ghesViewCalls).toHaveLength(2);
        expect(ghesViewCalls[1]).toContain("ghe.example.com/owner/repo");

        expect(run(["--watch", "--pr", "76"], "conflict").status).toBe(2);
        expect(run(["--watch", "--pr", "76"], "thread").status).toBe(3);
        const threadCalls = require("node:fs")
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l: string) => JSON.parse(l) as string[]);
        expect(threadCalls.filter((a: string[]) => a[0] === "api" && a[1] === "user")).toHaveLength(0);

        const collabWatch = run(["--watch", "--pr", "76", "--interval", "0.05"], "collab-wait-then-ready");
        expect(collabWatch.status).toBe(0);
        const collabEvents = collabWatch.stdout.trim().split("\n").map((line) => JSON.parse(line));
        expect(collabEvents.map((e) => e.kind)).toEqual(["WAITING", "READY"]);
        const collabCalls = require("node:fs")
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l: string) => JSON.parse(l) as string[]);
        expect(collabCalls.filter((a: string[]) => a[0] === "api" && a[1] === "user")).toHaveLength(1);

        const ghesCollabWatch = run(["--watch", "--pr", "76", "-R", "ghe.example.com/owner/repo", "--interval", "0.05"], "ghes-collab-wait-then-ready");
        expect(ghesCollabWatch.status).toBe(0);
        const ghesCollabCalls = require("node:fs")
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l: string) => JSON.parse(l) as string[]);
        const ghesUserCalls = ghesCollabCalls.filter((a: string[]) => a[0] === "api" && a[1] === "user");
        expect(ghesUserCalls).toHaveLength(1);
        expect(ghesUserCalls[0]).toContain("--hostname");
        expect(ghesUserCalls[0]).toContain("ghe.example.com");

        const thirdPartyRes = run(["--watch", "--pr", "76"], "collab-third-party-thread");
        expect(thirdPartyRes.status).toBe(6);
        expect(JSON.parse(thirdPartyRes.stdout)).toMatchObject({
          kind: "BLOCKER",
          exitCode: 6,
          blocker: {
            kind: "merge-gate",
            reason: "bot-thread-handoff",
            threads: [{ humanHoldReason: "third-party-reply" }],
          },
        });

        const user403Res = run(["--watch", "--pr", "76"], "collab-user-403");
        expect(user403Res.status).toBe(6);
        expect(JSON.parse(user403Res.stdout)).toMatchObject({
          kind: "BLOCKER",
          exitCode: 6,
          blocker: {
            kind: "merge-gate",
            reason: "bot-thread-handoff",
            threads: [{ humanHoldReason: "actor-unavailable" }],
          },
        });
        expect(run(["--watch", "--pr", "76"], "draft").status).toBe(6);
        expect(run(["--once", "--pr", "76"], "auth-fail").status).toBe(7);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
        rmSync(binDir, { recursive: true, force: true });
      }
    }, 160_000);
  }
});
