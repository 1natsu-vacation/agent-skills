# Notebox Playground

verify 系スキル（`1natsu-create-verify`・`1natsu-verify`・`1natsu-maintain-verify`）を実機でドッグフーディングするための、外部依存ゼロ（`node:*` 標準のみ、Node / Bun 両対応）のミニアプリです。

## 含まれる実表面

- **CLI**（`src/cli.mjs`）: `add` / `list` / `toggle` / `delete` でメモを管理する。`--data-dir` または `DATA_DIR` でデータ保存先を隔離できる。
- **Web UI / HTTP API**（`src/server.mjs`）: ARIA ラベル付きフォーム（`/`）、ヘルスチェック（`/healthz`）、JSON API（`/api/notes`）を提供する。`--port` / `PORT` と `--data-dir` / `DATA_DIR` で複数インスタンスを隔離できる。

## 実行コマンド

```bash
node --test test/app.test.mjs
node src/cli.mjs --data-dir "$TMPDIR/notebox-cli" add "First note" --tag demo
node src/server.mjs --port 0 --data-dir "$TMPDIR/notebox-web"
```

使い捨ての Git リポジトリで 3 スキルのサイクルを試す手順は [docs/guides/verify.md](../docs/guides/verify.md) を参照してください。
