/**
 * Remove HTML tags from a short plain-text label. A tag starts with "<"
 * followed by a letter, "/" or "!"; a lone "<" or ">" in ordinary text (such
 * as "rank < 5") is kept. Stripping repeats until the text stops changing, so
 * input such as "<scr<b>ipt>" cannot reassemble a tag after one pass, and any
 * unterminated tag opener left at the end is dropped.
 */
const TAG = /<\/?[a-zA-Z!][^<>]*>/g;
const TAG_OPENER = /<(?=[a-zA-Z!/])/g;

export function stripHtmlTags(input: string): string {
  let text = input;
  for (let i = 0; i < 20; i++) {
    const next = text.replace(TAG, "");
    if (next === text) break;
    text = next;
  }
  return text.replace(TAG_OPENER, "");
}
