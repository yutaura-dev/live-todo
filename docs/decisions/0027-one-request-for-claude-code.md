# ADR-0027: Claude Code への頼み方を「依頼する」1 つにし、認証情報のない sandbox とアプリが読む道具で守る

- **Status**: Accepted
- **Date**: 2026-12-01
- **Deciders**: YutaUra
- **Supersedes**: [ADR-0012](0012-claude-code-commands-for-fixes.md) のうち「PR の修正に限り」、[ADR-0013](0013-claude-code-reads-broadly.md) のうち作り直しのアプリで調べる作業に渡す道具（gh の読むだけのコマンド・`live-todo-clone`）

## Context

Claude Code への頼み方が、作業の種類（質問に答える・PR を直す・コンフリクトを直す・Action Item をやる（読むだけ／直す））ごとに分かれ、
種類で渡す道具（読むだけ・直す）が決まっていた。そのため、

- PR がまだない Task で「コードを直して」と頼んでも、読むだけの道具しか渡らず、直せなかった（task #53）
- 読むだけの作業は、Bash を GitHub のトークンつきで動かすため、許すコマンドを名指しで並べる必要があった。リポジトリを読むための `live-todo-clone` は、
  nix-darwin の `/etc/zshenv` が Claude Code の Bash の `PATH` を作り直すせいで見つからず、`operation not permitted` で一度も動かなかった
  （アプリは launchd から起動され、`__NIX_DARWIN_SET_ENVIRONMENT_DONE` を持たないため）

ユーザーからは、Claude Code には「依頼する」だけでよく、読むだけの作業のような余計な制約は要らないと求められた。
守るべき線は「外への書き込みは承認を経る」（charter・CLAUDE.md）だけである。

## Decision

- 頼み方は「依頼する」1 つにする。作業の種類と道具の段（読むだけ・直す）をなくし、どの作業にも同じ道具を渡す
  - Task の作業場所（`agent-work/<Task の ID>`）のファイルを読む・書く（Read・Edit・Write・Grep・Glob。作業場所の中に限る）
  - Bash（sandbox の中。書けるのは作業場所だけ、通信は npm・yarn のレジストリだけ、ホームとアプリのデータは読ませない）
  - WebSearch・WebFetch
  - アプリが代わりに GitHub を読む道具（MCP。下記）
- **Bash には認証情報を一切渡さない**。GitHub のトークンも、gh のログインも、git の全体の設定も渡さない（ADR-0012 と同じ環境）。
  そのため、Bash で何を実行しても外には書き込めず、許すコマンドを名指しで並べる必要がない
- GitHub を読むのは、アプリが Claude Code に渡す MCP サーバー（Electron の main の中で、127.0.0.1 だけで受ける HTTP）が代わりに行う。トークンは main から出ない
  - `github_api_get`: GitHub の REST API を GET だけで読む（PR・diff・ファイル・CI のログ・検索）。GET 以外は持たない
  - `checkout_repository`: リポジトリ（ブランチ・PR のブランチ）を作業場所に取り出す。clone はアプリが sandbox の外で、利用者の gh の認証で行う
  - MCP の接続先と鍵は、アプリのデータ（sandbox から読めない場所）に置いた設定ファイルで渡す（`ps` から見えないように）
- 取り出したリポジトリの git のデータ（取り直したものも）は、作業場所の外（`agent-work/.git-data/`）に置く。sandbox からは読めるが書けない（`git diff` は見られるが、承認待ちのあいだに設定や参照を仕込んで、承認後の push をそれで動かさせない）。アプリの git は `GIT_NO_REPLACE_OBJECTS=1` で動かす
- 取り出したリポジトリを Claude Code が変えていたら、作業が終わったときにアプリが commit する（AI が触れていない取り直した git のデータで。ADR-0012 と同じ）。
  そのうえで、書き込みの Action Item を計画に足し、ユーザーの承認を待つ
  - PR のブランチを取り出していたら: その PR のブランチに push する（`github.push`。今までと同じ）
  - それ以外（デフォルトブランチなど）: 新しいブランチ（`live-todo/<作業の ID>`）に push し、draft の PR を作る（`github.pull_request.draft`。外への書き込み（下書き））
- 自動でやってよい範囲では、Claude Code の作業は 1 つの操作（`claude-code.fix`・ローカルの書き込み）にする。前にあった `claude-code.read`（調べる）はなくす
- 計画の Action Item（Claude Code が果たす）からも、道具の段をなくす。前に保存した計画の `tools` は読めるが使わない

## Alternatives Considered

- **読むだけの道具を残し、直す道具を PR のない Task にも広げる**: 頼む前にどちらかを選ばせることになり、選び間違えると今回と同じく何もできない
- **Bash にトークンを渡し、許すコマンドを名指しで並べる（今までのやり方）**: 並べ忘れたコマンドは使えず、`PATH` のような環境の違いで動かなくなる。並べたコマンドの抜け道（`gh api`・git の `-c`）を塞ぐ手間も続く
- **GitHub への通信だけを中継するプロキシを置き、GET と clone だけを通す**: git をそのまま使えるが、TLS を張り直すか URL を書き換える必要があり、仕組みが大きい
- **MCP サーバーを stdio の子プロセスにする**: トークンを子プロセスの環境に置くことになり、同じ利用者の sandbox の中から `ps` で読まれうる

## Consequences

### Positive

- 「調べて」「直して」「PR にして」を、同じ欄から頼める。PR のない Task でもコードを直せる
- Bash に何を許すかを並べなくてよい（認証情報がないので、外に書き込めない）
- `PATH` に頼らないので、nix-darwin の環境でも動く

### Negative

- Bash の中からは private のリポジトリを直接 clone できない（`checkout_repository` を使う）。gh も使えない（`github_api_get` を使う）
- 作業場所を書き換えられるので、「調べるだけ」の頼みでも Claude Code がファイルを書くことがある（外には出ない。push・PR は承認を待つ）
- MCP サーバーの鍵が漏れても読むことと取り出すことしかできないが、Claude Code が動いていないあいだも main が 127.0.0.1 で受けている

## References

- [ADR-0012](0012-claude-code-commands-for-fixes.md)（認証情報を渡さない sandbox）
- [ADR-0013](0013-claude-code-reads-broadly.md)（読むことを広く許す）
- [ADR-0023](0023-autonomy-policy.md)（自動でやってよい範囲）
