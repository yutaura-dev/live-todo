import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { swapApp } from "./swap-app.js";

/** scripts/build-local.sh から呼ぶ: tsx src/build/swap-app-cli.ts <ビルドした .app> <開く場所の .app> <退避の場所の .app> */
const [next, current, previous] = process.argv.slice(2);
if (next === undefined || current === undefined || previous === undefined) throw new Error("使い方: swap-app-cli.ts <next> <current> <previous>");

NodeRuntime.runMain(swapApp({ next, current, previous }).pipe(Effect.provide(NodeFileSystem.layer)));
