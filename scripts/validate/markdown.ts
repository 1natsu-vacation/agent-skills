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
 */
export function* iterateUnfencedLines(content: string): Generator<UnfencedLine> {
  const lines = content.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (fenceChar === null) {
      const openMatch = line.match(/^\s*(`{3,}|~{3,})/);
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
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
}

/**
 * Replace inline code spans (`...`, ``...``, etc.) with spaces.
 * Unmatched backtick runs are left intact.
 */
export function stripInlineCode(line: string): string {
  let result = "";
  let i = 0;

  while (i < line.length) {
    if (line[i] !== "`") {
      result += line[i];
      i++;
      continue;
    }

    // Count opening backticks
    let runLen = 0;
    while (i + runLen < line.length && line[i + runLen] === "`") {
      runLen++;
    }

    // Find matching closing run of exact length runLen
    let searchIdx = i + runLen;
    let foundClose = -1;
    while (searchIdx < line.length) {
      if (line[searchIdx] === "`") {
        let closeLen = 0;
        while (searchIdx + closeLen < line.length && line[searchIdx + closeLen] === "`") {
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
      result += " ";
      i = foundClose + runLen;
    } else {
      // Unmatched backticks: keep literally
      result += line.slice(i, i + runLen);
      i += runLen;
    }
  }

  return result;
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
