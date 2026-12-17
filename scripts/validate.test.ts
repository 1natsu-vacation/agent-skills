import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CLAUDE_TERMS_ALLOWLIST, validateRepo } from "./validate.ts";

const tempDirs: string[] = [];

const DEFAULT_SYMLINKS: Record<string, string> = {
  ".claude/skills/internal-tool": "../../.agents/skills/internal-tool",
};

function createTempRepo(
  files: Record<string, string>,
  symlinkOverrides: Record<string, string | null> = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agent-skills-validate-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  const symlinks: Record<string, string> = { ...DEFAULT_SYMLINKS };
  for (const [linkPath, target] of Object.entries(symlinkOverrides)) {
    if (target === null) {
      delete symlinks[linkPath];
    } else {
      symlinks[linkPath] = target;
    }
  }
  for (const [linkRel, target] of Object.entries(symlinks)) {
    const absLink = path.join(dir, linkRel);
    mkdirSync(path.dirname(absLink), { recursive: true });
    symlinkSync(target, absLink);
  }
  return dir;
}

function makeMinimalValidRepo(
  overrides: Record<string, string | null> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    LICENSE: "MIT\n",
    ".gitignore": [
      "skills/*-workspace/",
      ".agents/skills/*",
      "!.agents/skills/internal-tool/",
      ".claude/skills/*",
      "!.claude/skills/internal-tool",
    ].join("\n"),
    "AGENTS.md":
      "# Agent Skills\n\nガイドは [docs/guide.md](./docs/guide.md) を参照。\n",
    "docs/guide.md":
      "# ガイド\n\nルートの規約は [AGENTS.md](../AGENTS.md) を参照。\n",
    "README.md": [
      "# agent-skills",
      "",
      "## Skills",
      "",
      "| Skill | Description |",
      "|-------|-------------|",
      "| [1natsu-sample](./skills/1natsu-sample/SKILL.md) | Sample skill — English description |",
      "",
      "## License",
      "",
      "[MIT](./LICENSE)",
      "",
    ].join("\n"),
    ".claude-plugin/marketplace.json": JSON.stringify(
      {
        name: "1natsu",
        plugins: [
          {
            name: "1natsu-sample",
            source: "./",
            description: "Sample plugin",
            skills: ["./skills/1natsu-sample"],
          },
        ],
        renames: {
          "1natsu-removed": null,
          "1natsu-legacy": "1natsu-sample",
        },
      },
      null,
      2,
    ),
    "skills/1natsu-sample/SKILL.md": [
      "---",
      "name: 1natsu-sample",
      "description: サンプルスキルの説明。",
      "license: MIT",
      "metadata:",
      "  author: 1natsu",
      '  version: "1.0.0"',
      "---",
      "",
      "# Sample Skill",
      "",
      "詳細は [リファレンス](references/detail.md#overview) を参照。",
      "",
    ].join("\n"),
    "skills/1natsu-sample/references/detail.md": "# Detail\n\n詳細な説明。\n",
    ".agents/skills/internal-tool/SKILL.md": [
      "---",
      "name: internal-tool",
      "description: リポジトリ内部向けのツール。",
      "license: MIT",
      "metadata:",
      "  author: 1natsu",
      '  version: "1.0.0"',
      "  internal: true",
      "---",
      "",
      "# Internal Tool",
      "",
      "Claude Code の CLAUDE.md を扱う内部スキル。",
      "",
    ].join("\n"),
  };

  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) {
      delete base[key];
    } else {
      base[key] = value;
    }
  }

  return base;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("validateRepo - normal case", () => {
  it("passes minimal valid repository with 0 errors and 0 warnings", () => {
    const root = createTempRepo(makeMinimalValidRepo());
    const result = validateRepo(root);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("passes the actual repository with 0 errors", () => {
    const repoRoot = path.resolve(import.meta.dir, "..");
    const result = validateRepo(repoRoot);

    expect(result.errors).toEqual([]);
  });
});

describe("Rule 1: frontmatter integrity", () => {
  it("detects name mismatch, missing description, invalid license, and missing metadata fields", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-wrong",
          'description: ""',
          "license: Apache-2.0",
          "metadata:",
          '  author: ""',
          "---",
          "# Body",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("frontmatter/name-mismatch");
    expect(rules).toContain("frontmatter/missing-description");
    expect(rules).toContain("frontmatter/invalid-license");
    expect(rules).toContain("frontmatter/missing-author");
    expect(rules).toContain("frontmatter/missing-version");
  });

  it("detects invalid YAML syntax in frontmatter", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: [unclosed",
          "---",
          "# Body",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some((e) => e.rule === "frontmatter/invalid-yaml"),
    ).toBe(true);
  });

  it("handles unresolved YAML alias and circular reference in license without crashing", () => {
    const rootAlias = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: *missing",
          "description: Sample",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "# Body",
        ].join("\n"),
        "README.md": "# Missing skills section\n",
      }),
    );

    const aliasResult = validateRepo(rootAlias);
    expect(
      aliasResult.errors.some((e) => e.rule === "frontmatter/invalid-yaml"),
    ).toBe(true);
    // Continues checking subsequent rules instead of aborting
    expect(
      aliasResult.errors.some(
        (e) => e.rule === "readme/missing-skills-section",
      ),
    ).toBe(true);

    const rootCircular = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Sample",
          "license: &license { self: *license }",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "# Body",
        ].join("\n"),
      }),
    );

    const circularResult = validateRepo(rootCircular);
    expect(
      circularResult.errors.some(
        (e) => e.rule === "frontmatter/invalid-license",
      ),
    ).toBe(true);
  });

  it("detects internal skill missing metadata.internal: true", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".agents/skills/internal-tool/SKILL.md": [
          "---",
          "name: internal-tool",
          "description: Internal skill without flag",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "# Body",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some((e) => e.rule === "frontmatter/missing-internal-flag"),
    ).toBe(true);
  });

  it("detects distributed skill accidentally marked metadata.internal: true", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Distributed skill",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "  internal: true",
          "---",
          "# Body",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some(
        (e) => e.rule === "frontmatter/distributed-marked-internal",
      ),
    ).toBe(true);
  });

  it("detects unexpected directory without 1natsu- prefix under skills/", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/no-prefix/SKILL.md": [
          "---",
          "name: no-prefix",
          "description: Missing prefix",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some(
        (e) =>
          e.rule === "frontmatter/missing-prefix" &&
          e.file === "skills/no-prefix",
      ),
    ).toBe(true);
  });

  it("ignores *-workspace directories under skills/ and gitignored .agents/skills/* directories", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          "skills/*-workspace/",
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
        ].join("\n"),
        "skills/sample-workspace/iteration-1/notes.md":
          "日本語 — ダッシュと CLAUDE.md と [壊れ](missing.md)",
        ".agents/skills/third-party-skill/SKILL.md":
          "---\nname: third-party-skill\ndescription: third party\n---\n",
      }),
    );

    const result = validateRepo(root);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});

describe("Rule 2: marketplace.json integrity", () => {
  it("detects unregistered distributed skill", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-extra/SKILL.md": [
          "---",
          "name: 1natsu-extra",
          "description: Extra skill",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "# Extra",
        ].join("\n"),
        "README.md": [
          "# agent-skills",
          "",
          "## Skills",
          "",
          "| [1natsu-sample](./skills/1natsu-sample/SKILL.md) | Sample |",
          "| [1natsu-extra](./skills/1natsu-extra/SKILL.md) | Extra |",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some((e) => e.rule === "marketplace/unregistered-skill"),
    ).toBe(true);
  });

  it("detects non-existent skill path and forbidden version field", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".claude-plugin/marketplace.json": JSON.stringify({
          name: "1natsu",
          plugins: [
            {
              name: "1natsu-sample",
              version: "1.0.0",
              source: "./",
              skills: ["./skills/1natsu-sample", "./skills/1natsu-ghost"],
            },
          ],
        }),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("marketplace/forbidden-version");
    expect(rules).toContain("marketplace/missing-skill-path");
  });

  it("detects self-reference, circular reference, and dangling target in renames", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".claude-plugin/marketplace.json": JSON.stringify({
          name: "1natsu",
          plugins: [
            {
              name: "1natsu-sample",
              source: "./",
              skills: ["./skills/1natsu-sample"],
            },
          ],
          renames: {
            "self-ref": "self-ref",
            "cycle-a": "cycle-b",
            "cycle-b": "cycle-a",
            dangling: "does-not-exist",
            "proto-dangling": "constructor",
          },
        }),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("marketplace/rename-self-reference");
    expect(rules).toContain("marketplace/rename-cycle");
    expect(rules).toContain("marketplace/rename-dangling-target");
    expect(
      result.errors.some(
        (e) =>
          e.rule === "marketplace/rename-dangling-target" &&
          e.message.includes("constructor"),
      ),
    ).toBe(true);
  });
});

describe("Rule 3: README.md integrity", () => {
  it("detects unlisted distributed skill and stale link to deleted skill", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "README.md": [
          "# agent-skills",
          "",
          "## Skills",
          "",
          "| [1natsu-deleted](./skills/1natsu-deleted/SKILL.md) | Deleted |",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("readme/unlisted-skill");
    expect(rules).toContain("readme/missing-skill-target");
  });

  it("recognizes titled links in README ## Skills section", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "README.md": [
          "# agent-skills",
          "",
          "## Skills",
          "",
          '| [1natsu-sample](skills/1natsu-sample/SKILL.md "sample") | Sample |',
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(result.errors).toEqual([]);
  });
});

describe("Rule 4: Markdown relative links", () => {
  it("detects broken relative links in skills and docs", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Sample",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "壊れたリンク: [missing](references/does-not-exist.md)",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(
      result.errors.some((e) => e.rule === "links/broken-relative-link"),
    ).toBe(true);
  });

  it("ignores external URLs, anchors, code blocks, inline code, and template placeholder paths", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Sample",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "",
          "- 外部リンク: [GitHub](https://github.com/example/repo) / [Mail](mailto:test@example.com)",
          "- ページ内アンカー: [見出し](#section)",
          "- インラインコード: `[擬似リンク](nonexistent.md)` と ``[擬似](nope.md)``",
          "- テンプレート例示: [Skill](./skills/<name>/SKILL.md) [Doc](docs/...) [Path](path/to/file.md) [Var]({dir}/file.md)",
          "",
          "```markdown",
          "[コードブロック内の擬似リンク](totally-fake.md)",
          "```",
          "",
          "~~~markdown",
          "    ~~~",
          "[4スペース字下げの擬似終了フェンス内のリンク](still-in-fence.md)",
          "~~~",
          "",
          "段落内の改行またぎコードスパン: `",
          "[multiline-code-span](missing-in-code.md)",
          "`",
          "",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(result.errors).toEqual([]);
  });

  it("detects broken links with escaped backticks, nested images, and reference-style definitions", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "docs/a(b).md": "# Parenthesized\n",
        "docs/guide.md": [
          "# Guide",
          "",
          "- Valid escaped destination: [資料](a\\(b\\).md)",
          "- Escaped backticks do not form code span: \\`[bad](missing-escaped.md)\\`",
          "- Nested image inside valid link: [![図](missing.png)](a\\(b\\).md)",
          "- Reference-style broken link: [ガイド][missing-ref]",
          "- Collapsed reference broken link: [broken-collapsed][]",
          "- Valid reference link: [有効][valid-ref]",
          "",
          "[missing-ref]: missing-ref-target.md",
          "[broken-collapsed]: missing-collapsed.md",
          "[valid-ref]: a\\(b\\).md",
          "",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const linkErrors = result.errors.filter(
      (e) => e.rule === "links/broken-relative-link",
    );
    const messages = linkErrors.map((e) => e.message);
    expect(messages.some((m) => m.includes("missing-escaped.md"))).toBe(true);
    expect(messages.some((m) => m.includes("missing.png"))).toBe(true);
    expect(messages.some((m) => m.includes("missing-ref-target.md"))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes("missing-collapsed.md"))).toBe(true);
    expect(messages.some((m) => m.includes("a(b).md"))).toBe(false);
    expect(linkErrors.length).toBe(4);
  });
});

describe("Rule 5: Claude Code specific terms", () => {
  it("keeps DEFAULT_CLAUDE_TERMS_ALLOWLIST empty for agent-agnostic distributed skills", () => {
    expect(DEFAULT_CLAUDE_TERMS_ALLOWLIST.size).toBe(0);
  });

  it("detects Claude Code terms in non-allowlisted distributed skill", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Sample",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "",
          "- パス: `~/.claude/plans/` や `.claude/rules/` や `CLAUDE.md`",
          "- ツール: `AskUserQuestion` と `TodoList`",
          "- 製品名: Claude Code 向け",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const claudeErrors = result.errors.filter(
      (e) => e.rule === "claude-terms/disallowed-term",
    );
    expect(claudeErrors.length).toBe(3);
  });

  it("ignores Claude Code terms inside fenced code blocks, allowlisted files, and eval-fixtures/", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": [
          "---",
          "name: 1natsu-sample",
          "description: Sample",
          "license: MIT",
          "metadata:",
          "  author: 1natsu",
          '  version: "1.0.0"',
          "---",
          "",
          "```bash",
          "cat ~/.claude/settings.json CLAUDE.md # AskUserQuestion TodoList Claude Code",
          "```",
        ].join("\n"),
        "skills/1natsu-sample/references/detail.md":
          "CLAUDE.md と .claude/rules/ を意図的に扱うアダプタ。\n",
        "eval-fixtures/sample/CLAUDE.md":
          "Claude Code と AskUserQuestion と ~/.claude/ のフィクスチャ。\n",
      }),
    );

    const result = validateRepo(root, {
      claudeTermsAllowlist: new Set([
        "skills/1natsu-sample/references/detail.md",
      ]),
    });
    expect(result.errors).toEqual([]);
  });
});

describe("Rule 6: .gitignore external skill isolation", () => {
  it("errors when .gitignore is missing", () => {
    const root = createTempRepo(makeMinimalValidRepo({ ".gitignore": null }));
    const result = validateRepo(root);
    expect(result.errors.some((e) => e.rule === "gitignore/missing-file")).toBe(
      true,
    );
  });

  it("errors when .agents/skills/* or .claude/skills/* is missing, commented out, or has leading whitespace", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          "skills/*-workspace/",
          "# .agents/skills/*",
          " .agents/skills/*",
          " .claude/skills/*",
          ".agents/skills/",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("gitignore/missing-agents-skills-ignore");
    expect(rules).toContain("gitignore/missing-claude-skills-ignore");
  });

  it("accepts leading-slash patterns and trailing unescaped spaces", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          "/.agents/skills/*   ",
          "!/.agents/skills/internal-tool/  ",
          "/.claude/skills/*  ",
          "!/.claude/skills/internal-tool  ",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    expect(result.errors).toEqual([]);
  });

  it("errors when a later broad negation undoes .agents/skills/* or .claude/skills/*", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          "!.agents/skills/*",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
          "!.claude/skills/**",
        ].join("\n"),
      }),
    );

    const result = validateRepo(root);
    const rules = result.errors.map((e) => e.rule);
    expect(rules).toContain("gitignore/negated-agents-skills-ignore");
    expect(rules).toContain("gitignore/negated-claude-skills-ignore");
  });

  it("errors when internal skill exemptions are asymmetric or Claude symlink exemption has a trailing slash", () => {
    const rootMissingAgents = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootMissingAgents).errors.some(
        (e) => e.rule === "gitignore/missing-agents-skill-exemption",
      ),
    ).toBe(true);

    const rootTrailingSlash = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool/",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootTrailingSlash).errors.some(
        (e) => e.rule === "gitignore/claude-symlink-trailing-slash",
      ),
    ).toBe(true);
  });

  it("errors when a parent directory (.agents/ or .claude/) is ignored", () => {
    const rootAgentsParent = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/",
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootAgentsParent).errors.some(
        (e) => e.rule === "gitignore/ignored-parent-directory",
      ),
    ).toBe(true);

    const rootClaudeParent = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".claude/skills/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootClaudeParent).errors.some(
        (e) => e.rule === "gitignore/ignored-parent-directory",
      ),
    ).toBe(true);
  });

  it("errors when a later per-skill ignore rule undoes an internal skill exemption", () => {
    const rootAgentsReignore = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".agents/skills/internal-tool/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootAgentsReignore).errors.some(
        (e) => e.rule === "gitignore/reignored-internal-skill",
      ),
    ).toBe(true);

    const rootClaudeReignore = createTempRepo(
      makeMinimalValidRepo({
        ".gitignore": [
          ".agents/skills/*",
          "!.agents/skills/internal-tool/",
          ".claude/skills/*",
          "!.claude/skills/internal-tool",
          ".claude/skills/internal-tool",
        ].join("\n"),
      }),
    );
    expect(
      validateRepo(rootClaudeReignore).errors.some(
        (e) => e.rule === "gitignore/reignored-internal-skill",
      ),
    ).toBe(true);
  });
});

describe("Rule 7: internal skill Claude Code symlinks", () => {
  it("errors when Claude Code symlink is missing", () => {
    const root = createTempRepo(makeMinimalValidRepo(), {
      ".claude/skills/internal-tool": null,
    });
    const result = validateRepo(root);
    expect(
      result.errors.some(
        (e) => e.rule === "internal-symlinks/missing-claude-symlink",
      ),
    ).toBe(true);
  });

  it("errors when .claude/skills/<name> is a regular directory instead of a symlink", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        ".claude/skills/internal-tool/SKILL.md": "# Not a symlink\n",
      }),
      { ".claude/skills/internal-tool": null },
    );
    const result = validateRepo(root);
    expect(
      result.errors.some((e) => e.rule === "internal-symlinks/not-a-symlink"),
    ).toBe(true);
  });

  it("errors when Claude Code symlink is broken or points to a different directory", () => {
    const brokenRoot = createTempRepo(makeMinimalValidRepo(), {
      ".claude/skills/internal-tool": "../../.agents/skills/does-not-exist",
    });
    expect(
      validateRepo(brokenRoot).errors.some(
        (e) => e.rule === "internal-symlinks/broken-symlink",
      ),
    ).toBe(true);

    const wrongTargetRoot = createTempRepo(makeMinimalValidRepo(), {
      ".claude/skills/internal-tool": "../../skills/1natsu-sample",
    });
    expect(
      validateRepo(wrongTargetRoot).errors.some(
        (e) => e.rule === "internal-symlinks/wrong-target",
      ),
    ).toBe(true);
  });
});

describe("Warn: SKILL.md size threshold", () => {
  it("does not warn at exactly 500 lines and warns at 501 lines", () => {
    const header = [
      "---",
      "name: 1natsu-sample",
      "description: Sample",
      "license: MIT",
      "metadata:",
      "  author: 1natsu",
      '  version: "1.0.0"',
      "---",
    ];
    const body500 =
      [
        ...header,
        ...Array.from(
          { length: 500 - header.length },
          (_, i) => `line ${i + 1}`,
        ),
      ].join("\n") + "\n";
    const body501 =
      [
        ...header,
        ...Array.from(
          { length: 501 - header.length },
          (_, i) => `line ${i + 1}`,
        ),
      ].join("\n") + "\n";

    const root500 = createTempRepo(
      makeMinimalValidRepo({ "skills/1natsu-sample/SKILL.md": body500 }),
    );
    expect(validateRepo(root500).warnings).toEqual([]);

    const root501 = createTempRepo(
      makeMinimalValidRepo({ "skills/1natsu-sample/SKILL.md": body501 }),
    );
    const res501 = validateRepo(root501);
    expect(res501.errors).toEqual([]);
    expect(
      res501.warnings.some((w) => w.rule === "skill-size/too-many-lines"),
    ).toBe(true);
  });
});

describe("CLI exit code behavior", () => {
  it("exits 0 when only warnings exist and exits 1 when errors exist", () => {
    const header = [
      "---",
      "name: 1natsu-sample",
      "description: Sample",
      "license: MIT",
      "metadata:",
      "  author: 1natsu",
      '  version: "1.0.0"',
      "---",
    ];
    const oversizedSkill =
      [
        ...header,
        ...Array.from(
          { length: 501 - header.length },
          (_, i) => `line ${i + 1}`,
        ),
      ].join("\n") + "\n";
    const warnOnlyRoot = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/SKILL.md": oversizedSkill,
      }),
    );
    const warnProc = Bun.spawnSync(
      ["bun", "scripts/validate.ts", warnOnlyRoot],
      {
        cwd: path.resolve(import.meta.dir, ".."),
      },
    );
    expect(warnProc.exitCode).toBe(0);
    expect(warnProc.stdout.toString()).toContain("skill-size/too-many-lines");

    const errorRoot = createTempRepo(
      makeMinimalValidRepo({
        "README.md": "# Missing skills section\n",
      }),
    );
    const errProc = Bun.spawnSync(["bun", "scripts/validate.ts", errorRoot], {
      cwd: path.resolve(import.meta.dir, ".."),
    });
    expect(errProc.exitCode).toBe(1);
  });
});

describe("invocation policy", () => {
  function validate(disabled?: string, config?: string) {
    const files = makeMinimalValidRepo();
    const skill = "skills/1natsu-sample/SKILL.md";
    if (disabled !== undefined) {
      files[skill] = files[skill].replace(
        "license:",
        `disable-model-invocation: ${disabled}\nlicense:`,
      );
    }
    if (config !== undefined)
      files["skills/1natsu-sample/agents/openai.yaml"] = config;
    return validateRepo(createTempRepo(files)).errors;
  }

  for (const disabled of [undefined, "false", "true"]) {
    for (const allowed of [undefined, "true", "false"]) {
      it(`disable-model-invocation=${disabled}, allow_implicit_invocation=${allowed}`, () => {
        const config =
          allowed && `policy:\n  allow_implicit_invocation: ${allowed}`;
        const errors = validate(disabled, config);
        const consistent = (disabled === "true") === (allowed === "false");
        expect(errors.map((e) => e.rule)).toEqual(
          consistent ? [] : ["invocation-policy/mismatch"],
        );
      });
    }
  }

  it("uses defaults when only unrelated settings are present", () => {
    expect(validate(undefined, "interface: {display_name: Sample}")).toEqual(
      [],
    );
    expect(validate("true", "policy: {future: true}")[0].rule).toBe(
      "invocation-policy/mismatch",
    );
  });

  for (const value of ['"false"', "null", "1"]) {
    it(`rejects ${value} on either side`, () => {
      const errors = validate(
        value,
        `policy: {allow_implicit_invocation: ${value}}`,
      );
      expect(errors.map((e) => e.rule)).toEqual([
        "invocation-policy/invalid-type",
        "invocation-policy/invalid-type",
      ]);
    });
  }

  for (const config of ["policy: [", "policy: {}\npolicy: {}"]) {
    it(`rejects malformed YAML ${config}`, () => {
      expect(validate(undefined, config)[0].rule).toBe(
        "invocation-policy/invalid-yaml",
      );
    });
  }

  for (const config of ["[]", "policy: null", "policy: []", "policy: true"]) {
    it(`rejects invalid mappings ${config}`, () => {
      expect(validate(undefined, config)[0].rule).toBe(
        "invocation-policy/invalid-structure",
      );
    });
  }

  it("ignores unknown fields, arbitrary metadata and internal skill policies", () => {
    const files = makeMinimalValidRepo();
    const skill = "skills/1natsu-sample/SKILL.md";
    files[skill] = files[skill].replace(
      "metadata:",
      "metadata:\n  disable-model-invocation: true",
    );
    files["skills/1natsu-sample/agents/openai.yaml"] =
      "disable-model-invocation: true";
    files[".agents/skills/internal-tool/agents/openai.yaml"] =
      "policy: {allow_implicit_invocation: false}";
    expect(validateRepo(createTempRepo(files)).errors).toEqual([]);
  });
});

describe("Rule 8: distributed skill asset hygiene", () => {
  it("allows normal helper scripts and dependency manifests inside a distributed skill directory", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/scripts/helper.ts":
          "#!/usr/bin/env node\nconsole.log('ok');\n",
        "skills/1natsu-sample/scripts/package.json":
          '{"name":"helper","private":true}\n',
        "skills/1natsu-sample/scripts/bun.lock": "{}\n",
      }),
    );
    expect(validateRepo(root).errors).toEqual([]);
  });

  it("rejects test files, tsconfig.json, and node_modules inside distributed skill directories (including hidden dirs)", () => {
    const root = createTempRepo(
      makeMinimalValidRepo({
        "skills/1natsu-sample/tsconfig.json": "{}\n",
        "skills/1natsu-sample/scripts/helper.test.ts": "export {};\n",
        "skills/1natsu-sample/.tests/helper.test.ts": "export {};\n",
        "skills/1natsu-sample/scripts/helper.spec.mjs": "export {};\n",
        "skills/1natsu-sample/node_modules/pkg/index.js":
          "module.exports = {};\n",
      }),
    );
    const errors = validateRepo(root).errors.filter(
      (e) => e.rule === "skill-assets/forbidden-entry",
    );
    expect(errors.map((e) => e.file).sort()).toEqual([
      "skills/1natsu-sample/.tests/helper.test.ts",
      "skills/1natsu-sample/node_modules",
      "skills/1natsu-sample/scripts/helper.spec.mjs",
      "skills/1natsu-sample/scripts/helper.test.ts",
      "skills/1natsu-sample/tsconfig.json",
    ]);
  });
});
