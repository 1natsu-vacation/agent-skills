import { describe, expect, it } from "bun:test";
import {
  WatcherQueryError,
  buildReviewThreads,
  isBotAuthor,
  isPermanentGhError,
  mapRollupNode,
  needsActorLookup,
  parseCheckRollupPage,
  parsePrUrl,
  parsePullRequest,
  parseReviewThreadPage,
  parseViewerLogin,
  readViewerLogin,
  resolveCheckRollup,
  resolveReviewThreads,
  runCommand,
  runJson,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/github.mts";
import { defaultContext, fakeReader, passingCheck, rawThread } from "./fakes.test-helper.ts";

describe("PR URL & PullRequestFacts parsing", () => {
  const baseRaw = {
    number: 76,
    url: "https://github.com/1natsu-vacation/agent-skills/pull/76",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "",
    headRefOid: "deadbeef",
    headRefName: "feat/x",
    baseRefName: "main",
    author: { login: "1natsu172", is_bot: false },
    mergedAt: null,
  };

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

  it("normalizes empty reviewDecision and empty author.login to null and accepts null author", () => {
    const parsed = parsePullRequest({ ...baseRaw, reviewDecision: "", author: null });
    expect(parsed.reviewDecision).toBeNull();
    expect(parsed.authorLogin).toBeNull();
    expect(parsed.context.owner).toBe("1natsu-vacation");
    expect(parsePullRequest({ ...baseRaw, author: { login: "" } }).authorLogin).toBeNull();
  });

  it("fails closed on unknown enums or mismatched PR number as WatcherQueryError", () => {
    for (const mutated of [
      { ...baseRaw, reviewDecision: "MAYBE" },
      { ...baseRaw, mergeStateStatus: "FUTURE_STATE" },
      { ...baseRaw, mergeable: "KINDA" },
      { ...baseRaw, state: "UNKNOWN" },
      { ...baseRaw, number: 999 },
      { ...baseRaw, number: "76" },
    ]) {
      expect(() => parsePullRequest(mutated)).toThrow(WatcherQueryError);
    }
  });
});

describe("isBotAuthor and awaitingResolution", () => {
  it("detects Bot via __typename=Bot or non-User [bot] suffix only", () => {
    expect(isBotAuthor({ typename: "Bot", login: "coderabbitai" })).toBe(true);
    expect(isBotAuthor({ typename: "Bot", login: "qodo-code-review" })).toBe(true);
    expect(isBotAuthor({ typename: null, login: "dependabot[bot]" })).toBe(true);
    expect(isBotAuthor({ typename: "Mannequin", login: "ci-app[BOT]" })).toBe(true);
    expect(isBotAuthor({ typename: "User", login: "human[bot]" })).toBe(false);
    expect(isBotAuthor({ typename: "User", login: "bugbot" })).toBe(false);
    expect(isBotAuthor(null)).toBe(false);
  });

  it("marks only bot threads with PR author last reply as awaitingResolution", () => {
    const botAwaiting = rawThread({
      id: "PRRT_bot_replied",
      commentCount: 2,
      firstComment: { authorLogin: "qodo-code-review", authorAssociation: "NONE", isBot: true, body: "bug", createdAt: "t1" },
      lastComment: { authorLogin: "Pr-Author", authorAssociation: "OWNER", isBot: false, body: "fixed", createdAt: "t2" },
    });
    const botRebutted = rawThread({
      id: "PRRT_bot_rebutted",
      commentCount: 3,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "bug", createdAt: "t1" },
      lastComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "still broken", createdAt: "t3" },
    });
    const humanReplied = rawThread({
      id: "PRRT_human_replied",
      commentCount: 2,
      firstComment: { authorLogin: "teammate", authorAssociation: "MEMBER", isBot: false, body: "please change", createdAt: "t1" },
      lastComment: { authorLogin: "pr-author", authorAssociation: "OWNER", isBot: false, body: "done", createdAt: "t2" },
    });
    const resolved = rawThread({ id: "PRRT_resolved", isResolved: true });

    const built = buildReviewThreads([botAwaiting, botRebutted, humanReplied, resolved], "pr-author");
    expect(built.map((t) => [t.id, t.isBot, t.awaitingResolution])).toEqual([
      ["PRRT_bot_replied", true, true],
      ["PRRT_bot_rebutted", true, false],
      ["PRRT_human_replied", false, false],
    ]);
  });

  it("does not mark a bot-authored PR self-thread as awaitingResolution", () => {
    const selfThread = rawThread({
      id: "PRRT_self",
      commentCount: 2,
      firstComment: { authorLogin: "dependabot", authorAssociation: "NONE", isBot: true, body: "note", createdAt: "t1" },
      lastComment: { authorLogin: "dependabot", authorAssociation: "NONE", isBot: true, body: "update", createdAt: "t2" },
    });
    expect(buildReviewThreads([selfThread], "dependabot")[0]?.awaitingResolution).toBe(false);
  });

  it("treats actorLogin last replies as awaitingResolution while excluding third-party and bot replies", () => {
    const actorReplied = rawThread({
      id: "PRRT_actor",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "Bob", authorAssociation: "COLLABORATOR", isBot: false, body: "fixed", createdAt: "t2" },
    });
    const thirdPartyReplied = rawThread({
      id: "PRRT_third_party",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "carol", authorAssociation: "MEMBER", isBot: false, body: "also check this", createdAt: "t2" },
    });
    const botAsActorReplied = rawThread({
      id: "PRRT_bot_actor",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "bob", authorAssociation: "COLLABORATOR", isBot: true, body: "bot reply", createdAt: "t2" },
    });
    const selfActor = rawThread({
      id: "PRRT_self_actor",
      commentCount: 2,
      firstComment: { authorLogin: "bob", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "bob", authorAssociation: "NONE", isBot: false, body: "note", createdAt: "t2" },
    });

    const built = buildReviewThreads([actorReplied, thirdPartyReplied, botAsActorReplied, selfActor], "alice", "bob");
    expect(built.map((t) => [t.id, t.awaitingResolution, t.humanHoldReason])).toEqual([
      ["PRRT_actor", true, null],
      ["PRRT_third_party", false, "third-party-reply"],
      ["PRRT_bot_actor", false, null],
      ["PRRT_self_actor", false, null],
    ]);
    expect(buildReviewThreads([actorReplied], null, "bob")[0]?.awaitingResolution).toBe(true);

    const unavailableActor = buildReviewThreads([actorReplied], "alice", null);
    expect(unavailableActor[0]?.awaitingResolution).toBe(false);
    expect(unavailableActor[0]?.humanHoldReason).toBe("actor-unavailable");
  });

  it("parses viewer login fail-closed and degrades permanent viewer errors to null", async () => {
    expect(parseViewerLogin({ login: "bob" })).toBe("bob");
    expect(parseViewerLogin({ login: "" })).toBeNull();
    expect(parseViewerLogin({ login: null })).toBeNull();
    expect(parseViewerLogin({})).toBeNull();
    expect(() => parseViewerLogin(null)).toThrow(WatcherQueryError);
    expect(() => parseViewerLogin({ login: 123 })).toThrow(WatcherQueryError);

    expect(await readViewerLogin({ ...fakeReader(), viewerLogin: undefined }, "github.com")).toBeNull();
    const permanentReader = fakeReader({
      viewerLogin: async () => {
        throw new WatcherQueryError({ kind: "command-exit", retryable: false, code: 1, detail: "HTTP 403" });
      },
    });
    expect(await readViewerLogin(permanentReader, "github.com")).toBeNull();

    const transientReader = fakeReader({
      viewerLogin: async () => {
        throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "HTTP 502" });
      },
    });
    await expect(readViewerLogin(transientReader, "github.com")).rejects.toBeInstanceOf(WatcherQueryError);
  });

  it("resolves viewerLogin lazily only when a non-author human replied to an unresolved bot thread", async () => {
    const ctx = defaultContext(10);
    const authorReplied = rawThread({
      id: "PRRT_author",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "pr-author", authorAssociation: "OWNER", isBot: false, body: "done", createdAt: "t2" },
    });
    const humanThread = rawThread({ id: "PRRT_human", commentCount: 2 });
    const botLast = rawThread({
      id: "PRRT_bot_last",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "still", createdAt: "t2" },
    });
    expect(needsActorLookup([authorReplied, humanThread, botLast], "pr-author")).toBe(false);

    const noLookupReader = fakeReader({ rawThreads: [authorReplied, humanThread, botLast], viewerLogin: "bob" });
    await resolveReviewThreads(noLookupReader, ctx, "pr-author");
    expect(noLookupReader.calls.filter((c) => c.startsWith("viewerLogin:"))).toHaveLength(0);

    const collabReplied = rawThread({
      id: "PRRT_collab",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "bob", authorAssociation: "COLLABORATOR", isBot: false, body: "fixed", createdAt: "t2" },
    });
    expect(needsActorLookup([collabReplied], "alice")).toBe(true);

    const lookupReader = fakeReader({ rawThreads: [collabReplied], viewerLogin: "bob" });
    const res = await resolveReviewThreads(lookupReader, ctx, "alice");
    expect(lookupReader.calls.filter((c) => c === "viewerLogin:github.com")).toHaveLength(1);
    expect(res.threads[0]?.awaitingResolution).toBe(true);
  });
});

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
    expect(mapRollupNode({ __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: null })).toMatchObject({ kind: "pending" });
    expect(mapRollupNode({ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" })).toMatchObject({ kind: "passed" });
    expect(mapRollupNode({ __typename: "CheckRun", name: "CodeRabbit", status: "COMPLETED", conclusion: "NEUTRAL", title: "Rate limit exceeded" })).toEqual({
      kind: "skipped",
      name: "CodeRabbit",
      reportedState: "NEUTRAL",
      title: "Rate limit exceeded",
      link: "",
    });
    expect(mapRollupNode({ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SKIPPED", title: null })).toMatchObject({ kind: "skipped", reportedState: "SKIPPED" });
    expect(mapRollupNode({ __typename: "CheckRun", name: "gate", status: "COMPLETED", conclusion: "ACTION_REQUIRED" })).toMatchObject({ kind: "failed", reportedState: "ACTION_REQUIRED" });
    expect(mapRollupNode({ __typename: "CheckRun", name: "new", status: "COMPLETED", conclusion: "FUTURE_VALUE" })).toMatchObject({ kind: "failed", reportedState: "FUTURE_VALUE" });
    expect(mapRollupNode({ __typename: "StatusContext", context: "ci", state: "EXPECTED", description: "waiting" })).toMatchObject({ kind: "pending", reportedState: "EXPECTED", title: "waiting" });
    expect(mapRollupNode({ __typename: "StatusContext", context: "ci", state: "ERROR" })).toMatchObject({ kind: "failed", reportedState: "ERROR" });
    expect(mapRollupNode({ __typename: "FutureNode" })).toBeNull();
  });

  it("treats null statusCheckRollup as clean zero-CI on page 1 and rejects null on continuation pages or null commit", () => {
    expect(parseCheckRollupPage({ data: { repository: { object: { statusCheckRollup: null } } } }, true)).toEqual({
      headRollupState: null,
      checks: [],
      endCursor: null,
    });
    expect(() => parseCheckRollupPage({ data: { repository: { object: { statusCheckRollup: null } } } }, false)).toThrow(WatcherQueryError);
    expect(() => parseCheckRollupPage({ data: { repository: { object: null } } })).toThrow(WatcherQueryError);
    expect(() => mapRollupNode({ name: "broken" })).toThrow(WatcherQueryError);
    expect(() => mapRollupNode({ __typename: 123 })).toThrow(WatcherQueryError);
    expect(mapRollupNode({ __typename: "WorkflowRun" })).toBeNull();
  });

  it("classifies GraphQL errors into permanent vs transient", () => {
    try {
      parseCheckRollupPage({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] });
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure).toMatchObject({ kind: "graphql-error", retryable: false });
    }
    try {
      parseCheckRollupPage({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] });
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(WatcherQueryError);
      if (!(error instanceof WatcherQueryError)) throw error;
      expect(error.failure).toMatchObject({ kind: "graphql-error", retryable: true });
    }
  });

  it("paginates threads and checks and fails closed on duplicate cursor loops", async () => {
    const reader = fakeReader({
      threadPages: [
        { threads: [rawThread({ id: "PRRT_1" })], reviewCount: 2, issueCommentCount: 1, endCursor: "c1" },
        { threads: [rawThread({ id: "PRRT_2" })], reviewCount: 2, issueCommentCount: 1, endCursor: null },
      ],
      rollupPages: [
        { headRollupState: "SUCCESS", checks: [passingCheck("a")], endCursor: "r1" },
        { headRollupState: "SUCCESS", checks: [passingCheck("b")], endCursor: null },
      ],
    });
    const ctx = defaultContext(10);
    const t = await resolveReviewThreads(reader, ctx, "pr-author");
    expect(t.threads.map((x) => x.id)).toEqual(["PRRT_1", "PRRT_2"]);
    const c = await resolveCheckRollup(reader, ctx, "sha1");
    expect(c.checks.map((x) => x.name)).toEqual(["a", "b"]);

    const cyclic = fakeReader({
      rollupPages: [
        { headRollupState: "SUCCESS", checks: [], endCursor: "same" },
        { headRollupState: "SUCCESS", checks: [], endCursor: "same" },
      ],
    });
    await expect(resolveCheckRollup(cyclic, ctx, "sha1")).rejects.toBeInstanceOf(WatcherQueryError);
  });
});

describe("error classification and subprocess execution", () => {
  it("distinguishes permanent gh errors from retryable rate-limit / network errors", () => {
    expect(isPermanentGhError("HTTP 401: Bad credentials")).toBe(true);
    expect(isPermanentGhError("HTTP 404: Not Found")).toBe(true);
    expect(isPermanentGhError("no pull requests found for branch feat")).toBe(true);
    expect(isPermanentGhError("HTTP 403: Resource not accessible")).toBe(true);
    expect(isPermanentGhError("gh: Resource not accessible by integration")).toBe(true);
    expect(isPermanentGhError("gh: Your token has not been granted the required scopes")).toBe(true);
    expect(isPermanentGhError("Resource protected by organization SAML enforcement")).toBe(true);
    expect(isPermanentGhError("HTTP 403: API rate limit exceeded")).toBe(false);
    expect(isPermanentGhError("HTTP 429: Too Many Requests")).toBe(false);
    expect(isPermanentGhError("HTTP 502: Bad Gateway")).toBe(false);
    expect(isPermanentGhError("dial tcp: i/o timeout")).toBe(false);
  });

  it("streams >1MB stdout without buffer overflow", async () => {
    const res = await runCommand([process.execPath, "-e", 'process.stdout.write("x".repeat(1_500_000))'], 10_000);
    expect(res.code).toBe(0);
    expect(res.stdout.length).toBe(1_500_000);
  });

  it("kills timed-out commands and throws retryable command-timeout", async () => {
    try {
      await runCommand([process.execPath, "-e", "setTimeout(() => {}, 10_000)"], 100);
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
        expect(error.failure).toMatchObject({ kind: "graphql-error", retryable: expectedRetryable });
      }
    }
  });
});
