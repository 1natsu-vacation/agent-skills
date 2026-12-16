import { describe, expect, it } from "bun:test";
import { WatcherQueryError } from "../../skills/1natsu-pr-steward/scripts/watch-pr/github.mts";
import {
  assessGitHubMerge,
  buildCiState,
  classifyPr,
  queryBackoffSeconds,
  readSnapshot,
  runOnce,
  runWatch,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";
import type {
  GitHubReader,
  MergeStateStatus,
  PollingOptions,
  ProgressVerdict,
  RollupState,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  defaultContext,
  failedCheck,
  fakeClock,
  fakeReader,
  passingCheck,
  pendingCheck,
  rawThread,
  skippedCheck,
} from "./fakes.test-helper.ts";

const defaultPolling: PollingOptions = {
  interval: 10,
  timeout: 0,
  maxQueryErrors: 3,
  allowDraft: false,
};

describe("assessGitHubMerge & buildCiState", () => {
  it("covers the mergeStateStatus x headRollupState truth table", () => {
    const cases: readonly [MergeStateStatus, RollupState, "allowed" | "refused"][] = [
      ["BLOCKED", "FAILURE", "refused"],
      ["BLOCKED", "ERROR", "refused"],
      ["BLOCKED", "PENDING", "allowed"],
      ["BLOCKED", "EXPECTED", "allowed"],
      ["BLOCKED", "SUCCESS", "allowed"],
      ["BLOCKED", null, "allowed"],
      ["UNSTABLE", "FAILURE", "allowed"],
      ["UNKNOWN", "FAILURE", "allowed"],
      ["CLEAN", "SUCCESS", "allowed"],
    ];
    for (const [mergeStateStatus, headRollupState, expected] of cases) {
      expect(assessGitHubMerge({ mergeStateStatus, headRollupState }).kind).toBe(expected);
    }
  });

  it("treats 0 checks with null rollup as ci-clean and PENDING/EXPECTED rollup as ci-pending", () => {
    expect(buildCiState({ checks: [], mergeStateStatus: "CLEAN", headRollupState: null }).kind).toBe("ci-clean");
    expect(buildCiState({ checks: [skippedCheck()], mergeStateStatus: "CLEAN", headRollupState: "SUCCESS" }).kind).toBe("ci-clean");
    const pendingRollup = buildCiState({ checks: [], mergeStateStatus: "BLOCKED", headRollupState: "EXPECTED" });
    expect(pendingRollup).toMatchObject({ kind: "ci-pending", pendingReason: "rollup", headRollupState: "EXPECTED" });
  });
});

describe("readSnapshot & classifyPr", () => {
  const target = { kind: "query" as const, pr: null, repo: null };

  it("short-circuits MERGED and CLOSED before GraphQL calls", async () => {
    const mergedReader = fakeReader({ facts: { state: "MERGED", mergedAt: "2026-12-08T00:00:00Z" } });
    const merged = await readSnapshot({ reader: mergedReader, target });
    expect(merged.kind).toBe("merged");
    expect(mergedReader.calls).toEqual(["pullRequest:query:auto:local"]);
    expect(classifyPr(merged).kind).toBe("merged");

    const closedReader = fakeReader({ facts: { state: "CLOSED", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" } });
    const closed = await readSnapshot({ reader: closedReader, target });
    expect(closed.kind).toBe("closed");
    expect(closedReader.calls).toEqual(["pullRequest:query:auto:local"]);
    expect(classifyPr(closed)).toMatchObject({ kind: "blocker", blocker: { kind: "merge-gate", reason: "closed-without-merge" } });
  });

  it("enforces blocker precedence: conflicts > behind-base > threads > CI > immediate gates > waiting > post-check gates > ready", async () => {
    const conflict = await readSnapshot({
      reader: fakeReader({ facts: { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, rawThreads: [rawThread()], checks: [failedCheck()] }),
      target,
    });
    expect(classifyPr(conflict)).toMatchObject({ kind: "blocker", blocker: { kind: "merge-conflicts" } });

    const behind = await readSnapshot({
      reader: fakeReader({ facts: { mergeStateStatus: "BEHIND" }, rawThreads: [rawThread()], checks: [failedCheck()] }),
      target,
    });
    expect(classifyPr(behind)).toMatchObject({ kind: "blocker", blocker: { kind: "behind-base" } });

    const threads = await readSnapshot({
      reader: fakeReader({ rawThreads: [rawThread()], checks: [failedCheck()] }),
      target,
    });
    expect(classifyPr(threads)).toMatchObject({ kind: "blocker", blocker: { kind: "review-threads" } });

    const ciFail = await readSnapshot({
      reader: fakeReader({ facts: { isDraft: true }, checks: [failedCheck()] }),
      target,
    });
    expect(classifyPr(ciFail)).toMatchObject({ kind: "blocker", blocker: { kind: "failing-checks", ci: { kind: "ci-failing" } } });

    const githubRejected = await readSnapshot({
      reader: fakeReader({ facts: { mergeStateStatus: "BLOCKED" }, checks: [passingCheck()], headRollupState: "FAILURE" }),
      target,
    });
    expect(classifyPr(githubRejected)).toMatchObject({ kind: "blocker", blocker: { kind: "failing-checks", ci: { kind: "ci-github-rejected" } } });
  });

  it("stops immediately on Draft PR without waiting for pending CI unless --allow-draft is set", async () => {
    const draftPending = await readSnapshot({
      reader: fakeReader({ facts: { isDraft: true, mergeStateStatus: "DRAFT" }, checks: [pendingCheck()] }),
      target,
    });
    expect(classifyPr(draftPending, false)).toMatchObject({ kind: "blocker", blocker: { kind: "merge-gate", reason: "draft-pr" } });
    expect(classifyPr(draftPending, true)).toMatchObject({ kind: "waiting", reason: { kind: "pending-checks" } });

    const draftClean = await readSnapshot({
      reader: fakeReader({ facts: { isDraft: true, mergeStateStatus: "DRAFT", reviewDecision: null }, checks: [passingCheck()] }),
      target,
    });
    expect(classifyPr(draftClean, true)).toMatchObject({ kind: "ready", pr: { proof: { gate: { draft: "draft-allowed" } } } });
  });

  it("waits when mergeable or mergeStateStatus is UNKNOWN and never reports READY", async () => {
    const unknownMergeable = await readSnapshot({
      reader: fakeReader({ facts: { mergeable: "UNKNOWN", mergeStateStatus: "CLEAN" }, checks: [passingCheck()] }),
      target,
    });
    expect(classifyPr(unknownMergeable)).toMatchObject({ kind: "waiting", reason: { kind: "mergeability-unknown" } });

    const unknownState = await readSnapshot({
      reader: fakeReader({ facts: { mergeable: "MERGEABLE", mergeStateStatus: "UNKNOWN" }, checks: [] }),
      target,
    });
    expect(classifyPr(unknownState)).toMatchObject({ kind: "waiting", reason: { kind: "mergeability-unknown" } });
  });

  it("stops on post-check REVIEW_REQUIRED and non-CI BLOCKED after checks finish", async () => {
    const reviewReqPending = await readSnapshot({
      reader: fakeReader({ facts: { reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED" }, checks: [pendingCheck()], headRollupState: "PENDING" }),
      target,
    });
    expect(classifyPr(reviewReqPending).kind).toBe("waiting");

    const reviewReqClean = await readSnapshot({
      reader: fakeReader({ facts: { reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED" }, checks: [passingCheck()], headRollupState: "SUCCESS" }),
      target,
    });
    expect(classifyPr(reviewReqClean)).toMatchObject({ kind: "blocker", blocker: { kind: "merge-gate", reason: "review-required" } });

    const blockedClean = await readSnapshot({
      reader: fakeReader({ facts: { reviewDecision: "APPROVED", mergeStateStatus: "BLOCKED" }, checks: [passingCheck()], headRollupState: "SUCCESS" }),
      target,
    });
    expect(classifyPr(blockedClean)).toMatchObject({ kind: "blocker", blocker: { kind: "merge-gate", reason: "merge-blocked" } });
  });

  it("allows READY with awaitingResolution bot threads while blocking on human threads", async () => {
    const botAwaiting = rawThread({
      id: "PRRT_bot",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "pr-author", authorAssociation: "OWNER", isBot: false, body: "fixed", createdAt: "t2" },
    });
    const snap = await readSnapshot({ reader: fakeReader({ rawThreads: [botAwaiting] }), target });
    const decision = classifyPr(snap);
    expect(decision.kind).toBe("ready");
    if (decision.kind === "ready") {
      expect(decision.pr.awaitingResolutionThreads.map((t) => t.id)).toEqual(["PRRT_bot"]);
    }
  });
});

describe("runOnce, runWatch, retries, and deadline", () => {
  const target = { kind: "query" as const, pr: null, repo: null };

  it("runOnce returns SNAPSHOT on success and exits 7 immediately without sleeping on transient failure", async () => {
    const { clock, sleeps } = fakeClock();
    const ok = await runOnce({ reader: fakeReader(), clock, target, allowDraft: false });
    expect(ok).toMatchObject({ kind: "SNAPSHOT", mode: "once", exitCode: 0, decision: { kind: "ready" } });

    const failingReader: GitHubReader = {
      ...fakeReader(),
      async pullRequest() {
        throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "502" });
      },
    };
    const err = await runOnce({ reader: failingReader, clock, target, allowDraft: false });
    expect(err).toMatchObject({ kind: "BLOCKER", exitCode: 7, blocker: { kind: "status-query", failures: 1 } });
    expect(sleeps).toEqual([]);
  });

  it("pins PrContext after the first poll and transitions WAITING -> READY", async () => {
    let poll = 0;
    const base = fakeReader();
    const calls: string[] = [];
    const reader: GitHubReader = {
      ...base,
      async pullRequest(t, opts) {
        calls.push(t.kind === "context" ? `ctx:${t.context.number}` : "query");
        poll += 1;
        return base.pullRequest(t, opts);
      },
      async checkRollupPage(ctx, oid, after) {
        return poll === 1
          ? { headRollupState: "PENDING", checks: [pendingCheck()], endCursor: null }
          : { headRollupState: "SUCCESS", checks: [passingCheck()], endCursor: null };
      },
    };
    const { clock, sleeps } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      reader,
      clock,
      emit: (v) => emitted.push(v),
      target,
      options: { ...defaultPolling, interval: 15 },
    });
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(emitted.map((e) => e.kind)).toEqual(["WAITING"]);
    expect(sleeps).toEqual([15_000]);
    expect(calls).toEqual(["query", "ctx:42"]);
  });

  it("fails immediately on permanent errors and backs off on transient errors up to maxQueryErrors", async () => {
    const { clock: c1, sleeps: s1 } = fakeClock();
    const permReader: GitHubReader = {
      ...fakeReader(),
      async pullRequest() {
        throw new WatcherQueryError({ kind: "command-exit", retryable: false, code: 1, detail: "HTTP 401" });
      },
    };
    const v1 = await runWatch({ reader: permReader, clock: c1, emit: () => {}, target, options: defaultPolling });
    expect(v1).toMatchObject({ kind: "BLOCKER", exitCode: 7, blocker: { failures: 1 } });
    expect(s1).toEqual([]);

    const { clock: c2, sleeps: s2 } = fakeClock();
    const retries: number[] = [];
    const transientReader: GitHubReader = {
      ...fakeReader(),
      async pullRequest() {
        throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "502" });
      },
    };
    const v2 = await runWatch({
      reader: transientReader,
      clock: c2,
      emit: (e) => { if (e.kind === "RETRY") retries.push(e.retryInSeconds); },
      target,
      options: { ...defaultPolling, interval: 10, maxQueryErrors: 3 },
    });
    expect(v2).toMatchObject({ kind: "BLOCKER", exitCode: 7, blocker: { failures: 3 } });
    expect(retries).toEqual([60, 120]);
    expect(s2).toEqual([60_000, 120_000]);
  });

  it("caps sleeps to shared deadlineMs and exits 5 TIMEOUT without extra doomed read", async () => {
    let reads = 0;
    const base = fakeReader({ checks: [pendingCheck()], headRollupState: "PENDING" });
    const reader: GitHubReader = {
      ...base,
      async pullRequest(t, opts) {
        reads += 1;
        return base.pullRequest(t, opts);
      },
    };
    const { clock, sleeps } = fakeClock();
    const verdict = await runWatch({
      reader,
      clock,
      emit: () => {},
      target,
      options: { ...defaultPolling, interval: 60, timeout: 5 },
    });
    expect(verdict).toMatchObject({ kind: "TIMEOUT", exitCode: 5, reason: { kind: "pending-checks" } });
    expect(sleeps).toEqual([5_000]);
    expect(reads).toBe(1);
  });

  it("uses expected exponential backoff floor and cap", () => {
    expect(queryBackoffSeconds(10, 1)).toBe(60);
    expect(queryBackoffSeconds(10, 2)).toBe(120);
    expect(queryBackoffSeconds(10, 3)).toBe(240);
    expect(queryBackoffSeconds(10, 4)).toBe(300);
  });

  it("shares deadlineMs across multi-call/paginated readSnapshot and runOnce", async () => {
    const { clock, advance } = fakeClock(0);
    const seenTimeouts: (number | undefined)[] = [];
    const base = fakeReader();
    let rollupCalls = 0;
    const reader: GitHubReader = {
      async pullRequest(t, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        advance(3_000);
        return base.pullRequest(t, opts);
      },
      async reviewThreadPage(ctx, after, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        return base.reviewThreadPage(ctx, after, opts);
      },
      async checkRollupPage(_ctx, _oid, after, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        rollupCalls += 1;
        advance(2_500);
        return rollupCalls === 1
          ? { headRollupState: "SUCCESS", checks: [passingCheck("a")], endCursor: "page2" }
          : { headRollupState: "SUCCESS", checks: [passingCheck("b")], endCursor: null };
      },
    };
    const onceRes = await runOnce({ reader, clock, target, allowDraft: false, timeout: 5 });
    expect(onceRes).toMatchObject({
      kind: "BLOCKER",
      exitCode: 7,
      blocker: { kind: "status-query", failure: { kind: "command-timeout", retryable: true } },
    });
    expect(seenTimeouts).toEqual([5_000, 2_000, 2_000]);
    expect(rollupCalls).toBe(1);
  });

  it("caps RETRY.retryInSeconds to remaining deadline before TIMEOUT", async () => {
    const { clock, sleeps, advance } = fakeClock(0);
    const emitted: ProgressVerdict[] = [];
    const failingReader: GitHubReader = {
      ...fakeReader(),
      async pullRequest() {
        advance(1_000);
        throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "HTTP 502" });
      },
    };
    const verdict = await runWatch({
      reader: failingReader,
      clock,
      emit: (e) => emitted.push(e),
      target,
      options: { ...defaultPolling, interval: 10, timeout: 5, maxQueryErrors: 5 },
    });
    expect(verdict).toMatchObject({ kind: "TIMEOUT", exitCode: 5, reason: { kind: "status-unavailable" } });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ kind: "RETRY", retryInSeconds: 4 });
    expect(sleeps).toEqual([4_000]);
  });

  it("surfaces permanent GraphQL error deterministically over concurrent transient error", async () => {
    const base = fakeReader();
    const reader: GitHubReader = {
      ...base,
      async reviewThreadPage() {
        await Promise.resolve();
        throw new WatcherQueryError({ kind: "graphql-error", retryable: false, detail: "FORBIDDEN" });
      },
      async checkRollupPage() {
        throw new WatcherQueryError({ kind: "command-timeout", retryable: true, detail: "timeout" });
      },
    };
    const { clock, sleeps } = fakeClock();
    const verdict = await runWatch({ reader, clock, emit: () => {}, target, options: defaultPolling });
    expect(verdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 7,
      blocker: { kind: "status-query", failures: 1, failure: { kind: "graphql-error", retryable: false } },
    });
    expect(sleeps).toEqual([]);
  });

  it("handles OPEN -> MERGED and OPEN -> CLOSED transitions between watch polls", async () => {
    for (const [nextState, expectedKind, expectedExit] of [
      ["MERGED", "MERGED", 0],
      ["CLOSED", "BLOCKER", 6],
    ] as const) {
      let poll = 0;
      const base = fakeReader({ checks: [pendingCheck()], headRollupState: "PENDING" });
      const reader: GitHubReader = {
        ...base,
        async pullRequest(t, opts) {
          poll += 1;
          const facts = await base.pullRequest(t, opts);
          if (poll === 1) return facts;
          return {
            ...facts,
            state: nextState,
            mergedAt: nextState === "MERGED" ? "2026-12-08T01:00:00Z" : null,
          };
        },
      };
      const { clock } = fakeClock();
      const emitted: ProgressVerdict[] = [];
      const verdict = await runWatch({
        reader,
        clock,
        emit: (e) => emitted.push(e),
        target,
        options: { ...defaultPolling, interval: 5 },
      });
      expect(emitted.map((e) => e.kind)).toEqual(["WAITING"]);
      expect(verdict).toMatchObject({ kind: expectedKind, exitCode: expectedExit });
    }
  });

  it("pins PrContext immediately after initial pullRequest succeeds even if thread fetch fails", async () => {
    const seenTargets: unknown[] = [];
    const base = fakeReader();
    let threadCalls = 0;
    const reader: GitHubReader = {
      async pullRequest(t, opts) {
        seenTargets.push(t);
        return base.pullRequest(t, opts);
      },
      async reviewThreadPage(ctx, after, opts) {
        threadCalls += 1;
        if (threadCalls === 1) {
          throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "HTTP 502" });
        }
        return base.reviewThreadPage(ctx, after, opts);
      },
      async checkRollupPage(ctx, oid, after, opts) {
        return base.checkRollupPage(ctx, oid, after, opts);
      },
    };
    const { clock } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      reader,
      clock,
      emit: (e) => emitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(emitted.map((e) => e.kind)).toEqual(["RETRY"]);
    expect(seenTargets).toHaveLength(2);
    expect(seenTargets[0]).toEqual({ kind: "query", pr: null, repo: null });
    expect(seenTargets[1]).toMatchObject({ kind: "context", context: defaultContext(42) });
  });

  it("caches viewerLogin per host across watch polls for collaborator replies while blocking third-party replies", async () => {
    const collabThread = rawThread({
      id: "PRRT_collab",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "bob", authorAssociation: "COLLABORATOR", isBot: false, body: "fixed", createdAt: "t2" },
    });
    let poll = 0;
    const base = fakeReader({ facts: { authorLogin: "alice" }, rawThreads: [collabThread], viewerLogin: "bob" });
    const reader: GitHubReader = {
      ...base,
      async checkRollupPage(_ctx, _oid, _after) {
        poll += 1;
        return poll === 1
          ? { headRollupState: "PENDING", checks: [pendingCheck()], endCursor: null }
          : { headRollupState: "SUCCESS", checks: [passingCheck()], endCursor: null };
      },
    };
    const { clock } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      reader,
      clock,
      emit: (e) => emitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(emitted.map((e) => e.kind)).toEqual(["WAITING"]);
    expect(base.calls.filter((c) => c === "viewerLogin:github.com")).toHaveLength(1);

    const thirdPartyThread = rawThread({
      id: "PRRT_carol",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "carol", authorAssociation: "MEMBER", isBot: false, body: "still need change", createdAt: "t2" },
    });
    const thirdPartyVerdict = await runWatch({
      reader: fakeReader({ facts: { authorLogin: "alice" }, rawThreads: [thirdPartyThread], viewerLogin: "bob" }),
      clock: fakeClock().clock,
      emit: () => {},
      target: { kind: "query", pr: null, repo: null },
      options: defaultPolling,
    });
    expect(thirdPartyVerdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 6,
      blocker: { kind: "merge-gate", reason: "bot-thread-handoff" },
    });
    if (thirdPartyVerdict.kind === "BLOCKER" && thirdPartyVerdict.blocker.kind === "merge-gate" && thirdPartyVerdict.blocker.reason === "bot-thread-handoff") {
      expect(thirdPartyVerdict.blocker.threads[0].humanHoldReason).toBe("third-party-reply");
    }

    const humanThread = rawThread({ id: "PRRT_human" });
    const mixedSnap = await readSnapshot({
      reader: fakeReader({ facts: { authorLogin: "alice" }, rawThreads: [humanThread, thirdPartyThread], viewerLogin: "bob" }),
      target: { kind: "query", pr: null, repo: null },
    });
    const mixedDecision = classifyPr(mixedSnap);
    expect(mixedDecision).toMatchObject({ kind: "blocker", blocker: { kind: "review-threads" } });
    if (mixedDecision.kind === "blocker" && mixedDecision.blocker.kind === "review-threads") {
      expect(mixedDecision.blocker.threads.map((t) => t.id)).toEqual(["PRRT_human"]);
    }
  });

  it("retries transient viewerLogin errors without caching failure and degrades permanent viewerLogin errors to bot-thread-handoff after CI", async () => {
    const collabThread = rawThread({
      id: "PRRT_collab",
      commentCount: 2,
      firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "nit", createdAt: "t1" },
      lastComment: { authorLogin: "bob", authorAssociation: "COLLABORATOR", isBot: false, body: "fixed", createdAt: "t2" },
    });
    let viewerCalls = 0;
    const transientReader = fakeReader({
      facts: { authorLogin: "alice" },
      rawThreads: [collabThread],
      viewerLogin: async () => {
        viewerCalls += 1;
        if (viewerCalls === 1) {
          throw new WatcherQueryError({ kind: "command-exit", retryable: true, code: 1, detail: "HTTP 502" });
        }
        return "bob";
      },
    });
    const emitted: ProgressVerdict[] = [];
    const transientVerdict = await runWatch({
      reader: transientReader,
      clock: fakeClock().clock,
      emit: (e) => emitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: defaultPolling,
    });
    expect(emitted.map((e) => e.kind)).toEqual(["RETRY"]);
    expect(transientVerdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(viewerCalls).toBe(2);

    let permPoll = 0;
    const permBase = fakeReader({
      facts: { authorLogin: "alice" },
      rawThreads: [collabThread],
      viewerLogin: async () => {
        throw new WatcherQueryError({ kind: "command-exit", retryable: false, code: 1, detail: "HTTP 403" });
      },
    });
    const permanentReader: GitHubReader = {
      ...permBase,
      async checkRollupPage(_ctx, _oid, _after) {
        permPoll += 1;
        return permPoll === 1
          ? { headRollupState: "PENDING", checks: [pendingCheck()], endCursor: null }
          : { headRollupState: "SUCCESS", checks: [passingCheck()], endCursor: null };
      },
    };
    const permEmitted: ProgressVerdict[] = [];
    const permanentVerdict = await runWatch({
      reader: permanentReader,
      clock: fakeClock().clock,
      emit: (e) => permEmitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(permEmitted.map((e) => e.kind)).toEqual(["WAITING"]);
    expect(permanentVerdict).toMatchObject({
      kind: "BLOCKER",
      exitCode: 6,
      blocker: { kind: "merge-gate", reason: "bot-thread-handoff" },
    });
    expect(permBase.calls.filter((c) => c === "viewerLogin:github.com")).toHaveLength(1);
    if (permanentVerdict.kind === "BLOCKER" && permanentVerdict.blocker.kind === "merge-gate" && permanentVerdict.blocker.reason === "bot-thread-handoff") {
      expect(permanentVerdict.blocker.threads[0].humanHoldReason).toBe("actor-unavailable");
    }
  });
});
