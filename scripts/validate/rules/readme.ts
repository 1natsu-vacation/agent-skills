import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SkillDirDiscovery } from "../fs.ts";
import {
  iterateUnfencedLines,
  stripInlineCodeFromUnfencedLines,
} from "../markdown.ts";
import type { Diagnostic } from "../types.ts";
import {
  extractInlineLinkTargets,
  extractReferenceLinkTargets,
  parseReferenceDefinitions,
} from "./links.ts";

const README_REL_PATH = "README.md";
const SKILL_PATH_RE = /^(?:\.\/)?skills\/([^/]+)\/SKILL\.md$/;

function stripFragmentAndQuery(target: string): string {
  const hashIdx = target.indexOf("#");
  const withoutHash = hashIdx === -1 ? target : target.slice(0, hashIdx);
  const queryIdx = withoutHash.indexOf("?");
  return queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
}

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
  const unfenced = [...iterateUnfencedLines(content)];
  const { definitions, defLineNumbers } = parseReferenceDefinitions(unfenced);
  const codeStripped = stripInlineCodeFromUnfencedLines(unfenced);

  let foundSkillsHeading = false;
  let inSkillsSection = false;
  const listedSkills = new Set<string>();

  for (const { lineNumber, text } of codeStripped) {
    if (/^##\s+Skills\s*$/.test(text)) {
      foundSkillsHeading = true;
      inSkillsSection = true;
      continue;
    }

    if (inSkillsSection && /^##\s+/.test(text)) {
      inSkillsSection = false;
      continue;
    }

    if (!inSkillsSection || defLineNumbers.has(lineNumber)) continue;

    const targets = [
      ...extractInlineLinkTargets(text),
      ...extractReferenceLinkTargets(text, definitions),
    ];

    for (const rawTarget of targets) {
      const cleanTarget = stripFragmentAndQuery(rawTarget);
      const match = cleanTarget.match(SKILL_PATH_RE);
      if (!match || !match[1]) continue;

      const skillName = match[1];
      listedSkills.add(skillName);

      const resolvedTarget = path.resolve(rootDir, cleanTarget);
      if (!existsSync(resolvedTarget)) {
        diagnostics.push({
          severity: "error",
          rule: "readme/missing-skill-target",
          file: README_REL_PATH,
          line: lineNumber,
          message: `README Skills list links to missing file '${rawTarget}'`,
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
