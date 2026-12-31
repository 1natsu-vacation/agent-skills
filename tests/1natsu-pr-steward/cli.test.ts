import { describe, expect, it } from "bun:test";
import {
  type CliRuntime,
  MAX_TIMEOUT_MS,
  main,
  parseCliArgs,
  sleepMs,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/cli.mts";
import {
  type PrProvider,
  WatcherQueryError,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import {
  failedCheck,
  fakeClock,
  fakeProvider,
  pendingCheck,
  reviewThread,
} from "./fakes.test-helper.ts";

function testRuntime(provider: PrProvider): {
  readonly runtime: CliRuntime;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly sleeps: number[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const { clock, sleeps } = fakeClock();
  return {
    stdout,
    stderr,
    sleeps,
    runtime: {
      provider,
      clock,
      stdout: (v) => stdout.push(v),
      stderr: (v) => stderr.push(v),
    },
  };
}

describe("parseCliArgs", () => {
  it("applies documented defaults", () => {
    expect(parseCliArgs([])).toEqual({
      kind: "run",
      options: {
        mode: "watch",
        pr: null,
        repo: null,
        pretty: false,
        polling: {
          interval: 120,
          timeout: 0,
          maxQueryErrors: 5,
          allowDraft: false,
        },
      },
    });
  });

  it("parses --once, --pr with #, -R/--repo (github.com and GHES), and numeric options", () => {
    const parsed = parseCliArgs([
      "--once",
      "--pr",
      "#76",
      "-R",
      "ghe.example.com/org/repo",
      "--interval",
      "2.5",
      "--timeout",
      "120",
      "--max-query-errors",
      "3",
      "--allow-draft",
      "--pretty",
    ]);
    expect(parsed).toEqual({
      kind: "run",
      options: {
        mode: "once",
        pr: 76 as never,
        repo: "ghe.example.com/org/repo",
        pretty: true,
        polling: {
          interval: 2.5,
          timeout: 120,
          maxQueryErrors: 3,
          allowDraft: true,
        },
      },
    });
  });

  it("rejects invalid, conflicting, and subtracted flags with exit 64 and stderr only", async () => {
    const invalidCases: readonly (readonly string[])[] = [
      ["--once", "--watch"],
      ["--repo", "owner/repo"],
      ["-R", "owner/repo"],
      ["-R", "bad", "--pr", "1"],
      ["-R", "-evil/repo", "--pr", "1"],
      ["-R", "a/b/c/d", "--pr", "1"],
      ["--pr", "0"],
      ["--pr", "-5"],
      ["--pr", "12abc"],
      ["--interval", "0"],
      ["--interval", "1e308"],
      ["--interval", ""],
      ["--timeout", "-1"],
      ["--timeout", "1e308"],
      ["--max-query-errors", "1.5"],
      ["--owner", "org"],
      ["--hostname", "ghe.example.com"],
      ["--stack"],
      ["--settle", "10"],
      ["--out", "/tmp/x.json"],
      ["--full-bodies"],
      ["extra-positional"],
    ];
    for (const argv of invalidCases) {
      const harness = testRuntime(fakeProvider());
      expect(await main(argv, harness.runtime)).toBe(64);
      expect(harness.stdout).toEqual([]);
      expect(harness.stderr.join("")).toContain("error:");
    }
  });
});

describe("sleepMs 32-bit timer chunking", () => {
  it("splits delays exceeding MAX_TIMEOUT_MS into <= 2_147_483_647ms chunks", async () => {
    const scheduled: number[] = [];
    const hugeMs = MAX_TIMEOUT_MS * 2 + 500;
    await sleepMs(hugeMs, (cb, delayMs) => {
      scheduled.push(delayMs);
      cb();
    });
    expect(scheduled).toEqual([MAX_TIMEOUT_MS, MAX_TIMEOUT_MS, 500]);
  });
});

describe("main exit codes", () => {
  it("prints help with exit 0 without calling provider", async () => {
    const provider = fakeProvider();
    const harness = testRuntime(provider);
    expect(await main(["--help"], harness.runtime)).toBe(0);
    expect(harness.stdout.join("")).toContain("Usage: watch-pr.mts");
    expect(harness.stdout.join("")).toContain("human display only");
    expect(harness.stdout.join("")).toContain(
      "Poll interval in seconds (default: 120)",
    );
    expect(provider.calls).toEqual([]);
  });

  it("keeps polling silently until the deadline in both output formats", async () => {
    for (const format of [[], ["--pretty"]]) {
      const provider = fakeProvider({ checks: [pendingCheck()] });
      const { runtime, stdout, sleeps } = testRuntime(provider);
      expect(
        await main(["--watch", "--timeout", "250", ...format], runtime),
      ).toBe(5);
      expect(sleeps).toEqual([120_000, 120_000, 10_000]);
      expect(
        provider.calls.filter((call) => call.startsWith("checks:")),
      ).toHaveLength(3);
      expect(stdout).toHaveLength(2);
      if (format.length) {
        expect(stdout[0]).toStartWith("WAITING:");
        expect(stdout[1]).toStartWith("TIMEOUT:");
      } else {
        expect(JSON.parse(stdout[0]!)).toMatchObject({
          kind: "WAITING",
          sequence: 1,
        });
        expect(JSON.parse(stdout[1]!)).toMatchObject({
          kind: "TIMEOUT",
          sequence: 2,
          exitCode: 5,
          reasons: ["checks:pending"],
        });
      }
    }
  });

  it("reports every retry and repeats the wait after recovery", async () => {
    let poll = 0;
    const { runtime, stdout, sleeps } = testRuntime({
      ...fakeProvider(),
      async checks() {
        poll++;
        if (poll === 3 || poll === 4) {
          throw new WatcherQueryError({
            kind: "missing-key",
            retryable: true,
            detail: "missing data",
          });
        }
        if (poll === 6)
          return { checks: [failedCheck()], rollupState: "failed" };
        return { checks: [pendingCheck()], rollupState: "pending" };
      },
    });
    expect(await main(["--watch", "--timeout", "900"], runtime)).toBe(2);
    expect(sleeps).toEqual([120_000, 120_000, 120_000, 240_000, 120_000]);
    expect(stdout.map((line) => JSON.parse(line))).toMatchObject([
      { kind: "WAITING", sequence: 1 },
      {
        kind: "RETRY",
        sequence: 2,
        consecutiveFailures: 1,
        retryInSeconds: 120,
      },
      {
        kind: "RETRY",
        sequence: 3,
        consecutiveFailures: 2,
        retryInSeconds: 240,
      },
      { kind: "WAITING", sequence: 4 },
      { kind: "ACTION_REQUIRED", sequence: 5, exitCode: 2 },
    ]);
  });

  it("returns 0, 2, 3, 4, 5, 7 accurately for each terminal state with schemaVersion=3", async () => {
    const cases: readonly [string, PrProvider, readonly string[], number][] = [
      ["READY", fakeProvider(), ["--watch"], 0],
      [
        "MERGED",
        fakeProvider({
          facts: { lifecycle: "merged", mergedAt: "2026-12-08T00:00:00Z" },
        }),
        ["--watch"],
        0,
      ],
      [
        "CONFLICTS",
        fakeProvider({ facts: { mergeability: "conflicts" } }),
        ["--watch"],
        2,
      ],
      [
        "BEHIND",
        fakeProvider({ facts: { mergeability: "behind" } }),
        ["--watch"],
        2,
      ],
      ["THREADS", fakeProvider({ threads: [reviewThread()] }), ["--watch"], 2],
      ["CI_FAIL", fakeProvider({ checks: [failedCheck()] }), ["--watch"], 2],
      [
        "DRAFT_GATE",
        fakeProvider({ facts: { isDraft: true } }),
        ["--watch"],
        3,
      ],
      [
        "NOT_AUTHOR",
        fakeProvider({ facts: { authorLogin: "alice" }, viewerLogin: "bob" }),
        ["--watch"],
        3,
      ],
      [
        "REVIEW_REQ",
        fakeProvider({ facts: { approvalState: "review-required" } }),
        ["--watch"],
        3,
      ],
      [
        "AWAITING_RES",
        fakeProvider({ threads: [reviewThread({ awaitingResolution: true })] }),
        ["--watch"],
        3,
      ],
      [
        "CLOSED",
        fakeProvider({ facts: { lifecycle: "closed" } }),
        ["--watch"],
        4,
      ],
      [
        "TIMEOUT",
        fakeProvider({ checks: [pendingCheck()], rollupState: "pending" }),
        ["--watch", "--timeout", "1", "--interval", "5"],
        5,
      ],
      [
        "QUERY_ERR",
        {
          ...fakeProvider(),
          async pullRequest() {
            throw new WatcherQueryError({
              kind: "command-exit",
              retryable: false,
              code: 1,
              detail: "HTTP 404",
            });
          },
        },
        ["--once"],
        7,
      ],
    ];
    for (const [, provider, argv, expectedCode] of cases) {
      const harness = testRuntime(provider);
      const code = await main(argv, harness.runtime);
      expect(code).toBe(expectedCode);
      const lines = harness.stdout.join("").trim().split("\n");
      const last = JSON.parse(lines[lines.length - 1]);
      expect(last.schemaVersion).toBe(3);
      expect(last.terminal).toBe(true);
      expect(last.exitCode).toBe(expectedCode);
    }
  });

  it("returns unified exit codes 0, 2, 3, 4, 6, 7 for --once without SNAPSHOT or outcome wrapper", async () => {
    const onceCases: readonly [string, PrProvider, number, string][] = [
      ["READY", fakeProvider(), 0, "READY"],
      [
        "MERGED",
        fakeProvider({
          facts: { lifecycle: "merged", mergedAt: "2026-12-08T00:00:00Z" },
        }),
        0,
        "MERGED",
      ],
      [
        "ACTION_REQUIRED",
        fakeProvider({ checks: [failedCheck()] }),
        2,
        "ACTION_REQUIRED",
      ],
      [
        "NEEDS_HUMAN",
        fakeProvider({ facts: { isDraft: true } }),
        3,
        "NEEDS_HUMAN",
      ],
      ["CLOSED", fakeProvider({ facts: { lifecycle: "closed" } }), 4, "CLOSED"],
      [
        "WAITING",
        fakeProvider({ checks: [pendingCheck()], rollupState: "pending" }),
        6,
        "WAITING",
      ],
    ];
    for (const [, provider, expectedCode, expectedKind] of onceCases) {
      const harness = testRuntime(provider);
      const code = await main(["--once"], harness.runtime);
      expect(code).toBe(expectedCode);
      const parsed = JSON.parse(harness.stdout.join(""));
      expect(parsed.mode).toBe("once");
      expect(parsed.kind).toBe(expectedKind);
      expect(parsed.terminal).toBe(true);
      expect(parsed.exitCode).toBe(expectedCode);
      expect("outcome" in parsed).toBe(false);
    }
  });
});
