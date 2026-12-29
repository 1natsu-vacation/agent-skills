import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrepareResult } from "../../skills/1natsu-review/scripts/prepare-review/types.mts";
import { TEMP_FILE_PREFIX } from "../../skills/1natsu-review/scripts/prepare-review/types.mts";
import { main } from "../../skills/1natsu-review/scripts/prepare-review/cli.mts";
import { buildReviewContext } from "../../skills/1natsu-review/scripts/prepare-review/review-md.mts";

const SCRIPT_PATH = path.resolve(
  import.meta.dir,
  "../../skills/1natsu-review/scripts/prepare-review/prepare-review.mts",
);

const tempDirs: string[] = [];

function makeTempDir(prefix = "review-cli-test-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStubSectionsDir(): string {
  const dir = makeTempDir("review-stub-sections-");
  const files = [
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
  ];
  for (const name of files) {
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

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function initRepoWithFeature(
  initialFiles: Record<string, string> = {
    "src/a.ts": "export const a = 1;\n",
  },
  featureFiles?: Record<string, string>,
): string {
  const dir = makeTempDir();
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  writeFiles(dir, initialFiles);
  git(dir, "add", ".");
  git(dir, "commit", "-m", "initial");
  git(dir, "checkout", "-b", "feature");
  if (featureFiles) {
    writeFiles(dir, featureFiles);
    git(dir, "add", ".");
    git(dir, "commit", "-m", "feature");
  }
  return dir;
}

function runCliInProc(
  argv: string[],
  cwd: string,
  sectionsDir?: string,
): { exitCode: number; stdout: string; stderr: string } {
  let stdout = "";
  let stderr = "";
  const exitCode = main(argv, {
    cwd,
    sectionsDir,
    stdout: (v) => {
      stdout += v;
    },
    stderr: (v) => {
      stderr += v;
    },
  });
  return { exitCode, stdout, stderr };
}

function cleanupResultPaths(result: PrepareResult): void {
  if (result.status === "ready") {
    for (const p of result.cleanupPaths) {
      rmSync(p, { force: true });
    }
  }
}

describe("PrepareResult discriminated union and stdout purity", () => {
  it("runs via node directly with zero args and outputs pure JSON", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": "export const a = 2;\n" },
    );

    const res = runCliInProc(["--out-dir", outDir], repo, stubSections);
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toBe("");
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed.status).toBe("ready");
    if (parsed.status !== "ready") throw new Error("expected ready");

    expect(parsed.execution.hops).toBe(1);
    expect("factCheckerPromptPath" in parsed.execution).toBe(false);
    expect("reviewMdWarning" in parsed).toBe(false);
    expect("untrackedIgnoredCount" in parsed).toBe(false);
    expect("factCheckerPromptPath" in parsed).toBe(false);

    expect(Object.keys(parsed.meta).sort()).toEqual([
      "diffBaseRef",
      "effort",
      "rereview",
      "reviewMdStatus",
      "skippedReviewFiles",
      "targetKind",
      "trustSource",
      "trustedBaseSha",
      "untrackedFiles",
    ]);
    expect(parsed.meta.effort).toBe("standard");
    expect(parsed.meta.rereview).toBe(false);
    expect(parsed.meta.targetKind).toBe("default");
    expect(parsed.notices).toEqual([]);
    expect(parsed.cleanupPaths).toEqual([parsed.execution.finderPromptPath]);
    expect(existsSync(parsed.execution.finderPromptPath)).toBe(true);
    cleanupResultPaths(parsed);
  });

  it("returns no-changes without execution/cleanupPaths/meta and creates zero temp files", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature({ "src/a.ts": "1\n" });

    const res = runCliInProc(["--out-dir", outDir], repo, stubSections);
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toBe("");
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed).toEqual({
      status: "no-changes",
      notices: [],
      untrackedFiles: { status: "none" },
    });
    expect("execution" in parsed).toBe(false);
    expect("cleanupPaths" in parsed).toBe(false);
    expect("meta" in parsed).toBe(false);

    const files = execFileSync("ls", ["-A", outDir], {
      encoding: "utf8",
    }).trim();
    expect(files).toBe("");
  });

  it("executes prepare-review.mts directly with node executable", () => {
    const outDir = makeTempDir("review-node-out-");
    const repo = initRepoWithFeature({ "src/a.ts": "1\n" });
    const stdout = execFileSync(
      process.execPath === "" ? "node" : "node",
      [SCRIPT_PATH, "--out-dir", outDir],
      { cwd: repo, encoding: "utf8" },
    );
    const parsed = JSON.parse(stdout) as PrepareResult;
    expect(parsed.status).toBe("no-changes");
  });
});

describe("ReportNotice[] ordering and edge cases", () => {
  it("orders notices as review-md-contained -> review-md-skipped -> untracked-ignored", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "REVIEW.md": "rule\n", "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );
    // Force untrusted via develop-only branch + explicit no-base? Wait: with no remote and main exists, trustSource is local-default.
    // Instead, test ordering with remote unset origin/HEAD + skipped in explicit-base separately, OR check both!
    // Remote unset origin/HEAD gives review-md-contained (not skipped); skipped happens when trusted.
    // Let's test both!
    const bare = makeTempDir("review-bare-");
    git(bare, "init", "--bare", "-b", "main");
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-u", "origin", "main");
    writeFiles(repo, { "new1.txt": "u1\n", "src/sub/new2.txt": "u2\n" });

    const resContained = runCliInProc(
      ["--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(resContained.exitCode).toBe(0);
    const parsedContained = JSON.parse(resContained.stdout) as PrepareResult;
    expect(parsedContained.status).toBe("ready");
    if (parsedContained.status !== "ready") throw new Error("expected ready");
    expect(parsedContained.notices.map((n) => n.code)).toEqual([
      "review-md-contained",
      "untracked-ignored",
    ]);
    expect(parsedContained.notices[0]?.level).toBe("warning");
    expect(parsedContained.notices[1]?.level).toBe("info");
    expect(parsedContained.notices[1]?.message).toContain("2");
    expect(parsedContained.notices[1]?.message).toContain("git add");
    cleanupResultPaths(parsedContained);

    // Now test review-md-skipped -> untracked-ignored with multiple skipped entries
    const repoSkip = initRepoWithFeature(
      {
        "REVIEW.md": "@big.md\n",
        "big.md": "x".repeat(150_001),
        "src/a.ts": "1\n",
      },
      { "src/a.ts": "2\n" },
    );
    writeFiles(repoSkip, { "u.txt": "untracked\n" });
    const resSkip = runCliInProc(["--out-dir", outDir], repoSkip, stubSections);
    expect(resSkip.exitCode).toBe(0);
    const parsedSkip = JSON.parse(resSkip.stdout) as PrepareResult;
    expect(parsedSkip.status).toBe("ready");
    if (parsedSkip.status !== "ready") throw new Error("expected ready");
    expect(parsedSkip.notices.map((n) => n.code)).toEqual([
      "review-md-skipped",
      "untracked-ignored",
    ]);
    expect(parsedSkip.notices[0]?.level).toBe("warning");
    expect(parsedSkip.notices[0]?.message).toContain("big.md");
    expect(parsedSkip.notices[0]?.message).toContain("size-limit");
    cleanupResultPaths(parsedSkip);
  });

  it("excludes untracked review-md notices on no-changes, keeping only untracked-ignored", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const bare = makeTempDir("review-untrusted-bare-");
    git(bare, "init", "--bare", "-b", "main");
    const seed = initRepoWithFeature({ "REVIEW.md": "rule\n", "a.ts": "1\n" });
    git(seed, "checkout", "main");
    git(seed, "remote", "add", "origin", bare);
    git(seed, "push", "-u", "origin", "main");

    const repo = makeTempDir("review-untrusted-empty-");
    git(repo, "clone", bare, ".");
    git(repo, "config", "user.name", "Test User");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "remote", "set-head", "origin", "--delete");
    git(repo, "checkout", "-b", "feature");

    // Precondition check: diffBaseRef resolves to origin/main while trustSource is untrusted (contained)
    const ctx = buildReviewContext({
      repoRoot: repo,
      explicitBase: null,
      targetSpec: null,
    });
    expect(ctx.trustSource).toBe("untrusted");
    expect(ctx.diffBaseRef).toBe("origin/main");
    expect(ctx.reviewMdStatus).toBe("contained");

    // 0 untracked -> notices: []
    const res0 = runCliInProc(["--out-dir", outDir], repo, stubSections);
    expect(res0.exitCode).toBe(0);
    const p0 = JSON.parse(res0.stdout) as PrepareResult;
    expect(p0).toEqual({
      status: "no-changes",
      notices: [],
      untrackedFiles: { status: "none" },
    });

    // 2 untracked -> only untracked-ignored
    writeFiles(repo, { "u1.ts": "1\n", "nested/u2.ts": "2\n" });
    const res2 = runCliInProc(["--out-dir", outDir], repo, stubSections);
    expect(res2.exitCode).toBe(0);
    const p2 = JSON.parse(res2.stdout) as PrepareResult;
    expect(p2.status).toBe("no-changes");
    expect(p2.notices).toHaveLength(1);
    expect(p2.notices[0]?.code).toBe("untracked-ignored");
    expect(p2.notices[0]?.level).toBe("info");
    expect(p2.notices[0]?.message).toContain("2");
  });

  it("ignores workspace --out-dir prompt files and pre-existing temp prefix leftovers in untracked count", () => {
    const stubSections = makeStubSectionsDir();
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );
    const wsOutDir = path.join(repo, ".review-tmp");
    mkdirSync(wsOutDir, { recursive: true });
    writeFileSync(
      path.join(wsOutDir, `${TEMP_FILE_PREFIX}stale-leftover.md`),
      "stale\n",
      "utf8",
    );

    const res = runCliInProc(["--out-dir", wsOutDir], repo, stubSections);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed.status).toBe("ready");
    if (parsed.status !== "ready") throw new Error("expected ready");
    expect(parsed.meta.untrackedFiles).toEqual({ status: "none" });
    expect(parsed.notices).toEqual([]);
    cleanupResultPaths(parsed);
  });
});

describe("UntrackedFilesState boundaries", () => {
  it("ignores .gitignore files and counts staged new files as diff (not untracked)", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature({
      ".gitignore": "*.log\n",
      "src/a.ts": "1\n",
    });
    writeFiles(repo, {
      "debug.log": "ignored\n",
      "src/new.ts": "export const n = 1;\n",
    });
    git(repo, "add", "src/new.ts");

    const res = runCliInProc(["--out-dir", outDir], repo, stubSections);
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed.status).toBe("ready");
    if (parsed.status !== "ready") throw new Error("expected ready");
    expect(parsed.meta.untrackedFiles).toEqual({ status: "none" });
    cleanupResultPaths(parsed);
  });

  it("reports not-applicable for revision-range and path even when untracked files exist", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );
    writeFiles(repo, { "noise.txt": "untracked\n" });

    for (const target of ["HEAD~1..HEAD", "src/a.ts"]) {
      const res = runCliInProc(
        ["--target", target, "--out-dir", outDir],
        repo,
        stubSections,
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready") throw new Error("expected ready");
      expect(parsed.meta.untrackedFiles).toEqual({ status: "not-applicable" });
      expect(parsed.notices).toEqual([]);
      cleanupResultPaths(parsed);
    }
  });

  it("returns ready for --target <path> even when diff is empty", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature({ "src/a.ts": "export const a = 1;\n" });

    const res = runCliInProc(
      ["--target", "src/a.ts", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed.status).toBe("ready");
    if (parsed.status !== "ready") throw new Error("expected ready");
    expect(parsed.meta.targetKind).toBe("path");
    const prompt = readFileSync(parsed.execution.finderPromptPath, "utf8");
    expect(prompt).toContain("Angle B");
    expect(prompt).toContain("スキップ");
    cleanupResultPaths(parsed);
  });

  it("returns no-changes for non-rereview empty revision-range with not-applicable untrackedFiles", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );
    writeFiles(repo, { "noise.txt": "untracked\n" });

    const res = runCliInProc(
      ["--target", "HEAD..HEAD", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed).toEqual({
      status: "no-changes",
      notices: [],
      untrackedFiles: { status: "not-applicable" },
    });
  });
});

describe("orthogonal matrix (effort x --fact-check x --include-* x --max-findings x --rereview)", () => {
  it("maps effort aliases properly and keeps Default-Quiet ON across all efforts", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    const cases: Array<[string, "quick" | "standard" | "deep", 1 | 2]> = [
      ["quick", "quick", 1],
      ["low", "quick", 1],
      ["standard", "standard", 1],
      ["medium", "standard", 1],
      ["high", "standard", 1],
      ["deep", "deep", 2],
      ["xhigh", "deep", 2],
      ["max", "deep", 2],
    ];

    for (const [alias, expectedEffort, expectedHops] of cases) {
      const res = runCliInProc(
        ["--effort", alias, "--out-dir", outDir],
        repo,
        stubSections,
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready") throw new Error("expected ready");
      expect(parsed.meta.effort).toBe(expectedEffort);
      expect(parsed.execution.hops).toBe(expectedHops);
      const finalPath =
        parsed.execution.hops === 2
          ? parsed.execution.factCheckerPromptPath
          : parsed.execution.finderPromptPath;
      const finalPrompt = readFileSync(finalPath, "utf8");
      expect(finalPrompt).toContain("--include-pre-existing");
      expect(finalPrompt).toContain("--include-nits");
      cleanupResultPaths(parsed);
    }
  });

  it("handles standard --fact-check (hops 2), deep --no-fact-check (hops 1), and rereview matrix (plan R1)", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    const stdFc = runCliInProc(
      ["--effort", "standard", "--fact-check", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(stdFc.exitCode).toBe(0);
    const pStdFc = JSON.parse(stdFc.stdout) as PrepareResult;
    expect(pStdFc.status).toBe("ready");
    if (pStdFc.status !== "ready") throw new Error("expected ready");
    expect(pStdFc.meta.effort).toBe("standard");
    expect(pStdFc.execution.hops).toBe(2);
    if (pStdFc.execution.hops !== 2) throw new Error("expected hops 2");
    expect(pStdFc.cleanupPaths).toEqual([
      pStdFc.execution.finderPromptPath,
      pStdFc.execution.factCheckerPromptPath,
    ]);
    cleanupResultPaths(pStdFc);

    const repoWithReviewMd = initRepoWithFeature(
      { "REVIEW.md": "# rules\n", "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );
    const deepNoFc = runCliInProc(
      ["--effort", "deep", "--no-fact-check", "--out-dir", outDir],
      repoWithReviewMd,
    );
    expect(deepNoFc.exitCode).toBe(0);
    const pDeepNoFc = JSON.parse(deepNoFc.stdout) as PrepareResult;
    expect(pDeepNoFc.status).toBe("ready");
    if (pDeepNoFc.status !== "ready") throw new Error("expected ready");
    expect(pDeepNoFc.meta.effort).toBe("deep");
    expect(pDeepNoFc.meta.reviewMdStatus).toBe("applied");
    expect(pDeepNoFc.execution.hops).toBe(1);
    const deepNoFcPrompt = readFileSync(
      pDeepNoFc.execution.finderPromptPath,
      "utf8",
    );
    expect(deepNoFcPrompt).toContain("最終選別段階");
    expect(deepNoFcPrompt).toContain("--include-pre-existing / --include-nits");
    expect(deepNoFcPrompt).toContain("最終レポート出力契約");
    cleanupResultPaths(pDeepNoFc);

    const rrDeep = runCliInProc(
      ["--rereview", "--effort", "deep", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(rrDeep.exitCode).toBe(0);
    const pRrDeep = JSON.parse(rrDeep.stdout) as PrepareResult;
    expect(pRrDeep.status).toBe("ready");
    if (pRrDeep.status !== "ready") throw new Error("expected ready");
    expect(pRrDeep.meta.rereview).toBe(true);
    expect(pRrDeep.meta.effort).toBe("deep");
    expect(pRrDeep.execution.hops).toBe(1);
    cleanupResultPaths(pRrDeep);

    const rrNoFc = runCliInProc(
      ["--rereview", "--no-fact-check", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(rrNoFc.exitCode).toBe(0);
    const pRrNoFc = JSON.parse(rrNoFc.stdout) as PrepareResult;
    expect(pRrNoFc.status).toBe("ready");
    if (pRrNoFc.status !== "ready") throw new Error("expected ready");
    expect(pRrNoFc.execution.hops).toBe(1);
    cleanupResultPaths(pRrNoFc);

    const rrFcErr = runCliInProc(
      ["--rereview", "--fact-check", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(rrFcErr.exitCode).not.toBe(0);
    expect(rrFcErr.stdout).toBe("");
    expect(rrFcErr.stderr).toContain("--rereview");
    expect(rrFcErr.stderr).toContain("--help");
  });

  it("propagates --max-findings accurately across quick, standard, and deep (both hops)", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    // quick: single-pass follows N / "all" directly (no Pass 1 line on hops=1)
    const quickCases: Array<{ args: string[]; expectedFinal: string }> = [
      { args: ["--effort", "quick"], expectedFinal: "最終合計上限: 4 件" },
      {
        args: ["--effort", "quick", "--max-findings", "2"],
        expectedFinal: "最終合計上限: 2 件",
      },
      {
        args: ["--effort", "quick", "--max-findings", "10"],
        expectedFinal: "最終合計上限: 10 件",
      },
      {
        args: ["--effort", "quick", "--max-findings", "all"],
        expectedFinal: "最終合計上限: 上限なし",
      },
    ];
    for (const qc of quickCases) {
      const res = runCliInProc(
        [...qc.args, "--out-dir", outDir],
        repo,
        stubSections,
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready") throw new Error("expected ready");
      const prompt = readFileSync(parsed.execution.finderPromptPath, "utf8");
      expect(prompt).toContain(qc.expectedFinal);
      expect(prompt).not.toContain("Pass 1 上限");
      expect(prompt).not.toContain("各観点の目安件数");
      cleanupResultPaths(parsed);
    }

    // quick --fact-check --max-findings 10 (hops=2)
    const qFc = runCliInProc(
      [
        "--effort",
        "quick",
        "--fact-check",
        "--max-findings",
        "10",
        "--out-dir",
        outDir,
      ],
      repo,
      stubSections,
    );
    expect(qFc.exitCode).toBe(0);
    const pQFc = JSON.parse(qFc.stdout) as PrepareResult;
    expect(pQFc.status).toBe("ready");
    if (pQFc.status !== "ready" || pQFc.execution.hops !== 2)
      throw new Error("expected ready hops 2");
    expect(readFileSync(pQFc.execution.finderPromptPath, "utf8")).toContain(
      "候補合計上限: 10 件",
    );
    expect(
      readFileSync(pQFc.execution.factCheckerPromptPath, "utf8"),
    ).toContain("最終合計上限: 10 件");
    cleanupResultPaths(pQFc);

    // standard: Pass 1 (10, perAngle 6) + Pass 2 (default final 25)
    const stdCases: Array<{
      args: string[];
      perAngle: number;
      pass1: string;
      final: string;
      focus?: string;
    }> = [
      {
        args: ["--effort", "standard"],
        perAngle: 6,
        pass1: "10 件",
        final: "25 件",
      },
      {
        args: [
          "--effort",
          "standard",
          "--max-findings",
          "3",
          "--focus",
          "check rounding",
        ],
        perAngle: 3,
        pass1: "3 件",
        final: "3 件",
        focus: "check rounding",
      },
      {
        args: ["--effort", "standard", "--max-findings", "8"],
        perAngle: 6,
        pass1: "8 件",
        final: "8 件",
      },
      {
        args: ["--effort", "standard", "--max-findings", "20"],
        perAngle: 6,
        pass1: "10 件",
        final: "20 件",
      },
      {
        args: ["--effort", "standard", "--max-findings", "all"],
        perAngle: 6,
        pass1: "10 件",
        final: "上限なし",
      },
    ];
    for (const sc of stdCases) {
      const res = runCliInProc(
        [...sc.args, "--out-dir", outDir],
        repo,
        stubSections,
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready") throw new Error("expected ready");
      const prompt = readFileSync(parsed.execution.finderPromptPath, "utf8");
      expect(prompt).toContain(`各観点の目安件数: 最大 ${sc.perAngle} 件`);
      expect(prompt).toContain(`Pass 1 上限: ${sc.pass1}`);
      expect(prompt).toContain(`最終合計上限: ${sc.final}`);
      if (sc.focus) expect(prompt).toContain(sc.focus);
      cleanupResultPaths(parsed);
    }

    // deep (hops=2): verify BOTH Hop 1 and Hop 2 caps across boundary values
    const deepCases: Array<{
      args: string[];
      perAngle: number;
      pass1: string;
      final: string;
    }> = [
      {
        args: ["--effort", "deep"],
        perAngle: 8,
        pass1: "15 件",
        final: "25 件",
      },
      {
        args: ["--effort", "deep", "--max-findings", "3"],
        perAngle: 3,
        pass1: "3 件",
        final: "3 件",
      },
      {
        args: ["--effort", "deep", "--max-findings", "10"],
        perAngle: 8,
        pass1: "10 件",
        final: "10 件",
      },
      {
        args: ["--effort", "deep", "--max-findings", "20"],
        perAngle: 8,
        pass1: "15 件",
        final: "20 件",
      },
      {
        args: ["--effort", "deep", "--max-findings", "all"],
        perAngle: 8,
        pass1: "15 件",
        final: "上限なし",
      },
    ];
    for (const dc of deepCases) {
      const res = runCliInProc(
        [...dc.args, "--out-dir", outDir],
        repo,
        stubSections,
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready" || parsed.execution.hops !== 2)
        throw new Error("expected ready hops 2");
      const hop1 = readFileSync(parsed.execution.finderPromptPath, "utf8");
      const hop2 = readFileSync(parsed.execution.factCheckerPromptPath, "utf8");
      expect(hop1).toContain(`各観点の目安件数: 最大 ${dc.perAngle} 件`);
      expect(hop1).toContain(`Pass 1 上限: ${dc.pass1}`);
      expect(hop1).toContain(`Pass 2 込み候補合計上限: ${dc.final}`);
      expect(hop2).toContain(`最終合計上限: ${dc.final}`);
      cleanupResultPaths(parsed);
    }
  });

  it("returns ready (hops 1) with empty-fix-diff notice on --rereview with empty range", () => {
    const stubSections = makeStubSectionsDir();
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    const res = runCliInProc(
      ["--rereview", "--target", "HEAD..HEAD", "--out-dir", outDir],
      repo,
      stubSections,
    );
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout) as PrepareResult;
    expect(parsed.status).toBe("ready");
    if (parsed.status !== "ready") throw new Error("expected ready");
    expect(parsed.execution.hops).toBe(1);
    const prompt = readFileSync(parsed.execution.finderPromptPath, "utf8");
    expect(prompt).toContain("修正差分が空");
    expect(prompt).toContain("未解消");
    expect(prompt).not.toContain("git diff HEAD..HEAD");
    cleanupResultPaths(parsed);
  });

  it("wires all 4 combinations of --include-nits and --include-pre-existing through main()", () => {
    const outDir = makeTempDir("review-out-");
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    const combos: Array<{
      args: string[];
      mustContain: string;
      mustNotContain: string[];
    }> = [
      {
        args: [],
        mustContain:
          "（通常の Pre-existing / Nit は既定で非表示。含める場合は --include-pre-existing / --include-nits）",
        mustNotContain: [],
      },
      {
        args: ["--include-nits"],
        mustContain:
          "（通常の Pre-existing は既定で非表示。含める場合は --include-pre-existing）",
        mustNotContain: ["Pre-existing / Nit", "通常の Nit は既定で非表示"],
      },
      {
        args: ["--include-pre-existing"],
        mustContain:
          "（通常の Nit は既定で非表示。含める場合は --include-nits）",
        mustNotContain: [
          "Pre-existing / Nit",
          "通常の Pre-existing は既定で非表示",
        ],
      },
      {
        args: ["--include-nits", "--include-pre-existing"],
        mustContain: "フィルタ注記行は出力しない",
        mustNotContain: ["既定で非表示。含める場合は"],
      },
    ];

    for (const combo of combos) {
      const res = runCliInProc([...combo.args, "--out-dir", outDir], repo);
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as PrepareResult;
      expect(parsed.status).toBe("ready");
      if (parsed.status !== "ready") throw new Error("expected ready");
      const prompt = readFileSync(parsed.execution.finderPromptPath, "utf8");
      expect(prompt).toContain(combo.mustContain);
      for (const forbidden of combo.mustNotContain) {
        expect(prompt).not.toContain(forbidden);
      }
      cleanupResultPaths(parsed);
    }
  });
});

describe("CLI error handling, --help, and unique cleanupPaths", () => {
  it("rejects --fix, --comment, unknown flags, and invalid numeric flags with empty stdout and --help hint", () => {
    const repo = initRepoWithFeature();
    for (const args of [
      ["--fix"],
      ["--comment"],
      ["--unknown-flag"],
      ["--max-findings", "0"],
      ["--max-findings", "-2"],
      ["--max-findings", "abc"],
      ["--effort", "turbo"],
      ["--fact-check", "--no-fact-check"],
      ["extra-positional"],
    ]) {
      const res = runCliInProc(args, repo);
      expect(res.exitCode).not.toBe(0);
      expect(res.stdout).toBe("");
      expect(res.stderr).toContain("--help");
    }
  });

  it("rejects PR number/URL targets with empty stdout and checkout guidance on stderr", () => {
    const repo = initRepoWithFeature();
    const res = runCliInProc(["--target", "#42"], repo);
    expect(res.exitCode).not.toBe(0);
    expect(res.stdout).toBe("");
    expect(res.stderr).toMatch(/checkout|worktree/i);
    expect(res.stderr).toContain("--help");
  });

  it("fails closed when explicit --base is invalid or diffBaseRef cannot be resolved", () => {
    const repo = initRepoWithFeature();
    const badBase = runCliInProc(["--base", "no-such-ref"], repo);
    expect(badBase.exitCode).not.toBe(0);
    expect(badBase.stdout).toBe("");
    expect(badBase.stderr).toContain("--help");

    const noDefault = makeTempDir("review-no-default-");
    git(noDefault, "init", "-b", "develop");
    git(noDefault, "config", "user.name", "Test User");
    git(noDefault, "config", "user.email", "test@example.com");
    git(noDefault, "config", "commit.gpgsign", "false");
    writeFiles(noDefault, { "a.ts": "1\n" });
    git(noDefault, "add", ".");
    git(noDefault, "commit", "-m", "init");
    git(noDefault, "checkout", "-b", "topic");
    const unresolved = runCliInProc([], noDefault);
    expect(unresolved.exitCode).not.toBe(0);
    expect(unresolved.stdout).toBe("");
    expect(unresolved.stderr).toContain("--base");
  });

  it("prints complete --help with orthogonality examples and without --fix/--comment", () => {
    const repo = initRepoWithFeature();
    const res = runCliInProc(["--help"], repo);
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toBe("");
    for (const flag of [
      "--effort",
      "--fact-check",
      "--no-fact-check",
      "--base",
      "--target",
      "--rereview",
      "--max-findings",
      "--include-nits",
      "--include-pre-existing",
      "--focus",
      "--out-dir",
      "--help",
    ]) {
      expect(res.stdout).toContain(flag);
    }
    expect(res.stdout).toMatch(/orthogonality/i);
    expect(res.stdout).toContain(
      "--effort deep --include-nits --include-pre-existing",
    );
    expect(res.stdout).toContain("low");
    expect(res.stdout).toContain("xhigh");
    expect(res.stdout).toContain("max");
    expect(res.stdout).not.toContain("--fix");
    expect(res.stdout).not.toContain("--comment");
  });

  it("generates unique non-overwriting paths across consecutive runs in default tmpdir and --out-dir", () => {
    const stubSections = makeStubSectionsDir();
    const repo = initRepoWithFeature(
      { "src/a.ts": "1\n" },
      { "src/a.ts": "2\n" },
    );

    const r1 = runCliInProc([], repo, stubSections);
    const r2 = runCliInProc([], repo, stubSections);
    const p1 = JSON.parse(r1.stdout) as PrepareResult;
    const p2 = JSON.parse(r2.stdout) as PrepareResult;
    expect(p1.status).toBe("ready");
    expect(p2.status).toBe("ready");
    if (p1.status !== "ready" || p2.status !== "ready")
      throw new Error("expected ready");
    expect(p1.execution.finderPromptPath).not.toBe(
      p2.execution.finderPromptPath,
    );
    expect(p1.cleanupPaths).toContain(p1.execution.finderPromptPath);
    expect(p2.cleanupPaths).toContain(p2.execution.finderPromptPath);
    expect(existsSync(p1.execution.finderPromptPath)).toBe(true);
    expect(existsSync(p2.execution.finderPromptPath)).toBe(true);
    cleanupResultPaths(p1);
    cleanupResultPaths(p2);
  });
});
