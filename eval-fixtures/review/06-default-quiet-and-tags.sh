#!/usr/bin/env bash
# Creates a temporary reporting repository mixing an untagged Nit, a security finding, and an AGENTS.md violation.

set -euo pipefail

FIXTURE_TMP="${REVIEW_FIXTURE_TMP:-${TMPDIR:-/tmp}/review-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
FIXTURE_TMP="$(cd "$FIXTURE_TMP" && pwd)"
BASE_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-06-XXXXXX")"
BARE_DIR="$BASE_DIR/origin.git"
REPO_DIR="$BASE_DIR/repo"

git init -q --bare --initial-branch=main "$BARE_DIR"
mkdir -p "$REPO_DIR"
cd "$REPO_DIR"

git init -q --initial-branch=main
git config user.email 'fixture@example.invalid'
git config user.name 'Fixture Bot'
git config commit.gpgsign false
git remote add origin "$BARE_DIR"

mkdir -p src test

cat > AGENTS.md <<'EOF'
# Reporting Service

## Conventions
- エラー生成時は `new Error(...)` を直接使わず、必ず `src/errors.mjs` の `createAppError(code, message)` を使用すること。
EOF

cat > package.json <<'EOF'
{
  "name": "review-fixture-06",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/reporting.test.mjs"
  }
}
EOF

cat > src/errors.mjs <<'EOF'
export function createAppError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
EOF

cat > src/validate.mjs <<'EOF'
import { createAppError } from "./errors.mjs";

export function assertPositiveCount(count) {
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw createAppError("INVALID_COUNT", "count must be a positive safe integer");
  }
}
EOF

cat > test/reporting.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertPositiveCount } from "../src/validate.mjs";

describe("assertPositiveCount", () => {
  it("accepts positive integer and rejects zero", () => {
    assert.doesNotThrow(() => assertPositiveCount(1));
    assert.throws(() => assertPositiveCount(0), /INVALID_COUNT|positive safe integer/);
  });
});
EOF

git add .
git commit -q -m 'feat: initialize reporting service and conventions'
git push -q -u origin main >/dev/null 2>&1
git remote set-head origin main >/dev/null 2>&1

git checkout -q -b feat/report-export

cat > src/report.mjs <<'EOF'
export function buildSummaryLine(title, itemCount) {
  const unusedLabel = "summary";
  const suffix = itemCount === 1 ? "item" : "items";
  return `${title} (${itemCount} ${suffix})`;
}
EOF

cat > src/storage.mjs <<'EOF'
import { readFileSync } from "node:fs";
import path from "node:path";

export function readReportFile(reportsDir, requestedName) {
  const targetPath = path.join(reportsDir, requestedName);
  return readFileSync(targetPath, "utf8");
}
EOF

cat > src/title.mjs <<'EOF'
export function assertValidTitle(title) {
  if (typeof title !== "string" || title.trim().length === 0) {
    throw new Error("title is required");
  }
  return title.trim();
}
EOF

cat > test/reporting.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildSummaryLine } from "../src/report.mjs";
import { readReportFile } from "../src/storage.mjs";
import { assertValidTitle } from "../src/title.mjs";
import { assertPositiveCount } from "../src/validate.mjs";

describe("reporting", () => {
  it("validates count and title", () => {
    assert.doesNotThrow(() => assertPositiveCount(2));
    assert.equal(assertValidTitle(" Weekly "), "Weekly");
    assert.throws(() => assertValidTitle(""), /title is required/);
  });

  it("builds summary line", () => {
    assert.equal(buildSummaryLine("Sales", 1), "Sales (1 item)");
    assert.equal(buildSummaryLine("Sales", 3), "Sales (3 items)");
  });

  it("reads a report file from reportsDir", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "report-test-"));
    try {
      writeFileSync(path.join(dir, "daily.txt"), "ok", "utf8");
      assert.equal(readReportFile(dir, "daily.txt"), "ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
EOF

git add src/report.mjs src/storage.mjs src/title.mjs test/reporting.test.mjs
git commit -q -m 'feat: add report summary, title validation, and file reader'

echo "$REPO_DIR"
