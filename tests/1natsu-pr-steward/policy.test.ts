import { describe, expect, it } from "bun:test";
import {
  buildChecksTrack,
  buildCommentsTrack,
  buildEligibilityTrack,
  evaluatePr,
  queryBackoffSeconds,
  readSnapshot,
  runOnce,
  runWatch,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";
import {
  type PollingOptions,
  type PrProvider,
  type ProgressVerdict,
  WatcherQueryError,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  defaultContext,
  failedCheck,
  fakeClock,
  fakeProvider,
  passingCheck,
  pendingCheck,
  reviewThread,
  skippedCheck,
} from "./fakes.test-helper.ts";

const defaultPolling: PollingOptions = {
  interval: 10,
  timeout: 0,
  maxQueryErrors: 3,
  allowDraft: false,
};

describe("pure track builders", () => {
  it("builds ChecksTrack with fail-fast on failed/rejected and preserves pending/skipped", () => {
    expect(buildChecksTrack({ checks: [], rollupState: null })).toEqual({
      status: "clean",
      all: [],
      failed: [],
      pending: [],
      skipped: [],
    });
    expect(
      buildChecksTrack({ checks: [skippedCheck()], rollupState: "clean" })
        .status,
    ).toBe("clean");

    const pendingOnly = buildChecksTrack({
      checks: [],
      rollupState: "pending",
    });
    expect(pendingOnly).toEqual({
      status: "pending",
      all: [],
      failed: [],
      pending: [],
      skipped: [],
    });

    const failFast = buildChecksTrack({
      checks: [
        passingCheck(),
        failedCheck("unit"),
        pendingCheck("e2e"),
        skippedCheck("lint"),
      ],
      rollupState: "pending",
    });
    expect(failFast.status).toBe("failing");
    expect(failFast.failed).toHaveLength(1);
    expect(failFast.pending).toHaveLength(1);
    expect(failFast.skipped).toHaveLength(1);

    const rejected = buildChecksTrack({
      checks: [pendingCheck("e2e")],
      rollupState: "rejected",
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.pending).toHaveLength(1);
  });

  it("builds CommentsTrack cleanly across clear, actionable, awaiting-resolution, and mixed", () => {
    expect(buildCommentsTrack([])).toEqual({
      status: "clear",
      actionable: [],
      awaitingResolution: [],
    });
    const awaiting = reviewThread({ id: "t1", awaitingResolution: true });
    const actionable = reviewThread({ id: "t2", awaitingResolution: false });

    expect(buildCommentsTrack([awaiting])).toEqual({
      status: "awaiting-resolution",
      actionable: [],
      awaitingResolution: [awaiting],
    });
    expect(buildCommentsTrack([awaiting, actionable])).toEqual({
      status: "actionable",
      actionable: [actionable],
      awaitingResolution: [awaiting],
    });
  });

  it("builds EligibilityTrack across self, other, unknown, and draft states", () => {
    const baseFacts = {
      context: defaultContext(1),
      headRepo: { host: "github.com", owner: "owner", repo: "repo" },
      url: "https://github.com/owner/repo/pull/1",
      lifecycle: "open" as const,
      isDraft: false,
      mergeability: "clean" as const,
      approvalState: "approved" as const,
      headRefOid: "sha1",
      headRefName: "feat/a",
      baseRefName: "main",
      authorLogin: "Alice",
      mergedAt: null,
    };
    expect(buildEligibilityTrack(baseFacts, "alice", false)).toEqual({
      ownership: "self",
      viewerLogin: "alice",
      draft: "ready",
    });
    expect(buildEligibilityTrack(baseFacts, "bob", false)).toEqual({
      ownership: "other",
      viewerLogin: "bob",
      draft: "ready",
    });
    expect(buildEligibilityTrack(baseFacts, null, false)).toEqual({
      ownership: "unknown",
      viewerLogin: null,
      draft: "ready",
    });
    expect(
      buildEligibilityTrack(
        { ...baseFacts, authorLogin: null },
        "alice",
        false,
      ),
    ).toEqual({
      ownership: "unknown",
      viewerLogin: "alice",
      draft: "ready",
    });
    expect(
      buildEligibilityTrack({ ...baseFacts, isDraft: true }, "alice", false)
        .draft,
    ).toBe("draft");
    expect(
      buildEligibilityTrack({ ...baseFacts, isDraft: true }, "alice", true)
        .draft,
    ).toBe("draft-allowed");
  });
});

describe("readSnapshot & evaluatePr", () => {
  const target = { kind: "query" as const, pr: null, repo: null };

  it("short-circuits MERGED and CLOSED before reviewThreads/checks/viewerLogin", async () => {
    const mergedProvider = fakeProvider({
      facts: { lifecycle: "merged", mergedAt: "2026-12-08T00:00:00Z" },
    });
    const mergedSnap = await readSnapshot({ provider: mergedProvider, target });
    expect(mergedSnap.kind).toBe("merged");
    expect(mergedProvider.calls).toEqual(["pullRequest:query:auto:local"]);
    expect(evaluatePr(mergedSnap)).toMatchObject({
      outcome: "MERGED",
      reasons: [],
    });

    const closedProvider = fakeProvider({
      facts: { lifecycle: "closed", mergeability: "conflicts" },
    });
    const closedSnap = await readSnapshot({ provider: closedProvider, target });
    expect(closedSnap.kind).toBe("closed");
    expect(closedProvider.calls).toEqual(["pullRequest:query:auto:local"]);
    expect(evaluatePr(closedSnap)).toMatchObject({
      outcome: "CLOSED",
      reasons: ["lifecycle:closed"],
    });
  });

  it("covers 10-case awaitingResolution & ownership truth table", async () => {
    const c = (login: string | null, isBot: boolean) => ({
      authorLogin: login,
      authorAssociation: isBot ? "NONE" : "MEMBER",
      isBot,
      body: "msg",
      createdAt: "2026-12-08T00:00:00Z",
    });
    const cases: readonly [
      string,
      Parameters<typeof fakeProvider>[0],
      string,
      readonly string[],
    ][] = [
      // 1. Self PR, clear -> READY
      ["self + clear", {}, "READY", []],
      // 2. Self PR (case-insensitive), bot thread awaitingResolution -> NEEDS_HUMAN
      [
        "self + bot awaitingResolution",
        {
          facts: { authorLogin: "Alice" },
          viewerLogin: "alice",
          threads: [
            reviewThread({
              id: "t1",
              isBot: true,
              awaitingResolution: true,
              firstComment: c("bot", true),
              lastComment: c("Alice", false),
            }),
          ],
        },
        "NEEDS_HUMAN",
        ["comments:awaiting-resolution"],
      ],
      // 3. Self PR, human thread awaitingResolution -> NEEDS_HUMAN
      [
        "self + human awaitingResolution",
        {
          threads: [
            reviewThread({
              id: "t2",
              isBot: false,
              awaitingResolution: true,
              firstComment: c("rev", false),
              lastComment: c("pr-author", false),
            }),
          ],
        },
        "NEEDS_HUMAN",
        ["comments:awaiting-resolution"],
      ],
      // 4. Self PR, outdated unresolved awaitingResolution -> NEEDS_HUMAN
      [
        "self + outdated awaitingResolution",
        {
          threads: [
            reviewThread({
              id: "t3",
              isOutdated: true,
              awaitingResolution: true,
            }),
          ],
        },
        "NEEDS_HUMAN",
        ["comments:awaiting-resolution"],
      ],
      // 5. Self PR, actionable bot thread -> ACTION_REQUIRED
      [
        "self + bot actionable",
        {
          threads: [
            reviewThread({ id: "t4", isBot: true, awaitingResolution: false }),
          ],
        },
        "ACTION_REQUIRED",
        ["comments:actionable"],
      ],
      // 6. Self PR, actionable human thread -> ACTION_REQUIRED
      [
        "self + human actionable",
        {
          threads: [
            reviewThread({ id: "t5", isBot: false, awaitingResolution: false }),
          ],
        },
        "ACTION_REQUIRED",
        ["comments:actionable"],
      ],
      // 7. Self PR, mixed actionable + awaitingResolution -> ACTION_REQUIRED (tracks retain awaitingResolution)
      [
        "self + mixed actionable & awaitingResolution",
        {
          threads: [
            reviewThread({ id: "t6a", awaitingResolution: false }),
            reviewThread({ id: "t6b", awaitingResolution: true }),
          ],
        },
        "ACTION_REQUIRED",
        ["comments:actionable"],
      ],
      // 8. Other PR author -> NEEDS_HUMAN eligibility:not-pr-author even with awaitingResolution/actionable
      [
        "other author + awaitingResolution",
        {
          facts: { authorLogin: "alice" },
          viewerLogin: "bob",
          threads: [reviewThread({ id: "t7", awaitingResolution: true })],
        },
        "NEEDS_HUMAN",
        ["eligibility:not-pr-author"],
      ],
      // 9. Unknown viewerLogin -> NEEDS_HUMAN eligibility:not-pr-author
      [
        "unknown viewerLogin",
        {
          facts: { authorLogin: "alice" },
          viewerLogin: null,
          threads: [],
        },
        "NEEDS_HUMAN",
        ["eligibility:not-pr-author"],
      ],
      // 10. Unknown PR authorLogin -> NEEDS_HUMAN eligibility:not-pr-author
      [
        "unknown prAuthorLogin",
        {
          facts: { authorLogin: null },
          viewerLogin: "alice",
          threads: [],
        },
        "NEEDS_HUMAN",
        ["eligibility:not-pr-author"],
      ],
    ];

    for (const [, providerOpts, expectedOutcome, expectedReasons] of cases) {
      const snap = await readSnapshot({
        provider: fakeProvider(providerOpts),
        target,
      });
      const evalRes = evaluatePr(snap);
      expect(evalRes.outcome).toBe(expectedOutcome as never);
      expect(evalRes.reasons).toEqual(expectedReasons as never);
    }
  });

  it("evaluates the orthogonal matrix and preserves all 5 tracks without dropping fields", async () => {
    // Approval required + 1 unresolved + Checks green -> ACTION_REQUIRED (comments:actionable) with approvals + checks retained
    const approvalAndComment = await readSnapshot({
      provider: fakeProvider({
        facts: { approvalState: "review-required" },
        threads: [reviewThread({ id: "PRRT_1", awaitingResolution: false })],
        checks: [passingCheck("unit")],
      }),
      target,
    });
    const r1 = evaluatePr(approvalAndComment);
    expect(r1.outcome).toBe("ACTION_REQUIRED");
    expect(r1.reasons).toEqual(["comments:actionable"]);
    if (r1.outcome === "ACTION_REQUIRED") {
      expect(r1.tracks.approvals.status).toBe("review-required");
      expect(r1.tracks.checks.status).toBe("clean");
      expect(r1.tracks.comments.actionable).toHaveLength(1);
    }

    // Merge conflicts + Checks green + Approved -> ACTION_REQUIRED (git:conflicts)
    const conflictOnly = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "conflicts", approvalState: "approved" },
        checks: [passingCheck("unit")],
      }),
      target,
    });
    const r2 = evaluatePr(conflictOnly);
    expect(r2.outcome).toBe("ACTION_REQUIRED");
    expect(r2.reasons).toEqual(["git:conflicts"]);
    if (r2.outcome === "ACTION_REQUIRED") {
      expect(r2.tracks.checks.status).toBe("clean");
      expect(r2.tracks.approvals.status).toBe("approved");
    }

    // Multiple active red reasons are all collected together
    const multiRed = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "behind" },
        threads: [reviewThread({ awaitingResolution: false })],
        checks: [failedCheck("ci")],
      }),
      target,
    });
    const r3 = evaluatePr(multiRed);
    expect(r3.outcome).toBe("ACTION_REQUIRED");
    expect(r3.reasons).toEqual([
      "git:behind",
      "comments:actionable",
      "checks:failing",
    ]);

    // Blocked git + rejected rollup -> ACTION_REQUIRED (checks:rejected), NOT git:blocked
    const rejectedCheck = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "blocked" },
        checks: [passingCheck()],
        rollupState: "rejected",
      }),
      target,
    });
    const r4 = evaluatePr(rejectedCheck);
    expect(r4.outcome).toBe("ACTION_REQUIRED");
    expect(r4.reasons).toEqual(["checks:rejected"]);

    // Blocked git + clean checks + review-required -> NEEDS_HUMAN with all post-check gate reasons
    const multiHuman = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "blocked", approvalState: "review-required" },
        threads: [reviewThread({ awaitingResolution: true })],
        checks: [passingCheck()],
      }),
      target,
    });
    const r5 = evaluatePr(multiHuman);
    expect(r5.outcome).toBe("NEEDS_HUMAN");
    expect(r5.reasons).toEqual([
      "comments:awaiting-resolution",
      "approvals:review-required",
      "git:blocked",
    ]);
  });

  it("emits comments:unverified-bot-threads for bot awaitingResolution combined with skipped checks", async () => {
    const botAwaiting = reviewThread({
      id: "t_bot",
      isBot: true,
      awaitingResolution: true,
    });
    const humanAwaiting = reviewThread({
      id: "t_human",
      isBot: false,
      awaitingResolution: true,
    });

    const cases: readonly [
      string,
      Parameters<typeof fakeProvider>[0],
      readonly string[],
    ][] = [
      [
        "bot awaiting + skipped check -> unverified-bot-threads only",
        {
          threads: [botAwaiting],
          checks: [passingCheck(), skippedCheck("CodeRabbit")],
        },
        ["comments:unverified-bot-threads"],
      ],
      [
        "bot + human awaiting + skipped check -> both human reasons",
        {
          threads: [botAwaiting, humanAwaiting],
          checks: [passingCheck(), skippedCheck("CodeRabbit")],
        },
        ["comments:awaiting-resolution", "comments:unverified-bot-threads"],
      ],
      [
        "human awaiting only + skipped check -> awaiting-resolution only",
        {
          threads: [humanAwaiting],
          checks: [passingCheck(), skippedCheck("ci-optional")],
        },
        ["comments:awaiting-resolution"],
      ],
      [
        "bot awaiting + no skipped checks -> awaiting-resolution only",
        {
          threads: [botAwaiting],
          checks: [passingCheck()],
        },
        ["comments:awaiting-resolution"],
      ],
    ];

    for (const [, providerOpts, expectedReasons] of cases) {
      const snap = await readSnapshot({
        provider: fakeProvider(providerOpts),
        target,
      });
      const res = evaluatePr(snap);
      expect(res.outcome).toBe("NEEDS_HUMAN");
      expect(res.reasons).toEqual(expectedReasons as never);
    }
  });

  it("waits on git:computing before ACTION_REQUIRED even when checks fail or comments exist", async () => {
    const snap = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "computing" },
        checks: [failedCheck("ci")],
        threads: [reviewThread({ awaitingResolution: false })],
      }),
      target,
    });
    const res = evaluatePr(snap);
    expect(res.outcome).toBe("WAITING");
    expect(res.reasons).toEqual(["git:computing"]);
  });

  it("fails fast on checks:failing + pending without waiting", async () => {
    const snap = await readSnapshot({
      provider: fakeProvider({
        checks: [failedCheck("unit"), pendingCheck("e2e")],
        rollupState: "pending",
      }),
      target,
    });
    const res = evaluatePr(snap);
    expect(res.outcome).toBe("ACTION_REQUIRED");
    expect(res.reasons).toEqual(["checks:failing"]);
    if (res.outcome === "ACTION_REQUIRED") {
      expect(res.tracks.checks.failed).toHaveLength(1);
      expect(res.tracks.checks.pending).toHaveLength(1);
    }
  });

  it("waits on changes-requested + checks:pending, then emits NEEDS_HUMAN once checks pass", async () => {
    let poll = 0;
    const base = fakeProvider({
      facts: { approvalState: "changes-requested" },
    });
    const provider: PrProvider = {
      ...base,
      async checks() {
        poll += 1;
        return poll === 1
          ? { checks: [pendingCheck("ci")], rollupState: "pending" }
          : { checks: [passingCheck("ci")], rollupState: "clean" };
      },
    };
    const { clock } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      provider,
      clock,
      emit: (v) => emitted.push(v),
      target,
      options: { ...defaultPolling, interval: 5 },
    });
    expect(
      emitted.map((e) => [e.kind, e.kind === "WAITING" ? e.reasons : []]),
    ).toEqual([["WAITING", ["checks:pending"]]]);
    expect(verdict).toMatchObject({
      kind: "NEEDS_HUMAN",
      exitCode: 3,
      reasons: ["approvals:changes-requested"],
    });
  });

  it("stops on not-pr-author and draft while still reading all tracks in parallel", async () => {
    const provider = fakeProvider({
      facts: {
        authorLogin: "alice",
        isDraft: true,
        mergeability: "conflicts",
        approvalState: "review-required",
      },
      viewerLogin: "bob",
      checks: [failedCheck("unit")],
      threads: [reviewThread({ awaitingResolution: false })],
    });
    const snap = await readSnapshot({ provider, target });
    expect(provider.calls).toContain("reviewThreads:alice");
    expect(provider.calls).toContain("checks:abc1234");
    expect(provider.calls).toContain("viewerLogin:github.com");

    const res = evaluatePr(snap, false);
    expect(res.outcome).toBe("NEEDS_HUMAN");
    expect(res.reasons).toEqual([
      "eligibility:not-pr-author",
      "eligibility:draft",
    ]);
    if (res.outcome === "NEEDS_HUMAN") {
      expect(res.tracks.git.status).toBe("conflicts");
      expect(res.tracks.checks.status).toBe("failing");
      expect(res.tracks.comments.status).toBe("actionable");
      expect(res.tracks.approvals.status).toBe("review-required");
    }

    const draftSelf = await readSnapshot({
      provider: fakeProvider({
        facts: { isDraft: true, approvalState: "none" },
      }),
      target,
    });
    expect(evaluatePr(draftSelf, false)).toMatchObject({
      outcome: "NEEDS_HUMAN",
      reasons: ["eligibility:draft"],
    });
    expect(evaluatePr(draftSelf, true)).toMatchObject({
      outcome: "READY",
      tracks: { eligibility: { ownership: "self", draft: "draft-allowed" } },
    });
  });
});

describe("runOnce, runWatch, retries, and deadline", () => {
  const target = { kind: "query" as const, pr: null, repo: null };

  it("runOnce emits unified verdicts across READY/MERGED/ACTION_REQUIRED/NEEDS_HUMAN/CLOSED/WAITING and ERROR exit 7", async () => {
    const { clock, sleeps } = fakeClock();
    const ok = await runOnce({
      provider: fakeProvider(),
      clock,
      target,
      allowDraft: false,
    });
    expect(ok).toMatchObject({
      schemaVersion: 2,
      kind: "READY",
      mode: "once",
      terminal: true,
      exitCode: 0,
      reasons: [],
    });
    expect("outcome" in ok).toBe(false);

    const waitingOnce = await runOnce({
      provider: fakeProvider({
        checks: [pendingCheck("ci")],
        rollupState: "pending",
      }),
      clock,
      target,
      allowDraft: false,
    });
    expect(waitingOnce).toMatchObject({
      schemaVersion: 2,
      kind: "WAITING",
      mode: "once",
      terminal: true,
      exitCode: 6,
      reasons: ["checks:pending"],
      tracks: { checks: { status: "pending" } },
    });

    const mergedOnce = await runOnce({
      provider: fakeProvider({
        facts: { lifecycle: "merged", mergedAt: "2026-12-08T00:00:00Z" },
      }),
      clock,
      target,
      allowDraft: false,
    });
    expect(mergedOnce).toMatchObject({
      kind: "MERGED",
      mode: "once",
      terminal: true,
      exitCode: 0,
      reasons: [],
    });

    const actionOnce = await runOnce({
      provider: fakeProvider({ checks: [failedCheck("ci")] }),
      clock,
      target,
      allowDraft: false,
    });
    expect(actionOnce).toMatchObject({
      kind: "ACTION_REQUIRED",
      mode: "once",
      terminal: true,
      exitCode: 2,
      reasons: ["checks:failing"],
    });

    const humanOnce = await runOnce({
      provider: fakeProvider({
        threads: [reviewThread({ isBot: true, awaitingResolution: true })],
        checks: [passingCheck(), skippedCheck("CodeRabbit")],
      }),
      clock,
      target,
      allowDraft: false,
    });
    expect(humanOnce).toMatchObject({
      kind: "NEEDS_HUMAN",
      mode: "once",
      terminal: true,
      exitCode: 3,
      reasons: ["comments:unverified-bot-threads"],
    });

    const closedOnce = await runOnce({
      provider: fakeProvider({ facts: { lifecycle: "closed" } }),
      clock,
      target,
      allowDraft: false,
    });
    expect(closedOnce).toMatchObject({
      kind: "CLOSED",
      mode: "once",
      terminal: true,
      exitCode: 4,
      reasons: ["lifecycle:closed"],
    });

    const failingProvider: PrProvider = {
      ...fakeProvider(),
      async pullRequest() {
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: true,
          code: 1,
          detail: "502",
        });
      },
    };
    const err = await runOnce({
      provider: failingProvider,
      clock,
      target,
      allowDraft: false,
    });
    expect(err).toMatchObject({
      schemaVersion: 2,
      kind: "ERROR",
      exitCode: 7,
      failures: 1,
    });
    expect(sleeps).toEqual([]);
  });

  it("emits changed waiting reasons even when a previous reason returns", async () => {
    const base = fakeProvider({ checks: [pendingCheck()] });
    let poll = 0;
    const { clock } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      provider: {
        ...base,
        async pullRequest(t, opts) {
          const facts = await base.pullRequest(t, opts);
          poll++;
          return {
            ...facts,
            context: { ...facts.context },
            mergeability: poll === 3 ? "computing" : "clean",
          };
        },
      },
      clock,
      emit: (event) => emitted.push(event),
      target,
      options: { ...defaultPolling, timeout: 40 },
    });
    expect(emitted).toMatchObject([
      { kind: "WAITING", sequence: 1, reasons: ["checks:pending"] },
      {
        kind: "WAITING",
        sequence: 2,
        reasons: ["git:computing", "checks:pending"],
      },
      { kind: "WAITING", sequence: 3, reasons: ["checks:pending"] },
    ]);
    expect(verdict).toMatchObject({ kind: "TIMEOUT", sequence: 4 });
  });

  it("pins PrContext after the first poll and transitions WAITING -> READY", async () => {
    let poll = 0;
    const base = fakeProvider();
    const calls: string[] = [];
    const provider: PrProvider = {
      ...base,
      async pullRequest(t, opts) {
        calls.push(t.kind === "context" ? `ctx:${t.context.number}` : "query");
        poll += 1;
        return base.pullRequest(t, opts);
      },
      async checks() {
        return poll === 1
          ? { checks: [pendingCheck()], rollupState: "pending" }
          : { checks: [passingCheck()], rollupState: "clean" };
      },
    };
    const { clock, sleeps } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      provider,
      clock,
      emit: (v) => emitted.push(v),
      target,
      options: { ...defaultPolling, interval: 15 },
    });
    expect(verdict).toMatchObject({
      schemaVersion: 2,
      kind: "READY",
      exitCode: 0,
      reasons: [],
    });
    expect(emitted.map((e) => e.kind)).toEqual(["WAITING"]);
    expect(sleeps).toEqual([15_000]);
    expect(calls).toEqual(["query", "ctx:42"]);
  });

  it("fails immediately on permanent errors and backs off on transient errors up to maxQueryErrors", async () => {
    const { clock: c1, sleeps: s1 } = fakeClock();
    const permProvider: PrProvider = {
      ...fakeProvider(),
      async pullRequest() {
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: false,
          code: 1,
          detail: "HTTP 401",
        });
      },
    };
    const v1 = await runWatch({
      provider: permProvider,
      clock: c1,
      emit: () => {},
      target,
      options: defaultPolling,
    });
    expect(v1).toMatchObject({ kind: "ERROR", exitCode: 7, failures: 1 });
    expect(s1).toEqual([]);

    const { clock: c2, sleeps: s2 } = fakeClock();
    const retries: number[] = [];
    const transientProvider: PrProvider = {
      ...fakeProvider(),
      async pullRequest() {
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: true,
          code: 1,
          detail: "502",
        });
      },
    };
    const v2 = await runWatch({
      provider: transientProvider,
      clock: c2,
      emit: (e) => {
        if (e.kind === "RETRY") retries.push(e.retryInSeconds);
      },
      target,
      options: { ...defaultPolling, interval: 10, maxQueryErrors: 3 },
    });
    expect(v2).toMatchObject({ kind: "ERROR", exitCode: 7, failures: 3 });
    expect(retries).toEqual([60, 120]);
    expect(s2).toEqual([60_000, 120_000]);
  });

  it("caps sleeps to shared deadlineMs and exits 5 TIMEOUT without extra doomed read", async () => {
    let reads = 0;
    const base = fakeProvider({
      checks: [pendingCheck()],
      rollupState: "pending",
    });
    const provider: PrProvider = {
      ...base,
      async pullRequest(t, opts) {
        reads += 1;
        return base.pullRequest(t, opts);
      },
    };
    const { clock, sleeps } = fakeClock();
    const verdict = await runWatch({
      provider,
      clock,
      emit: () => {},
      target,
      options: { ...defaultPolling, interval: 60, timeout: 5 },
    });
    expect(verdict).toMatchObject({
      kind: "TIMEOUT",
      exitCode: 5,
      reasons: ["checks:pending"],
    });
    expect(sleeps).toEqual([5_000]);
    expect(reads).toBe(1);
  });

  it("uses expected exponential backoff floor and cap", () => {
    expect(queryBackoffSeconds(10, 1)).toBe(60);
    expect(queryBackoffSeconds(10, 2)).toBe(120);
    expect(queryBackoffSeconds(10, 3)).toBe(240);
    expect(queryBackoffSeconds(10, 4)).toBe(300);
  });

  it("shares deadlineMs across multi-call readSnapshot and runOnce", async () => {
    const { clock, advance } = fakeClock(0);
    const seenTimeouts: (number | undefined)[] = [];
    const base = fakeProvider();
    const provider: PrProvider = {
      async pullRequest(t, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        advance(3_000);
        return base.pullRequest(t, opts);
      },
      async reviewThreads(ctx, author, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        return base.reviewThreads(ctx, author, opts);
      },
      async checks(ctx, oid, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        advance(2_500);
        return base.checks(ctx, oid, opts);
      },
      async viewerLogin(host, opts) {
        seenTimeouts.push(opts?.timeoutMs);
        if (clock.nowMs() >= 5_000) {
          throw new WatcherQueryError({
            kind: "command-timeout",
            retryable: true,
            detail: "deadline",
          });
        }
        return base.viewerLogin(host, opts);
      },
    };
    const onceRes = await runOnce({
      provider,
      clock,
      target,
      allowDraft: false,
      timeout: 5,
    });
    expect(onceRes).toMatchObject({
      kind: "ERROR",
      exitCode: 7,
      failure: { kind: "command-timeout", retryable: true },
    });
    expect(seenTimeouts[0]).toBe(5_000);
    expect(seenTimeouts[1]).toBe(2_000);
  });

  it("caps RETRY.retryInSeconds to remaining deadline before TIMEOUT", async () => {
    const { clock, sleeps, advance } = fakeClock(0);
    const emitted: ProgressVerdict[] = [];
    const failingProvider: PrProvider = {
      ...fakeProvider(),
      async pullRequest() {
        advance(1_000);
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: true,
          code: 1,
          detail: "HTTP 502",
        });
      },
    };
    const verdict = await runWatch({
      provider: failingProvider,
      clock,
      emit: (e) => emitted.push(e),
      target,
      options: {
        ...defaultPolling,
        interval: 10,
        timeout: 5,
        maxQueryErrors: 5,
      },
    });
    expect(verdict).toMatchObject({
      kind: "TIMEOUT",
      exitCode: 5,
      reasons: [],
      failure: { kind: "command-exit" },
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ kind: "RETRY", retryInSeconds: 4 });
    expect(sleeps).toEqual([4_000]);
  });

  it("enforces Promise.allSettled error precedence: unexpected > permanent > transient", async () => {
    const base = fakeProvider();
    const permanentOverTransient: PrProvider = {
      ...base,
      async reviewThreads() {
        await Promise.resolve();
        throw new WatcherQueryError({
          kind: "graphql-error",
          retryable: false,
          detail: "FORBIDDEN",
        });
      },
      async checks() {
        throw new WatcherQueryError({
          kind: "command-timeout",
          retryable: true,
          detail: "timeout",
        });
      },
    };
    const v1 = await runWatch({
      provider: permanentOverTransient,
      clock: fakeClock().clock,
      emit: () => {},
      target,
      options: defaultPolling,
    });
    expect(v1).toMatchObject({
      kind: "ERROR",
      exitCode: 7,
      failures: 1,
      failure: { kind: "graphql-error", retryable: false },
    });

    const unexpectedOverPermanent: PrProvider = {
      ...base,
      async reviewThreads() {
        throw new WatcherQueryError({
          kind: "graphql-error",
          retryable: false,
          detail: "FORBIDDEN",
        });
      },
      async viewerLogin() {
        throw new TypeError("unexpected bug");
      },
    };
    await expect(
      readSnapshot({ provider: unexpectedOverPermanent, target }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("handles OPEN -> MERGED and OPEN -> CLOSED transitions between watch polls", async () => {
    for (const [nextLifecycle, expectedKind, expectedExit] of [
      ["merged", "MERGED", 0],
      ["closed", "CLOSED", 4],
    ] as const) {
      let poll = 0;
      const base = fakeProvider({
        checks: [pendingCheck()],
        rollupState: "pending",
      });
      const provider: PrProvider = {
        ...base,
        async pullRequest(t, opts) {
          poll += 1;
          const facts = await base.pullRequest(t, opts);
          if (poll === 1) return facts;
          return {
            ...facts,
            lifecycle: nextLifecycle,
            mergedAt:
              nextLifecycle === "merged" ? "2026-12-08T01:00:00Z" : null,
          };
        },
      };
      const { clock } = fakeClock();
      const emitted: ProgressVerdict[] = [];
      const verdict = await runWatch({
        provider,
        clock,
        emit: (e) => emitted.push(e),
        target,
        options: { ...defaultPolling, interval: 5 },
      });
      expect(emitted.map((e) => e.kind)).toEqual(["WAITING"]);
      expect(verdict).toMatchObject({
        kind: expectedKind,
        exitCode: expectedExit,
      });
    }
  });

  it("pins PrContext immediately after initial pullRequest succeeds even if reviewThreads fails", async () => {
    const seenTargets: unknown[] = [];
    const base = fakeProvider();
    let threadCalls = 0;
    const provider: PrProvider = {
      ...base,
      async pullRequest(t, opts) {
        seenTargets.push(t);
        return base.pullRequest(t, opts);
      },
      async reviewThreads(ctx, author, opts) {
        threadCalls += 1;
        if (threadCalls === 1) {
          throw new WatcherQueryError({
            kind: "command-exit",
            retryable: true,
            code: 1,
            detail: "HTTP 502",
          });
        }
        return base.reviewThreads(ctx, author, opts);
      },
    };
    const { clock } = fakeClock();
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      provider,
      clock,
      emit: (e) => emitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(emitted.map((e) => e.kind)).toEqual(["RETRY"]);
    expect(seenTargets).toHaveLength(2);
    expect(seenTargets[0]).toEqual({ kind: "query", pr: null, repo: null });
    expect(seenTargets[1]).toMatchObject({
      kind: "context",
      context: defaultContext(42),
    });
  });

  it("caches viewerLogin per host across watch polls and retries transient viewerLogin errors", async () => {
    let poll = 0;
    let viewerCalls = 0;
    const base = fakeProvider({
      facts: { authorLogin: "alice" },
      viewerLogin: async () => {
        viewerCalls += 1;
        if (viewerCalls === 1) {
          throw new WatcherQueryError({
            kind: "command-exit",
            retryable: true,
            code: 1,
            detail: "HTTP 502",
          });
        }
        return "alice";
      },
    });
    const provider: PrProvider = {
      ...base,
      async checks() {
        poll += 1;
        return poll <= 2
          ? { checks: [pendingCheck()], rollupState: "pending" }
          : { checks: [passingCheck()], rollupState: "clean" };
      },
    };
    const emitted: ProgressVerdict[] = [];
    const verdict = await runWatch({
      provider,
      clock: fakeClock().clock,
      emit: (e) => emitted.push(e),
      target: { kind: "query", pr: null, repo: null },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(emitted.map((e) => e.kind)).toEqual(["RETRY", "WAITING"]);
    expect(verdict).toMatchObject({ kind: "READY", exitCode: 0 });
    expect(viewerCalls).toBe(2);
  });

  it("handles synchronous deadline exhaustion across parallel allSettled branches without unhandled rejection", async () => {
    const { clock, advance } = fakeClock(0);
    const base = fakeProvider();
    let reviewThreadsCalled = false;
    let reviewThreadsRejected = false;
    let checksCalled = false;
    let viewerCalled = false;
    const provider: PrProvider = {
      ...base,
      async pullRequest(t, opts) {
        return base.pullRequest(t, opts);
      },
      async reviewThreads() {
        reviewThreadsCalled = true;
        advance(5_000);
        await Promise.resolve();
        reviewThreadsRejected = true;
        throw new WatcherQueryError({
          kind: "command-exit",
          retryable: true,
          code: 1,
          detail: "HTTP 502",
        });
      },
      async checks() {
        checksCalled = true;
        return base.checks(defaultContext(42), "abc1234");
      },
      async viewerLogin() {
        viewerCalled = true;
        return "pr-author";
      },
    };
    const onceRes = await runOnce({
      provider,
      clock,
      target,
      allowDraft: false,
      timeout: 5,
    });
    expect(onceRes).toMatchObject({
      kind: "ERROR",
      exitCode: 7,
      failure: { kind: "command-exit", retryable: true },
    });
    expect(reviewThreadsCalled).toBe(true);
    expect(reviewThreadsRejected).toBe(true);
    expect(checksCalled).toBe(false);
    expect(viewerCalled).toBe(false);
  });

  it("keeps polling upstream context on fork PRs while preserving separate headRepo metadata", async () => {
    const upstreamContext = {
      host: "github.com",
      owner: "upstream-org",
      repo: "upstream-repo",
      number: defaultContext(99).number,
    };
    const forkHeadRepo = {
      host: "github.com",
      owner: "contributor",
      repo: "upstream-repo-fork",
    };
    let poll = 0;
    const polledTargets: unknown[] = [];
    const polledContexts: unknown[] = [];
    const base = fakeProvider({
      facts: { context: upstreamContext, headRepo: forkHeadRepo },
    });
    const provider: PrProvider = {
      ...base,
      async pullRequest(t, opts) {
        polledTargets.push(t);
        poll += 1;
        return base.pullRequest(t, opts);
      },
      async reviewThreads(ctx, author, opts) {
        polledContexts.push(ctx);
        return base.reviewThreads(ctx, author, opts);
      },
      async checks(ctx) {
        polledContexts.push(ctx);
        return poll === 1
          ? { checks: [pendingCheck()], rollupState: "pending" }
          : { checks: [passingCheck()], rollupState: "clean" };
      },
    };
    const verdict = await runWatch({
      provider,
      clock: fakeClock().clock,
      emit: () => {},
      target: {
        kind: "query",
        pr: upstreamContext.number,
        repo: "upstream-org/upstream-repo",
      },
      options: { ...defaultPolling, interval: 5 },
    });
    expect(verdict).toMatchObject({
      kind: "READY",
      exitCode: 0,
      pr: {
        context: upstreamContext,
        headRepo: forkHeadRepo,
      },
    });
    expect(polledTargets[1]).toEqual({
      kind: "context",
      context: upstreamContext,
    });
    expect(
      polledContexts.every(
        (c) =>
          (c as typeof upstreamContext).owner === "upstream-org" &&
          (c as typeof upstreamContext).repo === "upstream-repo",
      ),
    ).toBe(true);
  });
});
