declare const prNumberBrand: unique symbol;
export type PrNumber = number & { readonly [prNumberBrand]: "PrNumber" };
export type NonEmpty<T> = readonly [T, ...T[]];

export function nonEmpty<T>(items: readonly T[]): NonEmpty<T> | null {
  return items.length === 0 ? null : [items[0], ...items.slice(1)];
}

export function parsePrNumber(value: unknown, label = "PR number"): PrNumber {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value as PrNumber;
}

export interface PrContext {
  readonly host: string;
  readonly owner: string;
  readonly repo: string;
  readonly number: PrNumber;
}

export type PrTarget =
  | { readonly kind: "query"; readonly pr: PrNumber | null; readonly repo: string | null }
  | { readonly kind: "context"; readonly context: PrContext };

export const prUrl = (c: PrContext): string =>
  `https://${c.host}/${c.owner}/${c.repo}/pull/${c.number}`;

export const repoSlug = (c: PrContext): string =>
  c.host === "github.com" ? `${c.owner}/${c.repo}` : `${c.host}/${c.owner}/${c.repo}`;

export type MergeStateStatus =
  | "BEHIND" | "BLOCKED" | "CLEAN" | "CONFLICTING" | "DIRTY"
  | "DRAFT" | "HAS_HOOKS" | "UNKNOWN" | "UNSTABLE";

export type RollupState = "ERROR" | "EXPECTED" | "FAILURE" | "PENDING" | "SUCCESS" | null;
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;

export interface PullRequestFacts {
  readonly context: PrContext;
  readonly url: string;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly isDraft: boolean;
  readonly mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly mergeStateStatus: MergeStateStatus;
  readonly reviewDecision: ReviewDecision;
  readonly headRefOid: string | null;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly authorLogin: string | null;
  readonly mergedAt: string | null;
}

export interface ReviewComment {
  readonly authorLogin: string | null;
  readonly authorAssociation: string;
  readonly isBot: boolean;
  readonly body: string;
  readonly createdAt: string;
}

export interface RawReviewThread {
  readonly id: string;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly path: string | null;
  readonly line: number | null;
  readonly commentCount: number;
  readonly firstComment: ReviewComment | null;
  readonly lastComment: ReviewComment | null;
}

export type HumanHoldReason = "third-party-reply" | "actor-unavailable";

export interface ReviewThread {
  readonly id: string;
  readonly isOutdated: boolean;
  readonly path: string | null;
  readonly line: number | null;
  readonly commentCount: number;
  readonly firstComment: ReviewComment | null;
  readonly lastComment: ReviewComment | null;
  readonly isBot: boolean;
  readonly awaitingResolution: boolean;
  readonly humanHoldReason: HumanHoldReason | null;
}

export interface ReviewThreadPage {
  readonly threads: readonly RawReviewThread[];
  readonly reviewCount: number;
  readonly issueCommentCount: number;
  readonly endCursor: string | null;
}

interface CheckDetails {
  readonly name: string;
  readonly reportedState: string;
  readonly title: string | null;
  readonly link: string;
}

export type Check =
  | (CheckDetails & { readonly kind: "passed" })
  | (CheckDetails & { readonly kind: "skipped" })
  | (CheckDetails & { readonly kind: "failed" })
  | (CheckDetails & { readonly kind: "pending" });

export type FailedCheck = Extract<Check, { readonly kind: "failed" }>;
export type PendingCheck = Extract<Check, { readonly kind: "pending" }>;

export interface CheckRollupPage {
  readonly headRollupState: RollupState;
  readonly checks: readonly Check[];
  readonly endCursor: string | null;
}

export interface GitHubMergeRefusal {
  readonly kind: "refused";
  readonly mergeStateStatus: "BLOCKED";
  readonly headRollupState: "ERROR" | "FAILURE";
}

export type GitHubMergeAllowed =
  | {
      readonly kind: "allowed";
      readonly basis: "merge-state";
      readonly mergeStateStatus: Exclude<MergeStateStatus, "BLOCKED">;
      readonly headRollupState: RollupState;
    }
  | {
      readonly kind: "allowed";
      readonly basis: "rollup";
      readonly mergeStateStatus: "BLOCKED";
      readonly headRollupState: Exclude<RollupState, "ERROR" | "FAILURE">;
    };

export type GitHubMergeAssessment = GitHubMergeAllowed | GitHubMergeRefusal;

interface CiBase {
  readonly all: readonly Check[];
  readonly headRollupState: RollupState;
}

export type CiFailing = CiBase & {
  readonly kind: "ci-failing";
  readonly failed: NonEmpty<FailedCheck>;
  readonly pending: readonly PendingCheck[];
  readonly github: GitHubMergeAssessment;
};

export type CiGithubRejected = CiBase & {
  readonly kind: "ci-github-rejected";
  readonly failed: readonly [];
  readonly pending: readonly PendingCheck[];
  readonly github: GitHubMergeRefusal;
};

export type CiPending =
  | (CiBase & { readonly kind: "ci-pending"; readonly pendingReason: "checks"; readonly failed: readonly []; readonly pending: NonEmpty<PendingCheck> })
  | (CiBase & { readonly kind: "ci-pending"; readonly pendingReason: "rollup"; readonly failed: readonly []; readonly pending: readonly []; readonly headRollupState: "PENDING" | "EXPECTED" });

export type CiClean = CiBase & {
  readonly kind: "ci-clean";
  readonly failed: readonly [];
  readonly pending: readonly [];
  readonly headRollupState: Exclude<RollupState, "PENDING" | "EXPECTED">;
  readonly github: GitHubMergeAllowed;
};

export type CiState = CiFailing | CiGithubRejected | CiPending | CiClean;

export type PrSnapshot =
  | { readonly kind: "merged"; readonly context: PrContext; readonly facts: PullRequestFacts }
  | { readonly kind: "closed"; readonly context: PrContext; readonly facts: PullRequestFacts }
  | {
      readonly kind: "open";
      readonly context: PrContext;
      readonly facts: PullRequestFacts;
      readonly threads: readonly ReviewThread[];
      readonly reviewCount: number;
      readonly issueCommentCount: number;
      readonly ci: CiState;
    };

export type ReadyMergeStateStatus = Exclude<
  MergeStateStatus,
  "CONFLICTING" | "DIRTY" | "BEHIND" | "BLOCKED" | "UNKNOWN"
>;

export interface ReadyGitHubMergeAllowed {
  readonly kind: "allowed";
  readonly basis: "merge-state";
  readonly mergeStateStatus: ReadyMergeStateStatus;
  readonly headRollupState: Exclude<RollupState, "PENDING" | "EXPECTED">;
}

export type ReadyCiClean = Omit<CiClean, "github"> & {
  readonly github: ReadyGitHubMergeAllowed;
};

export interface ReadyPr {
  readonly kind: "ready-pr";
  readonly context: PrContext;
  readonly headRefOid: string;
  readonly awaitingResolutionThreads: readonly ReviewThread[];
  readonly reviewCount: number;
  readonly issueCommentCount: number;
  readonly proof: {
    readonly mergeability: "clear";
    readonly mergeStateStatus: ReadyMergeStateStatus;
    readonly actionableThreads: readonly [];
    readonly ci: ReadyCiClean;
    readonly gate: {
      readonly state: "OPEN";
      readonly reviewDecision: Exclude<ReviewDecision, "CHANGES_REQUESTED" | "REVIEW_REQUIRED">;
      readonly draft: "not-draft" | "draft-allowed";
    };
  };
}

export interface MergedPr {
  readonly kind: "merged-pr";
  readonly context: PrContext;
  readonly headRefOid: string | null;
  readonly mergedAt: string | null;
}

export type MergeGateReason =
  | "closed-without-merge" | "draft-pr" | "changes-requested" | "review-required" | "merge-blocked"
  | "bot-thread-handoff";

export type MergeBlocker =
  | { readonly kind: "merge-conflicts"; readonly pr: PrContext; readonly facts: PullRequestFacts }
  | { readonly kind: "behind-base"; readonly pr: PrContext; readonly facts: PullRequestFacts }
  | {
      readonly kind: "review-threads";
      readonly pr: PrContext;
      readonly threads: NonEmpty<ReviewThread>;
      readonly awaitingResolutionCount: number;
      readonly reviewCount: number;
      readonly issueCommentCount: number;
    }
  | { readonly kind: "failing-checks"; readonly pr: PrContext; readonly ci: CiFailing | CiGithubRejected }
  | {
      readonly kind: "merge-gate";
      readonly pr: PrContext;
      readonly reason: Exclude<MergeGateReason, "bot-thread-handoff">;
      readonly facts: PullRequestFacts;
    }
  | {
      readonly kind: "merge-gate";
      readonly pr: PrContext;
      readonly reason: "bot-thread-handoff";
      readonly facts: PullRequestFacts;
      readonly threads: NonEmpty<ReviewThread>;
    };

export type WaitingReason =
  | { readonly kind: "pending-checks"; readonly pending: NonEmpty<PendingCheck> }
  | { readonly kind: "pending-rollup"; readonly headRollupState: "PENDING" | "EXPECTED" }
  | {
      readonly kind: "mergeability-unknown";
      readonly mergeable: PullRequestFacts["mergeable"];
      readonly mergeStateStatus: MergeStateStatus;
    };

export type PrDecision =
  | { readonly kind: "blocker"; readonly blocker: MergeBlocker }
  | { readonly kind: "waiting"; readonly pr: PrContext; readonly reason: WaitingReason }
  | { readonly kind: "ready"; readonly pr: ReadyPr }
  | { readonly kind: "merged"; readonly pr: MergedPr };

export type QueryFailure =
  | { readonly kind: "json-parse"; readonly retryable: true; readonly detail: string }
  | { readonly kind: "missing-key"; readonly retryable: true; readonly detail: string; readonly rawValue?: string }
  | { readonly kind: "graphql-error"; readonly retryable: boolean; readonly detail: string }
  | { readonly kind: "command-exit"; readonly retryable: boolean; readonly detail: string; readonly code: number }
  | { readonly kind: "command-timeout"; readonly retryable: true; readonly detail: string }
  | { readonly kind: "command-spawn"; readonly retryable: false; readonly detail: string }
  | { readonly kind: "invalid-context-url"; readonly retryable: false; readonly detail: string; readonly rawValue: string };

export type WatchMode = "once" | "watch";

interface EventBase<K extends string, M extends WatchMode = WatchMode> {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly observedAt: string;
  readonly mode: M;
  readonly kind: K;
}
interface Progress<K extends string> extends EventBase<K, "watch"> { readonly terminal: false }
interface Terminal<K extends string, C extends number, M extends WatchMode = WatchMode> extends EventBase<K, M> {
  readonly terminal: true;
  readonly exitCode: C;
}

export type ProgressVerdict =
  | (Progress<"WAITING"> & { readonly pr: PrContext; readonly reason: WaitingReason })
  | (Progress<"RETRY"> & { readonly failure: QueryFailure; readonly consecutiveFailures: number; readonly retryInSeconds: number });

export type BlockerVerdict =
  | (Terminal<"BLOCKER", 2, "watch"> & { readonly blocker: Extract<MergeBlocker, { readonly kind: "merge-conflicts" | "behind-base" }> })
  | (Terminal<"BLOCKER", 3, "watch"> & { readonly blocker: Extract<MergeBlocker, { readonly kind: "review-threads" }> })
  | (Terminal<"BLOCKER", 4, "watch"> & { readonly blocker: Extract<MergeBlocker, { readonly kind: "failing-checks" }> })
  | (Terminal<"BLOCKER", 6, "watch"> & { readonly blocker: Extract<MergeBlocker, { readonly kind: "merge-gate" }> })
  | (Terminal<"BLOCKER", 7> & { readonly blocker: { readonly kind: "status-query"; readonly failures: number; readonly failure: QueryFailure } });

export type TimeoutVerdict = Terminal<"TIMEOUT", 5, "watch"> & {
  readonly reason: WaitingReason | { readonly kind: "status-unavailable"; readonly failure: QueryFailure };
};

export type TerminalVerdict =
  | (Terminal<"SNAPSHOT", 0, "once"> & { readonly snapshot: PrSnapshot; readonly decision: PrDecision })
  | (Terminal<"READY", 0, "watch"> & { readonly pr: ReadyPr })
  | (Terminal<"MERGED", 0, "watch"> & { readonly pr: MergedPr })
  | BlockerVerdict
  | TimeoutVerdict;

export type WatcherVerdict = ProgressVerdict | TerminalVerdict;
export type ExitCode = TerminalVerdict["exitCode"];

export interface ReadOptions { readonly timeoutMs?: number }

export interface GitHubReader {
  pullRequest(target: PrTarget, options?: ReadOptions): Promise<PullRequestFacts>;
  reviewThreadPage(context: PrContext, after: string | null, options?: ReadOptions): Promise<ReviewThreadPage>;
  checkRollupPage(context: PrContext, headRefOid: string, after: string | null, options?: ReadOptions): Promise<CheckRollupPage>;
  viewerLogin?(host: string, options?: ReadOptions): Promise<string | null>;
}

export interface PollingOptions {
  readonly interval: number;
  readonly timeout: number;
  readonly maxQueryErrors: number;
  readonly allowDraft: boolean;
}
