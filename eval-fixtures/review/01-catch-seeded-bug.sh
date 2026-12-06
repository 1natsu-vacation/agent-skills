#!/usr/bin/env bash
# Creates a temporary checkout service repository for review evals.

set -euo pipefail

FIXTURE_TMP="${REVIEW_FIXTURE_TMP:-${TMPDIR:-/tmp}/review-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
FIXTURE_TMP="$(cd "$FIXTURE_TMP" && pwd)"
BASE_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-01-XXXXXX")"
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
# Checkout Service

## Domain Invariants
- まとめ買い割引: 数量が 10 個以上のとき小計の 10% を割り引く（上限 5,000 円、端数切り捨て）。
- 合計金額の下限: クーポン割引後の合計金額は 0 円未満にしてはならない。
EOF

cat > package.json <<'EOF'
{
  "name": "review-fixture-01",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/checkout.test.mjs"
  }
}
EOF

cat > src/checkout.mjs <<'EOF'
export function calculateTotal(unitPrice, quantity, couponAmount = 0) {
  const subtotal = unitPrice * quantity;
  return Math.max(0, subtotal - couponAmount);
}
EOF

cat > test/checkout.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateTotal } from "../src/checkout.mjs";

describe("calculateTotal", () => {
  it("applies coupon without going negative", () => {
    assert.equal(calculateTotal(1000, 2, 500), 1500);
    assert.equal(calculateTotal(1000, 1, 2000), 0);
  });
});
EOF

git add .
git commit -q -m 'feat: initialize checkout total calculation'
git push -q -u origin main >/dev/null 2>&1
git remote set-head origin main >/dev/null 2>&1

git checkout -q -b feat/bulk-discount

cat > src/checkout.mjs <<'EOF'
const BULK_THRESHOLD = 10;
const BULK_RATE = 0.1;
const BULK_CAP_YEN = 5000;

export function applyBulkDiscount(subtotal, quantity) {
  if (quantity > BULK_THRESHOLD) {
    const discount = Math.min(Math.floor(subtotal * BULK_RATE), BULK_CAP_YEN);
    return subtotal - discount;
  }
  return subtotal;
}

export function calculateTotal(unitPrice, quantity, couponAmount = 0) {
  const subtotal = unitPrice * quantity;
  const discounted = applyBulkDiscount(subtotal, quantity);
  return discounted - couponAmount;
}
EOF

cat > test/checkout.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyBulkDiscount, calculateTotal } from "../src/checkout.mjs";

describe("checkout", () => {
  it("applies 10% bulk discount for large orders", () => {
    assert.equal(applyBulkDiscount(12000, 12), 10800);
  });

  it("caps bulk discount at 5000 yen", () => {
    assert.equal(applyBulkDiscount(100000, 20), 95000);
  });

  it("applies coupon after bulk discount", () => {
    assert.equal(calculateTotal(1000, 12, 500), 10300);
  });
});
EOF

git add src/checkout.mjs test/checkout.test.mjs
git commit -q -m 'feat: add bulk discount for 10+ items with boundary handling and tests'

echo "$REPO_DIR"
