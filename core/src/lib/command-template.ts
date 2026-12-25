// coordinator の command の雛形（prompts/commands/*.md）を描いた後の文を、説明・引数の例・本文に分ける。説明と引数の例は agent に
// よらない中身なので雛形に 1 つ置き、command の形（front matter の書式・置き場）は agent の実装（writeCoordinatorCommands）が書く。
// 雛形の形: 先頭が ---、次の --- までが「description: <値>」と任意の「argument-hint: <値>」、閉じの後に空行が 1 つ、その後ろが本文

export type CommandTemplate = { description: string; argumentHint: string | null; text: string };

// 形が違えば、雛形の名前を添えて投げる（雛形の書き誤りを open の時点で止める）
export function splitCommandTemplate(rendered: string, name: string): CommandTemplate {
  const fail = (reason: string): never => {
    throw new Error(`command の雛形 ${name} の front matter の形が違います: ${reason}`);
  };
  if (!rendered.startsWith("---\n")) fail("先頭が --- の行ではない");
  const close = rendered.indexOf("\n---\n", "---".length);
  if (close < 0) fail("閉じの --- の行が無い");
  const rest = rendered.slice(close + "\n---\n".length);
  if (!rest.startsWith("\n")) fail("閉じの --- の後に空行が無い");
  let description: string | null = null;
  let argumentHint: string | null = null;
  for (const line of rendered.slice("---\n".length, close).split("\n")) {
    if (line.startsWith("description: ") && description === null) description = line.slice("description: ".length);
    else if (line.startsWith("argument-hint: ") && argumentHint === null) argumentHint = hintValueOf(line.slice("argument-hint: ".length), fail);
    else fail(`知らない行か、重なった行がある: ${line}`);
  }
  if (description === null) return fail("description の行が無い");
  return { description, argumentHint, text: rest.slice(1) };
}

// " で始まる値は JSON の文字列として読む（空白や [ を含む値を 1 つの値として書くため）
function hintValueOf(value: string, fail: (reason: string) => never): string {
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value) as string;
  } catch (e) {
    return fail(`argument-hint の値を JSON の文字列として読めない: ${(e as Error).message}`);
  }
}
