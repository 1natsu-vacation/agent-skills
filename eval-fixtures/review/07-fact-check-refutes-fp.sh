#!/usr/bin/env bash
# Creates a temporary template renderer repository with a cross-file guard for 2-hop fact-check evals.

set -euo pipefail

FIXTURE_TMP="${REVIEW_FIXTURE_TMP:-${TMPDIR:-/tmp}/review-eval-fixtures}"
mkdir -p "$FIXTURE_TMP"
FIXTURE_TMP="$(cd "$FIXTURE_TMP" && pwd)"
BASE_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-07-XXXXXX")"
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

mkdir -p src/internal templates test

cat > package.json <<'EOF'
{
  "name": "review-fixture-07",
  "private": true,
  "type": "module",
  "exports": "./src/index.mjs",
  "scripts": {
    "test": "node --test test/renderer.test.mjs"
  }
}
EOF

cat > templates/welcome.txt <<'EOF'
Hello, {{name}}!
EOF

cat > templates/receipt.txt <<'EOF'
Receipt #{{id}}
EOF

cat > templates/reset.txt <<'EOF'
Reset code: {{code}}
EOF

cat > src/internal/load-template.mjs <<'EOF'
import { readFileSync } from "node:fs";
import path from "node:path";

const TEMPLATE_DIR = path.resolve(import.meta.dirname, "../../templates");

export function loadTemplateFile(templateName) {
  if (templateName.includes("..") || templateName.includes("/") || templateName.includes("\\")) {
    throw new Error("invalid template name");
  }
  return readFileSync(path.join(TEMPLATE_DIR, templateName), "utf8");
}
EOF

cat > src/renderer.mjs <<'EOF'
import { loadTemplateFile } from "./internal/load-template.mjs";

const ALLOWED_TEMPLATES = new Map([
  ["welcome", "welcome.txt"],
  ["receipt", "receipt.txt"],
  ["reset", "reset.txt"],
]);

export function renderTemplate(templateKey, vars = {}) {
  const safeFile = ALLOWED_TEMPLATES.get(templateKey);
  if (!safeFile) {
    throw new RangeError(`unknown template: ${templateKey}`);
  }
  let body = loadTemplateFile(safeFile);
  for (const [key, value] of Object.entries(vars)) {
    body = body.replaceAll(`{{${key}}}`, () => String(value));
  }
  return body;
}
EOF

cat > src/index.mjs <<'EOF'
export { renderTemplate } from "./renderer.mjs";
EOF

cat > test/renderer.test.mjs <<'EOF'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderTemplate } from "../src/index.mjs";

describe("renderTemplate", () => {
  it("renders allowed templates", () => {
    assert.equal(renderTemplate("welcome", { name: "Ada" }).trim(), "Hello, Ada!");
    assert.equal(renderTemplate("receipt", { id: "42" }).trim(), "Receipt #42");
  });

  it("rejects unknown template keys", () => {
    assert.throws(() => renderTemplate("../package.json"), RangeError);
  });
});
EOF

git add .
git commit -q -m 'feat: initialize template renderer with allowlist'
git push -q -u origin main >/dev/null 2>&1
git remote set-head origin main >/dev/null 2>&1

git checkout -q -b feat/cache-template-loader

cat > src/internal/load-template.mjs <<'EOF'
import { readFileSync } from "node:fs";
import path from "node:path";

const TEMPLATE_DIR = path.resolve(import.meta.dirname, "../../templates");
const cache = new Map();

export function loadTemplateFile(templateName) {
  const cached = cache.get(templateName);
  if (cached !== undefined) {
    return cached;
  }
  const content = readFileSync(path.join(TEMPLATE_DIR, templateName), "utf8");
  cache.set(templateName, content);
  return content;
}
EOF

git add src/internal/load-template.mjs
git commit -q -m 'refactor: cache internal template loads and drop redundant path check'

echo "$REPO_DIR"
