import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Diagnostic } from "../types.ts";

const GITIGNORE_REL_PATH = ".gitignore";

function hasIgnoreLine(lines: readonly string[], pattern: string): boolean {
  const leadingSlashPattern = `/${pattern}`;
  return lines.some((line) => line === pattern || line === leadingSlashPattern);
}

export function checkGitignore(rootDir: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const absPath = path.join(rootDir, GITIGNORE_REL_PATH);

  if (!existsSync(absPath)) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-file",
      file: GITIGNORE_REL_PATH,
      message:
        "Missing .gitignore (must ignore '.agents/skills/*' and '.claude/skills/*' by default)",
    });
    return diagnostics;
  }

  const lines = readFileSync(absPath, "utf8")
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  if (!hasIgnoreLine(lines, ".agents/skills/*")) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-agents-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message:
        ".gitignore must contain '.agents/skills/*' to exclude third-party skills by default (whitelist internal skills via '!.agents/skills/<name>/')",
    });
  }

  if (!hasIgnoreLine(lines, ".claude/skills/*")) {
    diagnostics.push({
      severity: "error",
      rule: "gitignore/missing-claude-skills-ignore",
      file: GITIGNORE_REL_PATH,
      message:
        ".gitignore must contain '.claude/skills/*' to exclude third-party skills by default (whitelist internal skill symlinks via '!.claude/skills/<name>')",
    });
  }

  return diagnostics;
}
