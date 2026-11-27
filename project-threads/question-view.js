// 一覧の質問の画面で、question.md の Markdown を描き分けるための、herdr に依存しない部分。node のテストから読む。
// state.js に置かないのは、state.js を変えると my-agents の写し（thread-state.js）と my-agents の置き直しも要るため

// <!-- --> とフェンスのコードブロック（``` か ~~~）を、同じ長さの空白に替えた文を返す。位置（UTF-16 の単位）は元の文と同じなので、
// 見出しやインラインコードを探した位置をそのまま元の文に当てられる。改行は残す
function maskCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const noComments = text.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  let fence = null;
  return noComments.split("\n").map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (!m) return line;
      fence = m[1];
      return blank(line);
    }
    // 閉じるのは、開いたのと同じ記号で、同じ数以上が並び、後ろに何も無い行
    if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
    return blank(line);
  }).join("\n");
}

// 本文を「#」「##」の見出しで節に分ける。[{ heading: 見出しの行 | null, level: 1 | 2 | 0, body: 見出しの下の文 }] を返す。
// 一覧はこの見出しを下に線を引いた枠で描く（TextView の見出しには線を引く手段が無い）。最初の見出しより前の文は heading が null の節になる。
// コードブロックと <!-- --> の中の「#」は見出しにしない。本文の前後の空行は落とす
export function sectionsOf(text) {
  if (typeof text !== "string") return [];
  const lines = text.split("\n");
  const masked = maskCode(text).split("\n");
  const sections = [];
  let current = { heading: null, level: 0, lines: [] };
  const push = () => {
    const body = current.lines.join("\n").replace(/^\s*\n/, "").trimEnd();
    if (current.heading !== null || body !== "") sections.push({ heading: current.heading, level: current.level, body });
  };
  lines.forEach((line, i) => {
    const m = /^ {0,3}(#{1,2})(?:[ \t]|$)/.exec(masked[i]);
    if (!m) {
      current.lines.push(line);
      return;
    }
    push();
    current = { heading: line.trim(), level: m[1].length, lines: [] };
  });
  push();
  return sections;
}

// インラインコード（`…`）の中身の位置を [{ start, end }]（UTF-16 の単位、end は含まない）で返す。TextView.highlight_range に渡して
// 背景を塗る。TextView はインラインコードに theme の hover の色を敷くが、暗い theme では地の色とほとんど変わらず、UI の字体が等幅なので
// 本文と見分けられないため。コードブロックと <!-- --> の中、「\`」は数えない。閉じる記号が無いもの・空行をまたぐものはコードにしない
export function inlineCodeRanges(text) {
  if (typeof text !== "string") return [];
  const s = maskCode(text);
  const ranges = [];
  // 1 文字ずつ見ると、mod の JS（QuickJS）では長い文書で描画の時間の上限に当たるので、正規表現で「\」と「`」の並びへ飛ぶ
  const marks = /\\[\s\S]|`+/g;
  const runs = /`+/g;
  let m;
  while ((m = marks.exec(s)) !== null) {
    if (m[0][0] === "\\") continue;
    const start = m.index + m[0].length;
    // 開いたのと同じ数の「`」がちょうど並ぶところで閉じる（CommonMark）
    runs.lastIndex = start;
    let close = null;
    for (let r; (r = runs.exec(s)) !== null;) {
      if (r[0].length === m[0].length) {
        close = r.index;
        break;
      }
    }
    if (close === null || /\n[ \t]*\n/.test(s.slice(start, close))) continue;
    if (close > start) ranges.push({ start, end: close });
    marks.lastIndex = close + m[0].length;
  }
  return ranges;
}
