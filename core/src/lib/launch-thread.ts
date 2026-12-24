// thread の claude を起動するときの決まり。_lib.sh の thread_effort の写しで、bash の launch_thread（start と message の再開が使う）が
// 使うので bash の側も残る。変えるときは両方を直す

// thread の claude に渡す effort（reasoning effort）。model ごとに決めた組で、start も message の再開も同じ値を使う。
// claude は --resume で effort を引き継がない（渡さないと既定に戻る）ので、再開のたびに渡す
export function threadEffort(model: string): string {
  switch (model) {
    case "opus":
      return "high";
    case "sonnet":
      return "high";
    default:
      throw new Error(`thread の effort を決められない model です: ${model}`);
  }
}
