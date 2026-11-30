export interface FrontmatterExtractionSuccess {
  ok: true;
  raw: string;
  bodyStartLine: number;
}

export interface FrontmatterExtractionFailure {
  ok: false;
  reason: string;
}

export type FrontmatterExtraction =
  | FrontmatterExtractionSuccess
  | FrontmatterExtractionFailure;

export function extractFrontmatter(content: string): FrontmatterExtraction {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0] ?? "")) {
    return { ok: false, reason: "Missing opening YAML frontmatter delimiter '---' on line 1" };
  }

  for (let i = 1; i < lines.length; i++) {
    if (/^---[ \t]*$/.test(lines[i] ?? "")) {
      return {
        ok: true,
        raw: lines.slice(1, i).join("\n"),
        bodyStartLine: i + 2, // 1-based line number after closing ---
      };
    }
  }

  return { ok: false, reason: "Missing closing YAML frontmatter delimiter '---'" };
}

export interface UnfencedLine {
  lineNumber: number; // 1-based
  text: string;
}

/**
 * Iterate over lines outside Markdown fenced code blocks (``` or ~~~).
 * Per CommonMark, opening and closing fences allow 0 to 3 leading spaces.
 */
export function* iterateUnfencedLines(content: string): Generator<UnfencedLine> {
  const lines = content.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (fenceChar === null) {
      const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (openMatch && openMatch[1]) {
        const marker = openMatch[1];
        const char = marker[0] as "`" | "~";
        // Backtick info strings cannot contain backticks (CommonMark)
        const rest = line.slice(openMatch[0].length);
        if (char === "~" || !rest.includes("`")) {
          fenceChar = char;
          fenceLen = marker.length;
          continue;
        }
      }
      yield { lineNumber: i + 1, text: line };
    } else {
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && text[j] === "\\"; j--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

/**
 * Replace inline code spans (`...`, ``...``, including multiline spans) with spaces
 * while preserving newline characters so line numbers remain intact.
 * Escaped opening backticks (`\``) and unmatched backtick runs are left intact.
 */
export function stripInlineCode(text: string): string {
  let result = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] !== "`") {
      result += text[i];
      i++;
      continue;
    }

    if (isEscaped(text, i)) {
      result += "`";
      i++;
      continue;
    }

    // Count opening backticks
    let runLen = 0;
    while (i + runLen < text.length && text[i + runLen] === "`") {
      runLen++;
    }

    // Find matching closing run of exact length runLen
    // (Per CommonMark, backslashes do not escape backticks inside code spans)
    let searchIdx = i + runLen;
    let foundClose = -1;
    while (searchIdx < text.length) {
      if (text[searchIdx] === "`") {
        let closeLen = 0;
        while (searchIdx + closeLen < text.length && text[searchIdx + closeLen] === "`") {
          closeLen++;
        }
        if (closeLen === runLen) {
          foundClose = searchIdx;
          break;
        }
        searchIdx += closeLen;
      } else {
        searchIdx++;
      }
    }

    if (foundClose !== -1) {
      const spanEnd = foundClose + runLen;
      for (let k = i; k < spanEnd; k++) {
        result += text[k] === "\n" ? "\n" : " ";
      }
      i = spanEnd;
    } else {
      // Unmatched backticks: keep literally
      result += text.slice(i, i + runLen);
      i += runLen;
    }
  }

  return result;
}

/**
 * Strip inline code spans across paragraphs (preserving exact 1-based line numbers).
 * Paragraphs are separated by blank lines or fenced code block gaps, matching CommonMark
 * where code spans can span line breaks within a paragraph but not across blank lines.
 */
export function stripInlineCodeFromUnfencedLines(lines: UnfencedLine[]): UnfencedLine[] {
  const results: UnfencedLine[] = [];
  let paragraph: UnfencedLine[] = [];

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    const joined = paragraph.map((item) => item.text).join("\n");
    const strippedLines = stripInlineCode(joined).split("\n");
    for (let i = 0; i < paragraph.length; i++) {
      const item = paragraph[i];
      if (!item) continue;
      results.push({
        lineNumber: item.lineNumber,
        text: strippedLines[i] ?? "",
      });
    }
    paragraph = [];
  }

  for (const item of lines) {
    const isBlank = item.text.trim().length === 0;
    const prev = paragraph[paragraph.length - 1];
    const hasLineGap = prev !== undefined && item.lineNumber !== prev.lineNumber + 1;

    if (isBlank) {
      flushParagraph();
      results.push(item);
      continue;
    }

    if (hasLineGap) {
      flushParagraph();
    }

    paragraph.push(item);
  }

  flushParagraph();
  return results;
}

const JAPANESE_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;

export function hasJapanese(text: string): boolean {
  return JAPANESE_CHAR_RE.test(text);
}

/**
 * If `line` is a Markdown table row (`| cell | cell |`), returns its cells.
 * Otherwise returns null.
 */
export function parseTableRowCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) {
    return null;
  }

  const inner = trimmed.slice(1, -1);
  const cells: string[] = [];
  let current = "";

  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length && inner[i + 1] === "|") {
      current += "|";
      i++;
    } else if (inner[i] === "|") {
      cells.push(current);
      current = "";
    } else {
      current += inner[i];
    }
  }
  cells.push(current);

  return cells;
}

export function countLines(content: string): number {
  if (content.length === 0) return 0;
  return content.replace(/\r?\n$/, "").split(/\r?\n/).length;
}
