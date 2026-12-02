import { readGitignorePatterns } from "../fs.ts";
import type { Diagnostic } from "../types.ts";

const GITIGNORE_REL_PATH = ".gitignore";

function normalizeLeadingSlash(pattern: string): string {
  return pattern.startsWith("/") ? pattern.slice(1) : pattern;
}

function isBroadNegationForDir(pattern: string, parentDir: string, skillsDir: string): boolean {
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
    } else if (everSawIgnore && isBroadNegationForDir(pattern, parentDir, skillsDir)) {
      effectiveIgnored = false;
      negatedBy = pattern;
    }
  }

  return { everSawIgnore, effectiveIgnored, negatedBy };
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

  // Verify symmetry between `.agents/skills/<name>/` and `.claude/skills/<name>` exemptions
  const agentsExemptions = new Set<string>();
  const claudeExemptions = new Set<string>();
  const claudeTrailingSlashExemptions = new Set<string>();

  for (const pattern of patterns) {
    if (normalizeLeadingSlash(pattern) === ".agents/skills/*") {
      agentsExemptions.clear();
      continue;
    }
    if (normalizeLeadingSlash(pattern) === ".claude/skills/*") {
      claudeExemptions.clear();
      claudeTrailingSlashExemptions.clear();
      continue;
    }

    const agentsMatch = pattern.match(/^!\/?\.agents\/skills\/([^/]+)\/?$/);
    if (agentsMatch && agentsMatch[1] && !agentsMatch[1].includes("*")) {
      agentsExemptions.add(agentsMatch[1]);
      continue;
    }

    const claudeMatch = pattern.match(/^!\/?\.claude\/skills\/([^/]+)(\/)?$/);
    if (claudeMatch && claudeMatch[1] && !claudeMatch[1].includes("*")) {
      const name = claudeMatch[1];
      if (claudeMatch[2] === "/") {
        claudeTrailingSlashExemptions.add(name);
      } else {
        claudeExemptions.add(name);
      }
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

  const allClaudeNames = new Set([...claudeExemptions, ...claudeTrailingSlashExemptions]);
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

  for (const name of agentsExemptions) {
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
