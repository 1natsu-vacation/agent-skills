import { describe, expect, it } from "bun:test";
import { renderJson, renderPretty } from "../../skills/1natsu-pr-steward/scripts/watch-pr/render.mts";
import { classifyPr, readSnapshot } from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";
import type { WatcherVerdict } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  defaultContext,
  failedCheck,
  fakeReader,
  passingCheck,
  pendingCheck,
  rawThread,
} from "./fakes.test-helper.ts";

const env = {
  schemaVersion: 1 as const,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
};

describe("renderJson & renderPretty", () => {
  it("renders compact single-line JSON with trailing newline", async () => {
    const snapshot = await readSnapshot({
      reader: fakeReader(),
      target: { kind: "query", pr: null, repo: null },
    });
    const verdict: WatcherVerdict = {
      ...env,
      mode: "once",
      kind: "SNAPSHOT",
      terminal: true,
      exitCode: 0,
      snapshot,
      decision: classifyPr(snapshot),
    };
    const json = renderJson(verdict);
    expect(json.endsWith("\n")).toBe(true);
    expect(json.trim().includes("\n")).toBe(false);
    expect(JSON.parse(json)).toEqual(verdict);
  });

  it("renders SNAPSHOT table and metadata in pretty mode for open, merged, and closed PRs", async () => {
    const openSnap = await readSnapshot({
      reader: fakeReader({
        rawThreads: [
          rawThread({ id: "PRRT_human" }),
          rawThread({
            id: "PRRT_bot_wait",
            commentCount: 2,
            firstComment: { authorLogin: "bot", authorAssociation: "NONE", isBot: true, body: "x", createdAt: "t1" },
            lastComment: { authorLogin: "pr-author", authorAssociation: "OWNER", isBot: false, body: "y", createdAt: "t2" },
          }),
        ],
        reviewCount: 4,
        issueCommentCount: 2,
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const openPretty = renderPretty({
      ...env,
      mode: "once",
      kind: "SNAPSHOT",
      terminal: true,
      exitCode: 0,
      snapshot: openSnap,
      decision: classifyPr(openSnap),
    });
    expect(openPretty).toContain("| PR | CI | Review | Merge | Decision |");
    expect(openPretty).toContain("1 actionable, 1 awaiting-bot");
    expect(openPretty).toContain("reviews=4 issueComments=2");

    const mergedSnap = await readSnapshot({
      reader: fakeReader({ facts: { state: "MERGED", mergedAt: "2026-12-08T01:00:00Z" } }),
      target: { kind: "query", pr: null, repo: null },
    });
    expect(
      renderPretty({
        ...env,
        mode: "once",
        kind: "SNAPSHOT",
        terminal: true,
        exitCode: 0,
        snapshot: mergedSnap,
        decision: classifyPr(mergedSnap),
      })
    ).toContain("| \u2014 | \u2014 | merged | merged |");

    const draftStateSnap = await readSnapshot({
      reader: fakeReader({ facts: { isDraft: false, mergeStateStatus: "DRAFT" } }),
      target: { kind: "query", pr: null, repo: null },
    });
    expect(
      renderPretty({
        ...env,
        mode: "once",
        kind: "SNAPSHOT",
        terminal: true,
        exitCode: 0,
        snapshot: draftStateSnap,
        decision: classifyPr(draftStateSnap),
      })
    ).toContain("| draft | blocker |");

    const draftConflictSnap = await readSnapshot({
      reader: fakeReader({ facts: { isDraft: true, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" } }),
      target: { kind: "query", pr: null, repo: null },
    });
    expect(
      renderPretty({
        ...env,
        mode: "once",
        kind: "SNAPSHOT",
        terminal: true,
        exitCode: 0,
        snapshot: draftConflictSnap,
        decision: classifyPr(draftConflictSnap),
      })
    ).toContain("| conflict | blocker |");
  });

  it("renders all progress and terminal watch verdicts cleanly", async () => {
    const ctx = defaultContext(76);
    const waiting = renderPretty({
      ...env,
      mode: "watch",
      kind: "WAITING",
      terminal: false,
      pr: ctx,
      reason: { kind: "pending-checks", pending: [pendingCheck("test")] },
    });
    expect(waiting).toBe("WAITING: pr=#76; 1 check pending\n");

    const waitingUnknown = renderPretty({
      ...env,
      mode: "watch",
      kind: "WAITING",
      terminal: false,
      pr: ctx,
      reason: { kind: "mergeability-unknown", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" },
    });
    expect(waitingUnknown).toContain("mergeability computing");

    const retry = renderPretty({
      ...env,
      mode: "watch",
      kind: "RETRY",
      terminal: false,
      failure: { kind: "command-exit", retryable: true, code: 1, detail: "HTTP 502" },
      consecutiveFailures: 2,
      retryInSeconds: 120,
    });
    expect(retry).toContain("RETRY: failure #2; retrying in 120s");

    const snap = await readSnapshot({
      reader: fakeReader({ facts: { mergeStateStatus: "BLOCKED" }, checks: [passingCheck()], headRollupState: "FAILURE" }),
      target: { kind: "query", pr: null, repo: null },
    });
    const dec = classifyPr(snap);
    if (dec.kind !== "blocker" || dec.blocker.kind !== "failing-checks") throw new Error("expected failing-checks");
    const ciBlocker = renderPretty({
      ...env,
      mode: "watch",
      kind: "BLOCKER",
      terminal: true,
      exitCode: 4,
      blocker: dec.blocker,
    });
    expect(ciBlocker).toContain("BLOCKER: failing-checks");
    expect(ciBlocker).toContain("headRollupState=FAILURE");

    const failSnap = await readSnapshot({
      reader: fakeReader({ checks: [failedCheck("unit", "3 tests failed")] }),
      target: { kind: "query", pr: null, repo: null },
    });
    const failDec = classifyPr(failSnap);
    if (failDec.kind !== "blocker" || failDec.blocker.kind !== "failing-checks") throw new Error("expected failing");
    expect(
      renderPretty({ ...env, mode: "watch", kind: "BLOCKER", terminal: true, exitCode: 4, blocker: failDec.blocker })
    ).toContain("unit FAILURE 3 tests failed");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "TIMEOUT",
        terminal: true,
        exitCode: 5,
        reason: { kind: "pending-rollup", headRollupState: "EXPECTED" },
      })
    ).toBe("TIMEOUT: commit rollup is EXPECTED\n");

    expect(
      renderPretty({
        ...env,
        mode: "watch",
        kind: "MERGED",
        terminal: true,
        exitCode: 0,
        pr: { kind: "merged-pr", context: ctx, headRefOid: "abc", mergedAt: "2026-12-08T00:00:00Z" },
      })
    ).toContain("MERGED: pr=#76");
  });

  it("escapes terminal control characters in pretty output while keeping JSON lossless", async () => {
    const snap = await readSnapshot({
      reader: fakeReader({
        rawThreads: [
          rawThread({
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
    const dec = classifyPr(snap);
    if (dec.kind !== "blocker" || dec.blocker.kind !== "review-threads") throw new Error("expected review-threads");
    const pretty = renderPretty({
      ...env,
      mode: "watch",
      kind: "BLOCKER",
      terminal: true,
      exitCode: 3,
      blocker: dec.blocker,
    });
    expect(pretty).not.toContain("\x1b");
    expect(pretty).not.toContain("\u0007");
    expect(pretty).toContain("line1\\x1b[31mRED line2\\x07");

    const jsonOut = renderJson({
      ...env,
      mode: "watch",
      kind: "BLOCKER",
      terminal: true,
      exitCode: 3,
      blocker: dec.blocker,
    });
    expect(JSON.parse(jsonOut).blocker.threads[0].firstComment.body).toBe("line1\x1b[31mRED\r\nline2\u0007");

    const handoffSnap = await readSnapshot({
      reader: fakeReader({
        facts: { authorLogin: "alice" },
        viewerLogin: "bob",
        rawThreads: [
          rawThread({
            id: "PRRT_handoff",
            commentCount: 2,
            firstComment: { authorLogin: "coderabbitai", authorAssociation: "NONE", isBot: true, body: "bug", createdAt: "t1" },
            lastComment: { authorLogin: "carol", authorAssociation: "MEMBER", isBot: false, body: "check", createdAt: "t2" },
          }),
        ],
      }),
      target: { kind: "query", pr: null, repo: null },
    });
    const handoffDec = classifyPr(handoffSnap);
    if (handoffDec.kind !== "blocker" || handoffDec.blocker.kind !== "merge-gate") throw new Error("expected merge-gate");
    expect(
      renderPretty({ ...env, mode: "once", kind: "SNAPSHOT", terminal: true, exitCode: 0, snapshot: handoffSnap, decision: handoffDec })
    ).toContain("1 handoff");
    const handoffPretty = renderPretty({ ...env, mode: "watch", kind: "BLOCKER", terminal: true, exitCode: 6, blocker: handoffDec.blocker });
    expect(handoffPretty).toContain("BLOCKER: bot-thread-handoff");
    expect(handoffPretty).toContain("PRRT_handoff");
  });
});
