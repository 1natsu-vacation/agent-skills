import type {
  Check,
  ChecksSnapshot,
  PrContext,
  PrProvider,
  PullRequestFacts,
  ReviewThread,
  ReviewThreadsSnapshot,
  RollupState,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import { parsePrNumber } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import type { WatchClock } from "../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts";

export interface FakeProviderOptions {
  readonly facts?: Partial<Omit<PullRequestFacts, "context">> & {
    readonly context?: PrContext;
  };
  readonly threads?: readonly ReviewThread[];
  readonly reviewCount?: number;
  readonly issueCommentCount?: number;
  readonly checks?: readonly Check[];
  readonly rollupState?: RollupState | null;
  readonly viewerLogin?:
    string | null | ((host: string) => Promise<string | null>);
}

export const defaultContext = (
  number = 42,
  host = "github.com",
): PrContext => ({
  host,
  owner: "owner",
  repo: "repo",
  number: parsePrNumber(number),
});

export const passingCheck = (
  name = "ci",
  title: string | null = null,
): Check => ({
  kind: "passed",
  id: name,
  sourceOid: "abc1234",
  requirement: "optional",
  name,
  reportedState: "SUCCESS",
  title,
  link: "",
});

export const skippedCheck = (
  name = "review-bot",
  reportedState: "NEUTRAL" | "SKIPPED" = "NEUTRAL",
  title: string | null = "Rate limit exceeded",
): Check => ({
  kind: "skipped",
  id: name,
  sourceOid: "abc1234",
  requirement: "optional",
  name,
  reportedState,
  title,
  link: "",
});

export const pendingCheck = (
  name = "ci",
): Extract<Check, { readonly kind: "pending" }> => ({
  kind: "pending",
  id: name,
  sourceOid: "abc1234",
  requirement: "optional",
  name,
  reportedState: "IN_PROGRESS",
  title: null,
  link: "",
});

export const failedCheck = (
  name = "ci",
  title: string | null = "Test failed",
): Extract<Check, { readonly kind: "failed" }> => ({
  kind: "failed",
  id: name,
  sourceOid: "abc1234",
  requirement: "required",
  name,
  reportedState: "FAILURE",
  title,
  link: "https://github.com/owner/repo/runs/1",
});

export function reviewThread(
  overrides: Partial<ReviewThread> = {},
): ReviewThread {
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
    isOutdated: overrides.isOutdated ?? false,
    path: overrides.path !== undefined ? overrides.path : "src/index.ts",
    line: overrides.line !== undefined ? overrides.line : 10,
    commentCount: overrides.commentCount ?? 1,
    firstComment,
    lastComment:
      overrides.lastComment !== undefined
        ? overrides.lastComment
        : firstComment,
    isBot: overrides.isBot ?? firstComment?.isBot ?? false,
    awaitingResolution: overrides.awaitingResolution ?? false,
  };
}

export function fakeProvider(
  options: FakeProviderOptions = {},
): PrProvider & { readonly calls: readonly string[] } {
  const calls: string[] = [];
  const context = options.facts?.context ?? defaultContext(42);
  const defaults: PullRequestFacts = {
    context,
    headRepo:
      options.facts?.headRepo !== undefined
        ? options.facts.headRepo
        : { host: context.host, owner: context.owner, repo: context.repo },
    url: `https://${context.host}/${context.owner}/${context.repo}/pull/${context.number}`,
    lifecycle: "open",
    isDraft: false,
    mergeability: "clean",
    reportedMergeState: "clear",
    baseRefOid: "base",
    comparisonOid: null,
    approvalState: "approved",
    headRefOid: "abc1234",
    headRefName: "feat/test",
    baseRefName: "main",
    authorLogin: "pr-author",
    mergedAt: null,
  };

  return {
    calls,
    async pullRequest(target) {
      calls.push(
        target.kind === "context"
          ? `pullRequest:context:${target.context.number}`
          : `pullRequest:query:${target.pr ?? "auto"}:${target.repo ?? "local"}`,
      );
      return { ...defaults, ...options.facts, context };
    },
    async reviewThreads(_ctx, prAuthorLogin): Promise<ReviewThreadsSnapshot> {
      calls.push(`reviewThreads:${prAuthorLogin ?? "null"}`);
      return {
        threads: options.threads ?? [],
        reviewCount: options.reviewCount ?? 0,
        issueCommentCount: options.issueCommentCount ?? 0,
      };
    },
    async checks(_ctx, oid): Promise<ChecksSnapshot> {
      calls.push(`checks:${oid}`);
      const checks = options.checks ?? [passingCheck()];
      const rollupState =
        options.rollupState !== undefined
          ? options.rollupState
          : checks.length === 0
            ? null
            : "clean";
      return { checks, rollupState };
    },
    async viewerLogin(host) {
      calls.push(`viewerLogin:${host}`);
      if (typeof options.viewerLogin === "function") {
        return options.viewerLogin(host);
      }
      return options.viewerLogin !== undefined
        ? options.viewerLogin
        : "pr-author";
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
