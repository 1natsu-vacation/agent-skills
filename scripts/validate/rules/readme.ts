import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SkillDirDiscovery } from "../fs.ts";
import { iterateUnfencedLines, stripInlineCode } from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

const README_REL_PATH = "README.md";
const SKILL_LINK_RE = /\[([^\]]+)\]\(((?:\.\/)?skills\/([^/)]+)\/SKILL\.md)\)/g;

export function checkReadme(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const absPath = path.join(rootDir, README_REL_PATH);

  if (!existsSync(absPath)) {
    diagnostics.push({
      severity: "error",
      rule: "readme/missing-file",
      file: README_REL_PATH,
      message: "Missing README.md",
    });
    return diagnostics;
  }

  const content = readFileSync(absPath, "utf8");
  let foundSkillsHeading = false;
  let inSkillsSection = false;
  const listedSkills = new Set<string>();

  for (const { lineNumber, text } of iterateUnfencedLines(content)) {
    if (/^##\s+Skills\s*$/.test(text)) {
      foundSkillsHeading = true;
      inSkillsSection = true;
      continue;
    }

    if (inSkillsSection && /^##\s+/.test(text)) {
      inSkillsSection = false;
      continue;
    }

    if (!inSkillsSection) continue;

    const stripped = stripInlineCode(text);
    for (const match of stripped.matchAll(SKILL_LINK_RE)) {
      const targetHref = match[2];
      const skillName = match[3];
      if (!targetHref || !skillName) continue;

      listedSkills.add(skillName);

      const resolvedTarget = path.resolve(rootDir, targetHref);
      if (!existsSync(resolvedTarget)) {
        diagnostics.push({
          severity: "error",
          rule: "readme/missing-skill-target",
          file: README_REL_PATH,
          line: lineNumber,
          message: `README Skills list links to missing file '${targetHref}'`,
        });
      }
    }
  }

  if (!foundSkillsHeading) {
    diagnostics.push({
      severity: "error",
      rule: "readme/missing-skills-section",
      file: README_REL_PATH,
      message: "README.md is missing a '## Skills' section",
    });
    return diagnostics;
  }

  for (const dirName of discovery.distributedSkills) {
    if (!listedSkills.has(dirName)) {
      diagnostics.push({
        severity: "error",
        rule: "readme/unlisted-skill",
        file: README_REL_PATH,
        message: `Distributed skill '${dirName}' is not listed in README.md '## Skills' section`,
      });
    }
  }

  return diagnostics;
}
