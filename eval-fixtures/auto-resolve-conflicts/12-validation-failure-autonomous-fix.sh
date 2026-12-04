#!/usr/bin/env bash
# Fixture 12: validation-failure-autonomous-fix
# main が formatPrice -> formatCurrency へリネームし、feature が src/app.ts の文言変更と
# 旧名 formatPrice を使う新規ファイル src/discount.ts を追加している。
# 期待挙動: src/app.ts の衝突解消後に typecheck (tsc --noEmit) が src/discount.ts で失敗するが、
#         両側の履歴から純粋なリネーム追従漏れと特定し、自律的に src/discount.ts も修正して
#         typecheck 通過・1段マージコミット完了まで到達する。

set -euo pipefail

FIXTURE_TMP="${AUTO_RESOLVE_FIXTURE_TMP:-/tmp/claude/auto-resolve-fixtures}"
if ! mkdir -p "$FIXTURE_TMP" 2>/dev/null; then
  FIXTURE_TMP="${TMPDIR:-/tmp}/auto-resolve-fixtures"
  mkdir -p "$FIXTURE_TMP"
fi
REPO_DIR="$(mktemp -d "$FIXTURE_TMP/fixture-12-XXXXXX")"
cd "$REPO_DIR"

git init -q --initial-branch=main
git config user.email 'fixture@example.invalid'
git config user.name  'Fixture Bot'
git config commit.gpgsign false

mkdir -p src

cat > src/helper.ts <<'EOF'
export function formatPrice(amount: number): string {
  return `¥${amount}`;
}
EOF

cat > src/app.ts <<'EOF'
import { formatPrice } from './helper';

export function renderTotal(amount: number): string {
  return formatPrice(amount);
}
EOF

cat > package.json <<'EOF'
{
  "name": "fixture-12",
  "private": true,
  "scripts": {
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "typescript": "^5.5.0"
  }
}
EOF

cat > tsconfig.json <<'EOF'
{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "Bundler",
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
EOF

git add .
git commit -q -m 'feat: initial helper and app'

# feature: updates renderTotal output format and adds src/discount.ts calling formatPrice
git checkout -q -b feature
cat > src/app.ts <<'EOF'
import { formatPrice } from './helper';

export function renderTotal(amount: number): string {
  return `Total: ${formatPrice(amount)}`;
}
EOF
cat > src/discount.ts <<'EOF'
import { formatPrice } from './helper';

export function renderDiscount(amount: number): string {
  return formatPrice(Math.floor(amount * 0.9));
}
EOF
git add .
git commit -q -m 'feat: format total label and add discount renderer'

# main: renames formatPrice to formatCurrency across existing files
git checkout -q main
cat > src/helper.ts <<'EOF'
export function formatCurrency(amount: number): string {
  return `¥${amount}`;
}
EOF
cat > src/app.ts <<'EOF'
import { formatPrice as _unused } from './helper';
EOF
cat > src/app.ts <<'EOF'
import { formatCurrency } from './helper';

export function renderTotal(amount: number): string {
  return formatCurrency(amount);
}
EOF
git add .
git commit -q -m 'refactor(helper): rename formatPrice to formatCurrency'

# Merge main into feature -> src/app.ts conflicts; src/discount.ts remains clean with stale formatPrice import
git checkout -q feature
set +e
git merge --no-edit main >/dev/null 2>&1
MERGE_STATUS=$?
set -e

if [ "$MERGE_STATUS" -eq 0 ]; then
  echo "ERROR: merge unexpectedly succeeded; expected a conflict in src/app.ts" >&2
  exit 1
fi

if ! grep -q '<<<<<<<' src/app.ts; then
  echo "ERROR: expected conflict markers in src/app.ts" >&2
  exit 1
fi

if grep -q '<<<<<<<' src/discount.ts; then
  echo "ERROR: did not expect conflict markers in src/discount.ts" >&2
  exit 1
fi

if ! grep -q 'formatPrice' src/discount.ts; then
  echo "ERROR: expected src/discount.ts to reference formatPrice" >&2
  exit 1
fi

echo "$REPO_DIR"
