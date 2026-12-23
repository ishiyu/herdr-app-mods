import { test } from "node:test";
import assert from "node:assert/strict";
import { sectionsOf, inlineCodeRanges, recommendedOf, choiceHeadingRanges } from "../src/question-view.js";
import { choicesOf } from "../src/answer.js";

test("sectionsOf: 「#」「##」の見出しで節に分け、「###」は本文に残す。本文の前後の空行は落とす", () => {
  const text = "# 題\n\n前書き\n\n## 選択肢\n\n### A: 赤\n- 得るもの: 目立つ\n\n## 推奨\n\nA。\n";
  assert.deepEqual(sectionsOf(text), [
    { heading: "# 題", level: 1, body: "前書き" },
    { heading: "## 選択肢", level: 2, body: "### A: 赤\n- 得るもの: 目立つ" },
    { heading: "## 推奨", level: 2, body: "A。" },
  ]);
});

test("sectionsOf: 最初の見出しより前の文は見出しの無い節、続く見出しの間は本文が空の節", () => {
  assert.deepEqual(sectionsOf("前の文\n# 題\n## 節\n"), [
    { heading: null, level: 0, body: "前の文" },
    { heading: "# 題", level: 1, body: "" },
    { heading: "## 節", level: 2, body: "" },
  ]);
});

test("sectionsOf: コードブロックと <!-- --> の中の「#」、「#」の直後に空白の無い行は見出しにしない", () => {
  const text = "## 節\n```sh\n# コメント\n## これも\n```\n<!--\n## 例\n-->\n#タグ\n~~~\n# x\n~~~\n";
  assert.deepEqual(sectionsOf(text), [
    { heading: "## 節", level: 2, body: "```sh\n# コメント\n## これも\n```\n<!--\n## 例\n-->\n#タグ\n~~~\n# x\n~~~" },
  ]);
});

test("sectionsOf: 閉じていないコードブロックは最後まで続く。文字列でなければ空", () => {
  assert.deepEqual(sectionsOf("## 節\n```\n## 中\n"), [{ heading: "## 節", level: 2, body: "```\n## 中" }]);
  assert.deepEqual(sectionsOf(null), []);
  assert.deepEqual(sectionsOf(""), []);
});

const slices = (text) => inlineCodeRanges(text).map((r) => text.slice(r.start, r.end));

test("inlineCodeRanges: 「`」の中身の位置を返す（2 つ以上の「`」で囲んだものは、同じ数で閉じる）", () => {
  assert.deepEqual(slices("見る `a.js` と `b` と ``x ` y``"), ["a.js", "b", "x ` y"]);
  assert.deepEqual(inlineCodeRanges("前 `日本語` 後"), [{ start: 3, end: 6 }]);
});

test("inlineCodeRanges: 閉じない「`」・空行をまたぐもの・「\\`」・空の中身はコードにしない", () => {
  assert.deepEqual(slices("a `b\n\nc` d"), []);
  assert.deepEqual(slices("a `b\nc` d"), ["b\nc"]);
  // 「\`」は文字の「`」なので、次の「` `」が 1 つのコードになる
  assert.deepEqual(slices("\\`a` `b`"), [" "]);
  assert.deepEqual(slices("``"), []);
  assert.deepEqual(slices("開くだけ `"), []);
});

test("inlineCodeRanges: コードブロックと <!-- --> の中は数えない", () => {
  const text = "```\n`a`\n```\n<!-- `b` -->\n`c`";
  assert.deepEqual(slices(text), ["c"]);
  assert.deepEqual(inlineCodeRanges(null), []);
});

const withRecommendation = (line) => `# 問い\n\n## 選択肢\n\n### A: 一\n- 得るもの: x\n\n### B: 二\n\n### C: 三\n\n## 推奨\n\n${line}\n\n## これまでの答え\n\nなし\n`;

test("recommendedOf: 「## 推奨」の最初の行の先頭の記号を返す（太字・箇条書き・複数の記号も読む）", () => {
  assert.deepEqual(recommendedOf(withRecommendation("A。理由")), ["A"]);
  assert.deepEqual(recommendedOf(withRecommendation("**A**。理由")), ["A"]);
  assert.deepEqual(recommendedOf(withRecommendation("- **B。** 理由")), ["B"]);
  assert.deepEqual(recommendedOf(withRecommendation("A と C（「t129 は A・C」）。")), ["A", "C"]);
  assert.deepEqual(recommendedOf(withRecommendation("B・C。B は")), ["B", "C"]);
  assert.deepEqual(recommendedOf(withRecommendation("A。案 B より")), ["A"]);
});

test("recommendedOf: 記号で始まらない行・選択肢に無い記号・推奨の節が無い・推奨の本文が無いときは空", () => {
  assert.deepEqual(recommendedOf(withRecommendation("1A・2A。")), []);
  assert.deepEqual(recommendedOf(withRecommendation("推奨は無い（どちらでも）")), []);
  assert.deepEqual(recommendedOf(withRecommendation("Q1 は A")), []);
  assert.deepEqual(recommendedOf(withRecommendation("D。")), []);
  assert.deepEqual(recommendedOf(withRecommendation("API を使う")), []);
  assert.deepEqual(recommendedOf("# 問い\n\n### A: 一\n"), []);
  assert.deepEqual(recommendedOf("### A: 一\n## 推奨\n## 次\nA\n"), []);
  assert.deepEqual(recommendedOf(null), []);
});

test("recommendedOf・sectionsOf: 「## 推奨」の前に「## 推奨が成り立つ条件」の表があっても、推奨は「## 推奨」から読み、表は別の節になる", () => {
  const table = "| 条件 | 確かめたか | 崩れたら推奨はどれに変わるか |\n|---|---|---|\n| B: 英字で誤判定しない | 確かめていない | A |";
  const text = `# 問い\n\n## 決めないと何がいつ起きるか\n\n急がない\n\n## 選択肢\n\n### A: 一\n- 得るもの: x\n\n### B: 二\n\n## 推奨が成り立つ条件\n\n${table}\n\n## 推奨\n\nB。理由\n`;
  assert.deepEqual(recommendedOf(text), ["B"]);
  const section = sectionsOf(text).find((s) => s.heading === "## 推奨が成り立つ条件");
  assert.deepEqual(section, { heading: "## 推奨が成り立つ条件", level: 2, body: table });
  // 表の行の「B:」は選択肢の見出しではないので、推奨の見出しの位置は「### B: 二」だけ
  assert.deepEqual(choiceHeadingRanges(text, ["B"]).map((r) => text.slice(r.start, r.end)), ["B: 二"]);
});

// coordinator の prompt の雛形は、聞きたいことと選択肢を先に、事実と根拠を後ろに置く。回答済みの質問（questions/）には、
// 事実と根拠から始まる前の順番のものが残る。一覧は節を見出しの名前で読むので、どちらの順番でも同じに読める
test("choicesOf・recommendedOf・sectionsOf: 雛形の新しい順番と前の順番の質問を、同じ選択肢・推奨・節に読む", () => {
  const table = "| 条件 | 確かめたか | 崩れたら推奨はどれに変わるか |\n|---|---|---|\n| B: 速い | 確かめた | A |";
  const sections = {
    unsettled: ["## 決まっていないこと（聞きたいこと）", "どちらで直すか"],
    oldUnsettled: ["## 決まっていないこと", "どちらで直すか"],
    choices: ["## 選択肢", "### A: 一\n- 得るもの: x\n\n### B: 二\n- 得るもの: y"],
    deadline: ["## 決めないと何がいつ起きるか", "急がない"],
    drift: ["## 元の計画との食い違い", "なし"],
    facts: ["## 事実と根拠", "- A は遅い"],
    conditions: ["## 推奨が成り立つ条件", table],
    recommendation: ["## 推奨", "B。速い"],
  };
  const doc = (keys) => `# 問い\n\n${keys.map((k) => `${sections[k][0]}\n\n${sections[k][1]}`).join("\n\n")}\n`;
  const fresh = doc(["unsettled", "choices", "deadline", "drift", "facts", "conditions", "recommendation"]);
  const old = doc(["facts", "drift", "oldUnsettled", "deadline", "choices", "conditions", "recommendation"]);
  for (const text of [fresh, old]) {
    assert.deepEqual(choicesOf(text), [{ key: "A", name: "一" }, { key: "B", name: "二" }]);
    assert.deepEqual(recommendedOf(text), ["B"]);
    assert.deepEqual(choiceHeadingRanges(text, ["B"]).map((r) => text.slice(r.start, r.end)), ["B: 二"]);
    assert.equal(sectionsOf(text).find((s) => s.heading === "## 推奨が成り立つ条件").body, table);
  }
  assert.deepEqual(sectionsOf(fresh).map((s) => s.heading), ["# 問い", ...["unsettled", "choices", "deadline", "drift", "facts", "conditions", "recommendation"].map((k) => sections[k][0])]);
});

test("choiceHeadingRanges: keys の選択肢の見出しの、記号から名前の終わりまでの位置を返す", () => {
  const text = "## 選択肢\n\n### A: 赤 ###\n- x\n### B：青\n### A: 重複\n";
  const slicesOf = (keys) => choiceHeadingRanges(text, keys).map((r) => text.slice(r.start, r.end));
  assert.deepEqual(slicesOf(["A"]), ["A: 赤"]);
  assert.deepEqual(slicesOf(["A", "B"]), ["A: 赤", "B：青"]);
  assert.deepEqual(slicesOf([]), []);
  assert.deepEqual(choiceHeadingRanges("```\n### A: 例\n```\n", ["A"]), []);
});
