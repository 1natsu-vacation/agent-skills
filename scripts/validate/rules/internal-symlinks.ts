import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import type { SkillDirDiscovery } from "../fs.ts";
import type { Diagnostic } from "../types.ts";

export function checkInternalSymlinks(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const dirName of discovery.internalSkills) {
    const canonicalAbs = path.join(rootDir, ".agents", "skills", dirName);
    const aliasRel = `.claude/skills/${dirName}`;
    const aliasAbs = path.join(rootDir, ".claude", "skills", dirName);

    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(aliasAbs);
    } catch {
      diagnostics.push({
        severity: "error",
        rule: "internal-symlinks/missing-claude-symlink",
        file: aliasRel,
        message: `Internal skill '${dirName}' is missing Claude Code symlink at '${aliasRel}' (expected symlink to '../../.agents/skills/${dirName}')`,
      });
      continue;
    }

    if (!stat.isSymbolicLink()) {
      diagnostics.push({
        severity: "error",
        rule: "internal-symlinks/not-a-symlink",
        file: aliasRel,
        message: `'${aliasRel}' must be a symbolic link to '../../.agents/skills/${dirName}', not a regular file or directory`,
      });
      continue;
    }

    let resolvedAlias: string;
    try {
      resolvedAlias = realpathSync(aliasAbs);
    } catch {
      const rawTarget = readlinkSync(aliasAbs);
      diagnostics.push({
        severity: "error",
        rule: "internal-symlinks/broken-symlink",
        file: aliasRel,
        message: `Symbolic link '${aliasRel}' is broken (target '${rawTarget}' does not exist)`,
      });
      continue;
    }

    let resolvedCanonical: string;
    try {
      resolvedCanonical = realpathSync(canonicalAbs);
    } catch {
      continue;
    }

    if (resolvedAlias !== resolvedCanonical) {
      const rawTarget = readlinkSync(aliasAbs);
      diagnostics.push({
        severity: "error",
        rule: "internal-symlinks/wrong-target",
        file: aliasRel,
        message: `Symbolic link '${aliasRel}' points to '${rawTarget}', which does not resolve to '.agents/skills/${dirName}'`,
      });
    }
  }

  return diagnostics;
}
