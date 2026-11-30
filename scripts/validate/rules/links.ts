import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { collectMarkdownFiles, type SkillDirDiscovery } from "../fs.ts";
import { iterateUnfencedLines, stripInlineCode } from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Extract inline Markdown link destinations `[text](dest)` and `![alt](dest)`.
 * Handles `<dest with spaces>`, optional titles `dest "title"`, and balanced parens in URLs.
 */
export function extractInlineLinkTargets(line: string): string[] {
  const targets: string[] = [];
  let i = 0;

  while (i < line.length) {
    const openBracket = line.indexOf("[", i);
    if (openBracket === -1) break;

    // Find matching closing ']', accounting for nested brackets and escapes
    let bracketDepth = 1;
    let closeBracket = -1;
    for (let k = openBracket + 1; k < line.length; k++) {
      const ch = line[k];
      if (ch === "\\" && k + 1 < line.length) {
        k++;
        continue;
      }
      if (ch === "[") {
        bracketDepth++;
      } else if (ch === "]") {
        bracketDepth--;
        if (bracketDepth === 0) {
          closeBracket = k;
          break;
        }
      }
    }
    if (closeBracket === -1) break;

    if (line[closeBracket + 1] !== "(") {
      i = closeBracket + 1;
      continue;
    }

    let j = closeBracket + 2;
    // Skip leading whitespace
    while (j < line.length && /\s/.test(line[j] ?? "")) j++;

    if (j >= line.length) break;

    let dest = "";
    if (line[j] === "<") {
      // Angle-bracketed destination
      const closeAngle = line.indexOf(">", j + 1);
      if (closeAngle === -1) {
        i = j + 1;
        continue;
      }
      dest = line.slice(j + 1, closeAngle).trim();
      const closeParen = line.indexOf(")", closeAngle + 1);
      i = closeParen === -1 ? closeAngle + 1 : closeParen + 1;
    } else {
      // Standard destination (up to unescaped whitespace or matching ')')
      let depth = 1;
      const start = j;
      let destEnd = -1;
      while (j < line.length && depth > 0) {
        const ch = line[j];
        if (ch === "\\" && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          depth--;
          if (depth === 0) {
            if (destEnd === -1) destEnd = j;
            break;
          }
        } else if (/\s/.test(ch ?? "") && destEnd === -1) {
          destEnd = j;
        }
        j++;
      }
      if (depth !== 0) {
        // Unclosed paren
        i = start;
        continue;
      }
      dest = line.slice(start, destEnd === -1 ? j : destEnd).trim();
      i = j + 1;
    }

    if (dest.length > 0) {
      targets.push(dest);
    }
  }

  return targets;
}

function isTemplatePlaceholderPath(target: string): boolean {
  if (/<[^>]+>/.test(target)) return true;
  if (/\{[^}]+\}/.test(target)) return true;
  if (target.includes("...")) return true;
  if (/^(?:\.\/)?path\/to\//.test(target)) return true;
  return false;
}

function shouldSkipLinkTarget(target: string): boolean {
  if (!target) return true;
  if (target.startsWith("#")) return true;
  if (target.startsWith("//")) return true;
  if (EXTERNAL_SCHEME_RE.test(target)) return true;
  if (isTemplatePlaceholderPath(target)) return true;
  return false;
}

function stripFragmentAndQuery(target: string): string {
  const hashIdx = target.indexOf("#");
  const withoutHash = hashIdx === -1 ? target : target.slice(0, hashIdx);
  const queryIdx = withoutHash.indexOf("?");
  return queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
}

function safeDecodeURI(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function checkMarkdownLinks(
  rootDir: string,
  discovery: SkillDirDiscovery,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const files: string[] = [];

  for (const rootFile of ["README.md", "AGENTS.md"]) {
    if (existsSync(path.join(rootDir, rootFile))) {
      files.push(rootFile);
    }
  }

  files.push(...collectMarkdownFiles(rootDir, "docs"));

  for (const dirName of discovery.distributedSkills) {
    files.push(...collectMarkdownFiles(rootDir, `skills/${dirName}`));
  }

  for (const dirName of discovery.internalSkills) {
    files.push(...collectMarkdownFiles(rootDir, `.claude/skills/${dirName}`));
  }

  for (const relFile of files) {
    const absFile = path.join(rootDir, relFile);
    const content = readFileSync(absFile, "utf8");

    for (const { lineNumber, text } of iterateUnfencedLines(content)) {
      const stripped = stripInlineCode(text);
      const targets = extractInlineLinkTargets(stripped);

      for (const rawTarget of targets) {
        if (shouldSkipLinkTarget(rawTarget)) continue;

        const cleanTarget = safeDecodeURI(stripFragmentAndQuery(rawTarget));
        if (!cleanTarget) continue;

        const resolvedPath = cleanTarget.startsWith("/")
          ? path.resolve(rootDir, cleanTarget.slice(1))
          : path.resolve(path.dirname(absFile), cleanTarget);

        if (!existsSync(resolvedPath)) {
          diagnostics.push({
            severity: "error",
            rule: "links/broken-relative-link",
            file: relFile,
            line: lineNumber,
            message: `Broken relative link '${rawTarget}'`,
          });
        }
      }
    }
  }

  return diagnostics;
}
