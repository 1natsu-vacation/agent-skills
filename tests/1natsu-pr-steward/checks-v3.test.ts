import { expect, it } from "bun:test";
import {
  runOnce,
  runWatch,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";
import {
  fakeProvider,
  fakeClock,
  failedCheck,
  passingCheck,
  pendingCheck,
  reviewThread,
} from "./fakes.test-helper.ts";
import type {
  Check,
  ProgressVerdict,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";

const target = { kind: "query", pr: null, repo: null } as const;
const stopped = {
  ...failedCheck("Analyze"),
  kind: "cancelled",
  requirement: "optional",
  reportedState: "stopped",
} as const;
const optional = { ...failedCheck("lint"), requirement: "optional" } as const;
const bot = pendingCheck("review");
const once = (checks: Check[]) =>
  runOnce({
    provider: fakeProvider({ checks, rollupState: "failed" }),
    clock: fakeClock().clock,
    target,
    allowDraft: false,
  });

it("keeps watching #98 and reports both optional outcomes", async () => {
  const provider = fakeProvider();
  let n = 0;
  provider.checks = async () => ({
    checks: [stopped, optional, ++n < 3 ? bot : passingCheck("review")],
    rollupState: "failed",
  });
  const events: ProgressVerdict[] = [];
  const verdict = await runWatch({
    provider,
    clock: fakeClock().clock,
    target,
    options: { allowDraft: false, interval: 1, timeout: 10, maxQueryErrors: 2 },
    emit: (e) => events.push(e),
  });
  expect(n).toBe(3);
  expect(events.map((e) => e.kind)).toEqual(["WAITING"]);
  expect(verdict).toMatchObject({
    schemaVersion: 3,
    kind: "READY",
    tracks: { checks: { cancelled: [stopped], failed: [optional] } },
  });
});

it("distinguishes human decisions, active work and mandatory failures", async () => {
  const required = { ...stopped, requirement: "required" } as const;
  expect(await once([required, bot])).toMatchObject({
    kind: "WAITING",
    exitCode: 6,
  });
  expect(await once([required])).toMatchObject({
    kind: "NEEDS_HUMAN",
    reasons: ["checks:cancelled"],
  });
  expect(await once([{ ...stopped, requirement: "unknown" }])).toMatchObject({
    kind: "NEEDS_HUMAN",
    reasons: ["checks:unverified"],
  });
  expect(await once([{ ...optional, kind: "unknown" }])).toMatchObject({
    kind: "NEEDS_HUMAN",
  });
  expect(await once([optional, bot, failedCheck(), required])).toMatchObject({
    kind: "ACTION_REQUIRED",
    reasons: ["checks:failing"],
  });
  expect(
    await runOnce({
      provider: fakeProvider({
        checks: [bot, stopped],
        threads: [reviewThread()],
      }),
      clock: fakeClock().clock,
      target,
      allowDraft: false,
    }),
  ).toMatchObject({
    kind: "ACTION_REQUIRED",
    reasons: ["comments:actionable"],
  });
});

it("does not emit a stale terminal verdict when HEAD moves during collection", async () => {
  let calls = 0;
  const provider = { ...fakeProvider(), confirm: async () => ++calls > 1 };
  const events: ProgressVerdict[] = [];
  const result = await runWatch({
    provider,
    clock: fakeClock().clock,
    target,
    options: { allowDraft: false, interval: 1, timeout: 10, maxQueryErrors: 1 },
    emit: (e) => events.push(e),
  });
  expect(events).toMatchObject([
    { kind: "WAITING", reasons: ["snapshot:changing"] },
  ]);
  expect(result.kind).toBe("READY");
});
it("keeps draft completion distinct from merge permission", async () => {
  const result = await runOnce({
    provider: fakeProvider({ facts: { isDraft: true } }),
    clock: fakeClock().clock,
    target,
    allowDraft: true,
  });
  expect(result).toMatchObject({
    kind: "READY",
    tracks: { git: { mergeGate: "blocked" } },
  });
});
