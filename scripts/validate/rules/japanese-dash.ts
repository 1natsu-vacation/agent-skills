import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { collectMarkdownFiles, type SkillDirDiscovery } from "../fs.ts";
import {
  hasJapanese,
  iterateUnfencedLines,
  parseTableRowCells,
  stripInlineCode,
} from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

// Prohibited dash characters in Japanese prose:
// U+2014 EM DASH (—), U+2013 EN DASH (–), U+2015 HORIZONTAL BAR (―), U+2500 BOX DRAWINGS LIGHT HORIZONTAL (─)
const PROHIBITED_DASH_RE = /[\u2014\u2013\u2015\u2500]/;
const EMPTY_OR_DELIMITER_CELL_RE = /^[\u2014\u2013\u2015\u2500\-:]+$/;

/**
 * Strip numeric ranges (e.g., `18–21`, `18 – 21`, `#30–#33`, `2025—2026`)
 * so they are not flagged as prose dashes.
 */
function stripNumericRanges(text: string): string {
  return text
    .replace(/\d\s*\u2013\s*#?\d/g, "0 0")
    .replace(/\d[\u2014\u2015\u2500]\d/g, "0 0");
}

function findProhibitedDashesInSegment(segment: string): string[] {
  const withoutCode = stripInlineCode(segment);
  if (!hasJapanese(withoutCode)) return [];

  const withoutRanges = stripNumericRanges(withoutCode);
  const matches = withoutRanges.match(/[\u2014\u2013\u2015\u2500]/g);
  return matches ? [...new Set(matches)] : [];
}

function findProhibitedDashesInLine(line: string): string[] {
  const cells = parseTableRowCells(line);
  if (cells !== null) {
    const found = new Set<string>();
    for (const rawCell of cells) {
      const trimmed = rawCell.trim();
      if (!trimmed || EMPTY_OR_DELIMITER_CELL_RE.test(trimmed)) continue;
      for (const dash of findProhibitedDashesInSegment(trimmed)) {
        found.add(dash);
      }
    }
    return [...found];
  }

  return findProhibitedDashesInSegment(line);
}

export function checkJapaneseDash(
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

  for (const relFile of files) {
    const content = readFileSync(path.join(rootDir, relFile), "utf8");
    for (const { lineNumber, text } of iterateUnfencedLines(content)) {
      if (!PROHIBITED_DASH_RE.test(text)) continue;

      const dashes = findProhibitedDashesInLine(text);
      if (dashes.length > 0) {
        diagnostics.push({
          severity: "warn",
          rule: "japanese-dash/prohibited-dash",
          file: relFile,
          line: lineNumber,
          message: `Japanese prose contains dash character(s): ${dashes.join(" ")}`,
        });
      }
    }
  }

  return diagnostics;
}
