#!/usr/bin/env node

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleepWithPromises } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;

export const EXIT_CODES = {
  READY: 0,
  OK: 0,
  MERGE_CONFLICTS: 2,
  REVIEW_THREADS: 3,
  FAILING_CHECKS: 4,
  TIMEOUT: 5,
  MERGE_GATE: 6,
  STATUS_QUERY: 7,
  USAGE: 64,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export const KNOWN_REVIEW_BOTS = new Set<string>([
  "coderabbitai",
  "cursor",
  "copilot-pull-request-reviewer",
  "qodo-code-review",
  "chatgpt-codex-connector",
  "gemini-code-assist",
  "claude",
]);

export const USAGE = `Usage:
  watch-pr.ts [--once | --watch] [options]

Modes:
  --once                     Fetch 1 normalized PR snapshot and exit (default)
  --watch                    Poll until READY, MERGED, actionable BLOCKER, or TIMEOUT

Options:
  --pr <number>              Pull request number (accepts 123 or #123; defaults to current branch PR)
  --owner <owner>            GitHub repository owner (inferred from gh/git if omitted)
  --repo <repo>              GitHub repository name (inferred from gh/git if omitted)
  --interval <seconds>       Poll interval in seconds (> 0, default: 60)
  --settle <seconds>         Settle grace window in seconds (>= 0, default: 20)
  --timeout <seconds>        Overall watch deadline in seconds (>= 0, 0 = unlimited, default: 0)
  --max-query-errors <int>   Consecutive retryable query errors before exit 7 (>= 1, default: 5)
  --allow-draft              Do not treat draft PR state as a merge-gate blocker
  --pretty                   Render human-readable output instead of JSON/NDJSON
  -h, --help                 Show this help message and exit 0

Exit Codes:
  0   --once success, or --watch READY / MERGED
  2   --watch merge-conflicts blocker
  3   --watch unresolved active review-threads blocker
  4   --watch failing-checks blocker
  5   --watch TIMEOUT
  6   --watch merge-gate blocker (CLOSED, CHANGES_REQUESTED, or DRAFT without --allow-draft)
  7   GitHub query or context resolution failure
  64  Invalid CLI arguments
`;

export type CliMode = "once" | "watch";

export interface CliOptions {
  mode: CliMode;
  pr?: number;
  owner?: string;
  repo?: string;
  interval: number;
  settle: number;
  timeout: number;
  maxQueryErrors: number;
  allowDraft: boolean;
  pretty: boolean;
  help: boolean;
}

export type ParseCliResult =
  | { ok: true; options: CliOptions }
  | { ok: false; exitCode: typeof EXIT_CODES.USAGE; error: string };

export interface PrContext {
  owner: string;
  repo: string;
  prNumber: number;
}

export type PrState = "OPEN" | "CLOSED" | "MERGED";
export type MergeableState = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
export type MergeStateStatus =
  | "BEHIND"
  | "BLOCKED"
  | "CLEAN"
  | "CONFLICTING"
  | "DIRTY"
  | "DRAFT"
  | "HAS_HOOKS"
  | "UNKNOWN"
  | "UNSTABLE";
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;

export interface NormalizedComment {
  id: string;
  databaseId: number | null;
  authorLogin: string | null;
  authorType: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  body: string;
  createdAt: string;
  url: string | null;
}

export interface NormalizedThreadReply {
  id: string;
  databaseId: number | null;
  authorLogin: string | null;
  authorType: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  body: string;
  createdAt: string;
}

export interface NormalizedThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string | null;
  line: number | null;
  originalLine: number | null;
  rootComment: NormalizedComment | null;
  replyCount: number;
  latestReply: NormalizedThreadReply | null;
}

export interface NormalizedReview {
  id: string;
  databaseId: number | null;
  authorLogin: string | null;
  authorType: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  state: string;
  body: string;
  hasDetailsBlock: boolean;
  submittedAt: string | null;
  commitOid: string | null;
  url: string | null;
}

export interface NormalizedIssueComment {
  id: string;
  databaseId: number | null;
  authorLogin: string | null;
  authorType: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  body: string;
  createdAt: string;
  updatedAt: string | null;
  url: string | null;
}

export type CheckKind =
  | "passed"
  | "pending"
  | "neutral"
  | "skipped"
  | "action_required"
  | "failed";

export interface NormalizedCheck {
  name: string;
  source: "CheckRun" | "StatusContext";
  kind: CheckKind;
  status: string | null;
  conclusion: string | null;
  state: string;
  title: string | null;
  summary: string | null;
  detailsUrl: string | null;
  startedAt: string | null;
  completedAt: string | null;
  appSlug: string | null;
  appName: string | null;
  isRateLimited: boolean;
}

export type CiState = "clean" | "pending" | "failing" | "unavailable";

export interface CiCounts {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  neutral: number;
  skipped: number;
  actionRequired: number;
}

export interface CiSummary {
  state: CiState;
  reviewAutomationRunning: boolean;
  counts: CiCounts;
  failed: NormalizedCheck[];
  pending: NormalizedCheck[];
  rateLimited: NormalizedCheck[];
  checks: NormalizedCheck[];
}

export type GateVerdict = "READY" | "ACTION_NEEDED" | "WAITING" | "MERGED" | "CLOSED";

export interface BlockerReason {
  kind:
    | "merge-conflicts"
    | "review-threads"
    | "failing-checks"
    | "changes-requested"
    | "draft"
    | "mergeability-unknown"
    | "pending-checks"
    | "review-automation";
  detail: string;
}

export interface PrSnapshot {
  schemaVersion: 1;
  observedAt: string;
  pr: {
    owner: string;
    repo: string;
    number: number;
    url: string;
    title: string;
    authorLogin: string | null;
    state: PrState;
    isDraft: boolean;
    headRefName: string;
    headRefOid: string;
    baseRefName: string;
    mergeable: MergeableState;
    mergeStateStatus: MergeStateStatus;
    reviewDecision: ReviewDecision;
    createdAt: string;
    updatedAt: string;
    mergedAt: string | null;
  };
  conflicts: {
    hasConflicts: boolean;
    isBehindBase: boolean;
    mergeable: MergeableState;
    mergeStateStatus: MergeStateStatus;
  };
  threads: {
    totalCount: number;
    resolvedCount: number;
    unresolvedCount: number;
    outdatedUnresolvedCount: number;
    items: NormalizedThread[];
  };
  reviews: NormalizedReview[];
  issueComments: NormalizedIssueComment[];
  ci: CiSummary;
  gate: {
    verdict: GateVerdict;
    reasons: BlockerReason[];
  };
}

export type WatchWaitReason =
  | "pending-checks"
  | "review-automation"
  | "mergeability-unknown"
  | "settling";

export type WatchBlockerKind =
  | "merge-conflicts"
  | "review-threads"
  | "failing-checks"
  | "merge-gate"
  | "status-query";

export type WatchTimeoutReason = WatchWaitReason | "status-unavailable";

export interface WatchEventBase {
  schemaVersion: 1;
  sequence: number;
  observedAt: string;
  mode: "watch";
}

export interface WatchWaitingEvent extends WatchEventBase {
  kind: "WAITING";
  terminal: false;
  reason: WatchWaitReason;
  detail: {
    pendingChecks?: string[];
    settleRemainingSeconds?: number;
  };
}

export interface WatchRetryEvent extends WatchEventBase {
  kind: "RETRY";
  terminal: false;
  failure: {
    kind: string;
    retryable: true;
    detail: string;
  };
  consecutiveFailures: number;
  retryInSeconds: number;
}

export interface WatchReadyEvent extends WatchEventBase {
  kind: "READY";
  terminal: true;
  exitCode: typeof EXIT_CODES.READY;
  snapshot: PrSnapshot;
}

export interface WatchMergedEvent extends WatchEventBase {
  kind: "MERGED";
  terminal: true;
  exitCode: typeof EXIT_CODES.READY;
  snapshot: PrSnapshot;
}

export interface WatchBlockerEvent extends WatchEventBase {
  kind: "BLOCKER";
  terminal: true;
  exitCode:
    | typeof EXIT_CODES.MERGE_CONFLICTS
    | typeof EXIT_CODES.REVIEW_THREADS
    | typeof EXIT_CODES.FAILING_CHECKS
    | typeof EXIT_CODES.MERGE_GATE
    | typeof EXIT_CODES.STATUS_QUERY;
  blocker: {
    kind: WatchBlockerKind;
    reason?: string;
    detail?: string;
  };
  snapshot: PrSnapshot | null;
}

export interface WatchTimeoutEvent extends WatchEventBase {
  kind: "TIMEOUT";
  terminal: true;
  exitCode: typeof EXIT_CODES.TIMEOUT;
  reason: WatchTimeoutReason;
  snapshot: PrSnapshot | null;
}

export type WatchEvent =
  | WatchWaitingEvent
  | WatchRetryEvent
  | WatchReadyEvent
  | WatchMergedEvent
  | WatchBlockerEvent
  | WatchTimeoutEvent;

export interface ClassifiedError {
  kind: string;
  retryable: boolean;
  detail: string;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnErrorCode?: string;
  spawnErrorMessage?: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<CommandResult>;

export interface RawActor {
  __typename?: string | null;
  login?: string | null;
}

export interface RawCommentNode {
  id: string;
  databaseId?: number | null;
  author?: RawActor | null;
  authorAssociation?: string | null;
  body?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string | null;
}

export interface RawThreadNode {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
  firstComments?: {
    totalCount?: number;
    nodes?: Array<RawCommentNode | null> | null;
  } | null;
  lastComments?: {
    nodes?: Array<RawCommentNode | null> | null;
  } | null;
}

export interface RawReviewNode {
  id: string;
  databaseId?: number | null;
  author?: RawActor | null;
  authorAssociation?: string | null;
  state: string;
  body?: string | null;
  submittedAt?: string | null;
  commit?: { oid?: string | null } | null;
  url?: string | null;
}

export interface RawCheckRunNode {
  __typename?: "CheckRun";
  name: string;
  status?: string | null;
  conclusion?: string | null;
  title?: string | null;
  summary?: string | null;
  detailsUrl?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  checkSuite?: {
    app?: {
      slug?: string | null;
      name?: string | null;
    } | null;
  } | null;
}

export interface RawStatusContextNode {
  __typename?: "StatusContext";
  context: string;
  state: string;
  description?: string | null;
  targetUrl?: string | null;
}

export type RawCheckNode = RawCheckRunNode | RawStatusContextNode;

export interface RawPullRequestData {
  owner: string;
  repo: string;
  observedAt: string;
  pullRequest: {
    number: number;
    url: string;
    title: string;
    author?: RawActor | null;
    state: PrState;
    isDraft: boolean;
    headRefName: string;
    headRefOid: string;
    baseRefName: string;
    mergeable?: MergeableState | null;
    mergeStateStatus?: MergeStateStatus | null;
    reviewDecision?: string | null;
    createdAt: string;
    updatedAt: string;
    mergedAt?: string | null;
  };
  reviewThreads: RawThreadNode[];
  reviews: RawReviewNode[];
  issueComments: RawCommentNode[];
  hasStatusCheckRollup: boolean;
  statusCheckContexts: RawCheckNode[];
}

export interface ReadSnapshotOptions {
  allowDraft?: boolean;
  timeoutMs?: number;
}

export interface GitHubReader {
  readSnapshot(options: CliOptions, readOptions?: ReadSnapshotOptions): Promise<PrSnapshot>;
}

export interface WatchClock {
  nowMs(): number;
  sleep(ms: number): Promise<void>;
}

export interface CliIo {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

export interface CliRuntime {
  reader?: GitHubReader;
  clock?: WatchClock;
  io?: CliIo;
  commandRunner?: CommandRunner;
}

export class PrQueryError extends Error {
  readonly kind: string;
  readonly retryable: boolean;

  constructor(kind: string, retryable: boolean, message: string) {
    super(message);
    this.name = "PrQueryError";
    this.kind = kind;
    this.retryable = retryable;
  }
}

export function isMainModule(
  metaUrl: string,
  argv1: string | undefined = process.argv[1],
): boolean {
  if (!argv1) {
    return (import.meta as { main?: boolean }).main === true;
  }
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(path.resolve(argv1));
  } catch {
    const directMatch = fileURLToPath(metaUrl) === path.resolve(argv1);
    return directMatch || (import.meta as { main?: boolean }).main === true;
  }
}

function parsePositiveIntegerString(raw: string, flagName: string): number | string {
  const trimmed = raw.trim();
  const normalized = flagName === "--pr" && trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (!/^[1-9]\d*$/.test(normalized)) {
    return `${flagName} must be a positive integer (received: ${raw})`;
  }
  const value = Number.parseInt(normalized, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    return `${flagName} must be a valid integer >= 1 (received: ${raw})`;
  }
  return value;
}

function parseNumberString(
  raw: string,
  flagName: string,
  minInclusive: number,
  strictlyPositive: boolean,
): number | string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return `${flagName} must be a number (received empty string)`;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return `${flagName} must be a finite number (received: ${raw})`;
  }
  if (strictlyPositive ? value <= minInclusive : value < minInclusive) {
    const op = strictlyPositive ? ">" : ">=";
    return `${flagName} must be ${op} ${minInclusive} (received: ${raw})`;
  }
  return value;
}

function validateRepoSegment(raw: string, flagName: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "" || /[\s/]/.test(trimmed)) {
    return `${flagName} must be a non-empty GitHub name without spaces or '/' (received: ${raw})`;
  }
  return null;
}

export function parseCliArgs(argv: readonly string[]): ParseCliResult {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        pr: { type: "string" },
        owner: { type: "string" },
        repo: { type: "string" },
        once: { type: "boolean", default: false },
        watch: { type: "boolean", default: false },
        interval: { type: "string" },
        settle: { type: "string" },
        timeout: { type: "string" },
        "max-query-errors": { type: "string" },
        "allow-draft": { type: "boolean", default: false },
        pretty: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, exitCode: EXIT_CODES.USAGE, error: message };
  }

  const values = parsed.values as {
    pr?: string;
    owner?: string;
    repo?: string;
    once: boolean;
    watch: boolean;
    interval?: string;
    settle?: string;
    timeout?: string;
    "max-query-errors"?: string;
    "allow-draft": boolean;
    pretty: boolean;
    help: boolean;
  };

  if (values.help) {
    return {
      ok: true,
      options: {
        mode: "once",
        interval: 60,
        settle: 20,
        timeout: 0,
        maxQueryErrors: 5,
        allowDraft: false,
        pretty: false,
        help: true,
      },
    };
  }

  if (values.once && values.watch) {
    return {
      ok: false,
      exitCode: EXIT_CODES.USAGE,
      error: "--once and --watch cannot be used together",
    };
  }

  let prNumber: number | undefined;
  if (values.pr !== undefined) {
    const prResult = parsePositiveIntegerString(values.pr, "--pr");
    if (typeof prResult === "string") {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: prResult };
    }
    prNumber = prResult;
  }

  let owner: string | undefined;
  if (values.owner !== undefined) {
    const err = validateRepoSegment(values.owner, "--owner");
    if (err) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: err };
    }
    owner = values.owner.trim();
  }

  let repo: string | undefined;
  if (values.repo !== undefined) {
    const err = validateRepoSegment(values.repo, "--repo");
    if (err) {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: err };
    }
    repo = values.repo.trim();
  }

  let interval = 60;
  if (values.interval !== undefined) {
    const result = parseNumberString(values.interval, "--interval", 0, true);
    if (typeof result === "string") {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: result };
    }
    interval = result;
  }

  let settle = 20;
  if (values.settle !== undefined) {
    const result = parseNumberString(values.settle, "--settle", 0, false);
    if (typeof result === "string") {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: result };
    }
    settle = result;
  }

  let timeout = 0;
  if (values.timeout !== undefined) {
    const result = parseNumberString(values.timeout, "--timeout", 0, false);
    if (typeof result === "string") {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: result };
    }
    timeout = result;
  }

  let maxQueryErrors = 5;
  if (values["max-query-errors"] !== undefined) {
    const result = parsePositiveIntegerString(values["max-query-errors"], "--max-query-errors");
    if (typeof result === "string") {
      return { ok: false, exitCode: EXIT_CODES.USAGE, error: result };
    }
    maxQueryErrors = result;
  }

  return {
    ok: true,
    options: {
      mode: values.watch ? "watch" : "once",
      pr: prNumber,
      owner,
      repo,
      interval,
      settle,
      timeout,
      maxQueryErrors,
      allowDraft: values["allow-draft"],
      pretty: values.pretty,
      help: false,
    },
  };
}

export function parseGitHubPrUrl(rawUrl: string): PrContext | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/.*)?$/);
    if (!match) {
      return null;
    }
    const prNumber = Number.parseInt(match[3], 10);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) {
      return null;
    }
    return {
      owner: match[1],
      repo: match[2],
      prNumber,
    };
  } catch {
    return null;
  }
}

export function parseGitRemoteUrl(rawRemote: string): { owner: string; repo: string } | null {
  const trimmed = rawRemote.trim();
  if (!trimmed) {
    return null;
  }

  // SCP-like syntax: git@github.com:owner/repo.git
  const scpMatch = trimmed.match(/^[^@/\s]+@[^:/\s]+:([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (scpMatch) {
    return { owner: scpMatch[1], repo: scpMatch[2] };
  }

  // URL syntax: https://github.com/owner/repo.git or ssh://git@github.com/owner/repo.git
  try {
    const parsed = new URL(trimmed);
    const cleanedPath = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    const parts = cleanedPath.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return {
        owner: parts[parts.length - 2],
        repo: parts[parts.length - 1],
      };
    }
  } catch {
    return null;
  }

  return null;
}

export function isBotAuthor(authorLogin: string | null, authorType: string | null): boolean {
  if (authorType === "Bot") {
    return true;
  }
  if (!authorLogin) {
    return false;
  }
  const lower = authorLogin.toLowerCase();
  if (lower.endsWith("[bot]")) {
    return true;
  }
  return KNOWN_REVIEW_BOTS.has(lower);
}

const REVIEW_AUTOMATION_PATTERN =
  /claude.?review|coderabbit|bugbot|cursor|copilot|qodo|security.?review|code.?review/i;

export function isReviewAutomationCheck(check: Pick<NormalizedCheck, "name" | "appSlug" | "appName">): boolean {
  if (check.appSlug?.toLowerCase() === "claude") {
    return true;
  }
  if (REVIEW_AUTOMATION_PATTERN.test(check.name)) {
    return true;
  }
  if (check.appSlug && REVIEW_AUTOMATION_PATTERN.test(check.appSlug)) {
    return true;
  }
  if (check.appName && REVIEW_AUTOMATION_PATTERN.test(check.appName)) {
    return true;
  }
  return false;
}

function normalizeCommentNode(node: RawCommentNode | null | undefined): NormalizedComment | null {
  if (!node) {
    return null;
  }
  const authorLogin = node.author?.login ?? null;
  const authorType = node.author?.__typename ?? null;
  return {
    id: node.id,
    databaseId: node.databaseId ?? null,
    authorLogin,
    authorType,
    authorAssociation: node.authorAssociation ?? null,
    isBot: isBotAuthor(authorLogin, authorType),
    body: node.body ?? "",
    createdAt: node.createdAt ?? "",
    url: node.url ?? null,
  };
}

function normalizeThreadReply(node: RawCommentNode | null | undefined): NormalizedThreadReply | null {
  if (!node) {
    return null;
  }
  const authorLogin = node.author?.login ?? null;
  const authorType = node.author?.__typename ?? null;
  return {
    id: node.id,
    databaseId: node.databaseId ?? null,
    authorLogin,
    authorType,
    authorAssociation: node.authorAssociation ?? null,
    isBot: isBotAuthor(authorLogin, authorType),
    body: node.body ?? "",
    createdAt: node.createdAt ?? "",
  };
}

function isStatusContextNode(node: RawCheckNode): node is RawStatusContextNode {
  if (node.__typename === "StatusContext") {
    return true;
  }
  if (node.__typename === "CheckRun") {
    return false;
  }
  return "context" in node && !("name" in node);
}

export function normalizeCheckNode(node: RawCheckNode): NormalizedCheck {
  if (isStatusContextNode(node)) {
    const state = (node.state ?? "PENDING").toUpperCase();
    let kind: CheckKind;
    if (state === "SUCCESS") {
      kind = "passed";
    } else if (state === "PENDING" || state === "EXPECTED") {
      kind = "pending";
    } else {
      kind = "failed";
    }

    return {
      name: node.context,
      source: "StatusContext",
      kind,
      status: null,
      conclusion: null,
      state,
      title: node.description ?? null,
      summary: null,
      detailsUrl: node.targetUrl ?? null,
      startedAt: null,
      completedAt: null,
      appSlug: null,
      appName: null,
      isRateLimited: false,
    };
  }

  const status = (node.status ?? "PENDING").toUpperCase();
  const conclusion = node.conclusion ? node.conclusion.toUpperCase() : null;
  let kind: CheckKind;

  if (status !== "COMPLETED") {
    kind = "pending";
  } else if (conclusion === "SUCCESS") {
    kind = "passed";
  } else if (conclusion === "NEUTRAL") {
    kind = "neutral";
  } else if (conclusion === "SKIPPED") {
    kind = "skipped";
  } else if (conclusion === "ACTION_REQUIRED") {
    kind = "action_required";
  } else if (
    conclusion === "FAILURE" ||
    conclusion === "TIMED_OUT" ||
    conclusion === "CANCELLED" ||
    conclusion === "STARTUP_FAILURE" ||
    conclusion === "STALE"
  ) {
    kind = "failed";
  } else if (conclusion === null) {
    kind = "pending";
  } else {
    kind = "failed";
  }

  const title = node.title ?? null;
  const summary = node.summary ?? null;
  const isRateLimited =
    kind === "neutral" &&
    (/rate.?limit/i.test(title ?? "") || /rate.?limit/i.test(summary ?? ""));

  return {
    name: node.name,
    source: "CheckRun",
    kind,
    status,
    conclusion,
    state: status === "COMPLETED" ? (conclusion ?? "COMPLETED") : status,
    title,
    summary,
    detailsUrl: node.detailsUrl ?? null,
    startedAt: node.startedAt ?? null,
    completedAt: node.completedAt ?? null,
    appSlug: node.checkSuite?.app?.slug ?? null,
    appName: node.checkSuite?.app?.name ?? null,
    isRateLimited,
  };
}

const INCLUDED_REVIEW_STATES = new Set<string>([
  "APPROVED",
  "COMMENTED",
  "CHANGES_REQUESTED",
]);

function normalizeReviewDecision(raw: string | null | undefined): ReviewDecision {
  if (!raw || raw === "") {
    return null;
  }
  if (raw === "APPROVED" || raw === "CHANGES_REQUESTED" || raw === "REVIEW_REQUIRED") {
    return raw;
  }
  return null;
}

export function normalizePrSnapshot(
  raw: RawPullRequestData,
  options: { allowDraft?: boolean } = {},
): PrSnapshot {
  const allowDraft = options.allowDraft ?? false;
  const pr = raw.pullRequest;
  const mergeable: MergeableState = pr.mergeable ?? "UNKNOWN";
  const mergeStateStatus: MergeStateStatus = pr.mergeStateStatus ?? "UNKNOWN";
  const reviewDecision = normalizeReviewDecision(pr.reviewDecision);

  const hasConflicts =
    mergeable === "CONFLICTING" ||
    mergeStateStatus === "DIRTY" ||
    mergeStateStatus === "CONFLICTING";
  const isBehindBase = mergeStateStatus === "BEHIND";

  const totalThreads = raw.reviewThreads.length;
  const resolvedCount = raw.reviewThreads.filter((t) => t.isResolved).length;
  const unresolvedThreads = raw.reviewThreads.filter((t) => !t.isResolved);
  const outdatedUnresolvedCount = unresolvedThreads.filter((t) => t.isOutdated).length;
  const activeUnresolvedCount = unresolvedThreads.filter((t) => !t.isOutdated).length;

  const threadItems: NormalizedThread[] = unresolvedThreads.map((thread) => {
    const totalCount = thread.firstComments?.totalCount ?? 0;
    const rootRaw = thread.firstComments?.nodes?.[0] ?? null;
    const lastRaw = totalCount > 1 ? (thread.lastComments?.nodes?.[0] ?? null) : null;

    return {
      id: thread.id,
      isResolved: thread.isResolved,
      isOutdated: thread.isOutdated,
      path: thread.path ?? null,
      line: thread.line ?? null,
      originalLine: thread.originalLine ?? null,
      rootComment: normalizeCommentNode(rootRaw),
      replyCount: Math.max(0, totalCount - 1),
      latestReply: normalizeThreadReply(lastRaw),
    };
  });

  const reviews: NormalizedReview[] = [];
  for (const review of raw.reviews) {
    if (!INCLUDED_REVIEW_STATES.has(review.state)) {
      continue;
    }
    const body = review.body ?? "";
    if (body.trim() === "" && review.state !== "CHANGES_REQUESTED") {
      continue;
    }
    const authorLogin = review.author?.login ?? null;
    const authorType = review.author?.__typename ?? null;
    reviews.push({
      id: review.id,
      databaseId: review.databaseId ?? null,
      authorLogin,
      authorType,
      authorAssociation: review.authorAssociation ?? null,
      isBot: isBotAuthor(authorLogin, authorType),
      state: review.state,
      body,
      hasDetailsBlock: /<details[\s>]/i.test(body),
      submittedAt: review.submittedAt ?? null,
      commitOid: review.commit?.oid ?? null,
      url: review.url ?? null,
    });
  }

  const issueComments: NormalizedIssueComment[] = raw.issueComments.map((comment) => {
    const authorLogin = comment.author?.login ?? null;
    const authorType = comment.author?.__typename ?? null;
    return {
      id: comment.id,
      databaseId: comment.databaseId ?? null,
      authorLogin,
      authorType,
      authorAssociation: comment.authorAssociation ?? null,
      isBot: isBotAuthor(authorLogin, authorType),
      body: comment.body ?? "",
      createdAt: comment.createdAt ?? "",
      updatedAt: comment.updatedAt ?? null,
      url: comment.url ?? null,
    };
  });

  const checks = raw.statusCheckContexts.map(normalizeCheckNode);
  const passed = checks.filter((c) => c.kind === "passed");
  const failedOnly = checks.filter((c) => c.kind === "failed");
  const actionRequired = checks.filter((c) => c.kind === "action_required");
  const pending = checks.filter((c) => c.kind === "pending");
  const neutral = checks.filter((c) => c.kind === "neutral");
  const skipped = checks.filter((c) => c.kind === "skipped");
  const rateLimited = neutral.filter((c) => c.isRateLimited);

  const failed = [...failedOnly, ...actionRequired];
  const reviewAutomationRunning = pending.some(isReviewAutomationCheck);

  let ciState: CiState;
  if (failedOnly.length > 0 || actionRequired.length > 0) {
    ciState = "failing";
  } else if (pending.length > 0) {
    ciState = "pending";
  } else if (!raw.hasStatusCheckRollup && checks.length === 0) {
    ciState = "unavailable";
  } else {
    ciState = "clean";
  }

  const reasons: BlockerReason[] = [];
  let verdict: GateVerdict;

  if (pr.state === "MERGED") {
    verdict = "MERGED";
  } else if (pr.state === "CLOSED") {
    verdict = "CLOSED";
  } else {
    if (hasConflicts) {
      reasons.push({
        kind: "merge-conflicts",
        detail: `PR has merge conflicts (mergeable=${mergeable}, mergeStateStatus=${mergeStateStatus})`,
      });
    }
    if (activeUnresolvedCount > 0) {
      reasons.push({
        kind: "review-threads",
        detail: `${activeUnresolvedCount} active unresolved review thread(s)`,
      });
    }
    if (ciState === "failing") {
      reasons.push({
        kind: "failing-checks",
        detail: `${failed.length} failing check(s): ${failed.map((c) => c.name).join(", ")}`,
      });
    }
    if (reviewDecision === "CHANGES_REQUESTED") {
      reasons.push({
        kind: "changes-requested",
        detail: "PR reviewDecision is CHANGES_REQUESTED",
      });
    }
    if (pr.isDraft && !allowDraft && ciState !== "pending") {
      reasons.push({
        kind: "draft",
        detail: "PR is in draft state without --allow-draft",
      });
    }

    if (reasons.length > 0) {
      verdict = "ACTION_NEEDED";
    } else if (mergeable === "UNKNOWN" || ciState === "pending" || reviewAutomationRunning) {
      if (mergeable === "UNKNOWN") {
        reasons.push({
          kind: "mergeability-unknown",
          detail: "GitHub is still computing mergeability",
        });
      }
      if (ciState === "pending") {
        reasons.push({
          kind: reviewAutomationRunning ? "review-automation" : "pending-checks",
          detail: `${pending.length} pending check(s): ${pending.map((c) => c.name).join(", ")}`,
        });
      }
      verdict = "WAITING";
    } else if (pr.isDraft && !allowDraft) {
      reasons.push({
        kind: "draft",
        detail: "PR is in draft state without --allow-draft",
      });
      verdict = "ACTION_NEEDED";
    } else {
      verdict = "READY";
    }
  }

  return {
    schemaVersion: 1,
    observedAt: raw.observedAt,
    pr: {
      owner: raw.owner,
      repo: raw.repo,
      number: pr.number,
      url: pr.url,
      title: pr.title,
      authorLogin: pr.author?.login ?? null,
      state: pr.state,
      isDraft: Boolean(pr.isDraft),
      headRefName: pr.headRefName,
      headRefOid: pr.headRefOid,
      baseRefName: pr.baseRefName,
      mergeable,
      mergeStateStatus,
      reviewDecision,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      mergedAt: pr.mergedAt ?? null,
    },
    conflicts: {
      hasConflicts,
      isBehindBase,
      mergeable,
      mergeStateStatus,
    },
    threads: {
      totalCount: totalThreads,
      resolvedCount,
      unresolvedCount: unresolvedThreads.length,
      outdatedUnresolvedCount,
      items: threadItems,
    },
    reviews,
    issueComments,
    ci: {
      state: ciState,
      reviewAutomationRunning,
      counts: {
        total: checks.length,
        passed: passed.length,
        failed: failedOnly.length,
        pending: pending.length,
        neutral: neutral.length,
        skipped: skipped.length,
        actionRequired: actionRequired.length,
      },
      failed,
      pending,
      rateLimited,
      checks,
    },
    gate: {
      verdict,
      reasons,
    },
  };
}

export function classifyGitHubError(err: unknown): ClassifiedError {
  if (err instanceof PrQueryError) {
    return {
      kind: err.kind,
      retryable: err.retryable,
      detail: err.message,
    };
  }

  const message = err instanceof Error ? err.message : String(err);

  // Permanent OS / binary errors
  if (/ENOENT|EACCES|not executable|command not found/i.test(message)) {
    return { kind: "binary-unavailable", retryable: false, detail: message };
  }

  // Rate limit MUST be checked before generic 403
  if (/rate.?limit|secondary rate limit|abuse detection|too many requests|\b429\b/i.test(message)) {
    return { kind: "rate-limited", retryable: true, detail: message };
  }

  // Permanent auth errors
  if (/\b401\b|not logged into|not logged in|authentication|bad credentials|gh auth login|unauthorized/i.test(message)) {
    return { kind: "auth-error", retryable: false, detail: message };
  }

  // Permanent not found / missing PR or repo
  if (
    /\b404\b|Could not resolve to a PullRequest|Could not resolve to a Repository|no pull requests found|pull request .* not found/i.test(
      message,
    )
  ) {
    return { kind: "not-found", retryable: false, detail: message };
  }

  // Permanent repository / context resolution errors
  if (
    /could not determine base repository|multiple remotes|gh repo set-default|none of the git remotes|invalid context|not a git repository/i.test(
      message,
    )
  ) {
    return { kind: "invalid-context", retryable: false, detail: message };
  }

  // Permanent GraphQL schema / query / permission errors
  if (
    /\b403\b|forbidden|resource not accessible|insufficient scopes|doesn't exist on type|Field '.*' doesn't exist|Variable .* of type|GRAPHQL_VALIDATION_FAILED|Parse error/i.test(
      message,
    )
  ) {
    return { kind: "permanent-query-error", retryable: false, detail: message };
  }

  // Transient subprocess timeout / network / 5xx
  if (/timed out|timeout/i.test(message)) {
    return { kind: "subprocess-timeout", retryable: true, detail: message };
  }

  if (
    /\b50[0234]\b|bad gateway|service unavailable|gateway timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|socket hang up|network/i.test(
      message,
    )
  ) {
    return { kind: "transient-network", retryable: true, detail: message };
  }

  return { kind: "transient-query-error", retryable: true, detail: message };
}

export async function runSubprocess(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolveResult) => {
    let settled = false;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const effectiveTimeoutMs = Math.max(1, Math.floor(timeoutMs));
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already exited
        }
      }, 1_000);
      killTimer.unref();
    }, effectiveTimeoutMs);
    timeoutTimer.unref();

    const finish = (
      exitCode: number | null,
      spawnErrorCode?: string,
      spawnErrorMessage?: string,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) {
        clearTimeout(killTimer);
      }
      resolveResult({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        spawnErrorCode,
        spawnErrorMessage,
      });
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutChunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrChunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      finish(null, err.code, err.message);
    });

    child.on("close", (code: number | null) => {
      finish(code);
    });
  });
}

const PULL_REQUEST_SNAPSHOT_QUERY = `
query PrSnapshot($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number
      url
      title
      author {
        __typename
        login
      }
      state
      isDraft
      headRefName
      headRefOid
      baseRefName
      mergeable
      mergeStateStatus
      reviewDecision
      createdAt
      updatedAt
      mergedAt
      reviewThreads(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          firstComments: comments(first: 1) {
            totalCount
            nodes {
              id
              databaseId
              author {
                __typename
                login
              }
              authorAssociation
              body
              createdAt
              url
            }
          }
          lastComments: comments(last: 1) {
            nodes {
              id
              databaseId
              author {
                __typename
                login
              }
              authorAssociation
              body
              createdAt
              url
            }
          }
        }
      }
      reviews(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          databaseId
          author {
            __typename
            login
          }
          authorAssociation
          state
          body
          submittedAt
          commit {
            oid
          }
          url
        }
      }
      comments(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          databaseId
          author {
            __typename
            login
          }
          authorAssociation
          body
          createdAt
          updatedAt
          url
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    title
                    summary
                    detailsUrl
                    startedAt
                    completedAt
                    checkSuite {
                      app {
                        slug
                        name
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                    state
                    description
                    targetUrl
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

const REVIEW_THREADS_PAGE_QUERY = `
query PrReviewThreadsPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          firstComments: comments(first: 1) {
            totalCount
            nodes {
              id
              databaseId
              author {
                __typename
                login
              }
              authorAssociation
              body
              createdAt
              url
            }
          }
          lastComments: comments(last: 1) {
            nodes {
              id
              databaseId
              author {
                __typename
                login
              }
              authorAssociation
              body
              createdAt
              url
            }
          }
        }
      }
    }
  }
}
`;

const REVIEWS_PAGE_QUERY = `
query PrReviewsPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          databaseId
          author {
            __typename
            login
          }
          authorAssociation
          state
          body
          submittedAt
          commit {
            oid
          }
          url
        }
      }
    }
  }
}
`;

const ISSUE_COMMENTS_PAGE_QUERY = `
query PrIssueCommentsPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      comments(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          databaseId
          author {
            __typename
            login
          }
          authorAssociation
          body
          createdAt
          updatedAt
          url
        }
      }
    }
  }
}
`;

const STATUS_CHECKS_PAGE_QUERY = `
query PrStatusChecksPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100, after: $after) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    title
                    summary
                    detailsUrl
                    startedAt
                    completedAt
                    checkSuite {
                      app {
                        slug
                        name
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                    state
                    description
                    targetUrl
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

interface GraphQlPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface GraphQlErrorItem {
  type?: string;
  message?: string;
  extensions?: {
    code?: string;
  };
}

interface GraphQlResponse<TData> {
  data?: TData;
  errors?: GraphQlErrorItem[];
}

function classifyGraphQlErrors(errors: GraphQlErrorItem[]): PrQueryError {
  const combinedMessage = errors.map((e) => e.message ?? "Unknown GraphQL error").join("; ");
  for (const err of errors) {
    const code = err.extensions?.code ?? "";
    const type = err.type ?? "";
    const msg = err.message ?? "";

    if (/rate.?limit|RATE_LIMITED/i.test(code) || /rate.?limit|RATE_LIMITED/i.test(type) || /rate.?limit/i.test(msg)) {
      return new PrQueryError("rate-limited", true, combinedMessage);
    }
    if (type === "NOT_FOUND" || /Could not resolve to a (PullRequest|Repository)/i.test(msg)) {
      return new PrQueryError("not-found", false, combinedMessage);
    }
    if (
      type === "FORBIDDEN" ||
      code === "GRAPHQL_VALIDATION_FAILED" ||
      code === "undefinedField" ||
      /doesn't exist on type|Field '.*' doesn't exist|Variable .* of type|Parse error/i.test(msg)
    ) {
      return new PrQueryError("permanent-query-error", false, combinedMessage);
    }
  }
  const fallback = classifyGitHubError(new Error(combinedMessage));
  return new PrQueryError(fallback.kind, fallback.retryable, combinedMessage);
}

function assertCommandSuccess(command: string, result: CommandResult): void {
  if (result.spawnErrorCode) {
    const retryable = result.spawnErrorCode !== "ENOENT" && result.spawnErrorCode !== "EACCES";
    const kind = retryable ? "subprocess-error" : "binary-unavailable";
    throw new PrQueryError(
      kind,
      retryable,
      `${command} spawn failed (${result.spawnErrorCode}): ${result.spawnErrorMessage ?? "unknown error"}`,
    );
  }
  if (result.timedOut) {
    throw new PrQueryError("subprocess-timeout", true, `${command} timed out`);
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `${command} exited with code ${result.exitCode}`;
    const classified = classifyGitHubError(new Error(detail));
    throw new PrQueryError(classified.kind, classified.retryable, detail);
  }
}

async function runGraphQlQuery<TData>(
  runner: CommandRunner,
  query: string,
  context: PrContext,
  after: string | null,
  timeoutMs: number,
): Promise<TData> {
  const args = [
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    "-f",
    `owner=${context.owner}`,
    "-f",
    `repo=${context.repo}`,
    "-F",
    `number=${context.prNumber}`,
  ];
  if (after !== null) {
    args.push("-f", `after=${after}`);
  }

  const result = await runner("gh", args, timeoutMs);
  assertCommandSuccess("gh", result);

  let payload: GraphQlResponse<TData>;
  try {
    payload = JSON.parse(result.stdout) as GraphQlResponse<TData>;
  } catch (err) {
    throw new PrQueryError(
      "invalid-json",
      true,
      `Failed to parse gh api graphql JSON output: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    throw classifyGraphQlErrors(payload.errors);
  }

  if (!payload.data) {
    throw new PrQueryError("invalid-response", true, "gh api graphql returned empty data");
  }

  return payload.data;
}

async function resolveContextWithSubprocesses(
  options: CliOptions,
  runner: CommandRunner,
  timeoutMs: number,
): Promise<PrContext> {
  if (options.pr !== undefined && options.owner !== undefined && options.repo !== undefined) {
    return {
      owner: options.owner,
      repo: options.repo,
      prNumber: options.pr,
    };
  }

  let prNumber = options.pr;
  let owner = options.owner;
  let repo = options.repo;

  if (prNumber === undefined) {
    const viewArgs = ["pr", "view", "--json", "number,url"];
    if (owner && repo) {
      viewArgs.push("-R", `${owner}/${repo}`);
    }
    const viewResult = await runner("gh", viewArgs, timeoutMs);
    assertCommandSuccess("gh", viewResult);

    let parsedView: { number?: unknown; url?: unknown };
    try {
      parsedView = JSON.parse(viewResult.stdout) as { number?: unknown; url?: unknown };
    } catch (err) {
      throw new PrQueryError(
        "invalid-json",
        true,
        `Failed to parse gh pr view JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (typeof parsedView.number !== "number" || !Number.isSafeInteger(parsedView.number) || parsedView.number < 1) {
      throw new PrQueryError("invalid-context", false, "gh pr view did not return a valid PR number");
    }
    prNumber = parsedView.number;

    if (typeof parsedView.url === "string") {
      const fromUrl = parseGitHubPrUrl(parsedView.url);
      if (fromUrl) {
        owner = owner ?? fromUrl.owner;
        repo = repo ?? fromUrl.repo;
      }
    }
  } else if (!owner || !repo) {
    // Try gh pr view <pr> --json url first so fork checkouts resolve canonical upstream repo.
    const viewArgs = ["pr", "view", String(prNumber), "--json", "url"];
    const viewResult = await runner("gh", viewArgs, timeoutMs);
    if (viewResult.spawnErrorCode || viewResult.timedOut) {
      assertCommandSuccess("gh", viewResult);
    } else if (viewResult.exitCode === 0) {
      try {
        const parsedView = JSON.parse(viewResult.stdout) as { url?: unknown };
        if (typeof parsedView.url === "string") {
          const fromUrl = parseGitHubPrUrl(parsedView.url);
          if (fromUrl) {
            owner = owner ?? fromUrl.owner;
            repo = repo ?? fromUrl.repo;
          }
        }
      } catch {
        // Fall through to git remote fallback
      }
    } else {
      const detail =
        viewResult.stderr.trim() ||
        viewResult.stdout.trim() ||
        `gh exited with code ${viewResult.exitCode}`;
      const classified = classifyGitHubError(new Error(detail));
      if (classified.kind !== "invalid-context" && classified.kind !== "permanent-query-error") {
        throw new PrQueryError(classified.kind, classified.retryable, detail);
      }
      // Repository-resolution failure (e.g. multiple remotes without gh repo set-default):
      // fall through to git remote get-url origin.
    }
  }

  if (!owner || !repo) {
    const gitResult = await runner("git", ["remote", "get-url", "origin"], timeoutMs);
    assertCommandSuccess("git", gitResult);
    const parsedRemote = parseGitRemoteUrl(gitResult.stdout);
    if (!parsedRemote) {
      throw new PrQueryError(
        "invalid-context",
        false,
        `Could not infer GitHub owner/repo from git remote origin: ${gitResult.stdout.trim()}`,
      );
    }
    owner = owner ?? parsedRemote.owner;
    repo = repo ?? parsedRemote.repo;
  }

  return {
    owner,
    repo,
    prNumber,
  };
}

interface InitialGraphQlData {
  repository: {
    pullRequest: {
      number: number;
      url: string;
      title: string;
      author?: RawActor | null;
      state: PrState;
      isDraft: boolean;
      headRefName: string;
      headRefOid: string;
      baseRefName: string;
      mergeable?: MergeableState | null;
      mergeStateStatus?: MergeStateStatus | null;
      reviewDecision?: string | null;
      createdAt: string;
      updatedAt: string;
      mergedAt?: string | null;
      reviewThreads: {
        pageInfo: GraphQlPageInfo;
        nodes: Array<RawThreadNode | null>;
      };
      reviews: {
        pageInfo: GraphQlPageInfo;
        nodes: Array<RawReviewNode | null>;
      };
      comments: {
        pageInfo: GraphQlPageInfo;
        nodes: Array<RawCommentNode | null>;
      };
      commits: {
        nodes: Array<{
          commit?: {
            statusCheckRollup?: {
              contexts?: {
                pageInfo: GraphQlPageInfo;
                nodes: Array<RawCheckNode | null>;
              } | null;
            } | null;
          } | null;
        } | null>;
      };
    } | null;
  } | null;
}

export function createSubprocessGitHubReader(
  runner: CommandRunner = runSubprocess,
  clock: Pick<WatchClock, "nowMs"> = { nowMs: () => Date.now() },
): GitHubReader {
  let cachedContextKey: string | null = null;
  let cachedContext: PrContext | null = null;

  return {
    async readSnapshot(options: CliOptions, readOptions: ReadSnapshotOptions = {}): Promise<PrSnapshot> {
      const timeoutMs = Math.max(1, readOptions.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
      const cacheKey = `${options.owner ?? ""}/${options.repo ?? ""}#${options.pr ?? ""}`;
      if (!cachedContext || cachedContextKey !== cacheKey) {
        cachedContext = await resolveContextWithSubprocesses(options, runner, timeoutMs);
        cachedContextKey = cacheKey;
      }
      const context = cachedContext;

      const initialData = await runGraphQlQuery<InitialGraphQlData>(
        runner,
        PULL_REQUEST_SNAPSHOT_QUERY,
        context,
        null,
        timeoutMs,
      );

      const prNode = initialData.repository?.pullRequest;
      if (!prNode) {
        throw new PrQueryError(
          "not-found",
          false,
          `Pull request ${context.owner}/${context.repo}#${context.prNumber} not found`,
        );
      }

      const reviewThreads: RawThreadNode[] = (prNode.reviewThreads?.nodes ?? []).filter(
        (n): n is RawThreadNode => n !== null,
      );
      let threadPage = prNode.reviewThreads?.pageInfo;
      while (threadPage?.hasNextPage) {
        if (!threadPage.endCursor) {
          throw new PrQueryError("pagination-error", true, "reviewThreads.hasNextPage is true without endCursor");
        }
        const prevCursor = threadPage.endCursor;
        const pageData = await runGraphQlQuery<{
          repository?: {
            pullRequest?: {
              reviewThreads?: {
                pageInfo: GraphQlPageInfo;
                nodes: Array<RawThreadNode | null>;
              } | null;
            } | null;
          } | null;
        }>(runner, REVIEW_THREADS_PAGE_QUERY, context, prevCursor, timeoutMs);
        const conn = pageData.repository?.pullRequest?.reviewThreads;
        if (!conn) {
          break;
        }
        for (const item of conn.nodes) {
          if (item) {
            reviewThreads.push(item);
          }
        }
        threadPage = conn.pageInfo;
        if (threadPage.hasNextPage && threadPage.endCursor === prevCursor) {
          throw new PrQueryError("pagination-error", true, "reviewThreads cursor did not advance");
        }
      }

      const reviews: RawReviewNode[] = (prNode.reviews?.nodes ?? []).filter(
        (n): n is RawReviewNode => n !== null,
      );
      let reviewPage = prNode.reviews?.pageInfo;
      while (reviewPage?.hasNextPage) {
        if (!reviewPage.endCursor) {
          throw new PrQueryError("pagination-error", true, "reviews.hasNextPage is true without endCursor");
        }
        const prevCursor = reviewPage.endCursor;
        const pageData = await runGraphQlQuery<{
          repository?: {
            pullRequest?: {
              reviews?: {
                pageInfo: GraphQlPageInfo;
                nodes: Array<RawReviewNode | null>;
              } | null;
            } | null;
          } | null;
        }>(runner, REVIEWS_PAGE_QUERY, context, prevCursor, timeoutMs);
        const conn = pageData.repository?.pullRequest?.reviews;
        if (!conn) {
          break;
        }
        for (const item of conn.nodes) {
          if (item) {
            reviews.push(item);
          }
        }
        reviewPage = conn.pageInfo;
        if (reviewPage.hasNextPage && reviewPage.endCursor === prevCursor) {
          throw new PrQueryError("pagination-error", true, "reviews cursor did not advance");
        }
      }

      const issueComments: RawCommentNode[] = (prNode.comments?.nodes ?? []).filter(
        (n): n is RawCommentNode => n !== null,
      );
      let commentPage = prNode.comments?.pageInfo;
      while (commentPage?.hasNextPage) {
        if (!commentPage.endCursor) {
          throw new PrQueryError("pagination-error", true, "comments.hasNextPage is true without endCursor");
        }
        const prevCursor = commentPage.endCursor;
        const pageData = await runGraphQlQuery<{
          repository?: {
            pullRequest?: {
              comments?: {
                pageInfo: GraphQlPageInfo;
                nodes: Array<RawCommentNode | null>;
              } | null;
            } | null;
          } | null;
        }>(runner, ISSUE_COMMENTS_PAGE_QUERY, context, prevCursor, timeoutMs);
        const conn = pageData.repository?.pullRequest?.comments;
        if (!conn) {
          break;
        }
        for (const item of conn.nodes) {
          if (item) {
            issueComments.push(item);
          }
        }
        commentPage = conn.pageInfo;
        if (commentPage.hasNextPage && commentPage.endCursor === prevCursor) {
          throw new PrQueryError("pagination-error", true, "comments cursor did not advance");
        }
      }

      const rollup = prNode.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null;
      const hasStatusCheckRollup = rollup !== null;
      const statusCheckContexts: RawCheckNode[] = (rollup?.contexts?.nodes ?? []).filter(
        (n): n is RawCheckNode => n !== null,
      );
      let checksPage = rollup?.contexts?.pageInfo;
      while (checksPage?.hasNextPage) {
        if (!checksPage.endCursor) {
          throw new PrQueryError("pagination-error", true, "statusCheckRollup.contexts.hasNextPage is true without endCursor");
        }
        const prevCursor = checksPage.endCursor;
        const pageData = await runGraphQlQuery<{
          repository?: {
            pullRequest?: {
              commits?: {
                nodes?: Array<{
                  commit?: {
                    statusCheckRollup?: {
                      contexts?: {
                        pageInfo: GraphQlPageInfo;
                        nodes: Array<RawCheckNode | null>;
                      } | null;
                    } | null;
                  } | null;
                } | null>;
              } | null;
            } | null;
          } | null;
        }>(runner, STATUS_CHECKS_PAGE_QUERY, context, prevCursor, timeoutMs);
        const conn = pageData.repository?.pullRequest?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
        if (!conn) {
          break;
        }
        for (const item of conn.nodes) {
          if (item) {
            statusCheckContexts.push(item);
          }
        }
        checksPage = conn.pageInfo;
        if (checksPage.hasNextPage && checksPage.endCursor === prevCursor) {
          throw new PrQueryError("pagination-error", true, "statusCheckRollup.contexts cursor did not advance");
        }
      }

      return normalizePrSnapshot(
        {
          owner: context.owner,
          repo: context.repo,
          observedAt: new Date(clock.nowMs()).toISOString(),
          pullRequest: prNode,
          reviewThreads,
          reviews,
          issueComments,
          hasStatusCheckRollup,
          statusCheckContexts,
        },
        { allowDraft: readOptions.allowDraft ?? options.allowDraft },
      );
    },
  };
}

export const MAX_SETTIMEOUT_DELAY_MS = 2_147_483_647;

export const defaultClock: WatchClock = {
  nowMs: () => Date.now(),
  sleep: async (ms: number) => {
    let remaining = Math.max(0, ms);
    while (remaining > 0) {
      const chunk = Math.min(remaining, MAX_SETTIMEOUT_DELAY_MS);
      await sleepWithPromises(chunk);
      remaining -= chunk;
    }
  },
};

export async function watchPr(
  options: CliOptions,
  reader: GitHubReader,
  clock: WatchClock = defaultClock,
  onEvent: (event: WatchEvent) => void = () => {},
): Promise<ExitCode> {
  const watchStartMs = clock.nowMs();
  let settleAnchorMs = watchStartMs;
  let lastHeadRefOid: string | null = null;
  let consecutiveFailures = 0;
  let lastSnapshot: PrSnapshot | null = null;
  let lastWaitReason: WatchTimeoutReason = "status-unavailable";
  let sequence = 0;

  const nextBase = (): WatchEventBase => {
    sequence += 1;
    return {
      schemaVersion: 1,
      sequence,
      observedAt: new Date(clock.nowMs()).toISOString(),
      mode: "watch",
    };
  };

  const remainingTimeoutMs = (): number => {
    if (options.timeout <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    return Math.max(0, watchStartMs + options.timeout * 1000 - clock.nowMs());
  };

  const isTimedOut = (): boolean => {
    if (options.timeout <= 0) {
      return false;
    }
    return clock.nowMs() - watchStartMs >= options.timeout * 1000;
  };

  while (true) {
    if (isTimedOut()) {
      onEvent({
        ...nextBase(),
        kind: "TIMEOUT",
        terminal: true,
        exitCode: EXIT_CODES.TIMEOUT,
        reason: lastWaitReason,
        snapshot: lastSnapshot,
      });
      return EXIT_CODES.TIMEOUT;
    }

    const perCallTimeoutMs = Math.min(DEFAULT_COMMAND_TIMEOUT_MS, remainingTimeoutMs());
    let snapshot: PrSnapshot;
    try {
      snapshot = await reader.readSnapshot(options, {
        allowDraft: options.allowDraft,
        timeoutMs: perCallTimeoutMs,
      });
      consecutiveFailures = 0;
      lastSnapshot = snapshot;
    } catch (err) {
      const classified = classifyGitHubError(err);
      if (!classified.retryable) {
        onEvent({
          ...nextBase(),
          kind: "BLOCKER",
          terminal: true,
          exitCode: EXIT_CODES.STATUS_QUERY,
          blocker: {
            kind: "status-query",
            reason: classified.kind,
            detail: classified.detail,
          },
          snapshot: lastSnapshot,
        });
        return EXIT_CODES.STATUS_QUERY;
      }

      consecutiveFailures += 1;
      if (consecutiveFailures >= options.maxQueryErrors) {
        onEvent({
          ...nextBase(),
          kind: "BLOCKER",
          terminal: true,
          exitCode: EXIT_CODES.STATUS_QUERY,
          blocker: {
            kind: "status-query",
            reason: classified.kind,
            detail: `Exceeded max query errors (${options.maxQueryErrors}): ${classified.detail}`,
          },
          snapshot: lastSnapshot,
        });
        return EXIT_CODES.STATUS_QUERY;
      }

      const backoffSeconds = Math.min(
        Math.max(options.interval, 15) * 2 ** (consecutiveFailures - 1),
        300,
      );
      const sleepMs = Math.min(backoffSeconds * 1000, remainingTimeoutMs());
      if (sleepMs <= 0) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "status-unavailable",
          snapshot: lastSnapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }

      onEvent({
        ...nextBase(),
        kind: "RETRY",
        terminal: false,
        failure: {
          kind: classified.kind,
          retryable: true,
          detail: classified.detail,
        },
        consecutiveFailures,
        retryInSeconds: Math.ceil(sleepMs / 1000),
      });

      lastWaitReason = "status-unavailable";
      await clock.sleep(sleepMs);
      if (isTimedOut()) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "status-unavailable",
          snapshot: lastSnapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }
      continue;
    }

    if (lastHeadRefOid === null) {
      lastHeadRefOid = snapshot.pr.headRefOid;
    } else if (snapshot.pr.headRefOid !== lastHeadRefOid) {
      lastHeadRefOid = snapshot.pr.headRefOid;
      settleAnchorMs = clock.nowMs();
    }

    // 1. Terminal PR states
    if (snapshot.pr.state === "MERGED") {
      onEvent({
        ...nextBase(),
        kind: "MERGED",
        terminal: true,
        exitCode: EXIT_CODES.READY,
        snapshot,
      });
      return EXIT_CODES.READY;
    }

    if (snapshot.pr.state === "CLOSED") {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.MERGE_GATE,
        blocker: {
          kind: "merge-gate",
          reason: "closed",
          detail: "Pull request is closed without merging",
        },
        snapshot,
      });
      return EXIT_CODES.MERGE_GATE;
    }

    // 2. Merge conflicts
    if (snapshot.conflicts.hasConflicts) {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.MERGE_CONFLICTS,
        blocker: {
          kind: "merge-conflicts",
          detail: `mergeable=${snapshot.conflicts.mergeable}, mergeStateStatus=${snapshot.conflicts.mergeStateStatus}`,
        },
        snapshot,
      });
      return EXIT_CODES.MERGE_CONFLICTS;
    }

    // 3. Active unresolved review threads
    const activeUnresolvedCount = snapshot.threads.items.filter((t) => !t.isOutdated).length;
    if (activeUnresolvedCount > 0) {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.REVIEW_THREADS,
        blocker: {
          kind: "review-threads",
          detail: `${activeUnresolvedCount} active unresolved review thread(s)`,
        },
        snapshot,
      });
      return EXIT_CODES.REVIEW_THREADS;
    }

    // 4. Failing CI checks
    if (snapshot.ci.state === "failing") {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.FAILING_CHECKS,
        blocker: {
          kind: "failing-checks",
          detail: `${snapshot.ci.failed.length} failing check(s): ${snapshot.ci.failed.map((c) => c.name).join(", ")}`,
        },
        snapshot,
      });
      return EXIT_CODES.FAILING_CHECKS;
    }

    // 5. Merge-gate blockers (draft + pending CI waits first)
    if (snapshot.pr.reviewDecision === "CHANGES_REQUESTED") {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.MERGE_GATE,
        blocker: {
          kind: "merge-gate",
          reason: "changes-requested",
          detail: "Pull request has CHANGES_REQUESTED review decision",
        },
        snapshot,
      });
      return EXIT_CODES.MERGE_GATE;
    }

    if (snapshot.pr.isDraft && !options.allowDraft && snapshot.ci.state !== "pending") {
      onEvent({
        ...nextBase(),
        kind: "BLOCKER",
        terminal: true,
        exitCode: EXIT_CODES.MERGE_GATE,
        blocker: {
          kind: "merge-gate",
          reason: "draft",
          detail: "Pull request is a draft without --allow-draft",
        },
        snapshot,
      });
      return EXIT_CODES.MERGE_GATE;
    }

    // 6. Mergeability unknown (wait even when --settle 0)
    if (snapshot.pr.mergeable === "UNKNOWN") {
      const sleepMs = Math.min(options.interval * 1000, remainingTimeoutMs());
      if (sleepMs <= 0) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "mergeability-unknown",
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }

      onEvent({
        ...nextBase(),
        kind: "WAITING",
        terminal: false,
        reason: "mergeability-unknown",
        detail: {},
      });

      lastWaitReason = "mergeability-unknown";
      await clock.sleep(sleepMs);
      if (isTimedOut()) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "mergeability-unknown",
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }
      continue;
    }

    // 7. Pending checks / active review automation
    if (snapshot.ci.state === "pending" || snapshot.ci.reviewAutomationRunning) {
      const allPendingAreReviewAutomation =
        snapshot.ci.reviewAutomationRunning &&
        (snapshot.ci.pending.length === 0 || snapshot.ci.pending.every(isReviewAutomationCheck));
      const waitReason: WatchWaitReason = allPendingAreReviewAutomation
        ? "review-automation"
        : "pending-checks";
      const sleepMs = Math.min(options.interval * 1000, remainingTimeoutMs());
      if (sleepMs <= 0) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: waitReason,
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }

      onEvent({
        ...nextBase(),
        kind: "WAITING",
        terminal: false,
        reason: waitReason,
        detail: {
          pendingChecks: snapshot.ci.pending.map((c) => c.name),
        },
      });

      lastWaitReason = waitReason;
      await clock.sleep(sleepMs);
      if (isTimedOut()) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: waitReason,
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }
      continue;
    }

    // 8. Settle grace window
    const settleMs = options.settle * 1000;
    const elapsedSinceAnchorMs = clock.nowMs() - settleAnchorMs;
    if (settleMs > 0 && elapsedSinceAnchorMs < settleMs) {
      const settleRemainingMs = settleMs - elapsedSinceAnchorMs;
      const sleepMs = Math.min(settleRemainingMs, remainingTimeoutMs());
      if (sleepMs <= 0) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "settling",
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }

      onEvent({
        ...nextBase(),
        kind: "WAITING",
        terminal: false,
        reason: "settling",
        detail: {
          settleRemainingSeconds: Math.ceil(settleRemainingMs / 1000),
        },
      });

      lastWaitReason = "settling";
      await clock.sleep(sleepMs);
      if (isTimedOut()) {
        onEvent({
          ...nextBase(),
          kind: "TIMEOUT",
          terminal: true,
          exitCode: EXIT_CODES.TIMEOUT,
          reason: "settling",
          snapshot,
        });
        return EXIT_CODES.TIMEOUT;
      }
      continue;
    }

    // 9. READY
    onEvent({
      ...nextBase(),
      kind: "READY",
      terminal: true,
      exitCode: EXIT_CODES.READY,
      snapshot,
    });
    return EXIT_CODES.READY;
  }
}

export function formatPrettySnapshot(snapshot: PrSnapshot): string {
  const lines: string[] = [
    `PR #${snapshot.pr.number} (${snapshot.pr.owner}/${snapshot.pr.repo}) - ${snapshot.pr.title}`,
    `  URL: ${snapshot.pr.url}`,
    `  State: ${snapshot.pr.state}${snapshot.pr.isDraft ? " (DRAFT)" : ""} | Branch: ${snapshot.pr.headRefName} -> ${snapshot.pr.baseRefName} | HEAD: ${snapshot.pr.headRefOid}`,
    `  Mergeability: ${snapshot.conflicts.mergeable} (${snapshot.conflicts.mergeStateStatus}) | ReviewDecision: ${snapshot.pr.reviewDecision ?? "none"}`,
    `  Threads: total=${snapshot.threads.totalCount} unresolved=${snapshot.threads.unresolvedCount} (outdated=${snapshot.threads.outdatedUnresolvedCount})`,
    `  Reviews: ${snapshot.reviews.length} | IssueComments: ${snapshot.issueComments.length}`,
    `  CI: ${snapshot.ci.state} (passed=${snapshot.ci.counts.passed}, failed=${snapshot.ci.counts.failed}, actionRequired=${snapshot.ci.counts.actionRequired}, pending=${snapshot.ci.counts.pending}, rateLimited=${snapshot.ci.rateLimited.length})`,
    `  Gate: ${snapshot.gate.verdict}${snapshot.gate.reasons.length > 0 ? ` [${snapshot.gate.reasons.map((r) => r.kind).join(", ")}]` : ""}`,
  ];
  return `${lines.join("\n")}\n`;
}

export function formatPrettyWatchEvent(event: WatchEvent): string {
  const prefix = `[${event.observedAt}] #${event.sequence} ${event.kind}`;
  switch (event.kind) {
    case "WAITING": {
      const extra =
        event.detail.settleRemainingSeconds !== undefined
          ? `settleRemaining=${event.detail.settleRemainingSeconds}s`
          : event.detail.pendingChecks && event.detail.pendingChecks.length > 0
            ? `pending=[${event.detail.pendingChecks.join(", ")}]`
            : "";
      return `${prefix} (${event.reason})${extra ? ` ${extra}` : ""}\n`;
    }
    case "RETRY":
      return `${prefix} (${event.failure.kind}) attempt=${event.consecutiveFailures} retryIn=${event.retryInSeconds}s: ${event.failure.detail}\n`;
    case "READY":
    case "MERGED":
      return `${prefix} (exit=${event.exitCode}) ${event.snapshot.pr.url}\n`;
    case "BLOCKER":
      return `${prefix} (exit=${event.exitCode}, ${event.blocker.kind}${event.blocker.reason ? `/${event.blocker.reason}` : ""}): ${event.blocker.detail ?? ""}\n`;
    case "TIMEOUT":
      return `${prefix} (exit=${event.exitCode}, ${event.reason})\n`;
  }
}

export async function runCli(
  argv: readonly string[],
  runtime: CliRuntime = {},
): Promise<ExitCode> {
  const io: CliIo = runtime.io ?? {
    stdout: process.stdout,
    stderr: process.stderr,
  };
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    io.stderr.write(`Error: ${parsed.error}\n`);
    return parsed.exitCode;
  }

  const options = parsed.options;
  if (options.help) {
    io.stdout.write(USAGE);
    return EXIT_CODES.OK;
  }

  const clock = runtime.clock ?? defaultClock;
  const reader =
    runtime.reader ??
    createSubprocessGitHubReader(runtime.commandRunner ?? runSubprocess, clock);

  if (options.mode === "once") {
    const timeoutMs =
      options.timeout > 0
        ? Math.min(DEFAULT_COMMAND_TIMEOUT_MS, options.timeout * 1000)
        : DEFAULT_COMMAND_TIMEOUT_MS;
    try {
      const snapshot = await reader.readSnapshot(options, {
        allowDraft: options.allowDraft,
        timeoutMs,
      });
      const out = options.pretty
        ? formatPrettySnapshot(snapshot)
        : `${JSON.stringify(snapshot)}\n`;
      io.stdout.write(out);
      return EXIT_CODES.OK;
    } catch (err) {
      const classified = classifyGitHubError(err);
      io.stderr.write(`Error [${classified.kind}]: ${classified.detail}\n`);
      return EXIT_CODES.STATUS_QUERY;
    }
  }

  return watchPr(options, reader, clock, (event) => {
    const out = options.pretty
      ? formatPrettyWatchEvent(event)
      : `${JSON.stringify(event)}\n`;
    io.stdout.write(out);
  });
}

if (isMainModule(import.meta.url)) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
