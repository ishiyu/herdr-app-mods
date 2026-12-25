// 送り手の印。受け手（coordinator・thread）は from の terminal を記録と照合して、送り手を確かめる（coordinator.md の回送の節）。
// どの host でも中核がここで包み、host の送信（hostSend）は本文を包まない。印の形と名前（hc）は、hc が包んでいたときと同じにしてある
export function signedBy(terminal: string, text: string): string {
  return `<hc from="${terminal}">${text}</hc>`;
}
