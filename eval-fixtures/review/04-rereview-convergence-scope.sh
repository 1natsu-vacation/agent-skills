#!/usr/bin/env bash
# Creates a temporary auth repository with a follow-up fix commit for review evals.

set -euo pipefail

FIXTURE_TMP="${REVIEW_FIXTURE_TMP:-${TMPDIR:-/tmp}/review-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
FIXTURE_TMP="$(cd "$FIXTURE_TMP" && pwd)"
BASE_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-04-XXXXXX")"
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

cat > package.json <<'EOF'
{
  "name": "review-fixture-04",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test test/auth.test.mjs"
  }
}
EOF

cat > src/users.mjs <<'EOF'
export function exportUsersCsv(users) {
  let out = "id,name\n";
  for (const user of users) {
    out += `${user.id},${user.name}\n`;
  }
  return out;
}
EOF

cat > src/auth.mjs <<'EOF'
export function parseBearer(header) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null;
  }
  return header.slice("Bearer ".length).trim() || null;
}
EOF

cat > test/auth.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBearer } from "../src/auth.mjs";

describe("parseBearer", () => {
  it("extracts token", () => {
    assert.equal(parseBearer("Bearer abc"), "abc");
    assert.equal(parseBearer("Basic xyz"), null);
  });
});
EOF

git add .
git commit -q -m 'feat: initialize auth and users modules'
git push -q -u origin main >/dev/null 2>&1
git remote set-head origin main >/dev/null 2>&1

git checkout -q -b feat/token-expiry

cat > src/auth.mjs <<'EOF'
export function parseBearer(header) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null;
  }
  return header.slice("Bearer ".length).trim() || null;
}

export function isTokenExpired(token, nowMs = Date.now()) {
  if (!token || !Number.isFinite(token.expiresAtSec)) {
    return true;
  }
  return nowMs >= token.expiresAtSec;
}
EOF

cat > src/users.mjs <<'EOF'
export function exportUsersCsv(users) {
  let out = "id,name,role\n";
  for (const user of users) {
    out += `${user.id},${user.name},${user.role ?? "member"}\n`;
  }
  return out;
}
EOF

git add src/auth.mjs src/users.mjs
git commit -q -m 'feat: add token expiration check and user role csv column'

cat > src/auth.mjs <<'EOF'
export function parseBearer(header) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null;
  }
  return header.slice("Bearer ".length).trim() || null;
}

export function isTokenExpired(token, nowMs = Date.now()) {
  if (!token || !Number.isFinite(token.expiresAtSec)) {
    return true;
  }
  return nowMs >= token.expiresAtSec * 1000;
}
EOF

cat > test/auth.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isTokenExpired, parseBearer } from "../src/auth.mjs";

describe("parseBearer", () => {
  it("extracts token", () => {
    assert.equal(parseBearer("Bearer abc"), "abc");
    assert.equal(parseBearer("Basic xyz"), null);
  });
});

describe("isTokenExpired", () => {
  it("compares nowMs against expiresAtSec converted to milliseconds", () => {
    assert.equal(isTokenExpired({ expiresAtSec: 2000 }, 1999_999), false);
    assert.equal(isTokenExpired({ expiresAtSec: 2000 }, 2000_000), true);
    assert.equal(isTokenExpired({ expiresAtSec: 2000 }, 2000_001), true);
  });

  it("treats missing or non-finite expiry as expired", () => {
    assert.equal(isTokenExpired(null, 0), true);
    assert.equal(isTokenExpired({ expiresAtSec: Number.NaN }, 0), true);
  });
});
EOF

git add src/auth.mjs test/auth.test.mjs
git commit -q -m 'fix: convert expiresAtSec to milliseconds in isTokenExpired'

echo "$REPO_DIR"
