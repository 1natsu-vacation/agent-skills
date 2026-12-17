import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SkillDirDiscovery } from "../fs.ts";
import { countLines } from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

export const DEFAULT_MAX_SKILL_LINES = 500;

export function checkSkillSize(
  rootDir: string,
  discovery: SkillDirDiscovery,
  maxLines: number = DEFAULT_MAX_SKILL_LINES,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const targets = [
    ...discovery.distributedSkills.map((name) => `skills/${name}/SKILL.md`),
    ...discovery.internalSkills.map(
      (name) => `.agents/skills/${name}/SKILL.md`,
    ),
  ];

  for (const relFile of targets) {
    const absFile = path.join(rootDir, relFile);
    if (!existsSync(absFile)) continue;

    const lineCount = countLines(readFileSync(absFile, "utf8"));
    if (lineCount > maxLines) {
      diagnostics.push({
        severity: "warn",
        rule: "skill-size/too-many-lines",
        file: relFile,
        message: `SKILL.md has ${lineCount} lines (recommended maximum: ${maxLines})`,
      });
    }
  }

  return diagnostics;
}
