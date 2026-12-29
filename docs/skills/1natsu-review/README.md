# `1natsu-review` 設計書

`skills/1natsu-review` の設計意図・仕様・信頼境界・外部連携をまとめた開発者・保守者向けの設計書群を、配布対象外として `docs/skills/1natsu-review/` に配置している。

利用者向けの手順は [レビューガイド](../../guides/review.md) と [出荷ガイド](../../guides/ship.md) を参照する。

## 位置づけと 2 層ドキュメント構成

`1natsu-review` は、実装セッションから切り離した読み取り専用の汎用コードレビュー部品として設計している。単体での PR 前レビューと、`1natsu-ship` からの自動呼び出しの双方を担う。

スキル利用者向けガイド（`docs/guides/`）と本設計書群（`docs/skills/1natsu-review/`）を分離した理由は 2 つある。

- **配布物の肥大化防止**: 配布対象の `skills/1natsu-review/` に設計背景や ADR を抱え込まず、実行時に必要な最小限の指示とスクリプトだけを保つ。
- **特定ベンダー語制約との分離**: 配布スキル配下の Markdown は [claude-terms.ts](../../../scripts/validate/rules/claude-terms.ts) により特定ベンダー固有語の使用が禁止されている。配布対象外へ分離することで、他ツールとの正確な比較や `.mts` 側のファイル探索候補を事実のまま記録できる。

## アーキテクチャ概要（案 B：`prepare` 単独＋セクション合成）

`1natsu-review` は「決定論的な前処理スクリプト（`prepare`）」と「薄い親エージェント骨格（[SKILL.md](../../../skills/1natsu-review/SKILL.md)）」の組み合わせで構成する。

```text
親エージェント（SKILL.md の最小骨格）
  │  1. 引数なし＝標準実行（追加条件があれば --help を確認）
  ▼
prepare-review.mts（Node-only / 依存ゼロ）
  │  ・Git 状態解決（diffBaseRef と trustedBaseSha を分離）
  │  ・REVIEW.md 解決（固定 SHA の git show コマンド列生成）
  │  ・未追跡ファイルの件数計測と通知構築
  │  ・sections/*.md の条件付き配列 Concat → プロンプトファイル書き出し
  ▼
stdout JSON（PrepareResult）
  ├─ status: "no-changes" ──▶ notices（あれば）＋「変更なし・指摘なし」で終了
  └─ status: "ready"
       ├─ execution.hops: 1 ──▶ 独立サブエージェント（Finder）1 体で探索〜最終選別を完結
       └─ execution.hops: 2 ──▶ Hop 1（Finder：純粋 JSON 配列）
                                  ├─ []（0 件）──▶ Hop 2 を起動せず終了
                                  └─ 1 件以上  ──▶ Hop 2（Fact-Checker：3 値検証＋最終選別）
```

この構成を支える基本方針は次の 4 点に集約される。

1. **責務の分離**: Git 参照解決、`REVIEW.md` の検証・列挙、フラグに応じたプロンプト組み立てといった決定論処理はすべて `prepare` に寄せる。LLM にはコードの読解、問題判断、短い自然言語化だけを任せる。
2. **汎用エンジンを作らない（YAGNI）**: プロンプト合成は `1natsu-review` 専用の素直なセクション配列 Concat とし、他スキルとの共通テンプレート基盤化は行わない。出力のポストフィルタもスクリプト化せず、Eval の実測で必要性が示された場合のみ後続で検討する。
3. **ネスト 0 段の独立検証**: 2 ホップ構成（`--fact-check` ON）は、親エージェントが Hop 1 と Hop 2 を順に起動する。サブエージェントの多段ネストに依存しないため、ネスト非対応ハーネスでも独立検証が成立する。
4. **2 層の品質検証**: 決定論ロジックは `tests/1natsu-review/`（Layer 1）の使い捨て git リポジトリテストで常時検証する。バグ検出や偽陽性抑制などのモデル出力品質は [evals.json](../../../evals/1natsu-review/evals.json)（Layer 2・計 7 ケース）で検証する。

## 設計書マップ

| ファイル                                                           | 関心事                 | 主な内容                                                                                                                                                                                                                               |
| ------------------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [review-methodology.md](./review-methodology.md)                   | レビュー手法・出力契約 | `effort` × `--fact-check` の直交 2 軸、Angle A〜E＋Conventions、5 問 gap-sweep、2 段階上限、トークン効率ガード、`tags` 3 種、Default-Quiet、Hop 1 JSON／最終 Markdown 契約                                                             |
| [security-and-trust-boundary.md](./security-and-trust-boundary.md) | セキュリティ・信頼境界 | `diffBaseRef` / `trustedBaseSha` 分離（案 6-A'）、固定 SHA 列挙、2 段階信頼境界（Stage 1 / Stage 2）、`@include`・除外 31 語・symlink/150KB ガード、未適用扱いと案 N1、プロジェクト指示ファイル（白紙案 X）、完全読み取り専用（案 F1） |
| [prepare-spec.md](./prepare-spec.md)                               | スクリプト実装仕様     | `prepare-review.mts` のモジュール分割と `sections/*.md` 12 ファイル、CLI 引数・終了コード、`PrepareResult` 等の型契約、`--target` 種別、`$TMPDIR` / `--out-dir`・`cleanupPaths`、Node-only 制約                                        |
| [integrations.md](./integrations.md)                               | 外部連携・周辺境界     | `1natsu-ship` v2.0.0 9 工程と再検証分業、3 状態 `--rereview` と修正 0 件時の呼び出し規約、案 D2 報告、純ローカル git 原則（P3）、外部モデル Spawn（案 M1）                                                                             |
| [decisions.md](./decisions.md)                                     | 意思決定記録（ADR）    | Claude Code ローカル `/code-review` との採用事実・差分表、再設計で検討した全対照案、捨てた前提、トレードオフの集約                                                                                                                     |

## スコープ外・先送り事項

以下は本設計のスコープ外とし、意図的に実装しない。

- **PR 作成後の見守り・外部レビュアー対応**: `1natsu-pr-steward` の責務領域とする（[PR 見守りガイド](../../guides/pr-steward.md)）。
- **スタック PR の検出・対応**: 依存先ブランチの自動解決は `watch-pr` 側も未対応のため先送りとする。
- **サブディレクトリ `REVIEW.md` の他スキル展開**: まず `1natsu-review` 単体で実装・運用して検証し、`1natsu-pr-steward` や `1natsu-ship` 本体への横展開は後続 Issue で扱う。
- **汎用プロンプト合成基盤・出力ポストフィルタスクリプト**: 複雑性とターン増を避けるため不採用とする。

## 関連ドキュメント

- [skills/1natsu-review/SKILL.md](../../../skills/1natsu-review/SKILL.md)
- [skills/1natsu-ship/SKILL.md](../../../skills/1natsu-ship/SKILL.md)
- [docs/skill-design.md](../../skill-design.md)
- [docs/guides/review.md](../../guides/review.md)
- [docs/guides/ship.md](../../guides/ship.md)
