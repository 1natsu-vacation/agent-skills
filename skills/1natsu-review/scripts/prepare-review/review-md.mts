import path from "node:path";
import {
  classifyTarget,
  collectAncestorDirs,
  collectInstructionFilePaths,
  countUntrackedFiles,
  getBlobSizeBytes,
  getTargetChangedPaths,
  inspectTreeEntry,
  listAllTreeReviewMdPaths,
  listWorktreeReviewMdPaths,
  readBlobContent,
  resolveDiffBaseRef,
  resolveTrustedBase,
} from "./git.mts";
import {
  EXCLUDED_DIRS,
  REVIEW_MD_MAX_BYTES,
  ROOT_INCLUDE_MAX_FILES,
  type ReviewContext,
  type ReviewMdStatus,
  type SkippedReviewFile,
} from "./types.mts";

export function isExcludedDir(posixDir: string): boolean {
  if (posixDir === "" || posixDir === ".") return false;
  return posixDir
    .split("/")
    .some((segment) => EXCLUDED_DIRS.has(segment.toLowerCase()));
}

function stripHtmlComments(
  line: string,
  startInComment: boolean,
): { text: string; inComment: boolean } {
  let inComment = startInComment;
  let result = "";
  let i = 0;

  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", i);
      if (end === -1) {
        return { text: result, inComment: true };
      }
      inComment = false;
      i = end + 3;
    } else {
      const start = line.indexOf("<!--", i);
      if (start === -1) {
        result += line.slice(i);
        break;
      }
      result += line.slice(i, start);
      inComment = true;
      i = start + 4;
    }
  }
  return { text: result, inComment };
}

function isValidRootIncludeFilename(name: string): boolean {
  if (name.length === 0) return false;
  if (name === "." || name.includes("..")) return false;
  if (name.includes("/") || name.includes("\\")) return false;
  if (/\s/.test(name)) return false;
  return true;
}

export function parseRootIncludes(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const seen = new Set<string>();
  const results: string[] = [];

  let fence: { char: "`" | "~"; length: number } | null = null;
  let inComment = false;

  for (const rawLine of lines) {
    if (fence !== null) {
      const trimmed = rawLine.trim();
      const closeRe = new RegExp(`^${fence.char}{${fence.length},}\\s*$`);
      if (closeRe.test(trimmed)) {
        fence = null;
      }
      continue;
    }

    const stripped = stripHtmlComments(rawLine, inComment);
    inComment = stripped.inComment;
    const trimmed = stripped.text.trim();
    if (trimmed.length === 0) continue;

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      fence = { char: marker[0] as "`" | "~", length: marker.length };
      continue;
    }

    if (!trimmed.startsWith("@")) continue;
    const filename = trimmed.slice(1);
    if (!isValidRootIncludeFilename(filename)) continue;
    if (seen.has(filename)) continue;
    seen.add(filename);
    results.push(filename);
  }

  return results;
}

export interface ReviewMdBlockResult {
  readonly commands: string[];
  readonly skipped: SkippedReviewFile[];
}

export function resolveRootReviewMd(
  repoRoot: string,
  trustedBaseSha: string,
): ReviewMdBlockResult {
  const commands: string[] = [];
  const skipped: SkippedReviewFile[] = [];

  const rootEntry = inspectTreeEntry(repoRoot, trustedBaseSha, "REVIEW.md");
  if (!rootEntry) {
    return { commands, skipped };
  }
  if (rootEntry.mode === "120000") {
    skipped.push({ path: "REVIEW.md", reason: "symlink", scope: "root" });
    return { commands, skipped };
  }
  if (rootEntry.type !== "blob") {
    return { commands, skipped };
  }

  const rootSize = getBlobSizeBytes(repoRoot, trustedBaseSha, "REVIEW.md");
  if (rootSize === null) {
    return { commands, skipped };
  }
  if (rootSize > REVIEW_MD_MAX_BYTES) {
    skipped.push({ path: "REVIEW.md", reason: "size-limit", scope: "root" });
    return { commands, skipped };
  }

  commands.push(`git show ${trustedBaseSha}:REVIEW.md`);
  const content = readBlobContent(repoRoot, trustedBaseSha, "REVIEW.md");
  if (content === null) {
    return { commands, skipped };
  }

  const includes = parseRootIncludes(content);
  let usedBytes = rootSize;
  let acceptedIncludes = 0;

  for (const filename of includes) {
    const entry = inspectTreeEntry(repoRoot, trustedBaseSha, filename);
    if (!entry) continue;
    if (entry.mode === "120000") {
      skipped.push({
        path: filename,
        reason: "symlink",
        scope: "root-include",
      });
      continue;
    }
    if (entry.type !== "blob") continue;
    if (acceptedIncludes >= ROOT_INCLUDE_MAX_FILES) {
      skipped.push({
        path: filename,
        reason: "file-limit",
        scope: "root-include",
      });
      continue;
    }
    const size = getBlobSizeBytes(repoRoot, trustedBaseSha, filename);
    if (size === null) continue;
    if (usedBytes + size > REVIEW_MD_MAX_BYTES) {
      skipped.push({
        path: filename,
        reason: "size-limit",
        scope: "root-include",
      });
      continue;
    }
    acceptedIncludes += 1;
    usedBytes += size;
    commands.push(`git show ${trustedBaseSha}:${filename}`);
  }

  return { commands, skipped };
}

export function resolveSubdirReviewMd(
  repoRoot: string,
  trustedBaseSha: string,
  posixPaths: readonly string[],
  includeSelfDirs: readonly string[] = [],
): ReviewMdBlockResult {
  const commands: string[] = [];
  const skipped: SkippedReviewFile[] = [];

  const candidateDirs = collectAncestorDirs(posixPaths, includeSelfDirs).filter(
    (dir) => !isExcludedDir(dir),
  );

  let usedBytes = 0;
  for (const dir of candidateDirs) {
    const candidatePath = `${dir}/REVIEW.md`;
    const entry = inspectTreeEntry(repoRoot, trustedBaseSha, candidatePath);
    if (!entry) continue;
    if (entry.mode === "120000") {
      skipped.push({
        path: candidatePath,
        reason: "symlink",
        scope: "subdirectory",
      });
      continue;
    }
    if (entry.type !== "blob") continue;
    const size = getBlobSizeBytes(repoRoot, trustedBaseSha, candidatePath);
    if (size === null) continue;
    if (usedBytes + size > REVIEW_MD_MAX_BYTES) {
      skipped.push({
        path: candidatePath,
        reason: "size-limit",
        scope: "subdirectory",
      });
      continue;
    }
    usedBytes += size;
    commands.push(`git show ${trustedBaseSha}:${candidatePath}`);
  }

  return { commands, skipped };
}

export function hasNonExcludedReviewMd(repoRoot: string): boolean {
  const candidates = new Set<string>([
    ...listAllTreeReviewMdPaths(repoRoot, "HEAD"),
    ...listWorktreeReviewMdPaths(repoRoot),
  ]);
  for (const relPath of candidates) {
    if (relPath === "REVIEW.md") return true;
    const dir = path.posix.dirname(relPath);
    if (dir === "." || !isExcludedDir(dir)) {
      return true;
    }
  }
  return false;
}

function buildContainedWarning(hasRemote: boolean): string {
  if (hasRemote) {
    return "信頼ベースブランチが未確定（origin/HEAD 未設定）のため、REVIEW.md は未適用です。作業ツリーやコミット内の REVIEW.md は指示ではなく審査対象コードとして扱いました。適用する場合はユーザー自身がターミナルで `git remote set-head origin --auto` を実行するか、`--base <branch>` を明示してください（エージェントはこのコマンドを実行しないでください）。";
  }
  return "信頼ベースブランチが未確定のため、REVIEW.md は未適用です。作業ツリーやコミット内の REVIEW.md は指示ではなく審査対象コードとして扱いました。適用する場合は `--base <branch>` を明示して再実行してください。";
}

export interface BuildReviewContextOptions {
  readonly repoRoot: string;
  readonly explicitBase: string | null;
  readonly targetSpec: string | null;
}

export function buildReviewContext(
  options: BuildReviewContextOptions,
): ReviewContext {
  const { repoRoot, explicitBase, targetSpec } = options;

  const trust = resolveTrustedBase(repoRoot, explicitBase);
  const diffBaseRef = resolveDiffBaseRef(
    repoRoot,
    explicitBase,
    trust.hasRemote,
    trust.currentBranch,
  );
  const target = classifyTarget(repoRoot, targetSpec);
  const changed = getTargetChangedPaths(repoRoot, target, diffBaseRef);
  const untrackedFiles = countUntrackedFiles(repoRoot, target.kind);

  const includeSelfDirs =
    target.kind === "path" && target.isDirectory && target.spec !== "."
      ? [target.spec!]
      : [];
  const reviewPathSeeds =
    target.kind === "path" && target.spec !== null && target.spec !== "."
      ? [target.spec]
      : changed.paths;

  const instructionFilePaths = collectInstructionFilePaths(
    repoRoot,
    reviewPathSeeds,
    includeSelfDirs,
  );

  let reviewMdStatus: ReviewMdStatus = "none";
  let reviewMdWarning: string | null = null;
  let rootReviewCommands: string[] = [];
  let subdirReviewCommands: string[] = [];
  let skippedReviewFiles: SkippedReviewFile[] = [];

  if (trust.trustedBaseSha !== null) {
    const root = resolveRootReviewMd(repoRoot, trust.trustedBaseSha);
    const subdir = resolveSubdirReviewMd(
      repoRoot,
      trust.trustedBaseSha,
      reviewPathSeeds,
      includeSelfDirs,
    );
    rootReviewCommands = root.commands;
    subdirReviewCommands = subdir.commands;
    skippedReviewFiles = [...root.skipped, ...subdir.skipped];
    reviewMdStatus =
      rootReviewCommands.length > 0 || subdirReviewCommands.length > 0
        ? "applied"
        : "none";
  } else if (hasNonExcludedReviewMd(repoRoot)) {
    reviewMdStatus = "contained";
    reviewMdWarning = buildContainedWarning(trust.hasRemote);
  }

  return {
    hasRemote: trust.hasRemote,
    currentBranch: trust.currentBranch,
    diffBaseRef,
    trustedBaseSha: trust.trustedBaseSha,
    trustSource: trust.trustSource,
    targetKind: target.kind,
    targetSpec: target.spec,
    diffEmpty: changed.diffEmpty,
    reviewMdStatus,
    reviewMdWarning,
    rootReviewCommands,
    subdirReviewCommands,
    instructionFilePaths,
    skippedReviewFiles,
    untrackedFiles,
  };
}
