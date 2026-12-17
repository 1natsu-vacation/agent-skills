import { discoverSkillDirs } from "./fs.ts";
import {
  checkClaudeTerms,
  DEFAULT_CLAUDE_TERMS_ALLOWLIST,
} from "./rules/claude-terms.ts";
import { checkFrontmatter } from "./rules/frontmatter.ts";
import { checkGitignore } from "./rules/gitignore.ts";
import { checkInternalSymlinks } from "./rules/internal-symlinks.ts";
import { checkMarkdownLinks } from "./rules/links.ts";
import { checkMarketplace } from "./rules/marketplace.ts";
import { checkReadme } from "./rules/readme.ts";
import { checkSkillAssets } from "./rules/skill-assets.ts";
import { checkSkillSize, DEFAULT_MAX_SKILL_LINES } from "./rules/skill-size.ts";
import type { Diagnostic, ValidateOptions, ValidateResult } from "./types.ts";

export { DEFAULT_CLAUDE_TERMS_ALLOWLIST, DEFAULT_MAX_SKILL_LINES };
export type { Diagnostic, ValidateOptions, ValidateResult };

export function validateRepo(
  rootDir: string,
  options: ValidateOptions = {},
): ValidateResult {
  const discovery = discoverSkillDirs(rootDir);
  const allowlist =
    options.claudeTermsAllowlist ?? DEFAULT_CLAUDE_TERMS_ALLOWLIST;
  const maxSkillLines = options.maxSkillLines ?? DEFAULT_MAX_SKILL_LINES;

  const diagnostics: Diagnostic[] = [
    ...checkFrontmatter(rootDir, discovery),
    ...checkMarketplace(rootDir, discovery),
    ...checkReadme(rootDir, discovery),
    ...checkMarkdownLinks(rootDir, discovery),
    ...checkClaudeTerms(rootDir, discovery, allowlist),
    ...checkGitignore(rootDir),
    ...checkInternalSymlinks(rootDir, discovery),
    ...checkSkillAssets(rootDir, discovery),
    ...checkSkillSize(rootDir, discovery, maxSkillLines),
  ];

  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warn");

  return { errors, warnings, diagnostics };
}

export function formatDiagnostics(result: ValidateResult): string {
  const lines: string[] = [];

  for (const diag of result.diagnostics) {
    const tag = diag.severity === "error" ? "ERROR" : "WARN ";
    const loc =
      diag.line !== undefined ? `${diag.file}:${diag.line}` : diag.file;
    lines.push(`${tag} [${diag.rule}] ${loc} - ${diag.message}`);
  }

  if (lines.length > 0) {
    lines.push("");
  }

  lines.push(
    `Summary: ${result.errors.length} error(s), ${result.warnings.length} warning(s)`,
  );

  return lines.join("\n");
}
