// 全 project 共通の決まり（user が手で書く。無くてもよい）のフォルダ。coordinator-rules.md は coordinator だけが従い、
// thread-rules.md は thread が従う（start が thread の prompt に写す）。repo 固有は <repo の元の checkout> の置き場の
// repo-coordinator-rules.md と repo-thread-rules.md（読む順は state.js の policyPathsOf）。open・handoff・start が prompt の
// {rules_dir} に使う。
// XDG_CONFIG_HOME を見るのは、テストに手元のファイルを読ませないため。bash の ${X:-…} と同じく空なら既定に戻す。
// 呼ぶたびに環境から決める（単体テストが 1 つのプロセスで置き場を替えるため）
export function rulesDir(): string {
  return `${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/local-projects`;
}
