# src/bench

`src/llm` の問い・書き物の性能を測り、改善するためのハーネス。アプリの実装とは独立していて、`src/llm` だけに依存する。

## 走らせ方

```sh
pnpm bench --difficulty easy --split dev --trials 1 --max-usd 0.2 --config baseline
```

- 実 API（gpt-6-luna）を呼ぶので課金される。走らせる前に費用の上限を見積もり、`--max-usd` を超えるなら止める
- 鍵は `LIVE_TODO_SECRET_LLM_OPENAI_API_KEY`（`.env.local`）から読む
- 結果は `bench-results/`、費用の台帳は `bench-costs.jsonl`、答えのキャッシュは `bench-cache.jsonl`（どれもコミットしない）
- 実データのケースは `bench-data/routing-real.json`（コミットしない。quipper のデータは使わない）

## 決まりごと

- **費用は必ず記録する**: AI は `metered.ts` の層を通して呼ぶ。単価表（`prices.ts`）にないモデルは呼べない（今は gpt-6-luna だけ）
- **dev と heldout**: 改善中に見てよいのは dev の結果だけ。heldout は段階の終わりの確認にだけ走らせ、失敗の中身は表示しない
- **採点はアプリの振る舞いで**: 確率の区分ではなく、routing.spec の判断表が決める振る舞い（紐づける・計画に足す など）で採点する
- **過学習を防ぐ**: ケースに固有の言葉が問いの文面に入ったら、データの検査（`checkBenchmark`）で落ちる。直すときは失敗の種類を一般的な言い方で直し、ケースの言葉を文面に入れない
- **正解は仕様から付ける**: 合成データの作者には問いの文面（`src/llm/decision/questions/`）を読ませない
- **直す順**: ハーネス（渡す材料）→ 閾値 → 問いの文面。1 回に 1 つだけ変え、変更前後をケース単位で比べる（`eval-kit.ts compare`）

## 記録

### 2026-11-29 easy / dev の最初の baseline（振り分けの 4 問、3 試行）

| 問い | 通過 | 失敗 |
|---|---|---|
| routing.fact-requests-work | 24/26（92.3%） | req-real-01・req-real-03 |
| routing.fact-belongs-to-task | 26/26（100%） | なし |
| routing.work-outlives-task | 19/20（95.0%） | out-e-11 |
| routing.work-needs-new-action | 19/20（95.0%） | act-e-06 |

- 費用: 276 回で $0.0139（入力 138,546 トークン）。見積もりの上限は $0.058
- **3 試行の確率はすべてのケースで同じだった**（92 件中、揺れたケース 0 件）。gpt-6-luna の Decisions は同じ入力に同じ確率を返すので、試行を増やしても情報は増えない
- Generation（`routing.extract-work`）の Structured Outputs が gpt-6-luna で動くことを 1 回だけ確かめた（$0.0000833）

失敗の振り分け（4 値。最初に誤った地点で分類する）:

| ケース | 振り分け | 最初に誤った地点 | メモ |
|---|---|---|---|
| req-real-01 | 本当の失敗（ただし材料の不足も疑う） | 自分のリポジトリへの bot の依存更新 PR（本文なし）を、知らせと読んだ（p=0.11） | 取り込むかの確認とマージは本人がする。渡す材料に「誰の対応を待っているか」がないので、まずハーネス（GitHub の事実の appLines）で直せないかを見る |
| req-real-03 | 実行環境の問題（ケースの材料が足りない） | 予定の招待メールを、題名だけで渡している（p=0.13） | 古い DB には本文と出欠の状態がなく、アプリが本来渡す材料より少ない。問いの失敗とは言いにくい |
| out-e-11 | 要判断（ケースがあいまいな可能性） | 「CI の lint エラーを直す」を、PR の外の別件と読んだ（p=0.95） | 作業の説明に「どの PR の CI か」が書かれておらず、PR の外の失敗とも読める。ケースを直すかは要判断 |
| act-e-06 | 本当の失敗 | ニュースレターから切り出された「新機能を確認する」を、行動が要ると読んだ（p=0.77 → 提案） | 作業の題が依頼の形（〜する）だと、事実が知らせだけでも引っ張られている。実際の流れでは①で止まるはずの入力 |

### 問いごとの到達状況（gpt-6-luna、1 試行）

| 問い | easy dev | easy heldout | medium dev | medium heldout | hard dev | hard heldout | adversarial | 改善 |
|---|---|---|---|---|---|---|---|---|
| routing.fact-requests-work | 29/29 | 13/14 | 19/20 | 10/10 | 17/18 | 8/8 | 0/4 破られた | 版 2: 対応を待っている形の事実を作業に数える（easy heldout 12→13/14） |
