import { readGitignorePatterns } from "../fs.ts";
import type { Diagnostic } from "../types.ts";

const GITIGNORE_REL_PATH = ".gitignore";

function normalizeLeadingSlash(pattern: string): string {
  return pattern.startsWith("/") ? pattern.slice(1) : pattern;
}

function isBroadNegationForDir(
  pattern: string,
  parentDir: string,
  skillsDir: string,
): boolean {
  if (!pattern.startsWith("!")) return false;
  const inner = normalizeLeadingSlash(pattern.slice(1));
  return (
    inner === "*" ||
    inner === "**" ||
    inner === `${parentDir}/*` ||
    inner === `${parentDir}/**` ||
    inner === skillsDir ||
    inner === `${skillsDir}/` ||
    inner === `${skillsDir}/*` ||
    inner === `${skillsDir}/**`
  );
}

interface IgnoreCheckState {
  everSawIgnore: boolean;
  effectiveIgnored: boolean;
  negatedBy: string | null;
}

function evaluateIgnoreRule(
  patterns: readonly string[],
  parentDir: string,
  skillsDir: string,
): IgnoreCheckState {
  let everSawIgnore = false;
  let effectiveIgnored = false;
  let negatedBy: string | null = null;
  const target = `${skillsDir}/*`;

  for (const pattern of patterns) {
    if (normalizeLeadingSlash(pattern) === target) {
      everSawIgnore = true;
      effectiveIgnored = true;
      negatedBy = null;
    } else if (
      everSawIgnore &&
      isBroadNegationForDir(pattern, parentDir, skillsDir)
    ) {
      effectiveIgnored = false;
      negatedBy = pattern;
    }
  }

  return { everSawIgnore, effectiveIgnored, negatedBy };
}

function matchesParentDirIgnore(pattern: string, dirPath: string): boolean {
  if (pattern.startsWith("!")) return false;
  const normalized = normalizeLeadingSlash(pattern);
  const slashIdx = dirPath.indexOf("/");

  if (
    normalized === "*" ||
    normalized === "**" ||
    normalized === dirPath ||
    normalized === `${dirPath}/`
  ) {
    return true;
  }

  if (slashIdx === -1) {
    // Top-level directory (e.g. `.agents`, `.claude`)
    return pattern === dirPath || pattern === `${dirPath}/`;
  }

  // Nested directory (e.g. `.agents/skills`, `.claude/skills`)
  const parent = dirPath.slice(0, slashIdx);
  const base = dirPath.slice(slashIdx + 1);
  return (
    normalized === `${parent}/*` ||
    normalized === `${parent}/**` ||
    pattern === base ||
    pattern === `${base}/`
  );
}

function matchesParentDirNegation(pattern: string, dirPath: string): boolean {
  if (!pattern.startsWith("!")) return false;
  const inner = pattern.slice(1);
  return matchesParentDirIgnore(inner, dirPath);
}

function findEffectiveParentIgnore(
  patterns: readonly string[],
  dirPath: string,
): string | null {
  let ignoredBy: string | null = null;

  for (const pattern of patterns) {
    if (matchesParentDirIgnore(pattern, dirPath)) {
      ignoredBy = pattern;
    } else if (
      ignoredBy !== null &&
      matchesParentDirNegation(pattern, dirPath)
    ) {
      ignoredBy = null;
    }
  }

  return ignoredBy;
}

function matchesPerSkillAgentsReignore(pattern: string, name: string): boolean {
  if (pattern.startsWith("!")) return false;
  const normalized = normalizeLeadingSlash(pattern);
  return (
    normalized === "*" ||
    normalized === "**" ||
    normalized === ".agents/skills/*" ||
    normalized === ".agents/skills/**" ||
    normalized === `.agents/skills/${name}` ||
    normalized === `.agents/skills/${name}/` ||
    normalized === `.agents/skills/${name}/*` ||
    normalized === `.agents/skills/${name}/**` ||
    pattern === name ||
    pattern === `${name}/`
  );
}

function matchesPerSkillClaudeReignore(pattern: string, name: string): boolean {
  if (pattern.startsWith("!")) return false;
  const normalized = normalizeLeadingSlash(pattern);
  return (
    normalized === "*" ||
    normalized === "**" ||
    normalized === ".claude/skills/*" ||
    normalized === ".claude/skills/**" ||
    normalized === `.claude/skills/${name}` ||
    pattern === name
  );
}

export function checkGitignore(rootDir: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const patterns = readGitignorePatterns(rootDir);

  if (patterns === null) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-file",
      file: GITIGNORE_REL_PATH,
      message:
        "Missing .gitignore (must ignore '.agents/skills/*' and '.claude/skills/*' by default)",
    });
    return diagnostics;
  }

  for (const parentDir of [
    ".agents",
    ".agents/skills",
    ".claude",
    ".claude/skills",
  ]) {
    const ignoredBy = findEffectiveParentIgnore(patterns, parentDir);
    if (ignoredBy !== null) {
      diagnostics.push({
        severity: "error",
        rule: "gitignore/ignored-parent-directory",
        file: GITIGNORE_REL_PATH,
        message: `Parent directory '${parentDir}/' is ignored by '${ignoredBy}' in .gitignore, which prevents Git from descending into it to honor internal skill exemptions`,
      });
    }
  }

  const agentsState = evaluateIgnoreRule(patterns, ".agents", ".agents/skills");
  if (!agentsState.everSawIgnore) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-agents-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message:
        ".gitignore must contain '.agents/skills/*' to exclude third-party skills by default (whitelist internal skills via '!.agents/skills/<name>/')",
    });
  } else if (!agentsState.effectiveIgnored) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/negated-agents-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message: `.gitignore rule '.agents/skills/*' is undone by later negation '${agentsState.negatedBy}'`,
    });
  }

  const claudeState = evaluateIgnoreRule(patterns, ".claude", ".claude/skills");
  if (!claudeState.everSawIgnore) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-claude-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message:
        ".gitignore must contain '.claude/skills/*' to exclude third-party skills by default (whitelist internal skill symlinks via '!.claude/skills/<name>')",
    });
  } else if (!claudeState.effectiveIgnored) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/negated-claude-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message: `.gitignore rule '.claude/skills/*' is undone by later negation '${claudeState.negatedBy}'`,
    });
  }

  // Track internal skill exemptions and detect later per-skill re-ignores or asymmetry
  const agentsExemptions = new Map<string, string | null>(); // name -> reignoredBy (null if still exempted)
  const claudeExemptions = new Map<string, string | null>();
  const claudeTrailingSlashExemptions = new Set<string>();

  for (const pattern of patterns) {
    const agentsMatch = pattern.match(/^!\/?\.agents\/skills\/([^/]+)\/?$/);
    if (agentsMatch && agentsMatch[1] && !agentsMatch[1].includes("*")) {
      agentsExemptions.set(agentsMatch[1], null);
      continue;
    }

    const claudeMatch = pattern.match(/^!\/?\.claude\/skills\/([^/]+)(\/)?$/);
    if (claudeMatch && claudeMatch[1] && !claudeMatch[1].includes("*")) {
      const name = claudeMatch[1];
      if (claudeMatch[2] === "/") {
        claudeTrailingSlashExemptions.add(name);
      } else {
        claudeTrailingSlashExemptions.delete(name);
        claudeExemptions.set(name, null);
      }
      continue;
    }

    for (const [name, reignoredBy] of agentsExemptions) {
      if (
        reignoredBy === null &&
        matchesPerSkillAgentsReignore(pattern, name)
      ) {
        agentsExemptions.set(name, pattern);
      }
    }

    for (const [name, reignoredBy] of claudeExemptions) {
      if (
        reignoredBy === null &&
        matchesPerSkillClaudeReignore(pattern, name)
      ) {
        claudeExemptions.set(name, pattern);
      }
    }
  }

  for (const [name, reignoredBy] of agentsExemptions) {
    if (reignoredBy !== null) {
      diagnostics.push({
        severity: "error",
        rule: "gitignore/reignored-internal-skill",
        file: GITIGNORE_REL_PATH,
        message: `Exemption for '.agents/skills/${name}/' is undone by later ignore rule '${reignoredBy}'`,
      });
    }
  }

  for (const [name, reignoredBy] of claudeExemptions) {
    if (reignoredBy !== null) {
      diagnostics.push({
        severity: "error",
        rule: "gitignore/reignored-internal-skill",
        file: GITIGNORE_REL_PATH,
        message: `Exemption for '.claude/skills/${name}' is undone by later ignore rule '${reignoredBy}'`,
      });
    }
  }

  for (const name of claudeTrailingSlashExemptions) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/claude-symlink-trailing-slash",
      file: GITIGNORE_REL_PATH,
      message: `Exemption '!.claude/skills/${name}/' must omit the trailing slash because symlinks are not matched as directories by Git`,
    });
  }

  const allClaudeNames = new Set([
    ...claudeExemptions.keys(),
    ...claudeTrailingSlashExemptions,
  ]);
  for (const name of allClaudeNames) {
    if (!agentsExemptions.has(name)) {
      diagnostics.push({
        severity: "error",
        rule: "gitignore/missing-agents-skill-exemption",
        file: GITIGNORE_REL_PATH,
        message: `'.claude/skills/${name}' is exempted in .gitignore, but canonical '!.agents/skills/${name}/' exemption is missing`,
      });
    }
  }

  for (const name of agentsExemptions.keys()) {
    if (!allClaudeNames.has(name)) {
      diagnostics.push({
        severity: "error",
        rule: "gitignore/missing-claude-skill-exemption",
        file: GITIGNORE_REL_PATH,
        message: `'.agents/skills/${name}/' is exempted in .gitignore, but Claude Code symlink exemption '!.claude/skills/${name}' is missing`,
      });
    }
  }

  return diagnostics;
}
