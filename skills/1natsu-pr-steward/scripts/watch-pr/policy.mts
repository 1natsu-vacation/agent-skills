import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  WatcherQueryError,
  readViewerLogin,
  resolveCheckRollup,
  resolveReviewThreads,
} from "./github.mts";
import type * as T from "./types.mts";
import { nonEmpty } from "./types.mts";

export interface WatchClock {
  nowMs(): number;
  observedAt(): string;
  sleepMs(ms: number): Promise<void>;
}

export function assessGitHubMerge(args: {
  readonly mergeStateStatus: T.MergeStateStatus;
  readonly headRollupState: T.RollupState;
}): T.GitHubMergeAssessment {
  if (args.mergeStateStatus === "BLOCKED") {
    if (args.headRollupState === "ERROR" || args.headRollupState === "FAILURE") {
      return { kind: "refused", mergeStateStatus: args.mergeStateStatus, headRollupState: args.headRollupState };
    }
    return { kind: "allowed", basis: "rollup", mergeStateStatus: args.mergeStateStatus, headRollupState: args.headRollupState };
  }
  return { kind: "allowed", basis: "merge-state", mergeStateStatus: args.mergeStateStatus, headRollupState: args.headRollupState };
}

export function buildCiState(args: {
  readonly checks: readonly T.Check[];
  readonly mergeStateStatus: T.MergeStateStatus;
  readonly headRollupState: T.RollupState;
}): T.CiState {
  const failed = nonEmpty(args.checks.filter((c): c is T.FailedCheck => c.kind === "failed"));
  const pending = nonEmpty(args.checks.filter((c): c is T.PendingCheck => c.kind === "pending"));
  const github = assessGitHubMerge({ mergeStateStatus: args.mergeStateStatus, headRollupState: args.headRollupState });
  const base = { all: args.checks, headRollupState: args.headRollupState };
  if (failed !== null) return { ...base, kind: "ci-failing", failed, pending: pending ?? [], github };
  if (github.kind === "refused") return { ...base, kind: "ci-github-rejected", failed: [], pending: pending ?? [], github };
  if (pending !== null) return { ...base, kind: "ci-pending", pendingReason: "checks", failed: [], pending };
  if (args.headRollupState === "PENDING" || args.headRollupState === "EXPECTED") {
    return { kind: "ci-pending", pendingReason: "rollup", all: args.checks, failed: [], pending: [], headRollupState: args.headRollupState };
  }
  return { kind: "ci-clean", all: args.checks, failed: [], pending: [], headRollupState: args.headRollupState, github };
}

function readOptionsProvider(args: {
  readonly clock?: WatchClock;
  readonly deadlineMs?: number | null;
  readonly timeoutMs?: number;
}): () => T.ReadOptions | undefined {
  if (args.clock !== undefined && args.deadlineMs !== undefined && args.deadlineMs !== null) {
    const { clock, deadlineMs } = args;
    return () => {
      const rem = deadlineMs - clock.nowMs();
      if (rem <= 0) {
        throw new WatcherQueryError({
          kind: "command-timeout",
          retryable: true,
          detail: "shared deadline exceeded before GitHub query",
        });
      }
      return { timeoutMs: Math.max(1, Math.min(DEFAULT_COMMAND_TIMEOUT_MS, rem)) };
    };
  }
  const staticOpts = args.timeoutMs === undefined ? undefined : { timeoutMs: args.timeoutMs };
  return () => staticOpts;
}

export async function readSnapshot(args: {
  readonly reader: T.GitHubReader;
  readonly target: T.PrTarget;
  readonly timeoutMs?: number;
  readonly clock?: WatchClock;
  readonly deadlineMs?: number | null;
  readonly onContext?: (context: T.PrContext) => void;
  readonly resolveActorLogin?: (host: string, options?: T.ReadOptions) => Promise<string | null>;
}): Promise<T.PrSnapshot> {
  const getOptions = readOptionsProvider(args);
  const facts = await args.reader.pullRequest(args.target, getOptions());
  args.onContext?.(facts.context);
  if (facts.state === "MERGED" || facts.mergedAt !== null) return { kind: "merged", context: facts.context, facts };
  if (facts.state === "CLOSED") return { kind: "closed", context: facts.context, facts };
  if (facts.headRefOid === null) {
    throw new WatcherQueryError({ kind: "missing-key", retryable: true, detail: "open pull request missing headRefOid" });
  }
  const actorResolver = args.resolveActorLogin
    ? () => args.resolveActorLogin!(facts.context.host, getOptions())
    : undefined;
  const [threadsRes, rollupRes] = await Promise.allSettled([
    resolveReviewThreads(args.reader, facts.context, facts.authorLogin, getOptions, actorResolver),
    resolveCheckRollup(args.reader, facts.context, facts.headRefOid, getOptions),
  ]);
  const rejected = [threadsRes, rollupRes]
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => r.reason);
  if (rejected.length > 0) {
    const unexpected = rejected.find((e) => !(e instanceof WatcherQueryError));
    if (unexpected !== undefined) throw unexpected;
    const permanent = rejected.find((e) => e instanceof WatcherQueryError && !e.failure.retryable);
    throw permanent ?? rejected[0];
  }
  const threadData = (threadsRes as PromiseFulfilledResult<Awaited<ReturnType<typeof resolveReviewThreads>>>).value;
  const rollupData = (rollupRes as PromiseFulfilledResult<Awaited<ReturnType<typeof resolveCheckRollup>>>).value;
  const ci = buildCiState({ checks: rollupData.checks, mergeStateStatus: facts.mergeStateStatus, headRollupState: rollupData.headRollupState });
  return {
    kind: "open",
    context: facts.context,
    facts,
    threads: threadData.threads,
    reviewCount: threadData.reviewCount,
    issueCommentCount: threadData.issueCommentCount,
    ci,
  };
}

const isReadyMergeState = (status: T.MergeStateStatus): status is T.ReadyMergeStateStatus =>
  status !== "CONFLICTING" && status !== "DIRTY" && status !== "BEHIND" && status !== "BLOCKED" && status !== "UNKNOWN";

export function classifyPr(snapshot: T.PrSnapshot, allowDraft = false): T.PrDecision {
  if (snapshot.kind === "merged") {
    return { kind: "merged", pr: { kind: "merged-pr", context: snapshot.context, headRefOid: snapshot.facts.headRefOid, mergedAt: snapshot.facts.mergedAt } };
  }
  if (snapshot.kind === "closed") {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "closed-without-merge", facts: snapshot.facts } };
  }
  const { facts } = snapshot;
  if (facts.mergeable === "CONFLICTING" || facts.mergeStateStatus === "DIRTY" || facts.mergeStateStatus === "CONFLICTING") {
    return { kind: "blocker", blocker: { kind: "merge-conflicts", pr: snapshot.context, facts } };
  }
  if (facts.mergeStateStatus === "BEHIND") {
    return { kind: "blocker", blocker: { kind: "behind-base", pr: snapshot.context, facts } };
  }
  const actionable = nonEmpty(snapshot.threads.filter((t) => !t.awaitingResolution && t.humanHoldReason === null));
  const awaiting = snapshot.threads.filter((t) => t.awaitingResolution);
  const handoffThreads = nonEmpty(snapshot.threads.filter((t) => t.humanHoldReason !== null));
  if (actionable !== null) {
    return {
      kind: "blocker",
      blocker: {
        kind: "review-threads", pr: snapshot.context, threads: actionable,
        awaitingResolutionCount: awaiting.length, reviewCount: snapshot.reviewCount, issueCommentCount: snapshot.issueCommentCount,
      },
    };
  }
  if (snapshot.ci.kind === "ci-failing" || snapshot.ci.kind === "ci-github-rejected") {
    return { kind: "blocker", blocker: { kind: "failing-checks", pr: snapshot.context, ci: snapshot.ci } };
  }
  if (!allowDraft && (facts.isDraft || facts.mergeStateStatus === "DRAFT")) {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "draft-pr", facts } };
  }
  if (facts.reviewDecision === "CHANGES_REQUESTED") {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "changes-requested", facts } };
  }
  if (snapshot.ci.kind === "ci-pending") {
    return {
      kind: "waiting",
      pr: snapshot.context,
      reason:
        snapshot.ci.pendingReason === "rollup"
          ? { kind: "pending-rollup", headRollupState: snapshot.ci.headRollupState }
          : { kind: "pending-checks", pending: snapshot.ci.pending },
    };
  }
  if (facts.mergeable === "UNKNOWN" || facts.mergeStateStatus === "UNKNOWN") {
    return { kind: "waiting", pr: snapshot.context, reason: { kind: "mergeability-unknown", mergeable: facts.mergeable, mergeStateStatus: facts.mergeStateStatus } };
  }
  if (facts.reviewDecision === "REVIEW_REQUIRED") {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "review-required", facts } };
  }
  if (!isReadyMergeState(facts.mergeStateStatus)) {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "merge-blocked", facts } };
  }
  if (handoffThreads !== null) {
    return { kind: "blocker", blocker: { kind: "merge-gate", pr: snapshot.context, reason: "bot-thread-handoff", facts, threads: handoffThreads } };
  }
  if (facts.headRefOid === null) {
    throw new WatcherQueryError({ kind: "missing-key", retryable: true, detail: "open pull request missing headRefOid" });
  }
  const readyCi: T.ReadyCiClean = {
    ...snapshot.ci,
    github: {
      kind: "allowed",
      basis: "merge-state",
      mergeStateStatus: facts.mergeStateStatus,
      headRollupState: snapshot.ci.headRollupState,
    },
  };
  return {
    kind: "ready",
    pr: {
      kind: "ready-pr",
      context: snapshot.context,
      headRefOid: facts.headRefOid,
      awaitingResolutionThreads: awaiting,
      reviewCount: snapshot.reviewCount,
      issueCommentCount: snapshot.issueCommentCount,
      proof: {
        mergeability: "clear",
        mergeStateStatus: facts.mergeStateStatus,
        actionableThreads: [],
        ci: readyCi,
        gate: {
          state: "OPEN",
          reviewDecision: facts.reviewDecision,
          draft: facts.isDraft || facts.mergeStateStatus === "DRAFT" ? "draft-allowed" : "not-draft",
        },
      },
    },
  };
}

export const queryBackoffSeconds = (interval: number, failures: number): number =>
  Math.min(Math.max(interval, 60) * 2 ** (failures - 1), 300);

interface Envelope<M extends T.WatchMode> {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly observedAt: string;
  readonly mode: M;
}
type Payload<V> = V extends unknown ? Omit<V, keyof Envelope<T.WatchMode>> : never;

export function verdictFactory<M extends T.WatchMode>(clock: WatchClock, mode: M) {
  let sequence = 0;
  return function stamp<const P extends Payload<T.WatcherVerdict>>(payload: P): Envelope<M> & P {
    return { schemaVersion: 1, sequence: (sequence += 1), observedAt: clock.observedAt(), mode, ...payload };
  };
}

function blockerVerdict(stamp: ReturnType<typeof verdictFactory<"watch">>, blocker: T.MergeBlocker): T.BlockerVerdict {
  switch (blocker.kind) {
    case "merge-conflicts":
    case "behind-base":
      return stamp({ kind: "BLOCKER", terminal: true, exitCode: 2, blocker });
    case "review-threads":
      return stamp({ kind: "BLOCKER", terminal: true, exitCode: 3, blocker });
    case "failing-checks":
      return stamp({ kind: "BLOCKER", terminal: true, exitCode: 4, blocker });
    case "merge-gate":
      return stamp({ kind: "BLOCKER", terminal: true, exitCode: 6, blocker });
    default: {
      const exhaustive: never = blocker;
      return exhaustive;
    }
  }
}

export function statusQueryVerdict<M extends T.WatchMode>(
  stamp: ReturnType<typeof verdictFactory<M>>,
  failures: number,
  failure: T.QueryFailure
): T.BlockerVerdict {
  return stamp({ kind: "BLOCKER", terminal: true, exitCode: 7, blocker: { kind: "status-query", failures, failure } });
}

export async function runOnce(args: {
  readonly reader: T.GitHubReader;
  readonly clock: WatchClock;
  readonly target: T.PrTarget;
  readonly allowDraft: boolean;
  readonly timeout?: number;
}): Promise<T.TerminalVerdict> {
  const stamp = verdictFactory(args.clock, "once");
  const deadlineMs = args.timeout !== undefined && args.timeout > 0 ? args.clock.nowMs() + args.timeout * 1_000 : null;
  try {
    const snapshot = await readSnapshot({ reader: args.reader, target: args.target, clock: args.clock, deadlineMs });
    return stamp({ kind: "SNAPSHOT", terminal: true, exitCode: 0, snapshot, decision: classifyPr(snapshot, args.allowDraft) });
  } catch (error) {
    if (!(error instanceof WatcherQueryError)) throw error;
    return statusQueryVerdict(stamp, 1, error.failure);
  }
}

export async function runWatch(args: {
  readonly reader: T.GitHubReader;
  readonly clock: WatchClock;
  readonly emit: (verdict: T.ProgressVerdict) => void;
  readonly target: T.PrTarget;
  readonly options: T.PollingOptions;
}): Promise<T.TerminalVerdict> {
  const stamp = verdictFactory(args.clock, "watch");
  const deadlineMs = args.options.timeout > 0 ? args.clock.nowMs() + args.options.timeout * 1_000 : null;
  let currentTarget = args.target;
  let failures = 0;
  const cachedActorByHost = new Map<string, string | null>();
  const resolveActorLogin = async (host: string, opts?: T.ReadOptions): Promise<string | null> => {
    if (cachedActorByHost.has(host)) return cachedActorByHost.get(host) ?? null;
    const login = await readViewerLogin(args.reader, host, opts);
    cachedActorByHost.set(host, login);
    return login;
  };

  const remainingMs = (): number | null => (deadlineMs === null ? null : Math.max(0, deadlineMs - args.clock.nowMs()));
  const deadlineExpired = (): boolean => deadlineMs !== null && args.clock.nowMs() >= deadlineMs;
  const sleepCapped = async (seconds: number): Promise<void> => {
    const rem = remainingMs();
    const waitMs = seconds * 1_000;
    await args.clock.sleepMs(rem === null ? waitMs : Math.min(waitMs, rem));
  };

  while (true) {
    let snapshot: T.PrSnapshot;
    try {
      snapshot = await readSnapshot({
        reader: args.reader,
        target: currentTarget,
        clock: args.clock,
        deadlineMs,
        onContext: (context) => { currentTarget = { kind: "context", context }; },
        resolveActorLogin,
      });
      failures = 0;
    } catch (error) {
      if (!(error instanceof WatcherQueryError)) throw error;
      failures += 1;
      if (!error.failure.retryable) return statusQueryVerdict(stamp, failures, error.failure);
      if (deadlineExpired()) {
        return stamp({ kind: "TIMEOUT", terminal: true, exitCode: 5, reason: { kind: "status-unavailable", failure: error.failure } });
      }
      if (failures >= args.options.maxQueryErrors) return statusQueryVerdict(stamp, failures, error.failure);
      const rawRetrySeconds = queryBackoffSeconds(args.options.interval, failures);
      const rem = remainingMs();
      const retryInSeconds = rem === null ? rawRetrySeconds : Math.min(rawRetrySeconds, rem / 1_000);
      args.emit(stamp({ kind: "RETRY", terminal: false, failure: error.failure, consecutiveFailures: failures, retryInSeconds }));
      await sleepCapped(retryInSeconds);
      if (deadlineExpired()) {
        return stamp({ kind: "TIMEOUT", terminal: true, exitCode: 5, reason: { kind: "status-unavailable", failure: error.failure } });
      }
      continue;
    }

    const decision = classifyPr(snapshot, args.options.allowDraft);
    switch (decision.kind) {
      case "blocker":
        return blockerVerdict(stamp, decision.blocker);
      case "ready":
        return stamp({ kind: "READY", terminal: true, exitCode: 0, pr: decision.pr });
      case "merged":
        return stamp({ kind: "MERGED", terminal: true, exitCode: 0, pr: decision.pr });
      case "waiting":
        args.emit(stamp({ kind: "WAITING", terminal: false, pr: decision.pr, reason: decision.reason }));
        if (deadlineExpired()) return stamp({ kind: "TIMEOUT", terminal: true, exitCode: 5, reason: decision.reason });
        await sleepCapped(args.options.interval);
        if (deadlineExpired()) return stamp({ kind: "TIMEOUT", terminal: true, exitCode: 5, reason: decision.reason });
        break;
      default: {
        const exhaustive: never = decision;
        return exhaustive;
      }
    }
  }
}
