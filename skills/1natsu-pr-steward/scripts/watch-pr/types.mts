export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;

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

export interface PrRepoRef {
  readonly host: string;
  readonly owner: string;
  readonly repo: string;
}

export type PrTarget =
  | {
      readonly kind: "query";
      readonly pr: PrNumber | null;
      readonly repo: string | null;
    }
  | { readonly kind: "context"; readonly context: PrContext };

export const prUrl = (c: PrContext): string =>
  `https://${c.host}/${c.owner}/${c.repo}/pull/${c.number}`;

export const repoSlug = (c: PrContext, defaultHost?: string): string =>
  defaultHost !== undefined && c.host === defaultHost
    ? `${c.owner}/${c.repo}`
    : `${c.host}/${c.owner}/${c.repo}`;

export type PrLifecycle = "open" | "closed" | "merged";
export type Mergeability =
  "clean" | "conflicts" | "behind" | "computing" | "blocked";
export type ApprovalState =
  "approved" | "none" | "review-required" | "changes-requested";

export interface PullRequestFacts {
  readonly context: PrContext;
  readonly headRepo: PrRepoRef | null;
  readonly url: string;
  readonly lifecycle: PrLifecycle;
  readonly isDraft: boolean;
  readonly mergeability: Mergeability;
  readonly reportedMergeState: string;
  readonly baseRefOid: string | null;
  readonly comparisonOid: string | null;
  readonly approvalState: ApprovalState;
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
}

export interface ReviewThreadsSnapshot {
  readonly threads: readonly ReviewThread[];
  readonly reviewCount: number;
  readonly issueCommentCount: number;
}

export type Requirement = "required" | "optional" | "unknown";
interface CheckDetails {
  readonly id: string;
  readonly sourceOid: string;
  readonly requirement: Requirement;
  readonly reportedRequired?: boolean | null;
  readonly name: string;
  readonly reportedState: string;
  readonly title: string | null;
  readonly link: string;
}

export type Check =
  | (CheckDetails & { readonly kind: "passed" })
  | (CheckDetails & { readonly kind: "skipped" })
  | (CheckDetails & { readonly kind: "cancelled" })
  | (CheckDetails & { readonly kind: "unknown" })
  | (CheckDetails & { readonly kind: "failed" })
  | (CheckDetails & { readonly kind: "pending" });

export type PassedCheck = Extract<Check, { readonly kind: "passed" }>;
export type SkippedCheck = Extract<Check, { readonly kind: "skipped" }>;
export type FailedCheck = Extract<Check, { readonly kind: "failed" }>;
export type PendingCheck = Extract<Check, { readonly kind: "pending" }>;

export type CancelledCheck = Extract<Check, { readonly kind: "cancelled" }>;
export type UnknownCheck = Extract<Check, { readonly kind: "unknown" }>;
export type RollupState = "clean" | "pending" | "failed";
export interface CheckSource {
  readonly oid: string;
  readonly state: string | null;
  readonly evaluated: boolean;
}

export interface ChecksSnapshot {
  readonly sources?: readonly CheckSource[];
  readonly changing?: boolean;
  readonly inconsistent?: boolean;
  readonly checks: readonly Check[];
  readonly rollupState: RollupState | null;
}

export interface ReadOptions {
  readonly timeoutMs?: number;
  readonly getTimeoutMs?: () => number | undefined;
}

export interface PrProvider {
  pullRequest(
    target: PrTarget,
    options?: ReadOptions,
  ): Promise<PullRequestFacts>;
  reviewThreads(
    context: PrContext,
    prAuthorLogin: string | null,
    options?: ReadOptions,
  ): Promise<ReviewThreadsSnapshot>;
  checks(
    context: PrContext,
    headRefOid: string,
    options?: ReadOptions,
    comparisonOid?: string | null,
  ): Promise<ChecksSnapshot>;
  confirm?(
    snapshot: Extract<PrSnapshot, { kind: "open" }>,
    options?: ReadOptions,
  ): Promise<boolean>;
  viewerLogin(host: string, options?: ReadOptions): Promise<string | null>;
}

export type OwnershipState = "self" | "other" | "unknown";
export type DraftEligibility = "ready" | "draft" | "draft-allowed";

export type EligibilityTrack =
  | {
      readonly ownership: "self";
      readonly viewerLogin: string;
      readonly draft: DraftEligibility;
    }
  | {
      readonly ownership: "other" | "unknown";
      readonly viewerLogin: string | null;
      readonly draft: DraftEligibility;
    };

export interface GitTrack {
  readonly status: Mergeability;
  readonly reportedState: string;
  readonly mergeGate: "allowed" | "blocked" | "unknown";
}

export interface ChecksTrack {
  readonly all: readonly Check[];
  readonly skipped: readonly SkippedCheck[];
  readonly failed: readonly FailedCheck[];
  readonly cancelled: readonly CancelledCheck[];
  readonly pending: readonly PendingCheck[];
  readonly unknown: readonly UnknownCheck[];
  readonly sources: readonly CheckSource[];
  readonly rollupState: RollupState | null;
  readonly inconsistent: boolean;
  readonly changing: boolean;
}

type OptionalIssue = (FailedCheck | CancelledCheck) & {
  readonly requirement: "optional";
};
export interface ReadyChecks extends ChecksTrack {
  readonly all: readonly (PassedCheck | SkippedCheck | OptionalIssue)[];
  readonly failed: readonly (FailedCheck & OptionalIssue)[];
  readonly cancelled: readonly (CancelledCheck & OptionalIssue)[];
  readonly pending: readonly [];
  readonly unknown: readonly [];
  readonly rollupState: "clean" | "failed" | null;
  readonly inconsistent: false;
  readonly changing: false;
}

export type CommentsClear = {
  readonly status: "clear";
  readonly actionable: readonly [];
  readonly awaitingResolution: readonly [];
};

export type CommentsActionable = {
  readonly status: "actionable";
  readonly actionable: NonEmpty<ReviewThread>;
  readonly awaitingResolution: readonly ReviewThread[];
};

export type CommentsAwaitingResolution = {
  readonly status: "awaiting-resolution";
  readonly actionable: readonly [];
  readonly awaitingResolution: NonEmpty<ReviewThread>;
};

export type CommentsTrack =
  CommentsClear | CommentsActionable | CommentsAwaitingResolution;

export interface ApprovalsTrack {
  readonly status: ApprovalState;
}

export interface PrTracks {
  readonly eligibility: EligibilityTrack;
  readonly git: GitTrack;
  readonly checks: ChecksTrack;
  readonly comments: CommentsTrack;
  readonly approvals: ApprovalsTrack;
}

export interface ReadyTracks {
  readonly eligibility: {
    readonly ownership: "self";
    readonly viewerLogin: string;
    readonly draft: "ready" | "draft-allowed";
  };
  readonly git: GitTrack & { readonly status: "clean" };
  readonly checks: ReadyChecks;
  readonly comments: {
    readonly status: "clear";
    readonly actionable: readonly [];
    readonly awaitingResolution: readonly [];
  };
  readonly approvals: { readonly status: "approved" | "none" };
}

export type WaitingReason =
  "git:computing" | "checks:pending" | "snapshot:changing";

export type ActionReason =
  "git:conflicts" | "git:behind" | "comments:actionable" | "checks:failing";

export type HumanReason =
  | "eligibility:not-pr-author"
  | "eligibility:draft"
  | "comments:awaiting-resolution"
  | "comments:unverified-bot-threads"
  | "approvals:review-required"
  | "approvals:changes-requested"
  | "checks:cancelled"
  | "checks:unverified"
  | "git:blocked";

export type PrReason =
  "lifecycle:closed" | WaitingReason | ActionReason | HumanReason;

export interface OpenPrMetadata {
  readonly context: PrContext;
  readonly headRepo: PrRepoRef | null;
  readonly url: string;
  readonly headRefOid: string;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly authorLogin: string | null;
  readonly reviewCount: number;
  readonly issueCommentCount: number;
}

export interface ClosedPrMetadata {
  readonly context: PrContext;
  readonly url: string;
  readonly headRefOid: string | null;
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly authorLogin: string | null;
  readonly mergedAt: string | null;
}

export type PrSnapshot =
  | {
      readonly kind: "merged";
      readonly context: PrContext;
      readonly facts: PullRequestFacts;
    }
  | {
      readonly kind: "closed";
      readonly context: PrContext;
      readonly facts: PullRequestFacts;
    }
  | {
      readonly kind: "open";
      readonly context: PrContext;
      readonly facts: PullRequestFacts;
      readonly viewerLogin: string | null;
      readonly threads: readonly ReviewThread[];
      readonly reviewCount: number;
      readonly issueCommentCount: number;
      readonly checks: ChecksSnapshot;
    };

export type PrEvaluation =
  | {
      readonly outcome: "READY";
      readonly pr: OpenPrMetadata;
      readonly tracks: ReadyTracks;
      readonly reasons: readonly [];
    }
  | {
      readonly outcome: "MERGED";
      readonly pr: ClosedPrMetadata;
      readonly reasons: readonly [];
    }
  | {
      readonly outcome: "CLOSED";
      readonly pr: ClosedPrMetadata;
      readonly reasons: readonly ["lifecycle:closed"];
    }
  | {
      readonly outcome: "WAITING";
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<WaitingReason>;
    }
  | {
      readonly outcome: "ACTION_REQUIRED";
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<ActionReason>;
    }
  | {
      readonly outcome: "NEEDS_HUMAN";
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<HumanReason>;
    };

export type QueryFailure =
  | {
      readonly kind: "json-parse";
      readonly retryable: true;
      readonly detail: string;
    }
  | {
      readonly kind: "missing-key";
      readonly retryable: true;
      readonly detail: string;
      readonly rawValue?: string;
    }
  | {
      readonly kind: "graphql-error";
      readonly retryable: boolean;
      readonly detail: string;
    }
  | {
      readonly kind: "command-exit";
      readonly retryable: boolean;
      readonly detail: string;
      readonly code: number;
    }
  | {
      readonly kind: "command-timeout";
      readonly retryable: true;
      readonly detail: string;
    }
  | {
      readonly kind: "command-spawn";
      readonly retryable: false;
      readonly detail: string;
    }
  | {
      readonly kind: "invalid-context-url";
      readonly retryable: false;
      readonly detail: string;
      readonly rawValue: string;
    };

export class WatcherQueryError extends Error {
  readonly failure: QueryFailure;

  constructor(failure: QueryFailure) {
    super(failure.detail);
    this.name = "WatcherQueryError";
    this.failure = failure;
  }
}

// Wait for every branch, including synchronous failures during query setup.
// Never retry a transient error if another branch failed permanently.
export async function parallelQueries<V extends unknown[]>(
  ...queries: { [I in keyof V]: () => Promise<V[I]> }
): Promise<V> {
  const results = await Promise.allSettled(
    queries.map(async (query) => query()),
  );
  let permanent: WatcherQueryError | undefined;
  for (const r of results) {
    if (r.status !== "rejected") continue;
    if (!(r.reason instanceof WatcherQueryError)) throw r.reason;
    if (!r.reason.failure.retryable) permanent ??= r.reason;
  }
  if (permanent) throw permanent;
  return results.map((r) => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  }) as V;
}

export type WatchMode = "once" | "watch";

interface EventBase<K extends string, M extends WatchMode = WatchMode> {
  readonly schemaVersion: 3;
  readonly sequence: number;
  readonly observedAt: string;
  readonly mode: M;
  readonly kind: K;
}

interface Progress<K extends string> extends EventBase<K, "watch"> {
  readonly terminal: false;
}

interface Terminal<
  K extends string,
  C extends number,
  M extends WatchMode = WatchMode,
> extends EventBase<K, M> {
  readonly terminal: true;
  readonly exitCode: C;
}

export type ProgressVerdict =
  | (Progress<"WAITING"> & {
      readonly pr: PrContext;
      readonly reasons: NonEmpty<WaitingReason>;
    })
  | (Progress<"RETRY"> & {
      readonly failure: QueryFailure;
      readonly consecutiveFailures: number;
      readonly retryInSeconds: number;
    });

export type TimeoutVerdict = Terminal<"TIMEOUT", 5, "watch"> &
  (
    | {
        readonly pr: PrContext;
        readonly reasons: NonEmpty<WaitingReason>;
        readonly failure?: undefined;
      }
    | {
        readonly pr?: PrContext;
        readonly reasons: readonly [];
        readonly failure: QueryFailure;
      }
  );

export type TerminalVerdict =
  | (Terminal<"READY", 0> & {
      readonly pr: OpenPrMetadata;
      readonly tracks: ReadyTracks;
      readonly reasons: readonly [];
    })
  | (Terminal<"MERGED", 0> & {
      readonly pr: ClosedPrMetadata;
      readonly reasons: readonly [];
    })
  | (Terminal<"ACTION_REQUIRED", 2> & {
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<ActionReason>;
    })
  | (Terminal<"NEEDS_HUMAN", 3> & {
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<HumanReason>;
    })
  | (Terminal<"CLOSED", 4> & {
      readonly pr: ClosedPrMetadata;
      readonly reasons: readonly ["lifecycle:closed"];
    })
  | TimeoutVerdict
  | (Terminal<"WAITING", 6, "once"> & {
      readonly pr: OpenPrMetadata;
      readonly tracks: PrTracks;
      readonly reasons: NonEmpty<WaitingReason>;
    })
  | (Terminal<"ERROR", 7> & {
      readonly failures: number;
      readonly failure: QueryFailure;
    });

export type WatcherVerdict = ProgressVerdict | TerminalVerdict;
export type ExitCode = TerminalVerdict["exitCode"];

export interface PollingOptions {
  readonly interval: number;
  readonly timeout: number;
  readonly maxQueryErrors: number;
  readonly allowDraft: boolean;
}
