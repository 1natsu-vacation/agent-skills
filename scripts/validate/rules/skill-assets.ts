import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { toPosixPath, type SkillDirDiscovery } from "../fs.ts";
import type { Diagnostic } from "../types.ts";

const FORBIDDEN_FILE_NAMES = new Set(["tsconfig.json"]);

const TEST_FILE_PATTERN = /\.(test|spec)\.[^.]+$/i;

export function checkSkillAssets(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const skillName of discovery.distributedSkills) {
    const skillRel = `skills/${skillName}`;
    const skillAbs = path.join(rootDir, skillRel);
    if (!existsSync(skillAbs)) continue;

    walkSkillDir(skillAbs, skillRel, diagnostics);
  }

  return diagnostics;
}

function walkSkillDir(
  currentAbs: string,
  currentRel: string,
  diagnostics: Diagnostic[],
): void {
  const entries = readdirSync(currentAbs, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  );

  for (const entry of entries) {
    const nextAbs = path.join(currentAbs, entry.name);
    const nextRel = toPosixPath(path.posix.join(currentRel, entry.name));

    if (entry.isDirectory()) {
      if (entry.name === "node_modules") {
        diagnostics.push({
          severity: "error",
          rule: "skill-assets/forbidden-entry",
          file: nextRel,
          message:
            "Development dependency directory must not be placed inside a distributed skill directory",
        });
        continue;
      }
      if (entry.name === ".git") continue;
      walkSkillDir(nextAbs, nextRel, diagnostics);
      continue;
    }

    if (!entry.isFile()) continue;

    if (
      FORBIDDEN_FILE_NAMES.has(entry.name) ||
      TEST_FILE_PATTERN.test(entry.name)
    ) {
      diagnostics.push({
        severity: "error",
        rule: "skill-assets/forbidden-entry",
        file: nextRel,
        message:
          "Development or test file must not be placed inside a distributed skill directory (place skill tests under tests/<skill-name>/)",
      });
    }
  }
}
