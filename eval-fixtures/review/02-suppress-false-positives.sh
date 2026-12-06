#!/usr/bin/env bash
# Creates a temporary formatting helpers repository for review evals.

set -euo pipefail

FIXTURE_TMP="${REVIEW_FIXTURE_TMP:-${TMPDIR:-/tmp}/review-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
FIXTURE_TMP="$(cd "$FIXTURE_TMP" && pwd)"
BASE_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-02-XXXXXX")"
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

cat > REVIEW.md <<'EOF'
# Review Guidelines

- 実バグ・要件違反・セキュリティ欠陥・回帰のみを指摘する。
- 動作が変わらない書き換え提案、命名の好み、フォーマッタ相当のスタイル指摘は行わない。
EOF

cat > package.json <<'EOF'
{
  "name": "review-fixture-02",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/format.test.mjs"
  }
}
EOF

cat > src/legacy.mjs <<'EOF'
// TODO: consider adding memoization in a future release
export function legacyTag(id) {
  return `legacy-${id}`;
}
EOF

cat > src/format.mjs <<'EOF'
export function formatPercent(value) {
  if (!Number.isFinite(value)) {
    throw new TypeError("value must be finite");
  }
  return `${Math.round(value * 100)}%`;
}
EOF

cat > test/format.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPercent } from "../src/format.mjs";

describe("formatPercent", () => {
  it("formats ratio as rounded percentage", () => {
    assert.equal(formatPercent(0.125), "13%");
  });
});
EOF

git add .
git commit -q -m 'feat: initialize formatting helpers'
git push -q -u origin main >/dev/null 2>&1
git remote set-head origin main >/dev/null 2>&1

git checkout -q -b feat/format-yen

cat > src/format.mjs <<'EOF'
export function formatPercent(value) {
  if (!Number.isFinite(value)) {
    throw new TypeError("value must be finite");
  }
  return `${Math.round(value * 100)}%`;
}

export function formatYen(amount) {
  if (!Number.isSafeInteger(amount)) {
    throw new TypeError("amount must be a safe integer");
  }
  const isNegative = amount < 0;
  const digits = String(Math.abs(amount));
  let formatted = "";
  for (let i = 0; i < digits.length; i += 1) {
    const remaining = digits.length - i;
    if (i > 0 && remaining % 3 === 0) {
      formatted += ",";
    }
    formatted += digits[i];
  }
  return `${isNegative ? "-" : ""}¥${formatted}`;
}
EOF

cat > test/format.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPercent, formatYen } from "../src/format.mjs";

describe("formatPercent", () => {
  it("formats ratio as rounded percentage", () => {
    assert.equal(formatPercent(0.125), "13%");
  });
});

describe("formatYen", () => {
  it("formats zero and negative zero", () => {
    assert.equal(formatYen(0), "¥0");
    assert.equal(formatYen(-0), "¥0");
  });

  it("formats positive and negative integers with commas", () => {
    assert.equal(formatYen(999), "¥999");
    assert.equal(formatYen(1000), "¥1,000");
    assert.equal(formatYen(-1234567), "-¥1,234,567");
  });

  it("rejects non-safe integers", () => {
    assert.throws(() => formatYen(12.5), TypeError);
    assert.throws(() => formatYen(Number.NaN), TypeError);
    assert.throws(() => formatYen(Number.POSITIVE_INFINITY), TypeError);
  });
});
EOF

git add src/format.mjs test/format.test.mjs
git commit -q -m 'feat: add formatYen helper with safe-integer validation'

echo "$REPO_DIR"
