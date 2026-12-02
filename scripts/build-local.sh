#!/usr/bin/env bash
# 手元で使う .app をビルドし、release/mac-arm64/live-todo.app を入れ替える（pnpm desktop:local）。
# nix-darwin は ~/Applications/live-todo.app をこの場所へのリンクにしているので、入れ替えればアプリを開き直すだけで新しい版になる。
# 別の場所にビルドしてから入れ替える理由: 開いているアプリの .app に上書きすると、古い版と新しい版が混ざって落ちることがあるため（src/build/swap-app.ts）
set -euo pipefail
cd "$(dirname "$0")/.."

NEXT_DIR=release-next
NEXT_APP="$NEXT_DIR/mac-arm64/live-todo.app"
CURRENT_APP=release/mac-arm64/live-todo.app
PREVIOUS_APP=release/previous/live-todo.app

rm -rf "$NEXT_DIR"
pnpm desktop:build
# 手元で使うだけなので、署名と公証はしない（Developer ID の証明書と Apple の鍵は CI にだけ置いている）
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir -c.mac.notarize=false -c.directories.output="$NEXT_DIR"
# electron-builder が署名を飛ばすと、Electron 本体の署名のまま中身が変わり、署名の検証が通らないので、アドホック署名し直す
codesign --force --deep --sign - "$NEXT_APP"
codesign --verify --deep --strict "$NEXT_APP"

pnpm exec tsx src/build/swap-app-cli.ts "$NEXT_APP" "$CURRENT_APP" "$PREVIOUS_APP"
rm -rf "$NEXT_DIR"
echo "入れ替えました（$CURRENT_APP）。開いているアプリは古い版のまま動いているので、開き直すと新しい版になります"
