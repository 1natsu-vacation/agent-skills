import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export interface SkillDirDiscovery {
  /** Directory names under skills/ matching 1natsu-* */
  distributedSkills: string[];
  /** Non-hidden, non-workspace directory names under skills/ missing the 1natsu- prefix */
  unexpectedSkillDirs: string[];
  /** Repo-managed directory names under .agents/skills/ */
  internalSkills: string[];
}

/**
 * Strip unescaped trailing ASCII spaces per Git's .gitignore specification.
 * Leading whitespace is preserved because Git treats it as part of the pattern.
 */
function stripTrailingUnescapedSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === "\\"; i--) {
      backslashes++;
    }
    if (backslashes % 2 === 1) {
      break;
    }
    end--;
  }
  return line.slice(0, end);
}

/**
 * Read active (non-blank, non-comment) patterns from `.gitignore`,
 * preserving leading whitespace per Git's gitignore rules.
 * Returns null if `.gitignore` does not exist.
 */
export function readGitignorePatterns(rootDir: string): string[] | null {
  const gitignorePath = path.join(rootDir, ".gitignore");
  if (!existsSync(gitignorePath)) return null;

  const rawLines = readFileSync(gitignorePath, "utf8").split(/\r?\n/);
  const patterns: string[] = [];

  for (const rawLine of rawLines) {
    if (rawLine.startsWith("#")) continue;
    const pattern = stripTrailingUnescapedSpaces(rawLine);
    if (pattern.length === 0) continue;
    patterns.push(pattern);
  }

  return patterns;
}

function normalizeLeadingSlash(pattern: string): string {
  return pattern.startsWith("/") ? pattern.slice(1) : pattern;
}

/**
 * Parse .gitignore to determine whether .agents/skills/* is ignored by default
 * and, if so, which subdirectories are effectively un-ignored via `!.agents/skills/<name>/`.
 */
function parseInternalSkillsAllowFromGitignore(
  rootDir: string,
): Set<string> | null {
  const patterns = readGitignorePatterns(rootDir);
  if (!patterns) return null;

  let ignoresAll = false;
  const unignored = new Set<string>();

  for (const line of patterns) {
    const normalized = normalizeLeadingSlash(line);
    if (
      normalized === ".agents/skills/*" ||
      normalized === ".agents/skills/**" ||
      normalized === "*" ||
      normalized === "**"
    ) {
      if (normalized === ".agents/skills/*") {
        ignoresAll = true;
      }
      unignored.clear();
      continue;
    }

    const exemptMatch = line.match(/^!\/?\.agents\/skills\/([^/]+)\/?$/);
    if (exemptMatch && exemptMatch[1] && !exemptMatch[1].includes("*")) {
      unignored.add(exemptMatch[1]);
      continue;
    }

    if (!line.startsWith("!")) {
      for (const name of unignored) {
        if (
          normalized === `.agents/skills/${name}` ||
          normalized === `.agents/skills/${name}/` ||
          normalized === `.agents/skills/${name}/*` ||
          normalized === `.agents/skills/${name}/**` ||
          line === name ||
          line === `${name}/`
        ) {
          unignored.delete(name);
        }
      }
    }
  }

  return ignoresAll ? unignored : null;
}

function listImmediateDirs(dirPath: string): string[] {
  if (!existsSync(dirPath)) return [];
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const dirs: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      dirs.push(entry.name);
    }
  }

  return dirs.sort();
}

export function discoverSkillDirs(rootDir: string): SkillDirDiscovery {
  const distributedSkills: string[] = [];
  const unexpectedSkillDirs: string[] = [];

  for (const name of listImmediateDirs(path.join(rootDir, "skills"))) {
    if (name.endsWith("-workspace")) continue;
    if (name.startsWith("1natsu-")) {
      distributedSkills.push(name);
    } else {
      unexpectedSkillDirs.push(name);
    }
  }

  const allInternalDirs = listImmediateDirs(
    path.join(rootDir, ".agents", "skills"),
  );
  const unignoredInternal = parseInternalSkillsAllowFromGitignore(rootDir);
  const internalSkills = unignoredInternal
    ? allInternalDirs.filter((name) => unignoredInternal.has(name))
    : allInternalDirs;

  return {
    distributedSkills,
    unexpectedSkillDirs,
    internalSkills,
  };
}

/**
 * Recursively collect all `.md` files under a repo-relative directory.
 * Returns sorted repo-relative POSIX paths.
 */
export function collectMarkdownFiles(
  rootDir: string,
  relativeDir: string,
): string[] {
  const startDir = path.join(rootDir, relativeDir);
  if (!existsSync(startDir)) return [];

  const results: string[] = [];

  function walk(currentAbs: string, currentRel: string): void {
    const entries = readdirSync(currentAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const nextAbs = path.join(currentAbs, entry.name);
      const nextRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(nextAbs, nextRel);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        results.push(toPosixPath(nextRel));
      }
    }
  }

  walk(startDir, toPosixPath(relativeDir));
  return results.sort();
}
