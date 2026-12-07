import { afterEach, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifyGitHubError,
  createSubprocessGitHubReader,
  defaultClock,
  EXIT_CODES,
  formatPrettySnapshot,
  formatPrettyWatchEvent,
  isBotAuthor,
  isReviewAutomationCheck,
  MAX_SETTIMEOUT_DELAY_MS,
  normalizePrSnapshot,
  parseCliArgs,
  parseGitHubPrUrl,
  parseGitRemoteUrl,
  PrQueryError,
  runCli,
  runSubprocess,
  watchPr,
  type CliOptions,
  type CommandResult,
  type CommandRunner,
  type GitHubReader,
  type PrSnapshot,
  type RawCheckNode,
  type RawCommentNode,
  type RawPullRequestData,
  type RawReviewNode,
  type RawThreadNode,
  type WatchClock,
  type WatchEvent,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const WATCH_PR_SCRIPT = path.join(REPO_ROOT, "skills/1natsu-pr-steward/scripts/watch-pr.ts");

const tempDirs: string[] = [];

function createTempDir(prefix = "watch-pr-test-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeCliOptions(overrides: Partial<CliOptions> = {}): CliOptions {
  return {
    mode: "watch",
    pr: 42,
    owner: "octo-org",
    repo: "octo-repo",
    interval: 60,
    settle: 20,
    timeout: 0,
    maxQueryErrors: 5,
    allowDraft: false,
    pretty: false,
    help: false,
    ...overrides,
  };
}

function makeRawData(overrides: Partial<RawPullRequestData> = {}): RawPullRequestData {
  const basePullRequest: RawPullRequestData["pullRequest"] = {
    number: 42,
    url: "https://github.com/octo-org/octo-repo/pull/42",
    title: "feat: add steward watch script",
    author: { __typename: "User", login: "octocat" },
    state: "OPEN",
    isDraft: false,
    headRefName: "feat/watch-pr",
    headRefOid: "sha-head-1",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:05:00Z",
    mergedAt: null,
  };

  return {
    owner: "octo-org",
    repo: "octo-repo",
    observedAt: "2026-01-01T00:10:00.000Z",
    pullRequest: {
      ...basePullRequest,
      ...(overrides.pullRequest ?? {}),
    },
    reviewThreads: overrides.reviewThreads ?? [],
    reviews: overrides.reviews ?? [],
    issueComments: overrides.issueComments ?? [],
    hasStatusCheckRollup: overrides.hasStatusCheckRollup ?? true,
    statusCheckContexts: overrides.statusCheckContexts ?? [
      {
        __typename: "CheckRun",
        name: "test",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        title: "All tests passed",
        summary: null,
        detailsUrl: "https://github.com/octo-org/octo-repo/runs/1",
        startedAt: "2026-01-01T00:01:00Z",
        completedAt: "2026-01-01T00:02:00Z",
        checkSuite: { app: { slug: "github-actions", name: "GitHub Actions" } },
      },
    ],
  };
}

function makeSnapshot(
  overrides: {
    pr?: Partial<PrSnapshot["pr"]>;
    conflicts?: Partial<PrSnapshot["conflicts"]>;
    threads?: Partial<PrSnapshot["threads"]>;
    reviews?: PrSnapshot["reviews"];
    issueComments?: PrSnapshot["issueComments"];
    ci?: Partial<PrSnapshot["ci"]>;
    gate?: Partial<PrSnapshot["gate"]>;
    observedAt?: string;
  } = {},
): PrSnapshot {
  const base = normalizePrSnapshot(makeRawData());
  const pr = { ...base.pr, ...(overrides.pr ?? {}) };
  const conflicts = { ...base.conflicts, ...(overrides.conflicts ?? {}) };
  const threads = { ...base.threads, ...(overrides.threads ?? {}) };
  const ci = {
    ...base.ci,
    ...(overrides.ci ?? {}),
    counts: {
      ...base.ci.counts,
      ...(overrides.ci?.counts ?? {}),
    },
  };
  const gate = { ...base.gate, ...(overrides.gate ?? {}) };
  return {
    ...base,
    observedAt: overrides.observedAt ?? base.observedAt,
    pr,
    conflicts,
    threads,
    reviews: overrides.reviews ?? base.reviews,
    issueComments: overrides.issueComments ?? base.issueComments,
    ci,
    gate,
  };
}

interface FakeClockHandle {
  clock: WatchClock;
  sleepsMs: number[];
  advance(ms: number): void;
}

function createFakeClock(startMs = Date.parse("2026-01-01T00:00:00.000Z")): FakeClockHandle {
  let now = startMs;
  const sleepsMs: number[] = [];
  return {
    clock: {
      nowMs: () => now,
      sleep: async (ms: number) => {
        sleepsMs.push(ms);
        now += ms;
      },
    },
    sleepsMs,
    advance(ms: number) {
      now += ms;
    },
  };
}

function createMemoryIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdout += chunk;
        },
      },
      stderr: {
        write(chunk: string) {
          stderr += chunk;
        },
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

async function execCliProcess(
  runtimeCmd: string,
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
  cwd = REPO_ROOT,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(runtimeCmd, args, {
      cwd,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${runtimeCmd} ${args.join(" ")} timed out`));
    }, 15_000);
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

describe("1. CLI Argument Parsing (parseCliArgs & runCli usage)", () => {
  it("parses default options with implicit --once mode", () => {
    const res = parseCliArgs([]);
    expect(res).toEqual({
      ok: true,
      options: {
        mode: "once",
        pr: undefined,
        owner: undefined,
        repo: undefined,
        interval: 60,
        settle: 20,
        timeout: 0,
        maxQueryErrors: 5,
        allowDraft: false,
        pretty: false,
        help: false,
      },
    });
  });

  it("parses explicit flags including #123 and 123 for --pr", () => {
    const resWatch = parseCliArgs([
      "--watch",
      "--pr",
      "#123",
      "--owner",
      "1natsu",
      "--repo",
      "agent-skills",
      "--interval",
      "15",
      "--settle",
      "0",
      "--timeout",
      "120.5",
      "--max-query-errors",
      "3",
      "--allow-draft",
      "--pretty",
    ]);
    expect(resWatch).toEqual({
      ok: true,
      options: {
        mode: "watch",
        pr: 123,
        owner: "1natsu",
        repo: "agent-skills",
        interval: 15,
        settle: 0,
        timeout: 120.5,
        maxQueryErrors: 3,
        allowDraft: true,
        pretty: true,
        help: false,
      },
    });

    const resOnce = parseCliArgs(["--once", "--pr", "123"]);
    expect(resOnce.ok).toBe(true);
    if (resOnce.ok) {
      expect(resOnce.options.mode).toBe("once");
      expect(resOnce.options.pr).toBe(123);
    }
  });

  it("supports -h and --help and prints usage in runCli with exit 0", async () => {
    const shortHelp = parseCliArgs(["-h"]);
    const longHelp = parseCliArgs(["--help"]);
    expect(shortHelp.ok && shortHelp.options.help).toBe(true);
    expect(longHelp.ok && longHelp.options.help).toBe(true);

    const mem = createMemoryIo();
    const code = await runCli(["--help"], { io: mem.io });
    expect(code).toBe(EXIT_CODES.OK);
    expect(mem.getStdout()).toContain("Usage:");
    expect(mem.getStdout()).toContain("--watch");
    expect(mem.getStderr()).toBe("");
  });

  it("rejects conflicting --once + --watch, unknown flags, positionals, and invalid values with exit 64", async () => {
    const invalidCases: string[][] = [
      ["--once", "--watch"],
      ["--unknown-flag"],
      ["123"],
      ["--pr", "0"],
      ["--pr", "-5"],
      ["--pr", "1.5"],
      ["--pr", "#0"],
      ["--pr", "abc"],
      ["--pr", ""],
      ["--owner", "bad/owner"],
      ["--owner", "   "],
      ["--repo", "bad repo"],
      ["--interval", "0"],
      ["--interval", "-1"],
      ["--interval", "abc"],
      ["--interval", ""],
      ["--settle", "-1"],
      ["--settle", "NaN"],
      ["--timeout", "-0.1"],
      ["--timeout", "Infinity"],
      ["--max-query-errors", "0"],
      ["--max-query-errors", "-2"],
      ["--max-query-errors", "1.5"],
      ["--max-query-errors", "abc"],
    ];

    for (const argv of invalidCases) {
      const parsed = parseCliArgs(argv);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.exitCode).toBe(EXIT_CODES.USAGE);
        expect(parsed.error.length).toBeGreaterThan(0);
      }

      const mem = createMemoryIo();
      const code = await runCli(argv, { io: mem.io });
      expect(code).toBe(EXIT_CODES.USAGE);
      expect(mem.getStderr()).toContain("Error:");
      expect(mem.getStdout()).toBe("");
    }
  });
});

describe("2. Snapshot Layer & Helpers (normalizePrSnapshot, isBotAuthor, createSubprocessGitHubReader)", () => {
  it("parses GitHub PR URLs and git remote URLs accurately", () => {
    expect(parseGitHubPrUrl("https://github.com/octo/repo/pull/99")).toEqual({
      owner: "octo",
      repo: "repo",
      prNumber: 99,
    });
    expect(parseGitHubPrUrl("https://github.enterprise.local/org/app/pull/12/files")).toEqual({
      owner: "org",
      repo: "app",
      prNumber: 12,
    });
    expect(parseGitHubPrUrl("https://github.com/octo/repo/issues/99")).toBeNull();
    expect(parseGitHubPrUrl("not-a-url")).toBeNull();

    expect(parseGitRemoteUrl("git@github.com:1natsu/agent-skills.git")).toEqual({
      owner: "1natsu",
      repo: "agent-skills",
    });
    expect(parseGitRemoteUrl("https://github.com/1natsu/agent-skills.git")).toEqual({
      owner: "1natsu",
      repo: "agent-skills",
    });
    expect(parseGitRemoteUrl("ssh://git@github.com/1natsu/agent-skills/")).toEqual({
      owner: "1natsu",
      repo: "agent-skills",
    });
    expect(parseGitRemoteUrl("")).toBeNull();
  });

  it("identifies bots by GraphQL Bot type, [bot] suffix, and known review bot logins", () => {
    expect(isBotAuthor("custom-reviewer", "Bot")).toBe(true);
    expect(isBotAuthor("dependabot[bot]", "User")).toBe(true);
    expect(isBotAuthor("GitHub-Actions[BOT]", null)).toBe(true);

    for (const login of [
      "coderabbitai",
      "cursor",
      "copilot-pull-request-reviewer",
      "qodo-code-review",
      "chatgpt-codex-connector",
      "gemini-code-assist",
      "claude",
    ]) {
      expect(isBotAuthor(login, "User")).toBe(true);
      expect(isBotAuthor(login.toUpperCase(), null)).toBe(true);
    }

    expect(isBotAuthor("octocat", "User")).toBe(false);
    expect(isBotAuthor(null, null)).toBe(false);
  });

  it("detects review automation checks including Claude without false positives", () => {
    expect(isReviewAutomationCheck({ name: "Claude", appSlug: "claude", appName: "Claude" })).toBe(true);
    expect(isReviewAutomationCheck({ name: "claude-review", appSlug: "github-actions", appName: "GitHub Actions" })).toBe(true);
    expect(isReviewAutomationCheck({ name: "Claude Code Review", appSlug: null, appName: null })).toBe(true);
    expect(
      isReviewAutomationCheck({
        name: "claude-plugin-validate",
        appSlug: "github-actions",
        appName: "GitHub Actions",
      }),
    ).toBe(false);
  });

  it("normalizes reviewThreads > 50 replies, outdated unresolved threads, and nullable deleted authors", () => {
    const threads: RawThreadNode[] = [
      {
        id: "TH_LONG",
        isResolved: false,
        isOutdated: false,
        path: "src/index.ts",
        line: 42,
        originalLine: 40,
        firstComments: {
          totalCount: 55,
          nodes: [
            {
              id: "C_ROOT",
              databaseId: 1001,
              author: { __typename: "Bot", login: "coderabbitai" },
              authorAssociation: "NONE",
              body: "Please check edge case.",
              createdAt: "2026-01-01T00:01:00Z",
              url: "https://github.com/octo-org/octo-repo/pull/42#discussion_r1001",
            },
          ],
        },
        lastComments: {
          nodes: [
            {
              id: "C_55",
              databaseId: 1055,
              author: null, // deleted user account
              authorAssociation: "NONE",
              body: "Latest reply #55",
              createdAt: "2026-01-01T00:55:00Z",
              url: "https://github.com/octo-org/octo-repo/pull/42#discussion_r1055",
            },
          ],
        },
      },
      {
        id: "TH_OUTDATED_UNRESOLVED",
        isResolved: false,
        isOutdated: true,
        path: "src/old.ts",
        line: null,
        originalLine: 10,
        firstComments: {
          totalCount: 1,
          nodes: [
            {
              id: "C_OUT",
              databaseId: 2001,
              author: null,
              authorAssociation: "NONE",
              body: "Old comment from deleted user",
              createdAt: "2026-01-01T00:02:00Z",
              url: null,
            },
          ],
        },
        lastComments: {
          nodes: [
            {
              id: "C_OUT",
              databaseId: 2001,
              author: null,
              authorAssociation: "NONE",
              body: "Old comment from deleted user",
              createdAt: "2026-01-01T00:02:00Z",
              url: null,
            },
          ],
        },
      },
      {
        id: "TH_RESOLVED",
        isResolved: true,
        isOutdated: false,
        path: "src/done.ts",
        line: 5,
        originalLine: 5,
        firstComments: {
          totalCount: 1,
          nodes: [
            {
              id: "C_RES",
              databaseId: 3001,
              author: { __typename: "User", login: "reviewer" },
              authorAssociation: "MEMBER",
              body: "Looks good",
              createdAt: "2026-01-01T00:03:00Z",
              url: null,
            },
          ],
        },
        lastComments: { nodes: [] },
      },
    ];

    const snap = normalizePrSnapshot(
      makeRawData({
        pullRequest: {
          number: 42,
          url: "https://github.com/octo-org/octo-repo/pull/42",
          title: "PR with deleted author",
          author: null,
          state: "OPEN",
          isDraft: false,
          headRefName: "feat/x",
          headRefOid: "sha-1",
          baseRefName: "main",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          reviewDecision: "",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:05:00Z",
          mergedAt: null,
        },
        reviewThreads: threads,
      }),
    );

    expect(snap.pr.authorLogin).toBeNull();
    expect(snap.pr.reviewDecision).toBeNull();
    expect(snap.threads.totalCount).toBe(3);
    expect(snap.threads.resolvedCount).toBe(1);
    expect(snap.threads.unresolvedCount).toBe(2);
    expect(snap.threads.outdatedUnresolvedCount).toBe(1);
    expect(snap.threads.items.map((t) => t.id)).toEqual(["TH_LONG", "TH_OUTDATED_UNRESOLVED"]);

    const longThread = snap.threads.items[0];
    expect(longThread.replyCount).toBe(54);
    expect(longThread.rootComment?.authorLogin).toBe("coderabbitai");
    expect(longThread.rootComment?.authorType).toBe("Bot");
    expect(longThread.rootComment?.isBot).toBe(true);
    expect(longThread.latestReply?.id).toBe("C_55");
    expect(longThread.latestReply?.authorLogin).toBeNull();
    expect(longThread.latestReply?.authorType).toBeNull();
    expect(longThread.latestReply?.isBot).toBe(false);

    const outdatedThread = snap.threads.items[1];
    expect(outdatedThread.isOutdated).toBe(true);
    expect(outdatedThread.replyCount).toBe(0);
    expect(outdatedThread.latestReply).toBeNull();
    expect(outdatedThread.rootComment?.authorLogin).toBeNull();
    expect(outdatedThread.rootComment?.authorType).toBeNull();
  });

  it("keeps outdated unresolved threads visible without marking gate ACTION_NEEDED when no active threads exist", () => {
    const snap = normalizePrSnapshot(
      makeRawData({
        reviewThreads: [
          {
            id: "TH_OUTDATED",
            isResolved: false,
            isOutdated: true,
            path: "a.ts",
            line: null,
            originalLine: 1,
            firstComments: { totalCount: 1, nodes: [] },
            lastComments: { nodes: [] },
          },
        ],
      }),
    );

    expect(snap.threads.unresolvedCount).toBe(1);
    expect(snap.threads.outdatedUnresolvedCount).toBe(1);
    expect(snap.threads.items).toHaveLength(1);
    expect(snap.gate.verdict).toBe("READY");
  });

  it("preserves APPROVED reviews with <details> nitpicks, filters empty bodies except CHANGES_REQUESTED, and maps commitOid", () => {
    const reviews: RawReviewNode[] = [
      {
        id: "R_APPROVED_NITPICK",
        databaseId: 101,
        author: { __typename: "Bot", login: "coderabbitai" },
        authorAssociation: "NONE",
        state: "APPROVED",
        body: "LGTM!\n<details>\n<summary>Nitpick suggestions</summary>\nUse const.\n</details>",
        submittedAt: "2026-01-01T00:05:00Z",
        commit: { oid: "commit-abc" },
        url: "https://github.com/octo-org/octo-repo/pull/42#pullrequestreview-101",
      },
      {
        id: "R_APPROVED_EMPTY",
        databaseId: 102,
        author: { __typename: "User", login: "alice" },
        authorAssociation: "MEMBER",
        state: "APPROVED",
        body: "   \n ",
        submittedAt: "2026-01-01T00:06:00Z",
        commit: { oid: "commit-abc" },
        url: null,
      },
      {
        id: "R_COMMENTED_EMPTY",
        databaseId: 103,
        author: { __typename: "User", login: "bob" },
        authorAssociation: "CONTRIBUTOR",
        state: "COMMENTED",
        body: "",
        submittedAt: "2026-01-01T00:07:00Z",
        commit: null,
        url: null,
      },
      {
        id: "R_CHANGES_EMPTY",
        databaseId: 104,
        author: null,
        authorAssociation: "MEMBER",
        state: "CHANGES_REQUESTED",
        body: "",
        submittedAt: "2026-01-01T00:08:00Z",
        commit: { oid: "commit-def" },
        url: null,
      },
      {
        id: "R_DISMISSED",
        databaseId: 105,
        author: { __typename: "User", login: "carol" },
        authorAssociation: "MEMBER",
        state: "DISMISSED",
        body: "old",
        submittedAt: "2026-01-01T00:09:00Z",
        commit: { oid: "commit-000" },
        url: null,
      },
    ];

    const snap = normalizePrSnapshot(makeRawData({ reviews }));
    expect(snap.reviews).toHaveLength(2);
    expect(snap.reviews[0]).toEqual({
      id: "R_APPROVED_NITPICK",
      databaseId: 101,
      authorLogin: "coderabbitai",
      authorType: "Bot",
      authorAssociation: "NONE",
      isBot: true,
      state: "APPROVED",
      body: "LGTM!\n<details>\n<summary>Nitpick suggestions</summary>\nUse const.\n</details>",
      hasDetailsBlock: true,
      submittedAt: "2026-01-01T00:05:00Z",
      commitOid: "commit-abc",
      url: "https://github.com/octo-org/octo-repo/pull/42#pullrequestreview-101",
    });
    expect(snap.reviews[1].id).toBe("R_CHANGES_EMPTY");
    expect(snap.reviews[1].authorLogin).toBeNull();
    expect(snap.reviews[1].authorType).toBeNull();
    expect(snap.reviews[1].commitOid).toBe("commit-def");
  });

  it("normalizes CheckRun, StatusContext, rate-limited neutral checks, reviewAutomationRunning, and unavailable rollup", () => {
    const checks: RawCheckNode[] = [
      {
        __typename: "CheckRun",
        name: "lint",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        title: "Passed",
        summary: null,
      },
      {
        __typename: "CheckRun",
        name: "CodeRabbit",
        status: "COMPLETED",
        conclusion: "NEUTRAL",
        title: "Review rate limited",
        summary: "Rate limit exceeded; please retry later.",
        checkSuite: { app: { slug: "coderabbitai", name: "CodeRabbit" } },
      },
      {
        __typename: "CheckRun",
        name: "docs-only",
        status: "COMPLETED",
        conclusion: "SKIPPED",
      },
      {
        __typename: "CheckRun",
        name: "deploy-approval",
        status: "COMPLETED",
        conclusion: "ACTION_REQUIRED",
        title: "Needs manual approval",
      },
      {
        __typename: "CheckRun",
        name: "Cursor Bugbot",
        status: "IN_PROGRESS",
        conclusion: null,
        checkSuite: { app: { slug: "cursor-bugbot", name: "Cursor" } },
      },
      {
        __typename: "StatusContext",
        context: "legacy/build",
        state: "SUCCESS",
        description: "Build ok",
      },
      {
        __typename: "StatusContext",
        context: "legacy/e2e",
        state: "EXPECTED",
        description: "Waiting",
      },
      {
        __typename: "StatusContext",
        context: "legacy/smoke",
        state: "ERROR",
        description: "Errored",
      },
    ];

    const snap = normalizePrSnapshot(makeRawData({ statusCheckContexts: checks }));
    expect(snap.ci.state).toBe("failing");
    expect(snap.ci.reviewAutomationRunning).toBe(true);
    expect(snap.ci.counts).toEqual({
      total: 8,
      passed: 2,
      failed: 1,
      pending: 2,
      neutral: 1,
      skipped: 1,
      actionRequired: 1,
    });
    expect(snap.ci.rateLimited).toHaveLength(1);
    expect(snap.ci.rateLimited[0].name).toBe("CodeRabbit");
    expect(snap.ci.rateLimited[0].isRateLimited).toBe(true);
    expect(snap.ci.failed.map((c) => c.name)).toEqual(["legacy/smoke", "deploy-approval"]);
    expect(snap.ci.pending.map((c) => c.name)).toEqual(["Cursor Bugbot", "legacy/e2e"]);

    const unavailableSnap = normalizePrSnapshot(
      makeRawData({
        hasStatusCheckRollup: false,
        statusCheckContexts: [],
      }),
    );
    expect(unavailableSnap.ci.state).toBe("unavailable");
  });

  it("normalizes conflict states (CONFLICTING, DIRTY, BEHIND)", () => {
    const conflicting = normalizePrSnapshot(
      makeRawData({
        pullRequest: {
          ...makeRawData().pullRequest,
          mergeable: "CONFLICTING",
          mergeStateStatus: "DIRTY",
        },
      }),
    );
    expect(conflicting.conflicts.hasConflicts).toBe(true);
    expect(conflicting.conflicts.isBehindBase).toBe(false);
    expect(conflicting.gate.verdict).toBe("ACTION_NEEDED");

    const behind = normalizePrSnapshot(
      makeRawData({
        pullRequest: {
          ...makeRawData().pullRequest,
          mergeable: "MERGEABLE",
          mergeStateStatus: "BEHIND",
        },
      }),
    );
    expect(behind.conflicts.hasConflicts).toBe(false);
    expect(behind.conflicts.isBehindBase).toBe(true);
    expect(behind.gate.verdict).toBe("READY");
  });

  it("paginates reviewThreads, reviews, comments, and statusCheckRollup.contexts via GraphQL", async () => {
    const calls: string[][] = [];
    const runner: CommandRunner = async (_cmd, args) => {
      calls.push([...args]);
      const queryArg = args.find((a) => a.startsWith("query=")) ?? "";
      const afterArg = args.find((a) => a.startsWith("after=")) ?? "";

      if (queryArg.includes("query PrSnapshot(")) {
        return {
          exitCode: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  ...makeRawData().pullRequest,
                  reviewThreads: {
                    pageInfo: { hasNextPage: true, endCursor: "TH_C1" },
                    nodes: [
                      {
                        id: "TH_1",
                        isResolved: false,
                        isOutdated: false,
                        path: "a.ts",
                        line: 1,
                        originalLine: 1,
                        firstComments: { totalCount: 1, nodes: [] },
                        lastComments: { nodes: [] },
                      },
                    ],
                  },
                  reviews: {
                    pageInfo: { hasNextPage: true, endCursor: "RV_C1" },
                    nodes: [
                      {
                        id: "RV_1",
                        databaseId: 1,
                        author: { __typename: "User", login: "alice" },
                        authorAssociation: "MEMBER",
                        state: "COMMENTED",
                        body: "Page 1 review",
                        submittedAt: "2026-01-01T00:01:00Z",
                        commit: { oid: "sha1" },
                        url: null,
                      },
                    ],
                  },
                  comments: {
                    pageInfo: { hasNextPage: true, endCursor: "IC_C1" },
                    nodes: [
                      {
                        id: "IC_1",
                        databaseId: 11,
                        author: { __typename: "User", login: "qodo-code-review" },
                        authorAssociation: "NONE",
                        body: "Page 1 issue comment",
                        createdAt: "2026-01-01T00:01:00Z",
                        updatedAt: "2026-01-01T00:01:00Z",
                        url: null,
                      },
                    ],
                  },
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: {
                            contexts: {
                              pageInfo: { hasNextPage: true, endCursor: "CK_C1" },
                              nodes: [
                                {
                                  __typename: "CheckRun",
                                  name: "check-page-1",
                                  status: "COMPLETED",
                                  conclusion: "SUCCESS",
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
        };
      }

      if (queryArg.includes("query PrReviewThreadsPage(") && afterArg === "after=TH_C1") {
        return {
          exitCode: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        id: "TH_2",
                        isResolved: false,
                        isOutdated: false,
                        path: "b.ts",
                        line: 2,
                        originalLine: 2,
                        firstComments: { totalCount: 1, nodes: [] },
                        lastComments: { nodes: [] },
                      },
                    ],
                  },
                },
              },
            },
          }),
        };
      }

      if (queryArg.includes("query PrReviewsPage(") && afterArg === "after=RV_C1") {
        return {
          exitCode: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  reviews: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        id: "RV_2",
                        databaseId: 2,
                        author: { __typename: "Bot", login: "copilot-pull-request-reviewer" },
                        authorAssociation: "NONE",
                        state: "APPROVED",
                        body: "<details>nitpick</details>",
                        submittedAt: "2026-01-01T00:02:00Z",
                        commit: { oid: "sha2" },
                        url: null,
                      },
                    ],
                  },
                },
              },
            },
          }),
        };
      }

      if (queryArg.includes("query PrIssueCommentsPage(") && afterArg === "after=IC_C1") {
        return {
          exitCode: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  comments: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        id: "IC_2",
                        databaseId: 12,
                        author: { __typename: "User", login: "human" },
                        authorAssociation: "OWNER",
                        body: "Page 2 issue comment",
                        createdAt: "2026-01-01T00:02:00Z",
                        updatedAt: "2026-01-01T00:02:00Z",
                        url: null,
                      },
                    ],
                  },
                },
              },
            },
          }),
        };
      }

      if (queryArg.includes("query PrStatusChecksPage(") && afterArg === "after=CK_C1") {
        return {
          exitCode: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: {
                            contexts: {
                              pageInfo: { hasNextPage: false, endCursor: null },
                              nodes: [
                                {
                                  __typename: "StatusContext",
                                  context: "check-page-2",
                                  state: "SUCCESS",
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
        };
      }

      throw new Error(`Unexpected runner call: ${args.join(" ")}`);
    };

    const reader = createSubprocessGitHubReader(runner, { nowMs: () => 1_700_000_000_000 });
    const snap = await reader.readSnapshot(makeCliOptions({ mode: "once" }));

    expect(calls).toHaveLength(5);
    expect(snap.threads.items.map((t) => t.id)).toEqual(["TH_1", "TH_2"]);
    expect(snap.reviews.map((r) => r.id)).toEqual(["RV_1", "RV_2"]);
    expect(snap.reviews[1].hasDetailsBlock).toBe(true);
    expect(snap.issueComments.map((c) => c.id)).toEqual(["IC_1", "IC_2"]);
    expect(snap.issueComments[0].isBot).toBe(true);
    expect(snap.issueComments[1].isBot).toBe(false);
    expect(snap.ci.checks.map((c) => c.name)).toEqual(["check-page-1", "check-page-2"]);
  });

  it("inspects GraphQL errors[] even when gh api graphql returns exit code 0", async () => {
    const schemaErrorRunner: CommandRunner = async () => ({
      exitCode: 0,
      stderr: "",
      timedOut: false,
      stdout: JSON.stringify({
        data: null,
        errors: [
          {
            type: "VALIDATION_ERROR",
            extensions: { code: "undefinedField" },
            message: "Field 'badField' doesn't exist on type 'CheckRun'",
          },
        ],
      }),
    });

    const reader1 = createSubprocessGitHubReader(schemaErrorRunner);
    await expect(reader1.readSnapshot(makeCliOptions())).rejects.toMatchObject({
      name: "PrQueryError",
      kind: "permanent-query-error",
      retryable: false,
    });

    const rateLimitRunner: CommandRunner = async () => ({
      exitCode: 0,
      stderr: "",
      timedOut: false,
      stdout: JSON.stringify({
        errors: [{ type: "RATE_LIMITED", message: "API rate limit already exceeded" }],
      }),
    });

    const reader2 = createSubprocessGitHubReader(rateLimitRunner);
    await expect(reader2.readSnapshot(makeCliOptions())).rejects.toMatchObject({
      name: "PrQueryError",
      kind: "rate-limited",
      retryable: true,
    });
  });

  it("infers PR number and owner/repo via gh pr view and git remote get-url origin", async () => {
    const calls: string[] = [];
    const graphqlOk = {
      exitCode: 0,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              ...makeRawData().pullRequest,
              number: 77,
              reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
            },
          },
        },
      }),
      stderr: "",
      timedOut: false,
    };

    const runnerWithFallback: CommandRunner = async (cmd, args) => {
      calls.push(`${cmd} ${args[0]}`);
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && args[2] === "77") {
        // Return valid JSON without url so reader falls through to git remote get-url origin
        return { exitCode: 0, stdout: "{}", stderr: "", timedOut: false };
      }
      if (cmd === "git" && args[0] === "remote") {
        return {
          exitCode: 0,
          stdout: "git@github.com:fallback-org/fallback-repo.git\n",
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "gh" && args[0] === "api") {
        return graphqlOk;
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const reader1 = createSubprocessGitHubReader(runnerWithFallback);
    const snap1 = await reader1.readSnapshot(
      makeCliOptions({ owner: undefined, repo: undefined, pr: 77 }),
    );
    expect(snap1.pr.owner).toBe("fallback-org");
    expect(snap1.pr.repo).toBe("fallback-repo");
    expect(snap1.pr.number).toBe(77);
    expect(snap1.ci.state).toBe("unavailable");
    expect(calls).toEqual(["gh pr", "git remote", "gh api"]);

    // Also test omitting --pr, --owner, and --repo: resolved from gh pr view --json number,url
    const calls2: string[] = [];
    const reader2 = createSubprocessGitHubReader(async (cmd, args) => {
      calls2.push(`${cmd} ${args[0]}`);
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            number: 77,
            url: "https://github.com/view-org/view-repo/pull/77",
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "gh" && args[0] === "api") {
        return graphqlOk;
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    });
    const snap2 = await reader2.readSnapshot(
      makeCliOptions({ owner: undefined, repo: undefined, pr: undefined }),
    );
    expect(snap2.pr.owner).toBe("view-org");
    expect(snap2.pr.repo).toBe("view-repo");
    expect(snap2.pr.number).toBe(77);
    expect(calls2).toEqual(["gh pr", "gh api"]);
  });

  it("handles multi-remote fork fallback and fails fast on 404 without calling git", async () => {
    const multiRemoteMsg =
      "could not determine base repository: multiple remotes found. Run 'gh repo set-default'";
    expect(classifyGitHubError(new Error(multiRemoteMsg))).toEqual({
      kind: "invalid-context",
      retryable: false,
      detail: multiRemoteMsg,
    });

    const graphqlOk = {
      exitCode: 0,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              ...makeRawData().pullRequest,
              number: 42,
              reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
            },
          },
        },
      }),
      stderr: "",
      timedOut: false,
    };

    // 1. Multi-remote error on `gh pr view 42 --json url` falls back to `git remote get-url origin`
    const fallbackCalls: string[] = [];
    const fallbackReader = createSubprocessGitHubReader(async (cmd, args) => {
      fallbackCalls.push(`${cmd} ${args[0]}`);
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && args[2] === "42") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: multiRemoteMsg,
          timedOut: false,
        };
      }
      if (cmd === "git" && args[0] === "remote") {
        return {
          exitCode: 0,
          stdout: "https://github.com/fork-org/fork-repo.git\n",
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "gh" && args[0] === "api") {
        return graphqlOk;
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    });

    const snap = await fallbackReader.readSnapshot(
      makeCliOptions({ owner: undefined, repo: undefined, pr: 42 }),
    );
    expect(snap.pr.owner).toBe("fork-org");
    expect(snap.pr.repo).toBe("fork-repo");
    expect(snap.pr.number).toBe(42);
    expect(fallbackCalls).toEqual(["gh pr", "git remote", "gh api"]);

    // 2. 404 / Could not resolve to a PullRequest fails fast with not-found without calling git
    const notFoundCalls: string[] = [];
    const notFoundReader = createSubprocessGitHubReader(async (cmd, args) => {
      notFoundCalls.push(`${cmd} ${args[0]}`);
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "GraphQL: Could not resolve to a PullRequest with the number of 42 (404)",
          timedOut: false,
        };
      }
      throw new Error(`Unexpected command (git must not be called): ${cmd} ${args.join(" ")}`);
    });

    await expect(
      notFoundReader.readSnapshot(makeCliOptions({ owner: undefined, repo: undefined, pr: 42 })),
    ).rejects.toMatchObject({
      name: "PrQueryError",
      kind: "not-found",
      retryable: false,
    });
    expect(notFoundCalls).toEqual(["gh pr"]);
  });
});

describe("3. Wait Layer State Machine (watchPr with fake GitHubReader & WatchClock)", () => {
  it("enforces blocker precedence: MERGED (0) / CLOSED (6), conflicts (2) > active threads (3) > failing CI (4) > merge-gate (6)", async () => {
    const activeThread = {
      id: "TH_ACTIVE",
      isResolved: false,
      isOutdated: false,
      path: "a.ts",
      line: 1,
      originalLine: 1,
      rootComment: null,
      replyCount: 0,
      latestReply: null,
    };
    const outdatedThread = {
      ...activeThread,
      id: "TH_OUTDATED",
      isOutdated: true,
    };
    const failedCheck = {
      name: "ci/unit",
      source: "CheckRun" as const,
      kind: "failed" as const,
      status: "COMPLETED",
      conclusion: "FAILURE",
      state: "FAILURE",
      title: null,
      summary: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      appSlug: null,
      appName: null,
      isRateLimited: false,
    };

    // 1. MERGED beats everything
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({
        pr: { state: "MERGED", mergedAt: "2026-01-01T00:09:00Z" },
        conflicts: { hasConflicts: true },
        threads: { items: [activeThread], unresolvedCount: 1 },
        ci: { state: "failing", failed: [failedCheck] },
      });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.READY);
      expect(events).toHaveLength(1);
      expect(events[0].kind).toBe("MERGED");
      if (events[0].kind === "MERGED") {
        expect(events[0].snapshot).toEqual(snap);
      }
    }

    // 2. CLOSED -> exit 6 with snapshot
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({ pr: { state: "CLOSED" } });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.MERGE_GATE);
      expect(events[0].kind).toBe("BLOCKER");
      if (events[0].kind === "BLOCKER") {
        expect(events[0].blocker.reason).toBe("closed");
        expect(events[0].snapshot).toEqual(snap);
      }
    }

    // 3. Conflicts (2) beat active threads, failing CI, and merge-gate
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({
        pr: { reviewDecision: "CHANGES_REQUESTED", isDraft: true },
        conflicts: { hasConflicts: true, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" },
        threads: { items: [activeThread], unresolvedCount: 1 },
        ci: { state: "failing", failed: [failedCheck] },
      });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.MERGE_CONFLICTS);
      if (events[0].kind === "BLOCKER") {
        expect(events[0].blocker.kind).toBe("merge-conflicts");
        expect(events[0].snapshot).toEqual(snap);
      }
    }

    // 4. Active threads (3) beat failing CI and merge-gate; outdated threads do NOT trigger exit 3
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({
        pr: { reviewDecision: "CHANGES_REQUESTED" },
        threads: { items: [activeThread], unresolvedCount: 1 },
        ci: { state: "failing", failed: [failedCheck] },
      });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.REVIEW_THREADS);
      if (events[0].kind === "BLOCKER") {
        expect(events[0].blocker.kind).toBe("review-threads");
        expect(events[0].snapshot).toEqual(snap);
      }
    }

    // 5. Outdated-only thread falls through to failing CI (4)
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({
        pr: { reviewDecision: "CHANGES_REQUESTED" },
        threads: { items: [outdatedThread], unresolvedCount: 1, outdatedUnresolvedCount: 1 },
        ci: { state: "failing", failed: [failedCheck] },
      });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.FAILING_CHECKS);
      if (events[0].kind === "BLOCKER") {
        expect(events[0].blocker.kind).toBe("failing-checks");
        expect(events[0].snapshot).toEqual(snap);
      }
    }

    // 6. CHANGES_REQUESTED -> merge-gate (6)
    {
      const events: WatchEvent[] = [];
      const snap = makeSnapshot({ pr: { reviewDecision: "CHANGES_REQUESTED" } });
      const code = await watchPr(
        makeCliOptions(),
        { readSnapshot: async () => snap },
        createFakeClock().clock,
        (e) => events.push(e),
      );
      expect(code).toBe(EXIT_CODES.MERGE_GATE);
      if (events[0].kind === "BLOCKER") {
        expect(events[0].blocker.reason).toBe("changes-requested");
        expect(events[0].snapshot).toEqual(snap);
      }
    }
  });

  it("waits on draft PR while CI is pending, then exits 6 without --allow-draft or reaches READY with --allow-draft", async () => {
    const pendingDraft = makeSnapshot({
      pr: { isDraft: true },
      ci: {
        state: "pending",
        pending: [
          {
            name: "build",
            source: "CheckRun",
            kind: "pending",
            status: "IN_PROGRESS",
            conclusion: null,
            state: "IN_PROGRESS",
            title: null,
            summary: null,
            detailsUrl: null,
            startedAt: null,
            completedAt: null,
            appSlug: null,
            appName: null,
            isRateLimited: false,
          },
        ],
      },
    });
    const cleanDraft = makeSnapshot({ pr: { isDraft: true } });

    // Without --allow-draft: waits while pending, then exits 6 once clean
    const clock1 = createFakeClock();
    const events1: WatchEvent[] = [];
    let call1 = 0;
    const reader1: GitHubReader = {
      readSnapshot: async () => {
        call1 += 1;
        return call1 === 1 ? pendingDraft : cleanDraft;
      },
    };
    const code1 = await watchPr(
      makeCliOptions({ interval: 10, settle: 0, allowDraft: false }),
      reader1,
      clock1.clock,
      (e) => events1.push(e),
    );
    expect(code1).toBe(EXIT_CODES.MERGE_GATE);
    expect(events1.map((e) => e.kind)).toEqual(["WAITING", "BLOCKER"]);
    if (events1[0].kind === "WAITING") {
      expect(events1[0].reason).toBe("pending-checks");
    }
    if (events1[1].kind === "BLOCKER") {
      expect(events1[1].blocker.reason).toBe("draft");
      expect(events1[1].snapshot).toEqual(cleanDraft);
    }

    // With --allow-draft: clean draft reaches READY
    const clock2 = createFakeClock();
    const events2: WatchEvent[] = [];
    const code2 = await watchPr(
      makeCliOptions({ settle: 0, allowDraft: true }),
      { readSnapshot: async () => cleanDraft },
      clock2.clock,
      (e) => events2.push(e),
    );
    expect(code2).toBe(EXIT_CODES.READY);
    expect(events2).toHaveLength(1);
    expect(events2[0].kind).toBe("READY");
  });

  it("waits on mergeable === UNKNOWN even when --settle 0, then declares READY once MERGEABLE", async () => {
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    let call = 0;
    const unknownSnap = makeSnapshot({
      pr: { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
      conflicts: { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
    });
    const mergeableSnap = makeSnapshot();

    const code = await watchPr(
      makeCliOptions({ interval: 12, settle: 0 }),
      {
        readSnapshot: async () => {
          call += 1;
          return call === 1 ? unknownSnap : mergeableSnap;
        },
      },
      clock.clock,
      (e) => events.push(e),
    );

    expect(code).toBe(EXIT_CODES.READY);
    expect(clock.sleepsMs).toEqual([12_000]);
    expect(events.map((e) => e.kind)).toEqual(["WAITING", "READY"]);
    if (events[0].kind === "WAITING") {
      expect(events[0].reason).toBe("mergeability-unknown");
    }
    if (events[1].kind === "READY") {
      expect(events[1].snapshot).toEqual(mergeableSnap);
    }
  });

  it("enforces settle grace window, resets anchor on headRefOid change, and bypasses when --settle 0", async () => {
    // --settle 20 + headRefOid change resets settle anchor
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    let poll = 0;
    const sha1Snap = makeSnapshot({ pr: { headRefOid: "sha-1" } });
    const sha2Snap = makeSnapshot({ pr: { headRefOid: "sha-2" } });

    const code = await watchPr(
      makeCliOptions({ settle: 20, interval: 60 }),
      {
        readSnapshot: async () => {
          poll += 1;
          return poll === 1 ? sha1Snap : sha2Snap;
        },
      },
      clock.clock,
      (e) => events.push(e),
    );

    expect(code).toBe(EXIT_CODES.READY);
    expect(clock.sleepsMs).toEqual([20_000, 20_000]);
    expect(events.map((e) => e.kind)).toEqual(["WAITING", "WAITING", "READY"]);
    if (events[0].kind === "WAITING" && events[1].kind === "WAITING") {
      expect(events[0].reason).toBe("settling");
      expect(events[0].detail.settleRemainingSeconds).toBe(20);
      expect(events[1].reason).toBe("settling");
      expect(events[1].detail.settleRemainingSeconds).toBe(20);
    }

    // --settle 0 bypasses settle wait immediately
    const zeroClock = createFakeClock();
    const zeroEvents: WatchEvent[] = [];
    const zeroCode = await watchPr(
      makeCliOptions({ settle: 0 }),
      { readSnapshot: async () => sha1Snap },
      zeroClock.clock,
      (e) => zeroEvents.push(e),
    );
    expect(zeroCode).toBe(EXIT_CODES.READY);
    expect(zeroClock.sleepsMs).toEqual([]);
    expect(zeroEvents.map((e) => e.kind)).toEqual(["READY"]);
  });

  it("checks timeout BEFORE evaluating READY after waking (--timeout 10 --settle 20 -> exit 5 TIMEOUT)", async () => {
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    const cleanSnap = makeSnapshot();

    const code = await watchPr(
      makeCliOptions({ timeout: 10, settle: 20, interval: 60 }),
      { readSnapshot: async () => cleanSnap },
      clock.clock,
      (e) => events.push(e),
    );

    expect(code).toBe(EXIT_CODES.TIMEOUT);
    expect(clock.sleepsMs).toEqual([10_000]);
    expect(events.map((e) => e.kind)).toEqual(["WAITING", "TIMEOUT"]);
    if (events[1].kind === "TIMEOUT") {
      expect(events[1].reason).toBe("settling");
      expect(events[1].exitCode).toBe(EXIT_CODES.TIMEOUT);
      expect(events[1].snapshot).toEqual(cleanSnap);
    }
  });

  it("fails fast without retrying on permanent errors (401, 404, ENOENT, GraphQL schema/permission)", async () => {
    const permanentErrors = [
      new Error("HTTP 401: Unauthorized (bad credentials)"),
      new Error("GraphQL: Could not resolve to a PullRequest with the number of 999 (404)"),
      new PrQueryError("binary-unavailable", false, "gh spawn failed (ENOENT): no such file"),
      new Error("GraphQL error: Field 'foo' doesn't exist on type 'PullRequest'"),
      new Error("HTTP 403 Forbidden: resource not accessible by integration"),
    ];

    for (const err of permanentErrors) {
      expect(classifyGitHubError(err).retryable).toBe(false);
      const clock = createFakeClock();
      const events: WatchEvent[] = [];
      let calls = 0;

      const code = await watchPr(
        makeCliOptions({ maxQueryErrors: 5 }),
        {
          readSnapshot: async () => {
            calls += 1;
            throw err;
          },
        },
        clock.clock,
        (e) => events.push(e),
      );

      expect(code).toBe(EXIT_CODES.STATUS_QUERY);
      expect(calls).toBe(1);
      expect(clock.sleepsMs).toEqual([]);
      expect(events).toHaveLength(1);
      expect(events[0].kind).toBe("BLOCKER");
      if (events[0].kind === "BLOCKER") {
        expect(events[0].exitCode).toBe(EXIT_CODES.STATUS_QUERY);
        expect(events[0].blocker.kind).toBe("status-query");
        expect(events[0].snapshot).toBeNull();
      }
    }
  });

  it("retries transient errors with exponential backoff up to --max-query-errors then exits 7", async () => {
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    const code = await watchPr(
      makeCliOptions({ interval: 10, maxQueryErrors: 5, settle: 0 }),
      {
        readSnapshot: async () => {
          throw new Error("HTTP 502 Bad Gateway");
        },
      },
      clock.clock,
      (e) => events.push(e),
    );

    expect(code).toBe(EXIT_CODES.STATUS_QUERY);
    // Backoff formula: min(max(10, 15) * 2^(k-1), 300) => 15, 30, 60, 120 seconds before 5th failure terminates
    expect(clock.sleepsMs).toEqual([15_000, 30_000, 60_000, 120_000]);
    expect(events.map((e) => e.kind)).toEqual(["RETRY", "RETRY", "RETRY", "RETRY", "BLOCKER"]);
    const retryEvents = events.filter((e) => e.kind === "RETRY");
    expect(retryEvents.map((e) => (e.kind === "RETRY" ? e.retryInSeconds : 0))).toEqual([
      15, 30, 60, 120,
    ]);
    const terminal = events[4];
    expect(terminal.kind).toBe("BLOCKER");
    if (terminal.kind === "BLOCKER") {
      expect(terminal.exitCode).toBe(EXIT_CODES.STATUS_QUERY);
      expect(terminal.blocker.kind).toBe("status-query");
      expect(terminal.snapshot).toBeNull();
    }
  });

  it("includes previous snapshot on later status-query failure and formats --pretty output for snapshot & watch", async () => {
    const snap = makeSnapshot({
      pr: { mergeable: "UNKNOWN" },
      conflicts: { mergeable: "UNKNOWN" },
    });
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    let call = 0;

    const code = await watchPr(
      makeCliOptions({ interval: 5, settle: 0, maxQueryErrors: 2 }),
      {
        readSnapshot: async () => {
          call += 1;
          if (call === 1) {
            return snap;
          }
          throw new Error("401 unauthorized");
        },
      },
      clock.clock,
      (e) => events.push(e),
    );

    expect(code).toBe(EXIT_CODES.STATUS_QUERY);
    expect(events.map((e) => e.kind)).toEqual(["WAITING", "BLOCKER"]);
    if (events[1].kind === "BLOCKER") {
      expect(events[1].snapshot).toEqual(snap);
    }

    // --pretty output via runCli for both --once and --watch
    const cleanSnap = makeSnapshot();
    const onceIo = createMemoryIo();
    const onceCode = await runCli(["--once", "--pretty"], {
      io: onceIo.io,
      reader: { readSnapshot: async () => cleanSnap },
    });
    expect(onceCode).toBe(EXIT_CODES.OK);
    expect(onceIo.getStdout()).toContain("PR #42 (octo-org/octo-repo)");
    expect(onceIo.getStdout()).toContain("Gate: READY");

    const watchIo = createMemoryIo();
    const watchClock = createFakeClock();
    const watchCode = await runCli(["--watch", "--settle", "5", "--pretty"], {
      io: watchIo.io,
      clock: watchClock.clock,
      reader: { readSnapshot: async () => cleanSnap },
    });
    expect(watchCode).toBe(EXIT_CODES.READY);
    expect(watchIo.getStdout()).toContain("#1 WAITING (settling) settleRemaining=5s");
    expect(watchIo.getStdout()).toContain("#2 READY (exit=0)");
    expect(formatPrettySnapshot(cleanSnap)).toContain("CI: clean");
    expect(formatPrettyWatchEvent(events[0])).toContain("WAITING (mergeability-unknown)");
  });

  it("guards setTimeout 32-bit overflow with MAX_SETTIMEOUT_DELAY_MS and handles defaultClock.sleep safely", async () => {
    expect(MAX_SETTIMEOUT_DELAY_MS).toBe(2_147_483_647);

    await expect(defaultClock.sleep(0)).resolves.toBeUndefined();
    await expect(defaultClock.sleep(-50)).resolves.toBeUndefined();
    await expect(defaultClock.sleep(5)).resolves.toBeUndefined();
    expect(typeof defaultClock.nowMs()).toBe("number");

    // Verify watchPr passes large interval (> 32-bit signed max ms) without overflow/NaN
    const clock = createFakeClock();
    const events: WatchEvent[] = [];
    let poll = 0;
    const pendingSnap = makeSnapshot({
      ci: {
        state: "pending",
        pending: [
          {
            name: "long-ci",
            source: "CheckRun",
            kind: "pending",
            status: "IN_PROGRESS",
            conclusion: null,
            state: "IN_PROGRESS",
            title: null,
            summary: null,
            detailsUrl: null,
            startedAt: null,
            completedAt: null,
            appSlug: null,
            appName: null,
            isRateLimited: false,
          },
        ],
      },
    });
    const cleanSnap = makeSnapshot();

    const code = await watchPr(
      makeCliOptions({ interval: 3_000_000, settle: 0 }),
      {
        readSnapshot: async () => {
          poll += 1;
          return poll === 1 ? pendingSnap : cleanSnap;
        },
      },
      clock.clock,
      (e) => events.push(e),
    );
    expect(code).toBe(EXIT_CODES.READY);
    expect(clock.sleepsMs).toEqual([3_000_000_000]);
    expect(clock.sleepsMs[0]).toBeGreaterThan(MAX_SETTIMEOUT_DELAY_MS);
    expect(events.map((e) => e.kind)).toEqual(["WAITING", "READY"]);
  });
});

describe("4. Subprocess Safety & Dual-Runtime CLI Smoke Tests in $TMPDIR", () => {
  function setupStubBinaries(
    tempDir: string,
    opts: {
      ghScriptBody: string;
      gitRemoteUrl?: string;
    },
  ): string {
    const binDir = path.join(tempDir, "bin");
    mkdirSync(binDir, { recursive: true });

    const ghPath = path.join(binDir, "gh");
    writeFileSync(ghPath, opts.ghScriptBody, "utf8");
    chmodSync(ghPath, 0o755);

    const gitPath = path.join(binDir, "git");
    const remote = opts.gitRemoteUrl ?? "https://github.com/stub-org/stub-repo.git";
    writeFileSync(
      gitPath,
      `#!/bin/sh\nif [ "$1" = "remote" ] && [ "$2" = "get-url" ]; then\n  echo "${remote}"\n  exit 0\nfi\necho "unexpected git args: $*" >&2\nexit 1\n`,
      "utf8",
    );
    chmodSync(gitPath, 0o755);

    return binDir;
  }

  function makeStandardStubGh(extraCommentBody = "Looks good", prNumber = 88): string {
    const graphqlPayload = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            number: prNumber,
            url: `https://github.com/stub-org/stub-repo/pull/${prNumber}`,
            title: "Stubbed PR",
            author: { __typename: "User", login: "octocat" },
            state: "OPEN",
            isDraft: false,
            headRefName: "feat/stub",
            headRefOid: "deadbeef1234",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            mergeStateStatus: "CLEAN",
            reviewDecision: "APPROVED",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:05:00Z",
            mergedAt: null,
            reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "IC_STUB",
                  databaseId: 500,
                  author: { __typename: "User", login: "qodo-code-review" },
                  authorAssociation: "NONE",
                  body: extraCommentBody,
                  createdAt: "2026-01-01T00:02:00Z",
                  updatedAt: "2026-01-01T00:02:00Z",
                  url: `https://github.com/stub-org/stub-repo/pull/${prNumber}#issuecomment-500`,
                },
              ],
            },
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [
                          {
                            __typename: "CheckRun",
                            name: "ci/build",
                            status: "COMPLETED",
                            conclusion: "SUCCESS",
                            title: "Passed",
                            summary: null,
                            detailsUrl: null,
                            startedAt: "2026-01-01T00:01:00Z",
                            completedAt: "2026-01-01T00:02:00Z",
                            checkSuite: { app: { slug: "github-actions", name: "GitHub Actions" } },
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    });

    return `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(${JSON.stringify(
    JSON.stringify({
      number: prNumber,
      url: `https://github.com/stub-org/stub-repo/pull/${prNumber}`,
    }),
  )} + "\\n");
} else if (args[0] === "api" && args[1] === "graphql") {
  process.stdout.write(${JSON.stringify(graphqlPayload)} + "\\n");
} else {
  process.stderr.write("unexpected gh args: " + args.join(" ") + "\\n");
  process.exitCode = 1;
}
`;
  }

  it("streams > 1MB stdout payloads from subprocess without truncating", async () => {
    const dir = createTempDir();
    const bigText = "X".repeat(1_500_000);
    const scriptPath = path.join(dir, "emit-big.mjs");
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(bigText)});\n`,
      "utf8",
    );
    chmodSync(scriptPath, 0o755);

    const res = await runSubprocess(process.execPath, [scriptPath], 10_000);
    expect(res.timedOut).toBe(false);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.length).toBe(1_500_000);

    // Also test > 1MB GraphQL JSON through stub gh + node CLI
    const binDir = setupStubBinaries(dir, {
      ghScriptBody: makeStandardStubGh(bigText, 88),
    });
    const nodeRes = await execCliProcess(
      "node",
      [WATCH_PR_SCRIPT, "--once"],
      { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      dir,
    );
    expect(nodeRes.exitCode).toBe(0);
    const parsed = JSON.parse(nodeRes.stdout) as PrSnapshot;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.issueComments[0].body.length).toBe(1_500_000);
  });

  it("enforces subprocess timeout on a hung gh process", async () => {
    const dir = createTempDir();
    const hungGh = path.join(dir, "hung-gh.mjs");
    writeFileSync(
      hungGh,
      `#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n`,
      "utf8",
    );
    chmodSync(hungGh, 0o755);

    const started = Date.now();
    const res = await runSubprocess(hungGh, [], 150);
    const elapsed = Date.now() - started;

    expect(res.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(5_000);

    const reader = createSubprocessGitHubReader(
      async (_cmd, _args, timeoutMs) => runSubprocess(hungGh, [], timeoutMs),
    );
    await expect(
      reader.readSnapshot(makeCliOptions(), { timeoutMs: 120 }),
    ).rejects.toMatchObject({
      name: "PrQueryError",
      kind: "subprocess-timeout",
      retryable: true,
    });
  });

  it("executes watch-pr.ts directly under BOTH node and bun (--help, --once, --watch) against stub gh in $TMPDIR", async () => {
    const dir = createTempDir();
    const binDir = setupStubBinaries(dir, {
      ghScriptBody: makeStandardStubGh("Stub finding", 91),
    });
    const env = { PATH: `${binDir}:${process.env.PATH ?? ""}` };

    for (const runtime of ["node", "bun"]) {
      // 1. --help
      const helpRes = await execCliProcess(runtime, [WATCH_PR_SCRIPT, "--help"], env, dir);
      expect(helpRes.exitCode).toBe(0);
      expect(helpRes.stdout).toContain("Usage:");
      expect(helpRes.stderr).toBe("");

      // 2. --once
      const onceRes = await execCliProcess(runtime, [WATCH_PR_SCRIPT, "--once"], env, dir);
      expect(onceRes.exitCode).toBe(0);
      expect(onceRes.stderr).toBe("");
      const snapshot = JSON.parse(onceRes.stdout) as PrSnapshot;
      expect(snapshot.schemaVersion).toBe(1);
      expect(snapshot.pr.owner).toBe("stub-org");
      expect(snapshot.pr.repo).toBe("stub-repo");
      expect(snapshot.pr.number).toBe(91);
      expect(snapshot.gate.verdict).toBe("READY");
      expect(snapshot.issueComments[0].isBot).toBe(true);

      // 3. --watch --settle 0 (NDJSON)
      const watchRes = await execCliProcess(
        runtime,
        [WATCH_PR_SCRIPT, "--watch", "--settle", "0"],
        env,
        dir,
      );
      expect(watchRes.exitCode).toBe(0);
      expect(watchRes.stderr).toBe("");
      const lines = watchRes.stdout.trim().split("\n");
      expect(lines).toHaveLength(1);
      const event = JSON.parse(lines[0]) as WatchEvent;
      expect(event.schemaVersion).toBe(1);
      expect(event.mode).toBe("watch");
      expect(event.kind).toBe("READY");
      expect(event.terminal).toBe(true);
      if (event.kind === "READY") {
        expect(event.exitCode).toBe(0);
        expect(event.snapshot.pr.number).toBe(91);
      }
    }
  });
});
