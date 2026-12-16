import type * as T from "./types.mts";
import { prUrl } from "./types.mts";

export const renderJson = (verdict: T.WatcherVerdict): string => `${JSON.stringify(verdict)}\n`;

const sanitizeTerminal = (value: string): string =>
  value
    .replace(/\r?\n/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);

function ciCell(s: T.PrSnapshot): string {
  if (s.kind !== "open") return "\u2014";
  switch (s.ci.kind) {
    case "ci-clean": return s.ci.all.length === 0 ? "none" : "pass";
    case "ci-pending": return s.ci.pendingReason === "checks" ? `pending (${s.ci.pending.length})` : `pending (${s.ci.headRollupState})`;
    case "ci-failing": return `fail (${s.ci.failed.length})${s.ci.pending.length > 0 ? `, pending (${s.ci.pending.length})` : ""}`;
    case "ci-github-rejected": return `rejected (${s.ci.github.headRollupState})`;
    default: { const exhaustive: never = s.ci; return exhaustive; }
  }
}

function reviewCell(s: T.PrSnapshot): string {
  if (s.kind !== "open") return "\u2014";
  const actionable = s.threads.filter((t) => !t.awaitingResolution && t.humanHoldReason === null).length;
  const handoff = s.threads.filter((t) => t.humanHoldReason !== null).length;
  const awaiting = s.threads.filter((t) => t.awaitingResolution).length;
  if (actionable === 0 && handoff === 0 && awaiting === 0) return "clear";
  const parts: string[] = [];
  if (actionable > 0) parts.push(`${actionable} actionable`);
  if (handoff > 0) parts.push(`${handoff} handoff`);
  if (awaiting > 0) parts.push(`${awaiting} awaiting-bot`);
  return parts.join(", ");
}

function mergeCell(s: T.PrSnapshot): string {
  if (s.kind === "merged") return "merged";
  if (s.kind === "closed") return "closed";
  if (s.facts.mergeable === "CONFLICTING" || s.facts.mergeStateStatus === "DIRTY" || s.facts.mergeStateStatus === "CONFLICTING") return "conflict";
  if (s.facts.mergeStateStatus === "BEHIND") return "behind";
  if (s.facts.isDraft || s.facts.mergeStateStatus === "DRAFT") return "draft";
  if (s.facts.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  if (s.facts.mergeable === "UNKNOWN" || s.facts.mergeStateStatus === "UNKNOWN") return "computing";
  if (s.facts.reviewDecision === "REVIEW_REQUIRED") return "review-required";
  return s.facts.mergeStateStatus === "BLOCKED" ? "blocked" : "clean";
}

function threadLine(t: T.ReviewThread): string {
  const c = t.firstComment;
  const snippet = sanitizeTerminal(c?.body ?? "").trim().slice(0, 140);
  return [
    sanitizeTerminal(t.id),
    sanitizeTerminal(t.path ?? "None"),
    t.line ?? "None",
    sanitizeTerminal(c?.authorLogin ?? "None"),
    `isBot=${t.isBot}`,
    `outdated=${t.isOutdated}`,
    `comments=${t.commentCount}`,
    snippet,
  ].join(" ");
}

function renderWaitingReason(reason: T.WaitingReason): string {
  switch (reason.kind) {
    case "pending-checks": return `${reason.pending.length} check${reason.pending.length === 1 ? "" : "s"} pending`;
    case "pending-rollup": return `commit rollup is ${reason.headRollupState}`;
    case "mergeability-unknown": return `mergeability computing (mergeable=${reason.mergeable}, mergeStateStatus=${reason.mergeStateStatus})`;
    default: { const exhaustive: never = reason; return exhaustive; }
  }
}

function renderBlocker(blocker: Extract<T.TerminalVerdict, { readonly kind: "BLOCKER" }>["blocker"]): string {
  switch (blocker.kind) {
    case "merge-conflicts":
      return ["BLOCKER: merge-conflicts", `pr=#${blocker.pr.number}`, `mergeable=${blocker.facts.mergeable}`, `mergeStateStatus=${blocker.facts.mergeStateStatus}`].join("\n");
    case "behind-base":
      return ["BLOCKER: behind-base", `pr=#${blocker.pr.number}`, `baseRefName=${sanitizeTerminal(blocker.facts.baseRefName)}`, `mergeStateStatus=${blocker.facts.mergeStateStatus}`].join("\n");
    case "review-threads":
      return ["BLOCKER: review-threads", `pr=#${blocker.pr.number}`, `actionable=${blocker.threads.length}`, `awaitingResolution=${blocker.awaitingResolutionCount}`, ...blocker.threads.map(threadLine)].join("\n");
    case "failing-checks": {
      const failed = blocker.ci.kind === "ci-failing" ? blocker.ci.failed : [];
      const details = failed.map((c) => [sanitizeTerminal(c.name), sanitizeTerminal(c.reportedState), sanitizeTerminal(c.title ?? ""), sanitizeTerminal(c.link)].filter(Boolean).join(" "));
      if (blocker.ci.kind === "ci-github-rejected") {
        details.push(`mergeStateStatus=${blocker.ci.github.mergeStateStatus}`, `headRollupState=${blocker.ci.github.headRollupState}`);
      }
      return ["BLOCKER: failing-checks", `pr=#${blocker.pr.number}`, `failed=${failed.length}`, ...details].join("\n");
    }
    case "merge-gate":
      return [
        `BLOCKER: ${blocker.reason}`,
        `pr=#${blocker.pr.number}`,
        `mergeStateStatus=${blocker.facts.mergeStateStatus}`,
        `reviewDecision=${blocker.facts.reviewDecision ?? "null"}`,
        `isDraft=${blocker.facts.isDraft}`,
        ...(blocker.reason === "bot-thread-handoff" ? blocker.threads.map(threadLine) : []),
      ].join("\n");
    case "status-query":
      return ["BLOCKER: status-query", `failures=${blocker.failures}`, `retryable=${blocker.failure.retryable}`, `detail=${sanitizeTerminal(blocker.failure.detail)}`].join("\n");
    default: { const exhaustive: never = blocker; return exhaustive; }
  }
}

export function renderPretty(verdict: T.WatcherVerdict): string {
  switch (verdict.kind) {
    case "SNAPSHOT": {
      const { snapshot, decision } = verdict;
      const lines = [
        "| PR | CI | Review | Merge | Decision |",
        "| --- | --- | --- | --- | --- |",
        `| [#${snapshot.context.number}](${prUrl(snapshot.context)}) | ${ciCell(snapshot)} | ${reviewCell(snapshot)} | ${mergeCell(snapshot)} | ${decision.kind} |`,
      ];
      if (snapshot.kind === "open") {
        lines.push(
          `headRefName=${sanitizeTerminal(snapshot.facts.headRefName)} baseRefName=${sanitizeTerminal(snapshot.facts.baseRefName)} headRefOid=${snapshot.facts.headRefOid ?? "null"}`,
          `reviews=${snapshot.reviewCount} issueComments=${snapshot.issueCommentCount}`
        );
      }
      return `${lines.join("\n")}\n`;
    }
    case "WAITING":
      return `WAITING: pr=#${verdict.pr.number}; ${renderWaitingReason(verdict.reason)}\n`;
    case "RETRY":
      return `RETRY: failure #${verdict.consecutiveFailures}; retrying in ${verdict.retryInSeconds}s\ndetail=${sanitizeTerminal(verdict.failure.detail)}\n`;
    case "BLOCKER":
      return `${renderBlocker(verdict.blocker)}\n`;
    case "READY": {
      const { pr } = verdict;
      return [
        `READY: pr=#${pr.context.number} headRefOid=${pr.headRefOid}`,
        `mergeStateStatus=${pr.proof.mergeStateStatus}`,
        `reviewDecision=${pr.proof.gate.reviewDecision ?? "null"}`,
        `draft=${pr.proof.gate.draft}`,
        `awaitingResolution=${pr.awaitingResolutionThreads.length}`,
        `reviews=${pr.reviewCount} issueComments=${pr.issueCommentCount}`,
      ].join("\n") + "\n";
    }
    case "MERGED":
      return `MERGED: pr=#${verdict.pr.context.number} mergedAt=${verdict.pr.mergedAt ?? "null"}\n`;
    case "TIMEOUT":
      return verdict.reason.kind === "status-unavailable"
        ? `TIMEOUT: GitHub status remained unavailable (${sanitizeTerminal(verdict.reason.failure.detail)})\n`
        : `TIMEOUT: ${renderWaitingReason(verdict.reason)}\n`;
    default: { const exhaustive: never = verdict; return exhaustive; }
  }
}
