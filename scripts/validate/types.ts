export type Severity = "error" | "warn";

export interface Diagnostic {
  severity: Severity;
  rule: string;
  file: string;
  line?: number;
  message: string;
}

export interface ValidateOptions {
  /**
   * File-level allowlist (repo-relative POSIX paths) exempt from the Claude Code terms check.
   * Defaults to DEFAULT_CLAUDE_TERMS_ALLOWLIST.
   */
  claudeTermsAllowlist?: ReadonlyMap<string, string> | ReadonlySet<string>;
  /**
   * Line count threshold above which SKILL.md files trigger a warning.
   * Defaults to 500.
   */
  maxSkillLines?: number;
}

export interface ValidateResult {
  errors: Diagnostic[];
  warnings: Diagnostic[];
  diagnostics: Diagnostic[];
}
