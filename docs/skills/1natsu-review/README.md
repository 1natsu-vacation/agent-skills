# `1natsu-review` 設計書

`skills/1natsu-review` の設計意図・仕様・信頼境界・外部連携をまとめた開発者・保守者向けの設計書群を、配布対象外として `docs/skills/1natsu-review/` に配置している。

利用者向けの手順は [レビューガイド](../../guides/review.md) と [出荷ガイド](../../guides/ship.md) を参照する。

## 位置づけと 2 層ドキュメント構成

`1natsu-review` は、実装セッションの確証バイアスから切り離した読み取り専用の汎用コードレビュースキルとして設計している。単体での PR 前レビューと、`1natsu-ship` からの自動呼び出しの双方を担う。

利用者向けガイド（`docs/guides/`）と本設計書群（`docs/skills/1natsu-review/`）を 2 層に分けた理由は 2 つある。

- **配布物の肥大化防止**: 配布対象の `skills/1natsu-review/` に設計背景や意思決定記録を抱え込まず、実行時に必要な最小限の指示とスクリプトだけを保つ。
- **特定ベンダー語制約との分離**: 配布スキル配下の Markdown は [claude-terms.ts](../../../scripts/validate/rules/claude-terms.ts) により特定ベンダー固有語の使用が禁止されている。配布対象外へ分離することで、他ツールとの正確な比較やスクリプト側の探索候補を事実のまま記録できる。

## 全体構成

`1natsu-review` は「決定論的な前処理スクリプト（`prepare-review`）」と「薄い親エージェント骨格（[SKILL.md](../../../skills/1natsu-review/SKILL.md)）」の組み合わせで構成する。

```text
親エージェント（SKILL.md の最小骨格）
  │  引数なし＝標準実行（追加条件があれば --help を確認）
  ▼
prepare-review.mts（Node-only / 依存ゼロ）
  │  ・Git 状態解決（diffBaseRef と trustedBaseSha を分離）
  │  ・REVIEW.md 解決（固定 SHA の git show コマンド列生成）
  │  ・未追跡ファイルの件数計測と通知構築
  │  ・sections/*.md の条件付き配列結合 → プロンプトファイル書き出し
  ▼
stdout JSON（PrepareResult）
  ├─ status: "no-changes" ──▶ notices（あれば）＋「変更なし・指摘なし」で終了
  └─ status: "ready"
       ├─ execution.hops: 1 ──▶ 独立サブエージェント（Finder）1 体で探索〜最終選別を完結
       └─ execution.hops: 2 ──▶ Hop 1（Finder：純粋 JSON 配列）
                                  ├─ []（0 件）──▶ Hop 2 を起動せず終了
                                  └─ 1 件以上  ──▶ Hop 2（Fact-Checker：3 値検証＋最終選別）
```

## 基本方針

この構成を支える基本方針は次の 4 点に集約される。

1. **決定論処理とモデル判断の分離**: Git 参照解決、`REVIEW.md` の検証・列挙、フラグに応じたプロンプト組み立てといった決定論処理はすべて `prepare-review` に寄せる。LLM にはコードの読解、不具合の判定、短い自然言語化だけを任せる。
2. **汎用基盤を作らない（YAGNI）**: プロンプト合成は `1natsu-review` 専用のセクション配列結合とし、他スキルと共通のテンプレートエンジンは作らない。出力のポストフィルタもスクリプト化せず、Eval の実測で必要性が示された場合のみ検討する。
3. **ネスト 0 段の独立検証**: 2 ホップ構成（`--fact-check` ON）は、親エージェントが Hop 1 と Hop 2 を順に起動する。サブエージェントの多段ネストに依存しないため、ネスト非対応ハーネスでも独立検証が成立する。
4. **2 層の品質検証**: 決定論ロジックは `tests/1natsu-review/`（Layer 1）の使い捨て git リポジトリテストで常時検証する。バグ検出や偽陽性抑制などのモデル出力品質は [evals.json](../../../evals/1natsu-review/evals.json)（Layer 2・計 7 ケース）で検証する。

## 設計書マップ

各設計書は関心領域ごとに正本（SSOT）を分担し、他ファイルからは要約と相対リンクで参照する。

| ファイル                                                           | 関心事（正本）         | 主な内容                                                                                                                                           |
| ------------------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [review-methodology.md](./review-methodology.md)                   | レビュー手法・出力契約 | `effort` × `--fact-check` の直交 2 軸、1 / 2 ホップ実行、探索観点と 5 問 gap-sweep、`CapPlan`、重大度・`tags`・Default-Quiet、中間／最終出力契約   |
| [security-and-trust-boundary.md](./security-and-trust-boundary.md) | セキュリティ・信頼境界 | `diffBaseRef` / `trustedBaseSha` 分離、固定 SHA `git show` 列挙、`@include` と除外 31 語、2 段階信頼境界、未適用扱いと親単独通知、指示ファイル境界 |
| [prepare-spec.md](./prepare-spec.md)                               | スクリプト実装仕様     | Node-only 制約、`.mts` 6 ファイルと `sections/*.md` 12 ファイル、CLI 引数・終了コード、データ型契約、`--target`、一時ファイル管理、親駆動フロー    |
| [integrations.md](./integrations.md)                               | 外部連携・周辺境界     | `1natsu-ship` v2.0.0 との 9 工程連携・3 状態 `--rereview`・最終報告、純ローカル git 原則、外部 CLI・別モデル実行のベストエフォート境界             |
| [decisions.md](./decisions.md)                                     | 意思決定記録（ADR）    | Claude Code ローカル `/code-review` との取り込み事実・意図的差分、関心領域別の設計判断・不採用案・捨てた前提、Eval 構成、トレードオフ              |

## スコープ外・先送り事項

以下は本設計のスコープ外とし、意図的に実装しない。

- **PR 作成後の見守り・外部レビュアー対応**: `1natsu-pr-steward` の責務領域とする（[PR 見守りガイド](../../guides/pr-steward.md)）。
- **スタック PR の検出・対応**: 依存先ブランチの自動解決は `watch-pr` 側も未対応のため先送りとする。
- **サブディレクトリ `REVIEW.md` の他スキル展開**: まず `1natsu-review` 単体で運用・検証し、`1natsu-pr-steward` や `1natsu-ship` 本体への横展開は後続課題とする。
- **汎用プロンプト合成基盤・出力ポストフィルタスクリプト**: 複雑性とターン増を避けるため不採用とする。

## 関連ドキュメント

- [skills/1natsu-review/SKILL.md](../../../skills/1natsu-review/SKILL.md)
- [skills/1natsu-ship/SKILL.md](../../../skills/1natsu-ship/SKILL.md)
- [docs/skill-design.md](../../skill-design.md)
- [docs/guides/review.md](../../guides/review.md)
- [docs/guides/ship.md](../../guides/ship.md)
