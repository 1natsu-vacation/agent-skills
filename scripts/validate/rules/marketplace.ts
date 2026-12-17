import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { SkillDirDiscovery } from "../fs.ts";
import type { Diagnostic } from "../types.ts";

const MARKETPLACE_REL_PATH = ".claude-plugin/marketplace.json";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeSkillRelPath(rawPath: string): string {
  return rawPath.replace(/^\.\//, "").replace(/\/+$/, "");
}

export function checkMarketplace(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const absPath = path.join(rootDir, MARKETPLACE_REL_PATH);

  if (!existsSync(absPath)) {
    diagnostics.push({
      severity: "error",
      rule: "marketplace/missing-file",
      file: MARKETPLACE_REL_PATH,
      message: "Missing .claude-plugin/marketplace.json",
    });
    return diagnostics;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    diagnostics.push({
      severity: "error",
      rule: "marketplace/invalid-json",
      file: MARKETPLACE_REL_PATH,
      message: `Invalid JSON in marketplace.json: ${msg}`,
    });
    return diagnostics;
  }

  if (!isPlainObject(parsed) || !Array.isArray(parsed.plugins)) {
    diagnostics.push({
      severity: "error",
      rule: "marketplace/invalid-schema",
      file: MARKETPLACE_REL_PATH,
      message: "marketplace.json must be an object with a 'plugins' array",
    });
    return diagnostics;
  }

  const registeredSkillPaths = new Set<string>();
  const pluginNames = new Set<string>();

  for (let i = 0; i < parsed.plugins.length; i++) {
    const plugin: unknown = parsed.plugins[i];
    if (!isPlainObject(plugin)) {
      diagnostics.push({
        severity: "error",
        rule: "marketplace/invalid-schema",
        file: MARKETPLACE_REL_PATH,
        message: `plugins[${i}] must be an object`,
      });
      continue;
    }

    const pluginLabel =
      typeof plugin.name === "string" && plugin.name.trim().length > 0
        ? plugin.name
        : `plugins[${i}]`;

    if (typeof plugin.name === "string" && plugin.name.trim().length > 0) {
      pluginNames.add(plugin.name);
    }

    // AGENTS.md rule: do not write 'version' on plugin entries
    if (Object.hasOwn(plugin, "version")) {
      diagnostics.push({
        severity: "error",
        rule: "marketplace/forbidden-version",
        file: MARKETPLACE_REL_PATH,
        message: `Plugin '${pluginLabel}' must not declare 'version' (omit to track commit SHA per AGENTS.md)`,
      });
    }

    if (!Array.isArray(plugin.skills)) {
      diagnostics.push({
        severity: "error",
        rule: "marketplace/invalid-skills",
        file: MARKETPLACE_REL_PATH,
        message: `Plugin '${pluginLabel}' must have a 'skills' array`,
      });
      continue;
    }

    for (const entry of plugin.skills) {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        diagnostics.push({
          severity: "error",
          rule: "marketplace/invalid-skills",
          file: MARKETPLACE_REL_PATH,
          message: `Plugin '${pluginLabel}' contains a non-string or empty entry in 'skills'`,
        });
        continue;
      }

      const normalized = normalizeSkillRelPath(entry);
      registeredSkillPaths.add(normalized);

      const targetDir = path.join(rootDir, normalized);
      const targetSkillMd = path.join(targetDir, "SKILL.md");
      const dirExists =
        existsSync(targetDir) && statSync(targetDir).isDirectory();
      if (!dirExists || !existsSync(targetSkillMd)) {
        diagnostics.push({
          severity: "error",
          rule: "marketplace/missing-skill-path",
          file: MARKETPLACE_REL_PATH,
          message: `Plugin '${pluginLabel}' references non-existent skill path '${entry}'`,
        });
      }
    }
  }

  // Check every distributed skill is registered in at least one plugin
  for (const dirName of discovery.distributedSkills) {
    const expectedPath = `skills/${dirName}`;
    if (!registeredSkillPaths.has(expectedPath)) {
      diagnostics.push({
        severity: "error",
        rule: "marketplace/unregistered-skill",
        file: MARKETPLACE_REL_PATH,
        message: `Distributed skill '${expectedPath}' is not registered in any plugin's skills[]`,
      });
    }
  }

  // Validate renames (self-reference, cycles, terminal target existence)
  if (Object.hasOwn(parsed, "renames") && parsed.renames !== undefined) {
    if (!isPlainObject(parsed.renames)) {
      diagnostics.push({
        severity: "error",
        rule: "marketplace/invalid-renames",
        file: MARKETPLACE_REL_PATH,
        message:
          "'renames' must be an object mapping old plugin names to new names or null",
      });
    } else {
      const renames = parsed.renames;
      for (const [from, to] of Object.entries(renames)) {
        if (to !== null && (typeof to !== "string" || to.trim().length === 0)) {
          diagnostics.push({
            severity: "error",
            rule: "marketplace/invalid-rename-target",
            file: MARKETPLACE_REL_PATH,
            message: `renames['${from}'] must be a non-empty string or null`,
          });
          continue;
        }

        if (to === from) {
          diagnostics.push({
            severity: "error",
            rule: "marketplace/rename-self-reference",
            file: MARKETPLACE_REL_PATH,
            message: `renames['${from}'] cannot reference itself`,
          });
          continue;
        }

        // Follow chain to check cycles and termination
        const visited = new Set<string>([from]);
        let current: string | null = to;
        while (typeof current === "string") {
          if (visited.has(current)) {
            diagnostics.push({
              severity: "error",
              rule: "marketplace/rename-cycle",
              file: MARKETPLACE_REL_PATH,
              message: `Circular reference detected in renames starting from '${from}' (loops at '${current}')`,
            });
            break;
          }
          visited.add(current);
          if (Object.hasOwn(renames, current)) {
            const next = renames[current];
            if (next !== null && typeof next !== "string") {
              break;
            }
            current = next;
          } else {
            // Terminal string target: must point to an existing plugin
            if (!pluginNames.has(current)) {
              diagnostics.push({
                severity: "error",
                rule: "marketplace/rename-dangling-target",
                file: MARKETPLACE_REL_PATH,
                message: `renames['${from}'] terminates at '${current}', which is not a defined plugin`,
              });
            }
            break;
          }
        }
      }
    }
  }

  return diagnostics;
}
