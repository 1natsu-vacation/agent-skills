import { describe, expect, it } from "bun:test";
import {
  renderJson,
  renderPretty,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/render.mts";
import {
  evaluatePr,
  readSnapshot,
  runOnce,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";
import type { WatcherVerdict } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  defaultContext,
  failedCheck,
  fakeClock,
  fakeProvider,
  passingCheck,
  pendingCheck,
  reviewThread,
} from "./fakes.test-helper.ts";

const env = {
  schemaVersion: 2 as const,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
};

describe("renderJson & renderPretty", () => {
  it("renders compact single-line schemaVersion=2 JSON with trailing newline", async () => {
    const verdict = await runOnce({
      provider: fakeProvider(),
      clock: fakeClock().clock,
      target: { kind: "query", pr: null, repo: null },
      allowDraft: false,
    });
    const json = renderJson(verdict);
    expect(json.endsWith("\n")).toBe(true);
    expect(json.trim().includes("\n")).toBe(false);
    expect(JSON.parse(json)).toEqual(verdict);
  });

  it("renders 4-track summary and Outcome/Reasons in pretty mode for unified --once verdicts", async () => {
    const openVerdict = await runOnce({
      provider: fakeProvider({
        threads: [
          reviewThread({ id: "PRRT_human", awaitingResolution: false }),
          reviewThread({ id: "PRRT_await", awaitingResolution: true }),
        ],
        reviewCount: 4,
        issueCommentCount: 2,
      }),
      clock: fakeClock().clock,
      target: { kind: "query", pr: null, repo: null },
      allowDraft: false,
    });
    const openPretty = renderPretty(openVerdict);
    expect(openPretty).toContain(
      "| PR | Git | Checks | Comments | Approvals | Outcome |",
    );
    expect(openPretty).toContain("1 actionable, 1 awaiting");
    expect(openPretty).toContain("Outcome: ACTION_REQUIRED");
    expect(openPretty).toContain("Reasons: comments:actionable");
    expect(openPretty).toContain("reviews=4 issueComments=2");

    const waitingOnce = await runOnce({
      provider: fakeProvider({
        checks: [pendingCheck("ci")],
        rollupState: "pending",
      }),
      clock: fakeClock().clock,
      target: { kind: "query", pr: null, repo: null },
      allowDraft: false,
    });
    const waitingPretty = renderPretty(waitingOnce);
    expect(waitingPretty).toContain("WAITING: pr=#42");
    expect(waitingPretty).toContain("Outcome: WAITING");
    expect(waitingPretty).toContain("Reasons: checks:pending");

    const mergedVerdict = await runOnce({
      provider: fakeProvider({
        facts: { lifecycle: "merged", mergedAt: "2026-12-08T01:00:00Z" },
      }),
      clock: fakeClock().clock,
      target: { kind: "query", pr: null, repo: null },
      allowDraft: false,
    });
    expect(renderPretty(mergedVerdict)).toContain("MERGED: pr=#42");
  });

  it("renders all watch progress and terminal verdicts cleanly", async () => {
    const ctx = defaultContext(76);
    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "WAITING",
        terminal: false,
        pr: ctx,
        reasons: ["checks:pending"],
      }),
    ).toBe("WAITING: pr=#76; reasons=checks:pending\n");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "WAITING",
        terminal: false,
        pr: ctx,
        reasons: ["git:computing"],
      }),
    ).toContain("reasons=git:computing");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "RETRY",
        terminal: false,
        failure: {
          kind: "command-exit",
          retryable: true,
          code: 1,
          detail: "HTTP 502",
        },
        consecutiveFailures: 2,
        retryInSeconds: 120,
      }),
    ).toContain("RETRY: failure #2; retrying in 120s");

    const rejectedSnap = await readSnapshot({
      provider: fakeProvider({
        facts: { mergeability: "blocked" },
        checks: [passingCheck()],
        rollupState: "rejected",
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const rejectedEval = evaluatePr(rejectedSnap);
    if (rejectedEval.outcome !== "ACTION_REQUIRED")
      throw new Error("expected ACTION_REQUIRED");
    const rejectedPretty = renderPretty({
      ...env,
      mode: "watch",
      kind: "ACTION_REQUIRED",
      terminal: true,
      exitCode: 2,
      pr: rejectedEval.pr,
      tracks: rejectedEval.tracks,
      reasons: rejectedEval.reasons,
    });
    expect(rejectedPretty).toContain("ACTION_REQUIRED: pr=#42");
    expect(rejectedPretty).toContain("Reasons: checks:rejected");

    const failSnap = await readSnapshot({
      provider: fakeProvider({
        checks: [failedCheck("unit", "3 tests failed")],
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const failEval = evaluatePr(failSnap);
    if (failEval.outcome !== "ACTION_REQUIRED")
      throw new Error("expected ACTION_REQUIRED");
    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "ACTION_REQUIRED",
        terminal: true,
        exitCode: 2,
        pr: failEval.pr,
        tracks: failEval.tracks,
        reasons: failEval.reasons,
      }),
    ).toContain("unit FAILURE 3 tests failed");

    const humanSnap = await readSnapshot({
      provider: fakeProvider({
        facts: { isDraft: true, authorLogin: "alice" },
        viewerLogin: "bob",
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const humanEval = evaluatePr(humanSnap);
    if (humanEval.outcome !== "NEEDS_HUMAN")
      throw new Error("expected NEEDS_HUMAN");
    const humanPretty = renderPretty({
      ...env,
      mode: "watch",
      kind: "NEEDS_HUMAN",
      terminal: true,
      exitCode: 3,
      pr: humanEval.pr,
      tracks: humanEval.tracks,
      reasons: humanEval.reasons,
    });
    expect(humanPretty).toContain("NEEDS_HUMAN: pr=#42");
    expect(humanPretty).toContain(
      "Reasons: eligibility:not-pr-author, eligibility:draft",
    );

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "CLOSED",
        terminal: true,
        exitCode: 4,
        pr: {
          context: ctx,
          url: "https://github.com/owner/repo/pull/76",
          headRefOid: "abc",
          headRefName: "feat/a",
          baseRefName: "main",
          authorLogin: "alice",
          mergedAt: null,
        },
        reasons: ["lifecycle:closed"],
      }),
    ).toContain("CLOSED: pr=#76");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "TIMEOUT",
        terminal: true,
        exitCode: 5,
        pr: ctx,
        reasons: ["checks:pending"],
      }),
    ).toBe("TIMEOUT: pr=#76; reasons=checks:pending\n");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "ERROR",
        terminal: true,
        exitCode: 7,
        failures: 1,
        failure: {
          kind: "command-exit",
          retryable: false,
          code: 1,
          detail: "HTTP 401",
        },
      }),
    ).toContain("ERROR: failures=1 retryable=false detail=HTTP 401");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "MERGED",
        terminal: true,
        exitCode: 0,
        pr: {
          context: ctx,
          url: "https://github.com/owner/repo/pull/76",
          headRefOid: "abc",
          headRefName: "feat/a",
          baseRefName: "main",
          authorLogin: "alice",
          mergedAt: "2026-12-08T00:00:00Z",
        },
        reasons: [],
      }),
    ).toContain("MERGED: pr=#76");
  });

  it("escapes terminal control characters in pretty output while keeping JSON lossless", async () => {
    const snap = await readSnapshot({
      provider: fakeProvider({
        threads: [
          reviewThread({
            firstComment: {
              authorLogin: "reviewer",
              authorAssociation: "MEMBER",
              isBot: false,
              body: "line1\x1b[31mRED\r\nline2\u0007",
              createdAt: "2026-12-08T00:00:00Z",
            },
          }),
        ],
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const evalRes = evaluatePr(snap);
    if (evalRes.outcome !== "ACTION_REQUIRED")
      throw new Error("expected ACTION_REQUIRED");
    const verdict: WatcherVerdict = {
      ...env,
      mode: "watch",
      kind: "ACTION_REQUIRED",
      terminal: true,
      exitCode: 2,
      pr: evalRes.pr,
      tracks: evalRes.tracks,
      reasons: evalRes.reasons,
    };
    const pretty = renderPretty(verdict);
    expect(pretty).not.toContain("\x1b");
    expect(pretty).not.toContain("\u0007");
    expect(pretty).toContain("line1\\x1b[31mRED line2\\x07");

    const jsonOut = renderJson(verdict);
    expect(
      JSON.parse(jsonOut).tracks.comments.actionable[0].firstComment.body,
    ).toBe("line1\x1b[31mRED\r\nline2\u0007");
    void pendingCheck;
  });
});
