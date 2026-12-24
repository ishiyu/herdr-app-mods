// TS のコマンド（src/bin/*.ts）が、呼び方の誤りと断る理由を stderr に出して終えるための部品

// 呼び方を出して終える。1 行目は usage: <入口のパス> <呼び方>、別の呼び方は「usage: 」と同じ幅の空白で始めて続け、
// 注記は 2 字下げで最後に続ける。入口のパスは process.argv[1] で、bun はこれを symlink を解いた実体のパスにする
// （古いパス project-threads/bin/… から呼んでも core/src/bin/… と出る）
export function usage(forms: readonly string[], options: { notes?: readonly string[]; exitCode?: number } = {}): never {
  const self = process.argv[1];
  forms.forEach((form, i) => console.error(`${i === 0 ? "usage:" : "      "} ${self} ${form}`));
  for (const note of options.notes ?? []) console.error(`  ${note}`);
  process.exit(options.exitCode ?? 1);
}

// 理由の文を出して 1 で終える
export function reject(message: string): never {
  console.error(message);
  process.exit(1);
}
