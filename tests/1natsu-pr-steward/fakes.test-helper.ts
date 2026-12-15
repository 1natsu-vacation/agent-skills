import type {
  Check,
  CheckRollupPage,
  GitHubReader,
  PrContext,
  PullRequestFacts,
  RawReviewThread,
  ReviewThreadPage,
  RollupState,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import { parsePrNumber } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import type { WatchClock } from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";

export interface FakeReaderOptions {
  readonly facts?: Partial<Omit<PullRequestFacts, "context">> & {
    readonly context?: PrContext;
  };
  readonly threadPages?: readonly ReviewThreadPage[];
  readonly rawThreads?: readonly RawReviewThread[];
  readonly reviewCount?: number;
  readonly issueCommentCount?: number;
  readonly rollupPages?: readonly CheckRollupPage[];
  readonly checks?: readonly Check[];
  readonly headRollupState?: RollupState;
  readonly viewerLogin?: string | null | ((host: string) => Promise<string | null>);
}

export const defaultContext = (number = 42, host = "github.com"): PrContext => ({
  host,
  owner: "owner",
  repo: "repo",
  number: parsePrNumber(number),
});

export const passingCheck = (name = "ci", title: string | null = null): Check => ({
  kind: "passed",
  name,
  reportedState: "SUCCESS",
  title,
  link: "",
});

export const skippedCheck = (
  name = "review-bot",
  reportedState: "NEUTRAL" | "SKIPPED" = "NEUTRAL",
  title: string | null = "Rate limit exceeded"
): Check => ({
  kind: "skipped",
  name,
  reportedState,
  title,
  link: "",
});

export const pendingCheck = (name = "ci"): Check => ({
  kind: "pending",
  name,
  reportedState: "IN_PROGRESS",
  title: null,
  link: "",
});

export const failedCheck = (name = "ci", title: string | null = "Test failed"): Check => ({
  kind: "failed",
  name,
  reportedState: "FAILURE",
  title,
  link: "https://github.com/owner/repo/runs/1",
});

export function rawThread(overrides: Partial<RawReviewThread> = {}): RawReviewThread {
  const firstComment =
    overrides.firstComment !== undefined
      ? overrides.firstComment
      : {
          authorLogin: "reviewer",
          authorAssociation: "MEMBER",
          isBot: false,
          body: "Please fix this",
          createdAt: "2026-12-08T00:00:00Z",
        };
  return {
    id: overrides.id ?? "PRRT_1",
    isResolved: overrides.isResolved ?? false,
    isOutdated: overrides.isOutdated ?? false,
    path: overrides.path !== undefined ? overrides.path : "src/index.ts",
    line: overrides.line !== undefined ? overrides.line : 10,
    commentCount: overrides.commentCount ?? 1,
    firstComment,
    lastComment: overrides.lastComment !== undefined ? overrides.lastComment : firstComment,
  };
}

export function fakeReader(
  options: FakeReaderOptions = {}
): GitHubReader & { readonly calls: readonly string[] } {
  const calls: string[] = [];
  const context = options.facts?.context ?? defaultContext(42);
  const defaults: PullRequestFacts = {
    context,
    url: `https://${context.host}/${context.owner}/${context.repo}/pull/${context.number}`,
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    headRefOid: "abc1234",
    headRefName: "feat/test",
    baseRefName: "main",
    authorLogin: "pr-author",
    mergedAt: null,
  };
  let threadPageIdx = 0;
  let rollupPageIdx = 0;

  return {
    calls,
    async pullRequest(target) {
      calls.push(
        target.kind === "context"
          ? `pullRequest:context:${target.context.number}`
          : `pullRequest:query:${target.pr ?? "auto"}:${target.repo ?? "local"}`
      );
      return { ...defaults, ...options.facts, context };
    },
    async reviewThreadPage(_ctx, after) {
      calls.push(`reviewThreadPage:${after ?? "null"}`);
      if (options.threadPages) {
        return (
          options.threadPages[threadPageIdx++] ?? {
            threads: [],
            reviewCount: 0,
            issueCommentCount: 0,
            endCursor: null,
          }
        );
      }
      return {
        threads: options.rawThreads ?? [],
        reviewCount: options.reviewCount ?? 0,
        issueCommentCount: options.issueCommentCount ?? 0,
        endCursor: null,
      };
    },
    async checkRollupPage(_ctx, oid, after) {
      calls.push(`checkRollupPage:${oid}:${after ?? "null"}`);
      if (options.rollupPages) {
        return (
          options.rollupPages[rollupPageIdx++] ?? {
            headRollupState: null,
            checks: [],
            endCursor: null,
          }
        );
      }
      const checks = options.checks ?? [passingCheck()];
      const headRollupState =
        options.headRollupState !== undefined
          ? options.headRollupState
          : checks.length === 0
            ? null
            : "SUCCESS";
      return { headRollupState, checks, endCursor: null };
    },
    async viewerLogin(host) {
      calls.push(`viewerLogin:${host}`);
      if (typeof options.viewerLogin === "function") {
        return options.viewerLogin(host);
      }
      return options.viewerLogin ?? null;
    },
  };
}

export function fakeClock(initialMs = 0): {
  readonly clock: WatchClock;
  readonly sleeps: number[];
  advance(ms: number): void;
} {
  let now = initialMs;
  const sleeps: number[] = [];
  return {
    sleeps,
    advance(ms: number) {
      now += ms;
    },
    clock: {
      nowMs: () => now,
      observedAt: () => new Date(Date.UTC(2026, 11, 8) + now).toISOString(),
      async sleepMs(ms: number) {
        sleeps.push(ms);
        now += ms;
      },
    },
  };
}
