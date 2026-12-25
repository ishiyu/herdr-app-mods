// 外の sleep で待つ。agent の層（agent/claude-code/）からも層の外からも使う
import { spawnSync } from "node:child_process";

// 外の sleep を起動して待つ（テストの偽物の sleep が PATH から効く）
export function sleepSeconds(seconds: number): void {
  const result = spawnSync("sleep", [String(seconds)], { stdio: "inherit" });
  if (result.error) throw result.error;
}
