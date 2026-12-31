import { describe, expect, it } from "bun:test";
import {
  GhPrProvider,
  type RawReviewThread,
  buildReviewThreads,
  isBotAuthor,
  isPermanentGhError,
  mapRollupNode,
  normalizeRollup,
  parseCheckRollupPage,
  parsePrUrl,
  parsePullRequest,
  parseReviewThreadPage,
  parseViewerLogin,
  runCommand,
  runJson,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/adapters/github.mts";
import { WatcherQueryError } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  defaultContext,
  fakeProvider,
  reviewThread,
} from "./fakes.test-helper.ts";

function rawThread(overrides: Partial<RawReviewThread> = {}): RawReviewThread {
  const firstComment =
    overrides.firstComment !== undefined
      ? overrides.firstComment
      : {
          authorLogin: "reviewer",
          authorAssociation: "MEMBER",
          isBot: false,
          body: "Please fix this",
          createdAt: "2026-12-08T00:00:00Z",
        };
  return {
    id: overrides.id ?? "PRRT_1",
    isResolved: overrides.isResolved ?? false,
    isOutdated: overrides.isOutdated ?? false,
    path: overrides.path !== undefined ? overrides.path : "src/index.ts",
    line: overrides.line !== undefined ? overrides.line : 10,
    commentCount: overrides.commentCount ?? 1,
    firstComment,
    lastComment:
      overrides.lastComment !== undefined
        ? overrides.lastComment
        : firstComment,
  };
}

describe("PR URL & PullRequestFacts normalization", () => {
  const baseRaw = {
    number: 76,
    url: "https://github.com/1natsu-vacation/agent-skills/pull/76",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "",
    headRefOid: "deadbeef",
    baseRefOid: "base",
    potentialMergeCommit: null,
    headRefName: "feat/x",
    baseRefName: "main",
    author: { login: "1natsu172", is_bot: false },
    mergedAt: null,
    headRepository: { name: "agent-skills" },
    headRepositoryOwner: { login: "1natsu-vacation" },
  };

  it("uses GraphQL for gh versions without baseRefOid support and caches the capability", async () => {
    const calls: string[][] = [];
    const provider = new GhPrProvider({
      runJson: async (argv) => {
        calls.push([...argv]);
        if (argv[1] === "pr") {
          if (argv.at(-1) === "url") return { url: baseRaw.url };
          throw new WatcherQueryError({
            kind: "command-exit",
            code: 1,
            retryable: false,
            detail: 'Unknown JSON field: "baseRefOid"',
          });
        }
        expect(argv.join(" ")).toContain("query PrFacts");
        expect(argv).toContain("pr=76");
        return { data: { repository: { pullRequest: baseRaw } } };
      },
    });
    const target = { kind: "query", pr: null, repo: null } as const;
    const facts = await provider.pullRequest(target);
    expect(facts.baseRefOid).toBe("base");
    expect(
      await provider.pullRequest({ kind: "context", context: facts.context }),
    ).toEqual(facts);
    expect(calls.map((a) => a[1])).toEqual(["pr", "pr", "api", "api"]);
    expect(isPermanentGhError('Unknown JSON field: "url"')).toBe(true);
  });

  it("extracts host/owner/repo/number from github.com and GHES URLs", () => {
    expect(parsePrUrl("https://github.com/org/repo/pull/12")).toEqual({
      host: "github.com",
      owner: "org",
      repo: "repo",
      number: 12 as never,
    });
    expect(parsePrUrl("https://ghe.example.com/team/app/pull/99")).toEqual({
      host: "ghe.example.com",
      owner: "team",
      repo: "app",
      number: 99 as never,
    });
  });

  it("rejects malformed PR URLs as non-retryable invalid-context-url", () => {
    for (const bad of [
      "http://github.com/org/repo/pull/12",
      "https://github.com/org/repo/issues/12",
      "https://github.com/org/repo/pull/12?foo=1",
      "https://github.com/org/repo/pull/0",
      "https://user:pass@github.com/org/repo/pull/12",
      "not-a-url",
    ]) {
      try {
        parsePrUrl(bad);
        throw new Error(`expected parsePrUrl(${bad}) to throw`);
      } catch (error) {
        expect(error).toBeInstanceOf(WatcherQueryError);
        if (!(error instanceof WatcherQueryError)) throw error;
        expect(error.failure.kind).toBe("invalid-context-url");
        expect(error.failure.retryable).toBe(false);
      }
    }
  });

  it("normalizes lifecycle, mergeability, approvalState, and nullable author", () => {
    expect(
      parsePullRequest({ ...baseRaw, reviewDecision: "", author: null }),
    ).toMatchObject({
      lifecycle: "open",
      mergeability: "clean",
      approvalState: "none",
      authorLogin: null,
    });
    expect(
      parsePullRequest({ ...baseRaw, author: { login: "" } }).authorLogin,
    ).toBeNull();
    expect(
      parsePullRequest({
        ...baseRaw,
        state: "MERGED",
        mergedAt: "2026-12-08T00:00:00Z",
      }).lifecycle,
    ).toBe("merged");
    expect(parsePullRequest({ ...baseRaw, state: "CLOSED" }).lifecycle).toBe(
      "closed",
    );

    expect(
      parsePullRequest({
        ...baseRaw,
        mergeable: "CONFLICTING",
        mergeStateStatus: "CLEAN",
      }).mergeability,
    ).toBe("conflicts");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "DIRTY" }).mergeability,
    ).toBe("conflicts");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "CONFLICTING" })
        .mergeability,
    ).toBe("conflicts");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "BEHIND" }).mergeability,
    ).toBe("behind");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "UNKNOWN" })
        .mergeability,
    ).toBe("computing");
    expect(
      parsePullRequest({
        ...baseRaw,
        mergeable: "UNKNOWN",
        mergeStateStatus: "CLEAN",
      }).mergeability,
    ).toBe("computing");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "BLOCKED" })
        .mergeability,
    ).toBe("blocked");
    expect(
      parsePullRequest({ ...baseRaw, mergeStateStatus: "UNSTABLE" })
        .mergeability,
    ).toBe("clean");

    expect(
      parsePullRequest({ ...baseRaw, reviewDecision: "APPROVED" })
        .approvalState,
    ).toBe("approved");
    expect(
      parsePullRequest({ ...baseRaw, reviewDecision: "REVIEW_REQUIRED" })
        .approvalState,
    ).toBe("review-required");
    expect(
      parsePullRequest({ ...baseRaw, reviewDecision: "CHANGES_REQUESTED" })
        .approvalState,
    ).toBe("changes-requested");
    expect(
      parsePullRequest({ ...baseRaw, reviewDecision: null }).approvalState,
    ).toBe("none");
  });

  it("fails closed on unknown enums or mismatched PR number as WatcherQueryError", () => {
    for (const mutated of [
      { ...baseRaw, reviewDecision: "MAYBE" },
      { ...baseRaw, mergeStateStatus: "FUTURE_STATE" },
      { ...baseRaw, mergeable: "KINDA" },
      { ...baseRaw, state: "UNKNOWN" },
      { ...baseRaw, number: 999 },
      { ...baseRaw, number: "76" },
      { ...baseRaw, headRepository: 123 },
      { ...baseRaw, headRepositoryOwner: "1natsu-vacation" },
    ]) {
      expect(() => parsePullRequest(mutated)).toThrow(WatcherQueryError);
    }
  });

  it("parses headRepo for same-repo, fork PRs, and deleted forks without altering upstream context", () => {
    expect(parsePullRequest(baseRaw).headRepo).toEqual({
      host: "github.com",
      owner: "1natsu-vacation",
      repo: "agent-skills",
    });

    const forkParsed = parsePullRequest({
      ...baseRaw,
      headRepository: { name: "my-fork-skills" },
      headRepositoryOwner: { login: "contributor" },
    });
    expect(forkParsed.context).toMatchObject({
      host: "github.com",
      owner: "1natsu-vacation",
      repo: "agent-skills",
    });
    expect(forkParsed.headRepo).toEqual({
      host: "github.com",
      owner: "contributor",
      repo: "my-fork-skills",
    });

    expect(
      parsePullRequest({
        ...baseRaw,
        headRepository: null,
        headRepositoryOwner: null,
      }).headRepo,
    ).toBeNull();
    expect(
      parsePullRequest({
        ...baseRaw,
        headRepository: null,
        headRepositoryOwner: { login: "contributor" },
      }).headRepo,
    ).toBeNull();
    expect(
      parsePullRequest({
        ...baseRaw,
        headRepository: { name: "" },
        headRepositoryOwner: { login: "contributor" },
      }).headRepo,
    ).toBeNull();
  });
});

it("does not derive a rejection from the git track", () => {
  expect(normalizeRollup("FAILURE")).toBe("failed");
  expect(normalizeRollup("ERROR")).toBe("failed");
  expect(normalizeRollup("PENDING")).toBe("pending");
  expect(normalizeRollup("EXPECTED")).toBe("pending");
  expect(normalizeRollup("SUCCESS")).toBe("clean");
  expect(normalizeRollup(null)).toBeNull();
});

describe("isBotAuthor and 10-case awaitingResolution truth table", () => {
  it("detects Bot via __typename=Bot or non-User [bot] suffix only", () => {
    expect(isBotAuthor({ typename: "Bot", login: "coderabbitai" })).toBe(true);
    expect(isBotAuthor({ typename: "Bot", login: "qodo-code-review" })).toBe(
      true,
    );
    expect(isBotAuthor({ typename: null, login: "dependabot[bot]" })).toBe(
      true,
    );
    expect(isBotAuthor({ typename: "Mannequin", login: "ci-app[BOT]" })).toBe(
      true,
    );
    expect(isBotAuthor({ typename: "User", login: "human[bot]" })).toBe(false);
    expect(isBotAuthor({ typename: "User", login: "bugbot" })).toBe(false);
    expect(isBotAuthor(null)).toBe(false);
  });

  it("evaluates all 10 awaitingResolution cases, keeps outdated unresolved threads, and excludes resolved", () => {
    const c = (login: string | null, isBot: boolean) => ({
      authorLogin: login,
      authorAssociation: isBot ? "NONE" : "MEMBER",
      isBot,
      body: "msg",
      createdAt: "2026-12-08T00:00:00Z",
    });

    // 1. Bot thread, no reply -> false (actionable)
    const botOnly = rawThread({
      id: "1_bot_only",
      firstComment: c("coderabbitai", true),
      lastComment: c("coderabbitai", true),
    });
    // 2. Bot thread, PR author replied last (case-insensitive) -> true
    const botAuthorReply = rawThread({
      id: "2_bot_author",
      commentCount: 2,
      firstComment: c("coderabbitai", true),
      lastComment: c("Pr-Author", false),
    });
    // 3. Bot thread, author replied then bot rebutted -> false
    const botRebutted = rawThread({
      id: "3_bot_rebutted",
      commentCount: 3,
      firstComment: c("coderabbitai", true),
      lastComment: c("coderabbitai", true),
    });
    // 4. Human thread, no reply -> false
    const humanOnly = rawThread({
      id: "4_human_only",
      firstComment: c("reviewer", false),
      lastComment: c("reviewer", false),
    });
    // 5. Human thread, PR author replied last -> true
    const humanAuthorReply = rawThread({
      id: "5_human_author",
      commentCount: 2,
      firstComment: c("reviewer", false),
      lastComment: c("pr-author", false),
    });
    // 6. Human thread, author replied then reviewer replied again -> false
    const humanRebutted = rawThread({
      id: "6_human_rebutted",
      commentCount: 3,
      firstComment: c("reviewer", false),
      lastComment: c("reviewer", false),
    });
    // 7. Third-party human replied last -> false
    const thirdPartyReply = rawThread({
      id: "7_third_party",
      commentCount: 2,
      firstComment: c("coderabbitai", true),
      lastComment: c("carol", false),
    });
    // 8. Bot reply matching authorLogin (bot author) -> false because !lastComment.isBot
    const botSelfReply = rawThread({
      id: "8_bot_self",
      commentCount: 2,
      firstComment: c("coderabbitai", true),
      lastComment: c("pr-author", true),
    });
    // 9. Missing lastComment or null lastComment.authorLogin -> false
    const nullComment = rawThread({
      id: "9_null_last",
      commentCount: 0,
      firstComment: null,
      lastComment: null,
    });
    // 10. Outdated unresolved thread with PR author reply -> kept and true; resolved -> excluded
    const outdatedAuthor = rawThread({
      id: "10_outdated",
      isOutdated: true,
      commentCount: 2,
      firstComment: c("reviewer", false),
      lastComment: c("pr-author", false),
    });
    const resolved = rawThread({ id: "11_resolved", isResolved: true });

    const built = buildReviewThreads(
      [
        botOnly,
        botAuthorReply,
        botRebutted,
        humanOnly,
        humanAuthorReply,
        humanRebutted,
        thirdPartyReply,
        botSelfReply,
        nullComment,
        outdatedAuthor,
        resolved,
      ],
      "pr-author",
    );

    expect(
      built.map((t) => [t.id, t.isBot, t.isOutdated, t.awaitingResolution]),
    ).toEqual([
      ["1_bot_only", true, false, false],
      ["2_bot_author", true, false, true],
      ["3_bot_rebutted", true, false, false],
      ["4_human_only", false, false, false],
      ["5_human_author", false, false, true],
      ["6_human_rebutted", false, false, false],
      ["7_third_party", true, false, false],
      ["8_bot_self", true, false, false],
      ["9_null_last", false, false, false],
      ["10_outdated", false, true, true],
    ]);

    expect(
      buildReviewThreads([humanAuthorReply], null)[0]?.awaitingResolution,
    ).toBe(false);
  });
});

describe("GhPrProvider viewerLogin caching & error handling", () => {
  it("parses viewer login fail-closed", () => {
    expect(parseViewerLogin({ login: "bob" })).toBe("bob");
    expect(parseViewerLogin({ login: "" })).toBeNull();
    expect(parseViewerLogin({ login: null })).toBeNull();
    expect(parseViewerLogin({})).toBeNull();
    expect(() => parseViewerLogin(null)).toThrow(WatcherQueryError);
    expect(() => parseViewerLogin({ login: 123 })).toThrow(WatcherQueryError);
  });

  it("caches viewerLogin once per host, degrades permanent 401/403 to null, and propagates transient errors", async () => {
    let calls = 0;
    const cachedProvider = new GhPrProvider({
      runJson: async (argv) => {
        calls += 1;
        expect(argv).toEqual(["gh", "api", "user", "--hostname", "github.com"]);
        return { login: "alice" };
      },
    });
    expect(await cachedProvider.viewerLogin("github.com")).toBe("alice");
    expect(await cachedProvider.viewerLogin("github.com")).toBe("alice");
    expect(calls).toBe(1);

    let ghesCalls = 0;
    const permProvider = new GhPrProvider({
      runJson: async (argv) => {
        ghesCalls += 1;
        expect(argv).toEqual([
          "gh",
          "api",
          "user",
          "--hostname",
          "ghe.example.com",
        ]);
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: false,
          code: 1,
          detail: "HTTP 403",
        });
      },
    });
    expect(await permProvider.viewerLogin("ghe.example.com")).toBeNull();
    expect(await permProvider.viewerLogin("ghe.example.com")).toBeNull();
    expect(ghesCalls).toBe(1);

    let transientCalls = 0;
    const transientProvider = new GhPrProvider({
      runJson: async () => {
        transientCalls += 1;
        if (transientCalls === 1) {
          throw new WatcherQueryError({
            kind: "command-exit",
            retryable: true,
            code: 1,
            detail: "HTTP 502",
          });
        }
        return { login: "alice" };
      },
    });
    await expect(
      transientProvider.viewerLogin("github.com"),
    ).rejects.toBeInstanceOf(WatcherQueryError);
    expect(await transientProvider.viewerLogin("github.com")).toBe("alice");
    expect(transientCalls).toBe(2);
  });

  it("keeps BLOCKED independent from aggregate failure", async () => {
    const ctx = defaultContext(76);
    const provider = new GhPrProvider({
      runJson: async (argv) => {
        if (argv[0] === "gh" && argv[1] === "pr") {
          return {
            number: 76,
            url: "https://github.com/owner/repo/pull/76",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            mergeStateStatus: "BLOCKED",
            reviewDecision: "APPROVED",
            headRefOid: "deadbeef",
            baseRefOid: "base",
            potentialMergeCommit: null,
            headRefName: "feat/x",
            baseRefName: "main",
            author: { login: "alice" },
            mergedAt: null,
          };
        }
        return {
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  state: "FAILURE",
                  contexts: {
                    totalCount: 0,
                    checkRunCount: 0,
                    statusContextCount: 0,
                    checkRunCountsByState: null,
                    statusContextCountsByState: null,
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [],
                  },
                },
              },
            },
          },
        };
      },
    });
    const facts = await provider.pullRequest({
      kind: "query",
      pr: ctx.number,
      repo: "owner/repo",
    });
    expect(facts.mergeability).toBe("blocked");
    const checks = await provider.checks(ctx, "deadbeef");
    expect(checks.rollupState).toBe("failed");
  });

  it("passes --hostname to all gh api calls including github.com", async () => {
    const seenArgvs: (readonly string[])[] = [];
    const ctx = defaultContext(76, "github.com");
    const provider = new GhPrProvider({
      runJson: async (argv) => {
        seenArgvs.push(argv);
        if (argv[0] === "gh" && argv[1] === "pr") {
          return {
            number: 76,
            url: "https://github.com/owner/repo/pull/76",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            mergeStateStatus: "CLEAN",
            reviewDecision: null,
            headRefOid: "deadbeef",
            baseRefOid: "base",
            potentialMergeCommit: null,
            headRefName: "feat/x",
            baseRefName: "main",
            author: { login: "alice" },
            mergedAt: null,
            headRepository: { name: "repo" },
            headRepositoryOwner: { login: "owner" },
          };
        }
        if (argv[2] === "user") return { login: "alice" };
        if (argv.join(" ").includes("ReviewThreads")) {
          return {
            data: {
              repository: {
                pullRequest: {
                  reviews: { totalCount: 0 },
                  comments: { totalCount: 0 },
                  reviewThreads: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [],
                  },
                },
              },
            },
          };
        }
        return {
          data: {
            repository: {
              object: {
                statusCheckRollup: null,
              },
            },
          },
        };
      },
    });
    await provider.pullRequest({ kind: "context", context: ctx });
    expect(await provider.viewerLogin("github.com")).toBe("alice");
    await provider.reviewThreads(ctx, "alice");
    await provider.checks(ctx, "deadbeef");
    expect(seenArgvs).toHaveLength(4);
    expect(seenArgvs[0]).toContain("-R");
    expect(seenArgvs[0]?.[seenArgvs[0].indexOf("-R") + 1]).toBe(
      "github.com/owner/repo",
    );
    for (const argv of seenArgvs.slice(1)) {
      const idx = argv.indexOf("--hostname");
      expect(idx).toBeGreaterThan(-1);
      expect(argv[idx + 1]).toBe("github.com");
    }
  });

  it("evaluates getTimeoutMs before each paginated page and aborts page 2 on deadline", async () => {
    const ctx = defaultContext(76);
    const seenTimeouts: (number | undefined)[] = [];
    let now = 0;
    const deadlineMs = 4_000;
    const getTimeoutMs = (): number => {
      const rem = deadlineMs - now;
      if (rem <= 0) {
        throw new WatcherQueryError({
          kind: "command-timeout",
          retryable: true,
          detail: "deadline exceeded",
        });
      }
      return rem;
    };

    const threadProvider = new GhPrProvider({
      runJson: async (_argv, timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        now += 3_000;
        return {
          data: {
            repository: {
              pullRequest: {
                reviews: { totalCount: 0 },
                comments: { totalCount: 0 },
                reviewThreads: {
                  pageInfo: {
                    hasNextPage: seenTimeouts.length === 1,
                    endCursor: seenTimeouts.length === 1 ? "c1" : null,
                  },
                  nodes: [],
                },
              },
            },
          },
        };
      },
    });
    await threadProvider.reviewThreads(ctx, "alice", { getTimeoutMs });
    expect(seenTimeouts).toEqual([4_000, 1_000]);

    seenTimeouts.length = 0;
    now = 0;
    const checkProvider = new GhPrProvider({
      runJson: async (_argv, timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        now += 4_500;
        return {
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  state: "SUCCESS",
                  contexts: {
                    totalCount: 0,
                    checkRunCount: 0,
                    statusContextCount: 0,
                    checkRunCountsByState: null,
                    statusContextCountsByState: null,
                    pageInfo: { hasNextPage: true, endCursor: "c1" },
                    nodes: [],
                  },
                },
              },
            },
          },
        };
      },
    });
    await expect(
      checkProvider.checks(ctx, "deadbeef", { getTimeoutMs }),
    ).rejects.toMatchObject({
      failure: { kind: "command-timeout", retryable: true },
    });
    expect(seenTimeouts).toEqual([4_000]);
  });
});

const mapNode = (v: Record<string, unknown>) =>
  mapRollupNode({ id: "c", ...v }, "sha");
describe("GraphQL thread & rollup parsing and pagination", () => {
  it("parses review threads with reviewCount and issueCommentCount", () => {
    const page = parseReviewThreadPage({
      data: {
        repository: {
          pullRequest: {
            reviews: { totalCount: 12 },
            comments: { totalCount: 3 },
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "PRRT_1",
                  isResolved: false,
                  isOutdated: true,
                  path: "a.ts",
                  line: null,
                  comments: {
                    totalCount: 2,
                    nodes: [
                      {
                        body: "first",
                        createdAt: "2026-12-08T00:00:00Z",
                        authorAssociation: "NONE",
                        author: { __typename: "Bot", login: "coderabbitai" },
                      },
                    ],
                  },
                  lastComments: {
                    nodes: [
                      {
                        body: "reply",
                        createdAt: "2026-12-08T00:05:00Z",
                        authorAssociation: "OWNER",
                        author: { __typename: "User", login: "alice" },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    });
    expect(page.reviewCount).toBe(12);
    expect(page.issueCommentCount).toBe(3);
    expect(page.threads[0]?.firstComment?.isBot).toBe(true);
    expect(page.threads[0]?.lastComment?.authorLogin).toBe("alice");
  });

  it("maps CheckRun and StatusContext fail-closed while preserving NEUTRAL/SKIPPED title", () => {
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "test",
        status: "IN_PROGRESS",
        conclusion: null,
      }),
    ).toMatchObject({ kind: "pending" });
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "test",
        status: "COMPLETED",
        conclusion: "SUCCESS",
      }),
    ).toMatchObject({ kind: "passed" });
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "CodeRabbit",
        status: "COMPLETED",
        conclusion: "NEUTRAL",
        title: "Rate limit exceeded",
      }),
    ).toMatchObject({
      kind: "skipped",
      name: "CodeRabbit",
      reportedState: "NEUTRAL",
      title: "Rate limit exceeded",
      link: "",
    });
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "lint",
        status: "COMPLETED",
        conclusion: "SKIPPED",
        title: null,
      }),
    ).toMatchObject({ kind: "skipped", reportedState: "SKIPPED" });
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "gate",
        status: "COMPLETED",
        conclusion: "ACTION_REQUIRED",
      }),
    ).toMatchObject({ kind: "failed", reportedState: "ACTION_REQUIRED" });
    expect(
      mapNode({
        __typename: "CheckRun",
        name: "new",
        status: "COMPLETED",
        conclusion: "FUTURE_VALUE",
      }),
    ).toMatchObject({ kind: "unknown", reportedState: "FUTURE_VALUE" });
    expect(
      mapNode({
        __typename: "StatusContext",
        context: "ci",
        state: "EXPECTED",
        description: "waiting",
      }),
    ).toMatchObject({
      kind: "pending",
      reportedState: "EXPECTED",
      title: "waiting",
    });
    expect(
      mapNode({
        __typename: "StatusContext",
        context: "ci",
        state: "ERROR",
      }),
    ).toMatchObject({ kind: "failed", reportedState: "ERROR" });
    expect(() => mapNode({ __typename: "FutureNode" })).toThrow(
      WatcherQueryError,
    );
  });

  it("treats null statusCheckRollup as clean zero-CI on page 1 and rejects null on continuation pages or null commit", () => {
    expect(
      parseCheckRollupPage(
        { data: { repository: { object: { statusCheckRollup: null } } } },
        true,
      ),
    ).toEqual({
      headRollupState: null,
      totals: null,
      observed: {},
      checks: [],
      endCursor: null,
    });
    expect(() =>
      parseCheckRollupPage(
        { data: { repository: { object: { statusCheckRollup: null } } } },
        false,
      ),
    ).toThrow(WatcherQueryError);
    expect(() =>
      parseCheckRollupPage({ data: { repository: { object: null } } }),
    ).toThrow(WatcherQueryError);
    expect(() => mapNode({ name: "broken" })).toThrow(WatcherQueryError);
    expect(() => mapNode({ __typename: 123 })).toThrow(WatcherQueryError);
    expect(() => mapNode({ __typename: "WorkflowRun" })).toThrow(
      WatcherQueryError,
    );
  });

  it("classifies GraphQL errors into permanent vs transient", () => {
    try {
      parseCheckRollupPage({
        errors: [
          { type: "NOT_FOUND", message: "Could not resolve to a Repository" },
        ],
      });
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure).toMatchObject({
        kind: "graphql-error",
        retryable: false,
      });
    }
    try {
      parseCheckRollupPage({
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
      });
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure).toMatchObject({
        kind: "graphql-error",
        retryable: true,
      });
    }
  });

  it("paginates threads and checks and fails closed on duplicate cursor loops", async () => {
    const ctx = defaultContext(10);
    let threadCall = 0;
    let checkCall = 0;
    const paginated = new GhPrProvider({
      runJson: async (argv) => {
        const q = argv.join(" ");
        if (q.includes("ReviewThreads")) {
          threadCall += 1;
          return {
            data: {
              repository: {
                pullRequest: {
                  reviews: { totalCount: 2 },
                  comments: { totalCount: 1 },
                  reviewThreads: {
                    pageInfo:
                      threadCall === 1
                        ? { hasNextPage: true, endCursor: "c1" }
                        : { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        id: `PRRT_${threadCall}`,
                        isResolved: false,
                        isOutdated: false,
                        path: "a.ts",
                        line: 1,
                        comments: { totalCount: 1, nodes: [] },
                        lastComments: { nodes: [] },
                      },
                    ],
                  },
                },
              },
            },
          };
        }
        checkCall += 1;
        return {
          data: {
            repository: {
              object: {
                statusCheckRollup: {
                  state: "SUCCESS",
                  contexts: {
                    totalCount: 2,
                    checkRunCount: 2,
                    statusContextCount: 0,
                    checkRunCountsByState: null,
                    statusContextCountsByState: null,
                    pageInfo:
                      checkCall === 1
                        ? { hasNextPage: true, endCursor: "r1" }
                        : { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        __typename: "CheckRun",
                        id: String(checkCall),
                        name: checkCall === 1 ? "a" : "b",
                        status: "COMPLETED",
                        conclusion: "SUCCESS",
                      },
                    ],
                  },
                },
              },
            },
          },
        };
      },
    });
    const threads = await paginated.reviewThreads(ctx, "pr-author");
    expect(threads.threads.map((x) => x.id)).toEqual(["PRRT_1", "PRRT_2"]);
    const checks = await paginated.checks(ctx, "sha1");
    expect(checks.checks.map((x) => x.name)).toEqual(["a", "b"]);

    const cyclic = new GhPrProvider({
      runJson: async () => ({
        data: {
          repository: {
            object: {
              statusCheckRollup: {
                state: "SUCCESS",
                contexts: {
                  totalCount: 0,
                  checkRunCount: 0,
                  statusContextCount: 0,
                  checkRunCountsByState: null,
                  statusContextCountsByState: null,
                  pageInfo: { hasNextPage: true, endCursor: "same" },
                  nodes: [],
                },
              },
            },
          },
        },
      }),
    });
    await expect(cyclic.checks(ctx, "sha1")).rejects.toBeInstanceOf(
      WatcherQueryError,
    );
  });
});

describe("error classification and subprocess execution", () => {
  it("distinguishes permanent gh errors from retryable rate-limit / network errors", () => {
    expect(isPermanentGhError("HTTP 401: Bad credentials")).toBe(true);
    expect(isPermanentGhError("HTTP 404: Not Found")).toBe(true);
    expect(isPermanentGhError("no pull requests found for branch feat")).toBe(
      true,
    );
    expect(isPermanentGhError("HTTP 403: Resource not accessible")).toBe(true);
    expect(
      isPermanentGhError("gh: Resource not accessible by integration"),
    ).toBe(true);
    expect(
      isPermanentGhError(
        "gh: Your token has not been granted the required scopes",
      ),
    ).toBe(true);
    expect(
      isPermanentGhError("Resource protected by organization SAML enforcement"),
    ).toBe(true);
    expect(isPermanentGhError("HTTP 403: API rate limit exceeded")).toBe(false);
    expect(isPermanentGhError("HTTP 429: Too Many Requests")).toBe(false);
    expect(isPermanentGhError("HTTP 502: Bad Gateway")).toBe(false);
    expect(isPermanentGhError("dial tcp: i/o timeout")).toBe(false);
  });

  it("streams >1MB stdout without buffer overflow", async () => {
    const res = await runCommand(
      [process.execPath, "-e", 'process.stdout.write("x".repeat(1_500_000))'],
      10_000,
    );
    expect(res.code).toBe(0);
    expect(res.stdout.length).toBe(1_500_000);
  });

  it("kills timed-out commands and throws retryable command-timeout", async () => {
    try {
      await runCommand(
        [process.execPath, "-e", "setTimeout(() => {}, 10_000)"],
        100,
      );
      throw new Error("expected timeout");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure.kind).toBe("command-timeout");
      expect(error.failure.retryable).toBe(true);
    }
  });

  it("throws non-retryable command-spawn when executable does not exist", async () => {
    try {
      await runCommand(["__definitely_nonexistent_binary_watch_pr__"], 5_000);
      throw new Error("expected spawn error");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure.kind).toBe("command-spawn");
      expect(error.failure.retryable).toBe(false);
    }
  });

  it("extracts structured GraphQL errors from stdout even when process exits non-zero", async () => {
    for (const [errType, expectedRetryable] of [
      ["FORBIDDEN", false],
      ["RATE_LIMITED", true],
    ] as const) {
      try {
        await runJson([
          process.execPath,
          "-e",
          `process.stdout.write(JSON.stringify({errors:[{type:${JSON.stringify(errType)},message:"gql failure"}]}));process.exit(1);`,
        ]);
        throw new Error("expected WatcherQueryError");
      } catch (error) {
        expect(error).toBeInstanceOf(WatcherQueryError);
        if (!(error instanceof WatcherQueryError)) throw error;
        expect(error.failure).toMatchObject({
          kind: "graphql-error",
          retryable: expectedRetryable,
        });
      }
    }
  });
});

function checkPage(
  nodes: unknown[],
  totalCount: number,
  endCursor: string | null = null,
  state = "FAILURE",
) {
  return {
    data: {
      repository: {
        object: {
          statusCheckRollup: {
            state,
            contexts: {
              nodes,
              totalCount,
              checkRunCount: totalCount,
              statusContextCount: 0,
              checkRunCountsByState: null,
              statusContextCountsByState: null,
              pageInfo: { hasNextPage: endCursor !== null, endCursor },
            },
          },
        },
      },
    },
  };
}

function runNode(
  id: number,
  conclusion: string | null = "SUCCESS",
  isRequired = false,
) {
  return {
    __typename: "CheckRun",
    id: String(id),
    name: "same name",
    isRequired,
    status: conclusion ? "COMPLETED" : "IN_PROGRESS",
    conclusion,
  };
}

it("reads all pages without deduplicating names or depending on order", async () => {
  for (const n of [0, 1, 2, 10, 99, 100, 101, 251, 10001]) {
    const nodes = Array.from({ length: n }, (_, i) =>
      runNode(i, i === 0 ? "CANCELLED" : i === n - 1 ? null : "SUCCESS"),
    );
    for (const ordered of [nodes, [...nodes].reverse()]) {
      const provider = new GhPrProvider({
        runJson: async (argv) => {
          const offset = Number(
            argv.find((x) => x.startsWith("after="))?.slice(6) ?? 0,
          );
          return checkPage(
            ordered.slice(offset, offset + 100),
            n,
            offset + 100 < n ? String(offset + 100) : null,
            n ? "FAILURE" : "SUCCESS",
          );
        },
      });
      const result = await provider.checks(defaultContext(), "head");
      expect(result.checks).toHaveLength(n);
      expect(result.checks.filter((c) => c.kind === "cancelled")).toHaveLength(
        n > 0 ? 1 : 0,
      );
      expect(result.checks.filter((c) => c.kind === "pending")).toHaveLength(
        n > 1 ? 1 : 0,
      );
      expect(result.changing).toBe(false);
    }
  }
});

it("observes head apps but evaluates required checks on the test merge when present", async () => {
  const provider = new GhPrProvider({
    runJson: async (argv) =>
      argv.includes("oid=merge")
        ? checkPage([runNode(1), runNode(3, "FAILURE", true)], 2)
        : checkPage(
            [runNode(1), runNode(2, null), runNode(4, "CANCELLED", true)],
            3,
          ),
  });
  const result = await provider.checks(
    defaultContext(),
    "head",
    undefined,
    "merge",
  );
  expect(result.checks).toHaveLength(4);
  expect(result.checks.find((c) => c.id === "3")).toMatchObject({
    kind: "failed",
    sourceOid: "merge",
    requirement: "required",
  });
  expect(result.checks.find((c) => c.id === "2")).toMatchObject({
    kind: "pending",
    sourceOid: "head",
  });
  expect(result.checks.find((c) => c.id === "4")).toMatchObject({
    requirement: "optional",
    reportedRequired: true,
  });
});
it("rejects incomplete or duplicate pages and recognizes normal progress", async () => {
  for (const nodes of [[runNode(1)], [runNode(1), runNode(1)]]) {
    const provider = new GhPrProvider({
      runJson: async () => checkPage(nodes, 2),
    });
    await expect(
      provider.checks(defaultContext(), "sha"),
    ).rejects.toBeInstanceOf(WatcherQueryError);
  }
  const provider = new GhPrProvider({
    runJson: async (argv) =>
      argv.includes("after=next")
        ? checkPage([runNode(2)], 2, null, "SUCCESS")
        : checkPage([runNode(1, null)], 2, "next", "PENDING"),
  });
  expect((await provider.checks(defaultContext(), "sha")).changing).toBe(true);
});

it("confirms the complete observation, including late reviews and same-SHA reruns", async () => {
  const provider = new GhPrProvider();
  const fake = fakeProvider();
  const context = defaultContext(42);
  const facts = await fake.pullRequest({ kind: "context", context });
  const checks = [
    mapRollupNode(runNode(1), "abc1234"),
    mapRollupNode(runNode(2), "abc1234"),
  ];
  const snapshot = {
    kind: "open",
    context,
    facts,
    viewerLogin: "pr-author",
    ...(await fake.reviewThreads(context, facts.authorLogin)),
    checks: { checks, rollupState: "clean" },
  } as const;
  provider.pullRequest = fake.pullRequest;
  provider.reviewThreads = fake.reviewThreads;
  provider.checks = async () => ({
    checks: [...checks].reverse(),
    rollupState: "clean",
  });
  expect(await provider.confirm(snapshot)).toBe(true);
  provider.reviewThreads = fakeProvider({
    threads: [reviewThread()],
  }).reviewThreads;
  expect(await provider.confirm(snapshot)).toBe(false);
  provider.reviewThreads = fake.reviewThreads;
  for (const field of ["baseRefOid", "headRefOid", "comparisonOid"]) {
    provider.pullRequest = async () => ({ ...facts, [field]: "new" });
    expect(await provider.confirm(snapshot)).toBe(false);
  }
  provider.pullRequest = fake.pullRequest;
  provider.checks = async () => ({
    checks: [checks[0], { ...checks[1], id: "new" }],
    rollupState: "clean",
  });
  expect(await provider.confirm(snapshot)).toBe(false);
});
it("flags a stable mismatch even when another optional failure explains a red rollup", async () => {
  const page = checkPage([runNode(1, "FAILURE"), runNode(2)], 2);
  const { contexts } = page.data.repository.object.statusCheckRollup;
  Object.assign(contexts, {
    checkRunCountsByState: [{ state: "FAILURE", count: 2 }],
    statusContextCountsByState: [],
  });
  const provider = new GhPrProvider({ runJson: async () => page });
  expect((await provider.checks(defaultContext(), "head")).inconsistent).toBe(
    true,
  );
});

for (const available of ["both", "CheckRun", "StatusContext"] as const) {
  it(`accepts matching histograms when available for ${available}`, async () => {
    const page = checkPage(
      [
        runNode(1),
        runNode(2),
        {
          __typename: "StatusContext",
          id: "s",
          context: "lint",
          state: "SUCCESS",
          isRequired: false,
        },
      ],
      3,
      null,
      "SUCCESS",
    );
    const { contexts } = page.data.repository.object.statusCheckRollup;
    Object.assign(contexts, {
      checkRunCount: 2,
      statusContextCount: 1,
      checkRunCountsByState:
        available === "StatusContext" ? null : [{ state: "SUCCESS", count: 2 }],
      statusContextCountsByState:
        available === "CheckRun" ? null : [{ state: "SUCCESS", count: 1 }],
    });
    const provider = new GhPrProvider({ runJson: async () => page });
    expect(await provider.checks(defaultContext(), "head")).toMatchObject({
      changing: false,
      inconsistent: false,
    });
  });
}

it("validates each available histogram even if the other kind is unavailable", async () => {
  for (const run of [true, false]) {
    const page = checkPage(
      run
        ? [runNode(1, "FAILURE"), runNode(2)]
        : [
            {
              __typename: "StatusContext",
              id: "s",
              context: "lint",
              state: "FAILURE",
              isRequired: false,
            },
          ],
      run ? 2 : 1,
    );
    const { contexts } = page.data.repository.object.statusCheckRollup;
    Object.assign(
      contexts,
      run
        ? { checkRunCountsByState: [{ state: "FAILURE", count: 2 }] }
        : {
            checkRunCount: 0,
            statusContextCount: 1,
            statusContextCountsByState: [{ state: "SUCCESS", count: 1 }],
          },
    );
    const provider = new GhPrProvider({ runJson: async () => page });
    expect((await provider.checks(defaultContext(), "head")).inconsistent).toBe(
      true,
    );
  }
});

it("waits for aggregate-only progress from either source", async () => {
  for (const pendingOid of ["head", "merge"]) {
    for (const state of ["PENDING", "EXPECTED"]) {
      const provider = new GhPrProvider({
        runJson: async (argv) =>
          argv.includes("oid=" + pendingOid)
            ? checkPage([], 0, null, state)
            : checkPage([runNode(1)], 1, null, "SUCCESS"),
      });
      const result = await provider.checks(
        defaultContext(),
        "head",
        undefined,
        "merge",
      );
      expect(result.rollupState).toBe("pending");
      expect(result.sources?.find((s) => s.evaluated)?.oid).not.toBe(
        pendingOid,
      );
    }
  }
});

it("does not trust a green aggregate that contradicts an optional failure", async () => {
  for (const badOid of ["head", "merge"]) {
    const provider = new GhPrProvider({
      runJson: async (argv) =>
        argv.includes("oid=" + badOid)
          ? checkPage([runNode(2, "FAILURE")], 1, null, "SUCCESS")
          : checkPage([runNode(1)], 1, null, "SUCCESS"),
    });
    const result = await provider.checks(
      defaultContext(),
      "head",
      undefined,
      "merge",
    );
    expect(result.inconsistent).toBe(true);
  }
});

it("waits for both confirmation queries and prioritizes permanent failures", async () => {
  const context = defaultContext(42);
  const fake = fakeProvider();
  const facts = await fake.pullRequest({ kind: "context", context });
  const provider = new GhPrProvider();
  const permanent = new WatcherQueryError({
    kind: "graphql-error",
    retryable: false,
    detail: "FORBIDDEN",
  });
  provider.checks = async () => {
    throw new WatcherQueryError({
      kind: "graphql-error",
      retryable: true,
      detail: "rate limit",
    });
  };
  provider.reviewThreads = async () => {
    await Promise.resolve();
    throw permanent;
  };
  await expect(
    provider.confirm({
      kind: "open",
      context,
      facts,
      viewerLogin: "pr-author",
      ...(await fake.reviewThreads(context, facts.authorLogin)),
      checks: await fake.checks(context, "abc1234"),
    }),
  ).rejects.toBe(permanent);
});
