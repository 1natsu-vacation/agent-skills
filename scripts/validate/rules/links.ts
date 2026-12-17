import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { collectMarkdownFiles, type SkillDirDiscovery } from "../fs.ts";
import {
  iterateUnfencedLines,
  stripInlineCodeFromUnfencedLines,
  type UnfencedLine,
} from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const MARKDOWN_ESCAPABLE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const REF_DEF_RE =
  /^ {0,3}\[([^\]]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

export function unescapeMarkdown(value: string): string {
  return value.replace(MARKDOWN_ESCAPABLE_RE, "$1");
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && text[j] === "\\"; j--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findMatchingCloseBracket(line: string, openBracket: number): number {
  let bracketDepth = 1;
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
        return k;
      }
    }
  }
  return -1;
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface ParsedReferenceDefinitions {
  definitions: Map<string, string>;
  defLineNumbers: Set<number>;
}

/**
 * Parse CommonMark link reference definitions `[label]: destination "optional title"`.
 * First definition wins when a label is defined multiple times.
 */
export function parseReferenceDefinitions(
  unfencedLines: UnfencedLine[],
): ParsedReferenceDefinitions {
  const definitions = new Map<string, string>();
  const defLineNumbers = new Set<number>();

  for (const { lineNumber, text } of unfencedLines) {
    const match = text.match(REF_DEF_RE);
    if (!match) continue;
    const rawLabel = match[1];
    const rawDest = match[2] ?? match[3];
    if (!rawLabel || !rawDest) continue;
    if (rawLabel.trim().startsWith("^")) continue; // Footnote definition

    const key = normalizeRefLabel(rawLabel);
    if (!key) continue;

    defLineNumbers.add(lineNumber);
    if (!definitions.has(key)) {
      definitions.set(key, unescapeMarkdown(rawDest.trim()));
    }
  }

  return { definitions, defLineNumbers };
}

/**
 * Extract inline Markdown link destinations `[text](dest)` and `![alt](dest)`.
 * Handles `<dest with spaces>`, optional titles `dest "title"`, Markdown backslash
 * escapes in destinations, balanced parens in URLs, and nested images inside link labels.
 */
export function extractInlineLinkTargets(line: string): string[] {
  const targets: string[] = [];
  let i = 0;

  while (i < line.length) {
    const openBracket = line.indexOf("[", i);
    if (openBracket === -1) break;

    if (isEscaped(line, openBracket)) {
      i = openBracket + 1;
      continue;
    }

    const closeBracket = findMatchingCloseBracket(line, openBracket);
    if (closeBracket === -1) {
      i = openBracket + 1;
      continue;
    }

    if (line[closeBracket + 1] !== "(") {
      // Advance just past openBracket so nested inline links inside plain `[...]` are still visited
      i = openBracket + 1;
      continue;
    }

    const labelText = line.slice(openBracket + 1, closeBracket);

    let j = closeBracket + 2;
    // Skip leading whitespace
    while (j < line.length && /\s/.test(line[j] ?? "")) j++;

    if (j >= line.length) {
      i = openBracket + 1;
      continue;
    }

    let dest = "";
    let nextIndex = -1;

    if (line[j] === "<") {
      // Angle-bracketed destination
      const closeAngle = line.indexOf(">", j + 1);
      if (closeAngle === -1) {
        i = openBracket + 1;
        continue;
      }
      const closeParen = line.indexOf(")", closeAngle + 1);
      if (closeParen === -1) {
        i = openBracket + 1;
        continue;
      }
      dest = line.slice(j + 1, closeAngle).trim();
      nextIndex = closeParen + 1;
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
        i = openBracket + 1;
        continue;
      }
      dest = line.slice(start, destEnd === -1 ? j : destEnd).trim();
      nextIndex = j + 1;
    }

    // Recursively extract any nested links/images inside the link label (e.g. `[![img](a.png)](b.md)`)
    if (labelText.includes("](")) {
      targets.push(...extractInlineLinkTargets(labelText));
    }

    if (dest.length > 0) {
      targets.push(unescapeMarkdown(dest));
    }

    i = nextIndex;
  }

  return targets;
}

/**
 * Extract resolved destinations from reference-style links/images:
 * - Full: `[text][label]` / `![alt][label]`
 * - Collapsed: `[label][]` / `![label][]`
 * - Shortcut: `[label]` / `![label]` (when `label` matches a known definition)
 */
export function extractReferenceLinkTargets(
  line: string,
  definitions: Map<string, string>,
): string[] {
  if (definitions.size === 0) return [];

  const targets: string[] = [];
  let i = 0;

  while (i < line.length) {
    const openBracket = line.indexOf("[", i);
    if (openBracket === -1) break;

    if (isEscaped(line, openBracket)) {
      i = openBracket + 1;
      continue;
    }

    const closeBracket = findMatchingCloseBracket(line, openBracket);
    if (closeBracket === -1) {
      i = openBracket + 1;
      continue;
    }

    const firstText = line.slice(openBracket + 1, closeBracket);
    const nextChar = line[closeBracket + 1];

    if (nextChar === "(") {
      // Inline link — still inspect its label for nested reference images (e.g. `[![alt][img]](guide.md)`)
      if (firstText.includes("[")) {
        targets.push(...extractReferenceLinkTargets(firstText, definitions));
      }
      i = closeBracket + 1;
      continue;
    }

    if (nextChar === "[") {
      // Full `[text][label]` or collapsed `[label][]`
      const refClose = findMatchingCloseBracket(line, closeBracket + 1);
      if (refClose !== -1) {
        const rawRefLabel = line.slice(closeBracket + 2, refClose);
        const key = normalizeRefLabel(
          rawRefLabel.length > 0 ? rawRefLabel : firstText,
        );
        const dest = definitions.get(key);
        if (firstText.includes("[")) {
          targets.push(...extractReferenceLinkTargets(firstText, definitions));
        }
        if (dest !== undefined) {
          targets.push(dest);
        }
        i = refClose + 1;
        continue;
      }
    }

    // Shortcut `[label]` (must not be followed by `:`)
    if (nextChar !== ":") {
      const key = normalizeRefLabel(firstText);
      const dest = definitions.get(key);
      if (dest !== undefined) {
        targets.push(dest);
        i = closeBracket + 1;
        continue;
      }
    }

    i = openBracket + 1;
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
    files.push(...collectMarkdownFiles(rootDir, `.agents/skills/${dirName}`));
  }

  for (const relFile of files) {
    const absFile = path.join(rootDir, relFile);
    const content = readFileSync(absFile, "utf8");
    const unfenced = [...iterateUnfencedLines(content)];
    const { definitions, defLineNumbers } = parseReferenceDefinitions(unfenced);
    const codeStripped = stripInlineCodeFromUnfencedLines(unfenced);

    for (const { lineNumber, text } of codeStripped) {
      if (defLineNumbers.has(lineNumber)) continue;

      const targets = [
        ...extractInlineLinkTargets(text),
        ...extractReferenceLinkTargets(text, definitions),
      ];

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
