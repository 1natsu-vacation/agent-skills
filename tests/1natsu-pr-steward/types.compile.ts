import { parsePrNumber } from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";
import type {
  CiClean,
  GitHubMergeAllowed,
  PrContext,
  PrNumber,
  ReadyPr,
  TerminalVerdict,
} from "../../skills/1natsu-pr-steward/scripts/watch-pr/types.mts";

type ReadyVerdict = Extract<TerminalVerdict, { readonly kind: "READY" }>;

const context = {
  host: "github.com",
  owner: "octocat",
  repo: "hello-world",
  number: parsePrNumber(123),
} satisfies PrContext;

const cleanCi = {
  kind: "ci-clean",
  all: [
    {
      kind: "passed",
      name: "ci",
      reportedState: "SUCCESS",
      title: null,
      link: "",
    },
  ],
  failed: [],
  pending: [],
  headRollupState: "SUCCESS",
  github: {
    kind: "allowed",
    basis: "merge-state",
    mergeStateStatus: "CLEAN",
    headRollupState: "SUCCESS",
  },
} as const satisfies CiClean;

const readyPr = {
  kind: "ready-pr",
  context,
  headRefOid: "abc1234",
  awaitingResolutionThreads: [],
  reviewCount: 1,
  issueCommentCount: 0,
  proof: {
    mergeability: "clear",
    mergeStateStatus: "CLEAN",
    actionableThreads: [],
    ci: cleanCi,
    gate: {
      state: "OPEN",
      reviewDecision: "APPROVED",
      draft: "not-draft",
    },
  },
} satisfies ReadyPr;

const ready = {
  schemaVersion: 1,
  sequence: 1,
  observedAt: "2026-12-08T00:00:00.000Z",
  mode: "watch",
  kind: "READY",
  terminal: true,
  exitCode: 0,
  pr: readyPr,
} satisfies ReadyVerdict;

void ready;

// @ts-expect-error Raw number cannot be assigned to branded PrNumber.
const rawPrNumber: PrNumber = 123;

const refused = {
  kind: "allowed",
  basis: "rollup",
  mergeStateStatus: "BLOCKED",
  headRollupState: "FAILURE",
} as const;

const refusedError = {
  kind: "allowed",
  basis: "rollup",
  mergeStateStatus: "BLOCKED",
  headRollupState: "ERROR",
} as const;

const actualRefusal = {
  kind: "refused",
  mergeStateStatus: "BLOCKED",
  headRollupState: "ERROR",
} as const;

// @ts-expect-error BLOCKED with FAILURE rollup is a refusal, not an allowance.
const refusalIsNotAllowed: GitHubMergeAllowed = refused;

// @ts-expect-error BLOCKED with ERROR rollup is a refusal, not an allowance.
const errorRefusalIsNotAllowed: GitHubMergeAllowed = refusedError;

// @ts-expect-error CI cannot be clean while GitHub refuses the merge.
const refusalIsNotClean: CiClean = { ...cleanCi, github: actualRefusal };

// @ts-expect-error CI cannot be clean while headRollupState is PENDING.
const pendingRollupIsNotClean: CiClean = { ...cleanCi, headRollupState: "PENDING" };

// @ts-expect-error UNKNOWN mergeStateStatus cannot produce ReadyPr proof.
const unknownIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, mergeStateStatus: "UNKNOWN" } };

// @ts-expect-error BEHIND mergeStateStatus cannot produce ReadyPr proof.
const behindIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, mergeStateStatus: "BEHIND" } };

// @ts-expect-error BLOCKED mergeStateStatus cannot produce ReadyPr proof.
const blockedIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, mergeStateStatus: "BLOCKED" } };

// @ts-expect-error CONFLICTING mergeStateStatus cannot produce ReadyPr proof.
const conflictingIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, mergeStateStatus: "CONFLICTING" } };

// @ts-expect-error DIRTY mergeStateStatus cannot produce ReadyPr proof.
const dirtyIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, mergeStateStatus: "DIRTY" } };

// @ts-expect-error REVIEW_REQUIRED cannot satisfy ReadyPr gate proof.
const reviewRequiredIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, gate: { ...readyPr.proof.gate, reviewDecision: "REVIEW_REQUIRED" } } };

// @ts-expect-error CHANGES_REQUESTED cannot satisfy ReadyPr gate proof.
const changesRequestedIsNotReady: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, gate: { ...readyPr.proof.gate, reviewDecision: "CHANGES_REQUESTED" } } };

// @ts-expect-error READY verdict cannot carry a non-zero exit code.
const readyWithBlockerExit: ReadyVerdict = { ...ready, exitCode: 4 };

const { proof: _omittedProof, ...readyWithoutProofFields } = readyPr;

// @ts-expect-error ReadyPr must carry positive readiness proof.
const readyWithoutProof: ReadyPr = readyWithoutProofFields;

const blockedCi = {
  ...cleanCi,
  github: { kind: "allowed", basis: "rollup", mergeStateStatus: "BLOCKED", headRollupState: "SUCCESS" },
} as const;

// @ts-expect-error ReadyPr CI proof cannot carry BLOCKED mergeStateStatus even with SUCCESS rollup.
const blockedCiInReadyPr: ReadyPr = { ...readyPr, proof: { ...readyPr.proof, ci: blockedCi } };

void _omittedProof;
void rawPrNumber;
void refusalIsNotAllowed;
void errorRefusalIsNotAllowed;
void refusalIsNotClean;
void pendingRollupIsNotClean;
void unknownIsNotReady;
void behindIsNotReady;
void blockedIsNotReady;
void conflictingIsNotReady;
void dirtyIsNotReady;
void reviewRequiredIsNotReady;
void changesRequestedIsNotReady;
void readyWithBlockerExit;
void readyWithoutProof;
void blockedCiInReadyPr;
