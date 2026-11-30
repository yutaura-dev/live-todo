// build/icon.svg から、配る版のアイコン（build/icon.png と build/icon.icns）を作る。
// 画像の変換の道具を増やさないため、入っている Electron で描いて PNG にし、macOS の sips・iconutil で icns にまとめる。
// 使い方: pnpm exec electron scripts/make-icon.cjs
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const svg = readFileSync(join(root, "build/icon.svg"), "utf8");

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  const image = await window.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const png = join(root, "build/icon.png");
  writeFileSync(png, image.resize({ width: 1024, height: 1024 }).toPNG());
  const iconset = join(root, "build/icon.iconset");
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    execFileSync("sips", ["-z", String(size), String(size), png, "--out", join(iconset, `icon_${size}x${size}.png`)]);
    execFileSync("sips", ["-z", String(size * 2), String(size * 2), png, "--out", join(iconset, `icon_${size}x${size}@2x.png`)]);
  }
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(root, "build/icon.icns")]);
  rmSync(iconset, { recursive: true, force: true });
  console.log("build/icon.png と build/icon.icns を作った");
  app.quit();
});
