import { readFileSync } from "node:fs";
import path from "node:path";
import { collectMarkdownFiles, type SkillDirDiscovery } from "../fs.ts";
import { iterateUnfencedLines } from "../markdown.ts";
import type { Diagnostic } from "../types.ts";

/**
 * Explicit file-level allowlist for distributed skill files that legitimately
 * reference Claude Code concepts or paths.
 *
 * All distributed skills are agent-agnostic (#31), so the default allowlist is empty.
 */
export const DEFAULT_CLAUDE_TERMS_ALLOWLIST: ReadonlyMap<string, string> =
  new Map();

interface TermPattern {
  label: string;
  regex: RegExp;
}

const CLAUDE_TERM_PATTERNS: readonly TermPattern[] = [
  { label: "~/.claude/", regex: /~\/\.claude(?:\/|\b)/ },
  {
    label: ".claude/ config path",
    regex:
      /\.claude\/(?:rules|plans|settings|commands|agents|hooks|CLAUDE\.md)\b/,
  },
  { label: "CLAUDE.md", regex: /\bCLAUDE\.md\b/ },
  { label: "AskUserQuestion", regex: /\bAskUserQuestion\b/ },
  { label: "TodoList/TodoWrite", regex: /\bTodo(?:List|Write)\b/ },
  { label: "Claude Code", regex: /\bClaude Code\b/i },
  {
    label: "Claude Code tool/hook",
    regex: /\b(?:TaskCreate|TaskUpdate|PreToolUse|PostToolUse|SubagentStop)\b/,
  },
];

function isAllowlisted(
  relFile: string,
  allowlist: ReadonlyMap<string, string> | ReadonlySet<string>,
): boolean {
  return allowlist.has(relFile);
}

export function checkClaudeTerms(
  rootDir: string,
  discovery: SkillDirDiscovery,
  allowlist:
    | ReadonlyMap<string, string>
    | ReadonlySet<string> = DEFAULT_CLAUDE_TERMS_ALLOWLIST,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const dirName of discovery.distributedSkills) {
    const files = collectMarkdownFiles(rootDir, `skills/${dirName}`);

    for (const relFile of files) {
      if (isAllowlisted(relFile, allowlist)) continue;

      const content = readFileSync(path.join(rootDir, relFile), "utf8");
      for (const { lineNumber, text } of iterateUnfencedLines(content)) {
        const matched: string[] = [];
        for (const pattern of CLAUDE_TERM_PATTERNS) {
          const hit = text.match(pattern.regex);
          if (hit) {
            matched.push(hit[0]);
          }
        }

        if (matched.length > 0) {
          diagnostics.push({
            severity: "error",
            rule: "claude-terms/disallowed-term",
            file: relFile,
            line: lineNumber,
            message: `Unintended Claude Code specific term(s) in distributed skill: ${matched.join(", ")}`,
          });
        }
      }
    }
  }

  return diagnostics;
}
