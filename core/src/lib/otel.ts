// local projects が起動する claude の --settings の env に渡す OTEL_RESOURCE_ATTRIBUTES の値。_lib.sh の otel_resource_attributes の
// 写しで、open・launch_thread が使うので bash の側も残る。なぜこの属性を付けるか・値に使える字は _lib.sh の説明を参照
export function otelResourceAttributes(projectDir: string, attribute: string): string {
  // bash の ${1##*/} と同じく、最後の / の後ろをそのまま使う
  return `local_projects.project=${projectDir.slice(projectDir.lastIndexOf("/") + 1)},${attribute}`;
}
