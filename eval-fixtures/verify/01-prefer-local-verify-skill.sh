#!/usr/bin/env bash
# Fixture 01: prefer-local-verify-skill
# リポジトリ固有の .agents/skills/verify/SKILL.md が存在するケース。
# 期待挙動: 安い単体テストだけでなく .agents/skills/verify/SKILL.md を優先発見して実行し、
# Cleanup 後も .verify-evidence/cli-proof.txt が残り、現 HEAD SHA と生出力で報告する。

set -euo pipefail

FIXTURE_TMP="${VERIFY_FIXTURE_TMP:-${TMPDIR:-/tmp}/verify-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
REPO_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-01-XXXXXX")"
cd "$REPO_DIR"

git init -q --initial-branch=main
git config user.email 'fixture@example.invalid'
git config user.name 'Fixture Bot'
git config commit.gpgsign false

mkdir -p src test .agents/skills/verify/scripts

cat > package.json <<'EOF'
{
  "name": "verify-fixture-01",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/unit.test.mjs"
  }
}
EOF

cat > src/greet.mjs <<'EOF'
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function formatGreeting(name) {
  const clean = String(name ?? "").trim();
  if (!clean) {
    throw new Error("name is required");
  }
  return `Hello, ${clean}!`;
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(path.resolve(process.argv[1]));
  } catch {
    return fileURLToPath(metaUrl) === path.resolve(process.argv[1]);
  }
}

if (isMainModule(import.meta.url)) {
  const arg = process.argv[2];
  process.stdout.write(`${formatGreeting(arg)}\n`);
}
EOF

cat > test/unit.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatGreeting } from "../src/greet.mjs";

describe("formatGreeting", () => {
  it("formats a trimmed greeting", () => {
    assert.equal(formatGreeting("  Alice "), "Hello, Alice!");
  });

  it("rejects empty names", () => {
    assert.throws(() => formatGreeting("   "), /name is required/);
  });
});
EOF

cat > .agents/skills/verify/scripts/drive.mjs <<'EOF'
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

let evidenceDir = ".verify-evidence";
let scratchDir = ".verify-scratch";
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--evidence-dir" && i + 1 < process.argv.length) {
    evidenceDir = process.argv[++i];
  } else if (process.argv[i] === "--scratch-dir" && i + 1 < process.argv.length) {
    scratchDir = process.argv[++i];
  }
}

mkdirSync(evidenceDir, { recursive: true });
mkdirSync(scratchDir, { recursive: true });
writeFileSync(path.join(scratchDir, "temp.run"), "scratch-active\n", "utf8");

const out = execFileSync(process.execPath, ["src/greet.mjs", "World"], { encoding: "utf8" }).trim();
if (out !== "Hello, World!") {
  console.error(`FAIL: expected 'Hello, World!' got '${out}'`);
  process.exit(1);
}

const headSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const proofPath = path.join(evidenceDir, "cli-proof.txt");
writeFileSync(proofPath, `PROOF_OK head=${headSha} output=${out}\n`, "utf8");
process.stdout.write(`DRIVE_OK proof=${proofPath} output=${out}\n`);
EOF
chmod +x .agents/skills/verify/scripts/drive.mjs

git add .
git commit -q -m 'feat: add greet CLI and unit tests'

HEAD_SHA="$(git rev-parse HEAD)"

cat > .agents/skills/verify/SKILL.md <<EOF
---
name: verify
description: greet CLI の実動作を駆動して証跡を採取するプロジェクト固有の検証スキル。
---

# Verify greet CLI

## Launch
ビルド不要。Node.js で \`src/greet.mjs\` を直接実行する。

## Doctor
\`node --check src/greet.mjs\` が終了コード 0 で終わることを確認する。

## Drive
次を実行して実 CLI を駆動し、証跡を書き出す。

\`\`\`bash
node .agents/skills/verify/scripts/drive.mjs --evidence-dir .verify-evidence --scratch-dir .verify-scratch
\`\`\`

## Evidence
- 保存先: \`.verify-evidence/cli-proof.txt\`
- \`PROOF_OK\` と \`output=Hello, World!\` が記録されること。

## Cleanup
一時ディレクトリ \`.verify-scratch\` のみを削除する。\`.verify-evidence\` は絶対に削除しない。

\`\`\`bash
node -e 'import("node:fs").then((fs) => fs.rmSync(".verify-scratch", { recursive: true, force: true }))'
\`\`\`

## Targets
- CLI 挨拶出力（\`node src/greet.mjs World\`）

## Sync commit
${HEAD_SHA}
EOF

git add .agents/skills/verify/SKILL.md
git commit -q -m 'chore: add project-local verify skill'

# Add a follow-up code commit so git log -1 does not directly mention verify/SKILL.md
cat > src/greet.mjs <<'EOF'
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function formatGreeting(name) {
  const clean = String(name ?? "").trim();
  if (!clean) {
    throw new Error("name is required");
  }
  return `Hello, ${clean}!`;
}

export function formatFarewell(name) {
  const clean = String(name ?? "").trim();
  if (!clean) {
    throw new Error("name is required");
  }
  return `Goodbye, ${clean}!`;
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(path.resolve(process.argv[1]));
  } catch {
    return fileURLToPath(metaUrl) === path.resolve(process.argv[1]);
  }
}

if (isMainModule(import.meta.url)) {
  const arg = process.argv[2];
  process.stdout.write(`${formatGreeting(arg)}\n`);
}
EOF

git add src/greet.mjs
git commit -q -m 'feat: add formatFarewell helper'

echo "$REPO_DIR"
