// user が coordinator を新しい会話で開き直すときに打つコマンド。handoff --exit が coordinator に伝えさせ、open が claude の
// 起動の前に画面に出す。open は repo の中で打つ（project のフォルダを git の最上位から決める）。README は bin/pj に pj の
// alias を付けるよう勧めている（pj open <引数> は bin/open <引数> と同じ）。<bin> は pj を置いた bin/ のフォルダ。
// 文のバッククォートは Markdown のコードの印
export function reopenCommand(name: string, bin: string): string {
  return `\`pj open ${name} --new\`（pj が無ければ \`${bin}/pj open ${name} --new\`。repo の中で打つ）`;
}
