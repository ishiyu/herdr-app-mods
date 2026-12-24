// local projects が起動する claude の --settings の env に渡す OTEL_RESOURCE_ATTRIBUTES の値。user の settings.json の env で
// テレメトリを送ると、event に作業フォルダが付かず、thread・coordinator の会話を手元の対話の会話と見分けられない。--settings の
// env は user の env と鍵ごとに合わさり、同じ鍵は --settings が勝つ。テレメトリを送らない環境では使われない。
// 値の区切りは , と = なので、どちらも入らない名前だけを渡す（project の名前は open が英小文字・数字・ハイフンに限り、
// thread の id は t<番号>）。Claude Code は OTEL_* を Bash の子に渡さないので、thread が Bash から起動した claude -p には付かない
// （親子は trace でつながる）
export function otelResourceAttributes(projectDir: string, attribute: string): string {
  // bash の ${1##*/} と同じく、最後の / の後ろをそのまま使う
  return `local_projects.project=${projectDir.slice(projectDir.lastIndexOf("/") + 1)},${attribute}`;
}
