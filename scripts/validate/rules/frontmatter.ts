import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";
import type { SkillDirDiscovery } from "../fs.ts";
import { checkInvocationPolicy } from "./invocation-policy.ts";
import { extractFrontmatter } from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

const VALID_SKILL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function safeFormatValue(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return `[unserializable ${typeof value}]`;
  }
}

function checkSkillFrontmatter(
  rootDir: string,
  dirName: string,
  kind: "distributed" | "internal",
  diagnostics: Diagnostic[],
): void {
  const relPath =
    kind === "distributed"
      ? `skills/${dirName}/SKILL.md`
      : `.agents/skills/${dirName}/SKILL.md`;
  const absPath = path.join(rootDir, relPath);

  if (!existsSync(absPath)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-file",
      file: relPath,
      message: `Missing SKILL.md in skill directory '${dirName}'`,
    });
    return;
  }

  const content = readFileSync(absPath, "utf8");
  const extracted = extractFrontmatter(content);
  if (!extracted.ok) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-frontmatter",
      file: relPath,
      line: 1,
      message: extracted.reason,
    });
    return;
  }

  const doc = parseDocument(extracted.raw, { uniqueKeys: true });
  if (doc.errors.length > 0) {
    for (const err of doc.errors) {
      diagnostics.push({
        severity: "error",
        rule: "frontmatter/invalid-yaml",
        file: relPath,
        line: 1,
        message: `Invalid YAML frontmatter: ${err.message}`,
      });
    }
    return;
  }

  let data: unknown;
  try {
    data = doc.toJS();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/invalid-yaml",
      file: relPath,
      line: 1,
      message: `Invalid YAML frontmatter: ${msg}`,
    });
    return;
  }
  if (!isPlainObject(data)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/invalid-yaml",
      file: relPath,
      line: 1,
      message: "YAML frontmatter must be a mapping object",
    });
    return;
  }

  // name
  if (!isNonEmptyString(data.name)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/invalid-name",
      file: relPath,
      message: "Frontmatter 'name' must be a non-empty string",
    });
  } else {
    if (data.name !== dirName) {
      diagnostics.push({
        severity: "error",
        rule: "frontmatter/name-mismatch",
        file: relPath,
        message: `Frontmatter 'name' (${data.name}) does not match directory name (${dirName})`,
      });
    }
    if (kind === "distributed") {
      if (!data.name.startsWith("1natsu-")) {
        diagnostics.push({
          severity: "error",
          rule: "frontmatter/missing-prefix",
          file: relPath,
          message: `Distributed skill 'name' (${data.name}) must start with '1natsu-'`,
        });
      }
      if (data.name.length < 3 || !VALID_SKILL_SLUG_RE.test(data.name)) {
        diagnostics.push({
          severity: "error",
          rule: "frontmatter/invalid-name",
          file: relPath,
          message: `Distributed skill 'name' (${data.name}) must be lowercase alphanumeric with hyphens (min 3 chars)`,
        });
      }
    }
  }

  // description
  if (!isNonEmptyString(data.description)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-description",
      file: relPath,
      message: "Frontmatter 'description' must be a non-empty string",
    });
  }

  // license
  if (data.license !== "MIT") {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/invalid-license",
      file: relPath,
      message: `Frontmatter 'license' must be 'MIT' (got: ${safeFormatValue(data.license)})`,
    });
  }

  if (kind === "distributed") {
    diagnostics.push(
      ...checkInvocationPolicy(
        rootDir,
        dirName,
        data["disable-model-invocation"],
      ),
    );
  }

  // metadata
  if (!isPlainObject(data.metadata)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-metadata",
      file: relPath,
      message:
        "Frontmatter 'metadata' must be a mapping containing author and version",
    });
    return;
  }

  if (!isNonEmptyString(data.metadata.author)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-author",
      file: relPath,
      message: "Frontmatter 'metadata.author' must be a non-empty string",
    });
  }

  if (!isNonEmptyString(data.metadata.version)) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-version",
      file: relPath,
      message:
        "Frontmatter 'metadata.version' must be a non-empty string (e.g. \"1.0.0\")",
    });
  }

  if (kind === "internal") {
    if (data.metadata.internal !== true) {
      diagnostics.push({
        severity: "error",
        rule: "frontmatter/missing-internal-flag",
        file: relPath,
        message: "Internal skill must set 'metadata.internal: true'",
      });
    }
  } else if (data.metadata.internal === true) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/distributed-marked-internal",
      file: relPath,
      message:
        "Distributed skill under skills/ must not set 'metadata.internal: true'",
    });
  }
}

export function checkFrontmatter(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const dirName of discovery.unexpectedSkillDirs) {
    diagnostics.push({
      severity: "error",
      rule: "frontmatter/missing-prefix",
      file: `skills/${dirName}`,
      message: `Unexpected directory under skills/ without '1natsu-' prefix: '${dirName}'`,
    });
  }

  for (const dirName of discovery.distributedSkills) {
    checkSkillFrontmatter(rootDir, dirName, "distributed", diagnostics);
  }

  for (const dirName of discovery.internalSkills) {
    checkSkillFrontmatter(rootDir, dirName, "internal", diagnostics);
  }

  return diagnostics;
}
