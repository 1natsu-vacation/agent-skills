export type EffortLevel = "quick" | "standard" | "deep";

export type TrustSource =
  "explicit-base" | "origin-head" | "local-default" | "untrusted";

export type TargetKind = "default" | "revision-range" | "path";

export type ReviewMdStatus = "applied" | "contained" | "none";

export type SkippedReviewReason = "size-limit" | "file-limit" | "symlink";

export type SkippedReviewScope = "root-include" | "root" | "subdirectory";

export interface SkippedReviewFile {
  readonly path: string;
  readonly reason: SkippedReviewReason;
  readonly scope: SkippedReviewScope;
}

export type UntrackedFilesState =
  | { readonly status: "not-applicable" }
  | { readonly status: "none" }
  | {
      readonly status: "ignored";
      readonly count: number;
      readonly notice: string;
    };

export interface ReportNotice {
  readonly level: "warning" | "info";
  readonly code:
    "review-md-contained" | "review-md-skipped" | "untracked-ignored";
  readonly message: string;
}

export type ExecutionPlan =
  | {
      readonly hops: 1;
      readonly finderPromptPath: string;
    }
  | {
      readonly hops: 2;
      readonly finderPromptPath: string;
      readonly factCheckerPromptPath: string;
    };

export interface PrepareMeta {
  readonly effort: EffortLevel;
  readonly rereview: boolean;
  readonly targetKind: TargetKind;
  readonly diffBaseRef: string | null;
  readonly trustedBaseSha: string | null;
  readonly trustSource: TrustSource;
  readonly reviewMdStatus: ReviewMdStatus;
  readonly skippedReviewFiles: readonly SkippedReviewFile[];
  readonly untrackedFiles: UntrackedFilesState;
}

export type PrepareResult =
  | {
      readonly status: "no-changes";
      readonly notices: readonly ReportNotice[];
      readonly untrackedFiles: UntrackedFilesState;
    }
  | {
      readonly status: "ready";
      readonly execution: ExecutionPlan;
      readonly notices: readonly ReportNotice[];
      readonly cleanupPaths: readonly string[];
      readonly meta: PrepareMeta;
    };

export interface ReviewContext {
  readonly hasRemote: boolean;
  readonly currentBranch: string | null;
  readonly diffBaseRef: string | null;
  readonly trustedBaseSha: string | null;
  readonly trustSource: TrustSource;
  readonly targetKind: TargetKind;
  readonly targetSpec: string | null;
  readonly diffEmpty: boolean;
  readonly reviewMdStatus: ReviewMdStatus;
  readonly reviewMdWarning: string | null;
  readonly rootReviewCommands: readonly string[];
  readonly subdirReviewCommands: readonly string[];
  readonly instructionFilePaths: readonly string[];
  readonly skippedReviewFiles: readonly SkippedReviewFile[];
  readonly untrackedFiles: UntrackedFilesState;
}

export interface EffortConfig {
  readonly pass1Cap: number;
  readonly finalCap: number;
  readonly perAngleCap: number | null;
  readonly defaultFactCheck: boolean;
}

export const EFFORT_CONFIGS: Readonly<Record<EffortLevel, EffortConfig>> = {
  quick: {
    pass1Cap: 4,
    finalCap: 4,
    perAngleCap: null,
    defaultFactCheck: false,
  },
  standard: {
    pass1Cap: 10,
    finalCap: 25,
    perAngleCap: 6,
    defaultFactCheck: false,
  },
  deep: {
    pass1Cap: 15,
    finalCap: 25,
    perAngleCap: 8,
    defaultFactCheck: true,
  },
};

export const EFFORT_ALIASES: Readonly<Record<string, EffortLevel>> = {
  quick: "quick",
  low: "quick",
  standard: "standard",
  medium: "standard",
  high: "standard",
  deep: "deep",
  xhigh: "deep",
  max: "deep",
};

export const TEMP_FILE_PREFIX = "1natsu-review-prompt-";

export const REVIEW_MD_MAX_BYTES = 150_000;

export const ROOT_INCLUDE_MAX_FILES = 8;

export const PROJECT_INSTRUCTION_CANDIDATES = [
  "AGENTS.md",
  "AGENTS.local.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
] as const;

export const EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  // Tests (10)
  "test",
  "tests",
  "__tests__",
  "testdata",
  "fixtures",
  "__fixtures__",
  "golden",
  "corpus",
  "snapshots",
  "__snapshots__",
  // Examples (6)
  "example",
  "examples",
  "sample",
  "samples",
  "demo",
  "demos",
  // Generated (1)
  "generated",
  // Third-party (14)
  "vendor",
  "third_party",
  "third-party",
  "thirdparty",
  "node_modules",
  "bower_components",
  "external",
  "extern",
  "deps",
  "godeps",
  "pods",
  "carthage",
  "site-packages",
  "contrib",
]);

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export class PrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrepareError";
  }
}

export function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareByDepthThenAscii(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return -1;
  if (b === "") return 1;
  const depthA = a.split("/").length - 1;
  const depthB = b.split("/").length - 1;
  if (depthA !== depthB) return depthA - depthB;
  return compareAscii(a, b);
}

export function resolveCaps(
  effort: EffortLevel,
  maxFindings: number | "all" | null,
): { pass1Cap: number | null; finalCap: number | null } {
  const cfg = EFFORT_CONFIGS[effort];
  if (effort === "quick") {
    if (maxFindings === "all") {
      return { pass1Cap: null, finalCap: null };
    }
    if (maxFindings !== null) {
      return { pass1Cap: maxFindings, finalCap: maxFindings };
    }
    return { pass1Cap: cfg.pass1Cap, finalCap: cfg.finalCap };
  }
  if (maxFindings === "all") {
    return { pass1Cap: cfg.pass1Cap, finalCap: null };
  }
  if (maxFindings !== null) {
    return {
      pass1Cap: Math.min(cfg.pass1Cap, maxFindings),
      finalCap: maxFindings,
    };
  }
  return { pass1Cap: cfg.pass1Cap, finalCap: cfg.finalCap };
}
