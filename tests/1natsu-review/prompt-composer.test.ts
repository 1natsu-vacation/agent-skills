import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewContext } from "../../skills/1natsu-review/scripts/prepare-review/types.mts";
import {
  buildFilterNotice,
  buildNotices,
  composeFactCheckerPrompt,
  composeFinderPrompt,
} from "../../skills/1natsu-review/scripts/prepare-review/compose.mts";

const ALL_SECTION_FILES = [
  "preamble.md",
  "effort-quick.md",
  "angles-core.md",
  "angles-deep.md",
  "gap-sweep.md",
  "rereview.md",
  "review-md-stage1.md",
  "review-md-stage2.md",
  "review-md-contained.md",
  "hop1-json-output.md",
  "hop2-fact-check.md",
  "final-output-contract.md",
] as const;

const tempDirs: string[] = [];

function makeStubSectionsDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "review-composer-sections-"));
  tempDirs.push(dir);
  for (const name of ALL_SECTION_FILES) {
    writeFileSync(path.join(dir, name), `[SECTION:${name}]\n`, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function baseContext(overrides: Partial<ReviewContext> = {}): ReviewContext {
  return {
    hasRemote: false,
    currentBranch: "feature",
    diffBaseRef: "main",
    trustedBaseSha: "a".repeat(40),
    trustSource: "local-default",
    targetKind: "default",
    targetSpec: null,
    diffEmpty: false,
    reviewMdStatus: "applied",
    reviewMdWarning: null,
    rootReviewCommands: [`git show ${"a".repeat(40)}:REVIEW.md`],
    subdirReviewCommands: [`git show ${"a".repeat(40)}:src/REVIEW.md`],
    instructionFilePaths: ["AGENTS.md", "src/AGENTS.md"],
    skippedReviewFiles: [],
    untrackedFiles: { status: "none" },
    ...overrides,
  };
}

function presentSections(prompt: string): string[] {
  return ALL_SECTION_FILES.filter((name) =>
    prompt.includes(`[SECTION:${name}]`),
  );
}

describe("exact 12-file sections concat contract", () => {
  it("composes quick hops=1 with review-md applied (omits instructionFilePaths and angles/gap-sweep)", () => {
    const sectionsDir = makeStubSectionsDir();
    const prompt = composeFinderPrompt({
      ctx: baseContext(),
      effort: "quick",
      hops: 1,
      rereview: false,
      pass1Cap: 4,
      finalCap: 4,
      includeNits: false,
      includePreExisting: false,
      focus: null,
      sectionsDir,
    });

    expect(presentSections(prompt)).toEqual([
      "preamble.md",
      "effort-quick.md",
      "review-md-stage1.md",
      "review-md-stage2.md",
      "final-output-contract.md",
    ]);
    // Both root and subdir REVIEW.md are included in quick
    expect(prompt).toContain("git show " + "a".repeat(40) + ":REVIEW.md");
    expect(prompt).toContain("git show " + "a".repeat(40) + ":src/REVIEW.md");
    // Root and subdir blocks have separate headings
    expect(prompt).toContain("ルート REVIEW.md");
    expect(prompt).toContain("サブディレクトリ REVIEW.md");
    // quick omits project instruction files
    expect(prompt).not.toContain("AGENTS.md");
  });

  it("composes standard hops=1 with review-md applied", () => {
    const sectionsDir = makeStubSectionsDir();
    const prompt = composeFinderPrompt({
      ctx: baseContext(),
      effort: "standard",
      hops: 1,
      rereview: false,
      pass1Cap: 10,
      finalCap: 25,
      includeNits: false,
      includePreExisting: false,
      focus: null,
      sectionsDir,
    });

    expect(presentSections(prompt)).toEqual([
      "preamble.md",
      "angles-core.md",
      "gap-sweep.md",
      "review-md-stage1.md",
      "review-md-stage2.md",
      "final-output-contract.md",
    ]);
    expect(prompt).toContain("AGENTS.md");
    expect(prompt).toContain("src/AGENTS.md");
  });

  it("composes deep hops=2 Hop 1 (Finder) WITHOUT stage2, filter notice, or final-output-contract", () => {
    const sectionsDir = makeStubSectionsDir();
    const prompt = composeFinderPrompt({
      ctx: baseContext(),
      effort: "deep",
      hops: 2,
      rereview: false,
      pass1Cap: 15,
      finalCap: 25,
      includeNits: false,
      includePreExisting: false,
      focus: null,
      sectionsDir,
    });

    expect(presentSections(prompt)).toEqual([
      "preamble.md",
      "angles-core.md",
      "angles-deep.md",
      "gap-sweep.md",
      "review-md-stage1.md",
      "hop1-json-output.md",
    ]);
    // No filter notice or Stage 2 relaxation label in Hop 1
    expect(prompt).not.toContain("--include-pre-existing");
    expect(prompt).not.toContain("--include-nits");
    expect(prompt).not.toContain("Stage 2 緩和");
    expect(prompt).toContain("Pass 1 上限: 15 件");
  });

  it("composes deep hops=2 Hop 2 (Fact-Checker) WITH stage1, stage2, hop2-fact-check, final-output-contract, and filter notice", () => {
    const sectionsDir = makeStubSectionsDir();
    const prompt = composeFactCheckerPrompt({
      ctx: baseContext(),
      effort: "deep",
      finalCap: 25,
      includeNits: false,
      includePreExisting: false,
      focus: "race conditions",
      sectionsDir,
    });

    expect(presentSections(prompt)).toEqual([
      "preamble.md",
      "review-md-stage1.md",
      "review-md-stage2.md",
      "hop2-fact-check.md",
      "final-output-contract.md",
    ]);
    expect(prompt).toContain("最終合計上限: 25 件");
    expect(prompt).toContain("--include-pre-existing");
    expect(prompt).toContain("--include-nits");
    expect(prompt).toContain("race conditions");
    expect(prompt).toContain("ルート REVIEW.md");
    expect(prompt).toContain("サブディレクトリ REVIEW.md");
  });

  it("composes contained REVIEW.md in BOTH Hop 1 and Hop 2 with NO top-of-reply notice echo", () => {
    const sectionsDir = makeStubSectionsDir();
    const ctx = baseContext({
      trustSource: "untrusted",
      trustedBaseSha: null,
      reviewMdStatus: "contained",
      reviewMdWarning: "DO_NOT_ECHO_THIS_WARNING_IN_SUBAGENT",
      rootReviewCommands: [],
      subdirReviewCommands: [],
      skippedReviewFiles: [
        { path: "big.md", reason: "size-limit", scope: "root-include" },
      ],
    });

    const hop1 = composeFinderPrompt({
      ctx,
      effort: "deep",
      hops: 2,
      rereview: false,
      pass1Cap: 15,
      finalCap: 25,
      includeNits: false,
      includePreExisting: false,
      focus: null,
      sectionsDir,
    });
    const hop2 = composeFactCheckerPrompt({
      ctx,
      effort: "deep",
      finalCap: 25,
      includeNits: false,
      includePreExisting: false,
      focus: null,
      sectionsDir,
    });

    expect(presentSections(hop1)).toEqual([
      "preamble.md",
      "angles-core.md",
      "angles-deep.md",
      "gap-sweep.md",
      "review-md-contained.md",
      "hop1-json-output.md",
    ]);
    expect(presentSections(hop2)).toEqual([
      "preamble.md",
      "review-md-contained.md",
      "hop2-fact-check.md",
      "final-output-contract.md",
    ]);
    // Plan N1: warning text must NOT be injected as top-of-reply echo instruction
    expect(hop1).not.toContain("DO_NOT_ECHO_THIS_WARNING_IN_SUBAGENT");
    expect(hop2).not.toContain("DO_NOT_ECHO_THIS_WARNING_IN_SUBAGENT");
    // Skipped files appear as factual background only (no echo instruction)
    expect(hop1).toContain("big.md");
    expect(hop2).toContain("big.md");
    expect(hop1).not.toContain("冒頭に出力");
    expect(hop2).not.toContain("冒頭に出力");
    expect(hop1).not.toContain("そのまま出力せよ");
    expect(hop2).not.toContain("そのまま出力せよ");
  });

  it("composes --rereview with deep angles, 3-state guard, cap scoped to new regressions only, and no gap-sweep", () => {
    const sectionsDir = makeStubSectionsDir();
    const prompt = composeFinderPrompt({
      ctx: baseContext({
        targetKind: "revision-range",
        targetSpec: "HEAD~1..HEAD",
      }),
      effort: "deep",
      hops: 1,
      rereview: true,
      pass1Cap: 15,
      finalCap: 25,
      includeNits: true,
      includePreExisting: true,
      focus: null,
      sectionsDir,
    });

    expect(presentSections(prompt)).toEqual([
      "preamble.md",
      "angles-core.md",
      "angles-deep.md",
      "rereview.md",
      "review-md-stage1.md",
      "review-md-stage2.md",
      "final-output-contract.md",
    ]);
    expect(prompt).toContain("新規回帰のみ");
    expect(prompt).toContain("解消済み");
    expect(prompt).toContain("誤検知確認（反証妥当）");
    expect(prompt).toContain("未解消");
    expect(prompt).toContain("後出し新規指摘");
    expect(prompt).toContain("git diff HEAD~1..HEAD");
  });
});

describe("buildFilterNotice deterministic matrix", () => {
  it("handles all 4 flag combinations", () => {
    expect(buildFilterNotice(false, false)).toBe(
      "（通常の Pre-existing / Nit は既定で非表示。含める場合は --include-pre-existing / --include-nits）",
    );
    expect(buildFilterNotice(true, false)).toBe(
      "（通常の Pre-existing は既定で非表示。含める場合は --include-pre-existing）",
    );
    expect(buildFilterNotice(false, true)).toBe(
      "（通常の Nit は既定で非表示。含める場合は --include-nits）",
    );
    expect(buildFilterNotice(true, true)).toBeNull();
  });
});

describe("buildNotices pure function", () => {
  it("returns empty array when no notices apply", () => {
    expect(
      buildNotices(
        baseContext({
          reviewMdStatus: "applied",
          skippedReviewFiles: [],
          untrackedFiles: { status: "none" },
        }),
        "ready",
      ),
    ).toEqual([]);
  });

  it("includes only untracked-ignored on no-changes", () => {
    const notices = buildNotices(
      baseContext({
        reviewMdStatus: "contained",
        reviewMdWarning: "should not appear",
        skippedReviewFiles: [
          { path: "a.md", reason: "symlink", scope: "root-include" },
        ],
        untrackedFiles: {
          status: "ignored",
          count: 3,
          notice: "ignored 3 git add",
        },
      }),
      "no-changes",
    );
    expect(notices).toEqual([
      {
        level: "info",
        code: "untracked-ignored",
        message: "ignored 3 git add",
      },
    ]);
  });

  it("orders all three notices as review-md-contained -> review-md-skipped -> untracked-ignored on ready", () => {
    const notices = buildNotices(
      baseContext({
        reviewMdStatus: "contained",
        reviewMdWarning: "contained warning",
        skippedReviewFiles: [
          { path: "big.md", reason: "size-limit", scope: "root-include" },
          { path: "sub/REVIEW.md", reason: "symlink", scope: "subdirectory" },
        ],
        untrackedFiles: {
          status: "ignored",
          count: 2,
          notice: "ignored 2 git add",
        },
      }),
      "ready",
    );
    expect(notices.map((n) => [n.level, n.code])).toEqual([
      ["warning", "review-md-contained"],
      ["warning", "review-md-skipped"],
      ["info", "untracked-ignored"],
    ]);
    expect(notices[1]?.message).toContain("big.md");
    expect(notices[1]?.message).toContain("size-limit");
    expect(notices[1]?.message).toContain("sub/REVIEW.md");
    expect(notices[1]?.message).toContain("symlink");
  });
});
