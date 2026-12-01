# ADR-0013: Claude Code には読むことを広く許し、書き込みだけを止める

- **Status**: Accepted（作り直しのアプリで調べる作業に渡す道具（gh の読むだけのコマンド・`live-todo-clone`）は [ADR-0027](0027-one-request-for-claude-code.md) で置き換えた。GitHub はアプリの MCP サーバーを通して読む）
- **Date**: 2026-11-26
- **Deciders**: YutaUra

## Context

Task への質問（「ぴあ会員は何の目的で登録したか」など）に答えるには、Task の元の項目だけでは足りないことが多い。
過去のメール・予定・ドライブのファイル・GitHub の PR や CI の結果・Web のページを読めないと、Claude Code は
「分かりませんでした」と答え、調べ方をユーザーに頼むことになる。

これまでは、他人が書いた内容（メール・PR）に仕込まれた指示で情報を外に出されるのを恐れ、Claude Code に渡す道具を
絞っていた（WebFetch を渡さない、Gmail は Gmail の Task だけ、など）。ユーザーからは、読む権限はなるべく広く与えて
便利にし、書き込みなどダメなことだけを止めてほしいと求められた。

## Decision

- Claude Code には、読むことを広く許す。質問に答えるときは次を渡す
  - ファイルを読む・探す（Read・Grep・Glob）、Web を検索する・ページを開く（WebSearch・WebFetch）
  - Google（gws）: Gmail・カレンダー・ドライブ・ドキュメント・スプレッドシート・連絡先を読むだけのコマンド（Gmail のアカウントで Claude Code で考えるのを有効にしているとき）
  - GitHub（gh）: PR・issue・CI・リポジトリ・リリースを見る・検索するだけのコマンドと、clone したリポジトリの履歴を読む git のコマンド（GitHub のアカウントで有効にしているとき）
- 書き込みは止める。止め方は重ねる
  - 許可するコマンドを、読むだけのサブコマンドに限る（`gws gmail users messages list` などを名指しする）。送信・ゴミ箱・ラベルの変更・予定の作成・コメント・merge・`gh api`（書き込みにも使える）・`git push` は許可しない。許可しないものは確認を出さずに拒否される
  - 編集の道具（Edit・Write）を渡さない
  - コマンドは sandbox の中で動かす。書き込めるのは作業場所だけ、通信は使う API（Google・GitHub）だけ。アプリの秘密情報・DB・設定・ほかの Task の作業場所、`~/.ssh` などは読ませない
  - gh は証明書の確認に macOS の仕組み（trustd）を使うので、GitHub を読ませるときは `enableWeakerNetworkIsolation` を付ける
- 外部への書き込みは、これまでどおりユーザーの承認を経てアプリが行う（charter）
- 作り直しのアプリでは、作業場所を閉じ込める sandbox ができるまで、渡す道具を Web の 2 つ（WebSearch・WebFetch）だけにする（ファイルを読む道具で `.env.local` や `~/.ssh` を読めてしまうため）。sandbox ができたら、上のとおりに広げる
- 作り直しのアプリでも、直す作業のために作業場所を閉じ込める sandbox ができたので、調べる作業を上のとおりに広げた（2026-12-01。それまでは Web の 2 つだけで、WebFetch も前もって許していなかったため断られ、private リポジトリの PR を読めずに「確認できない」と答えていた）
  - 渡す道具: 作業場所のファイルを読む・探す（Read・Grep・Glob）、WebSearch・WebFetch、Bash。Bash は gh の読むだけのコマンドと、アプリが置く clone するコマンド（`live-todo-clone owner/repo [ref]`）だけを許す（Bash を丸ごと許すと、gh に渡したトークンで curl などから書き込めてしまうため）
  - `gh repo clone` と git のコマンドは許さない。clone の `--` のあとに git の引数（`-c core.fsmonitor=<コマンド>` など）を渡して設定を仕込めば、そのあとの git のコマンドで任意のコマンドが動き、トークンで書き込める（`git grep -O<コマンド>` も同じ）。代わりに `live-todo-clone` を置く。引数（owner/repo と ref）を確かめ、hooks と fsmonitor を切り、利用者の git の設定を読まず、https だけで、決まった引数で clone する。トークンは引数ではなく `GIT_CONFIG_*` の環境変数で渡す。clone したコードは Read・Grep・Glob で読ませる
  - Claude Code の sandbox は `.git/config` と `.git/hooks` への書き込みを断る（まさに設定を仕込む手口を防ぐため）。なので clone は `--separate-git-dir` で git のデータを `.git` ではない場所に分け、`--template=` で hooks の雛形を写さない
  - gh には、利用者の gh のログインではなく、アプリが預かっている GitHub アカウントのトークンを渡す（Task の事実の GitHub アカウントを先に、なければつないでいるほかの GitHub アカウント）。直す作業には渡さない（ADR-0012）
  - sandbox はホームとアプリのデータを読ませず、この Task の作業場所（と clone するコマンドの置き場）だけを読ませ、書けるのは clone の置き場（作業場所の `repos`）だけにする（gh の設定に alias を書き込んで、許したコマンドの名前で別の動きをさせないため）。通信は GitHub だけにする
  - gws（Google）は、まだ渡していない
  - 2026-12-01 に、アプリと同じ引数で、`gh pr view`・`gh pr diff` で PR を読めること、`gh pr comment`・環境変数を前に付けたコマンド・ファイルへのリダイレクトが拒否されることを確かめた。`live-todo-clone` で PR の head を clone して Read で読めること、`-c`・`--upload-pack` を仕込んだ呼び出しと `gh repo clone` が断られることも確かめた。clone したリポジトリで `git log` は使えない（履歴は gh で見る）
- 2026-11-26 に、アプリと同じ引数で、gws で Gmail を読めること・`gws gmail users messages trash` と `gh pr comment` が拒否されること・gh で GitHub を読めることを確かめた

## Alternatives Considered

- **質問に関係するものだけを渡す（Gmail は Gmail の Task だけ、WebFetch は渡さない）**: 安全側だが、答えに必要な情報に届かず役に立たない回答になる（#368）
- **アプリが検索して結果を渡す（2 段階）**: 道具を渡さずに済むが、何を調べるかを一度で決めきれず、調べながら深掘りできない

## Consequences

### Positive

- 質問に、メール・予定・GitHub・Web をまたいで調べた答えが返る
- 読むか書くかで線を引くので、新しい道具を足すときの判断がしやすい

### Negative

- 他人が書いた内容に仕込まれた指示で、読んだ情報を Web の検索語や開く URL に載せて外に出される余地が残る（書き込みは止まる）。会社のアカウントのデータは、そのアカウントで Claude Code を有効にしたときだけ渡る（charter の前提と制約）
- 許可するコマンドを名指しで並べるので、gws・gh に読むだけの新しいサブコマンドが増えても、足すまで使えない

## References

- [ADR-0012](0012-claude-code-commands-for-fixes.md)（PR の修正で Claude Code にコマンドを許す）
