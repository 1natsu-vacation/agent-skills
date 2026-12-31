import { parsePrNumber } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import type {
  ReadyChecks,
  PrContext,
  PrNumber,
  PrTracks,
  ProgressVerdict,
  ReadyTracks,
  ReviewThread,
  TerminalVerdict,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";

type ReadyVerdict = Extract<TerminalVerdict, { readonly kind: "READY" }>;
type OnceWaitingVerdict = Extract<
  TerminalVerdict,
  { readonly kind: "WAITING" }
>;
type WatchWaitingProgress = Extract<
  ProgressVerdict,
  { readonly kind: "WAITING" }
>;

const context = {
  host: "github.com",
  owner: "octocat",
  repo: "hello-world",
  number: parsePrNumber(123),
} satisfies PrContext;

const cleanChecks = {
  changing: false,
  inconsistent: false,
  sources: [],
  rollupState: "clean",
  unknown: [],
  cancelled: [],
  all: [
    {
      kind: "passed",
      id: "fixture",
      sourceOid: "abc",
      requirement: "optional",
      name: "ci",
      reportedState: "SUCCESS",
      title: null,
      link: "",
    },
  ],
  failed: [],
  pending: [],
  skipped: [],
} as const satisfies ReadyChecks;

const sampleThread: ReviewThread = {
  id: "PRRT_1",
  isOutdated: false,
  path: "src/index.ts",
  line: 10,
  commentCount: 1,
  firstComment: {
    authorLogin: "reviewer",
    authorAssociation: "MEMBER",
    isBot: false,
    body: "Please fix",
    createdAt: "2026-12-08T00:00:00Z",
  },
  lastComment: {
    authorLogin: "reviewer",
    authorAssociation: "MEMBER",
    isBot: false,
    body: "Please fix",
    createdAt: "2026-12-08T00:00:00Z",
  },
  isBot: false,
  awaitingResolution: false,
};

const readyTracks = {
  eligibility: {
    ownership: "self",
    viewerLogin: "octocat",
    draft: "ready",
  },
  git: { reportedState: "test", mergeGate: "allowed", status: "clean" },
  checks: cleanChecks,
  comments: {
    status: "clear",
    actionable: [],
    awaitingResolution: [],
  },
  approvals: { status: "approved" },
} satisfies ReadyTracks;

const ready = {
  schemaVersion: 3,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
  mode: "watch",
  kind: "READY",
  terminal: true,
  exitCode: 0,
  pr: {
    context,
    headRepo: { host: "github.com", owner: "octocat", repo: "hello-world" },
    url: "https://github.com/octocat/hello-world/pull/123",
    headRefOid: "abc1234",
    headRefName: "feat/test",
    baseRefName: "main",
    authorLogin: "octocat",
    reviewCount: 1,
    issueCommentCount: 0,
  },
  tracks: readyTracks,
  reasons: [],
} satisfies ReadyVerdict;

void ready;

// @ts-expect-error Raw number cannot be assigned to branded PrNumber.
const rawPrNumber: PrNumber = 123;

const otherOwner = {
  ...readyTracks,
  eligibility: { ownership: "other", viewerLogin: "bob", draft: "ready" },
} as const satisfies PrTracks;
// @ts-expect-error ownership "other" cannot satisfy ReadyTracks.
const otherOwnerNotReady: ReadyTracks = otherOwner;

const unknownOwner = {
  ...readyTracks,
  eligibility: { ownership: "unknown", viewerLogin: null, draft: "ready" },
} as const satisfies PrTracks;
// @ts-expect-error ownership "unknown" cannot satisfy ReadyTracks.
const unknownOwnerNotReady: ReadyTracks = unknownOwner;

const draftPr = {
  ...readyTracks,
  eligibility: { ownership: "self", viewerLogin: "octocat", draft: "draft" },
} as const satisfies PrTracks;
// @ts-expect-error draft "draft" cannot satisfy ReadyTracks.
const draftNotReady: ReadyTracks = draftPr;

const conflictsPr = {
  ...readyTracks,
  git: { reportedState: "test", mergeGate: "allowed", status: "conflicts" },
} as const satisfies PrTracks;
// @ts-expect-error git.status "conflicts" cannot satisfy ReadyTracks.
const conflictsNotReady: ReadyTracks = conflictsPr;

const behindPr = {
  ...readyTracks,
  git: { reportedState: "test", mergeGate: "allowed", status: "behind" },
} as const satisfies PrTracks;
// @ts-expect-error git.status "behind" cannot satisfy ReadyTracks.
const behindNotReady: ReadyTracks = behindPr;

const computingPr = {
  ...readyTracks,
  git: { reportedState: "test", mergeGate: "allowed", status: "computing" },
} as const satisfies PrTracks;
// @ts-expect-error git.status "computing" cannot satisfy ReadyTracks.
const computingNotReady: ReadyTracks = computingPr;

const blockedPr = {
  ...readyTracks,
  git: { reportedState: "test", mergeGate: "allowed", status: "blocked" },
} as const satisfies PrTracks;
// @ts-expect-error git.status "blocked" cannot satisfy ReadyTracks.
const blockedNotReady: ReadyTracks = blockedPr;

const issue = { ...cleanChecks.all[0], requirement: "required" } as const;
const pendingChecksNotReady: ReadyChecks = {
  ...cleanChecks,
  // @ts-expect-error Pending cannot be ready.
  all: [{ ...issue, kind: "pending" }],
};
const failingChecksNotReady: ReadyChecks = {
  ...cleanChecks,
  // @ts-expect-error Required failure cannot be ready.
  failed: [{ ...issue, kind: "failed" }],
};
const rejectedChecksNotReady: ReadyChecks = {
  ...cleanChecks,
  // @ts-expect-error Required cancellation cannot be ready.
  cancelled: [{ ...issue, kind: "cancelled" }],
};

const actionableComments = {
  ...readyTracks,
  comments: {
    status: "actionable",
    actionable: [sampleThread],
    awaitingResolution: [],
  },
} as const satisfies PrTracks;
// @ts-expect-error non-empty comments.actionable cannot satisfy ReadyTracks.
const actionableCommentsNotReady: ReadyTracks = actionableComments;

const awaitingComments = {
  ...readyTracks,
  comments: {
    status: "awaiting-resolution",
    actionable: [],
    awaitingResolution: [sampleThread],
  },
} as const satisfies PrTracks;
// @ts-expect-error non-empty comments.awaitingResolution cannot satisfy ReadyTracks.
const awaitingCommentsNotReady: ReadyTracks = awaitingComments;

const reviewRequired = {
  ...readyTracks,
  approvals: { status: "review-required" },
} as const satisfies PrTracks;
// @ts-expect-error approvals.status "review-required" cannot satisfy ReadyTracks.
const reviewRequiredNotReady: ReadyTracks = reviewRequired;

const changesRequested = {
  ...readyTracks,
  approvals: { status: "changes-requested" },
} as const satisfies PrTracks;
// @ts-expect-error approvals.status "changes-requested" cannot satisfy ReadyTracks.
const changesRequestedNotReady: ReadyTracks = changesRequested;

// @ts-expect-error READY verdict cannot carry a non-zero exit code.
const readyWithNonZeroExit: ReadyVerdict = { ...ready, exitCode: 2 };

// @ts-expect-error READY verdict requires schemaVersion 3.
const readyWithOldSchema: ReadyVerdict = { ...ready, schemaVersion: 1 };

const onceWaiting = {
  schemaVersion: 3,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
  mode: "once",
  kind: "WAITING",
  terminal: true,
  exitCode: 6,
  pr: ready.pr,
  tracks: readyTracks,
  reasons: ["checks:pending"],
} satisfies OnceWaitingVerdict;

const onceWaitingZeroExit: OnceWaitingVerdict = {
  ...onceWaiting,
  // @ts-expect-error --once WAITING verdict cannot carry exitCode 0.
  exitCode: 0,
};

const watchWaitingTerminal: WatchWaitingProgress = {
  schemaVersion: 3,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
  mode: "watch",
  kind: "WAITING",
  // @ts-expect-error --watch WAITING progress verdict must have terminal: false.
  terminal: true,
  pr: context,
  reasons: ["checks:pending"],
};

void rawPrNumber;
void otherOwnerNotReady;
void unknownOwnerNotReady;
void draftNotReady;
void conflictsNotReady;
void behindNotReady;
void computingNotReady;
void blockedNotReady;
void pendingChecksNotReady;
void failingChecksNotReady;
void rejectedChecksNotReady;
void actionableCommentsNotReady;
void awaitingCommentsNotReady;
void reviewRequiredNotReady;
void changesRequestedNotReady;
void readyWithNonZeroExit;
void readyWithOldSchema;
void onceWaitingZeroExit;
void watchWaitingTerminal;
