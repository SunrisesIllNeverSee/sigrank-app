/**
 * Remove HTML-like tags from a short plain-text label. Stripping is repeated
 * until the text stops changing, so input such as "<scr<b>ipt>" cannot
 * reassemble a tag after one pass removes the inner one.
 */
export function stripHtmlTags(input: string): string {
  let text = input;
  for (let i = 0; i < 20; i++) {
    const next = text.replace(/<[^>]+>/g, "");
    if (next === text) return text;
    text = next;
  }
  return text.replace(/[<>]/g, "");
}
