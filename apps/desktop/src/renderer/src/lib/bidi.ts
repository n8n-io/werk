import type {HastNode} from '../components/markdown-blocks';

/**
 * First strong directional character (letter or explicit LRM/RLM/ALM mark).
 * Skips whitespace, digits, punctuation, emoji, and combining marks (e.g. Hebrew niqqud, Arabic tashkeel).
 */
const FIRST_STRONG = /(?:\p{L}|[\u200E\u200F\u061C])/u;

/**
 * Strong right-to-left characters across all Unicode RTL scripts:
 * Hebrew (incl. Yiddish), Arabic (incl. Persian/Farsi, Urdu, Pashto, Kurdish, Sindhi, Uyghur),
 * Syriac, Thaana (Dhivehi), N'Ko, Samaritan, Mandaic, Adlam, Hanifi Rohingya, Yezidi,
 * plus historic RTL scripts in U+10800..U+10FFF / U+1E800..U+1EFFF and RLM/ALM marks.
 */
const RTL_STRONG =
  /^(?:\p{Script=Hebrew}|\p{Script=Arabic}|\p{Script=Syriac}|\p{Script=Thaana}|\p{Script=Nko}|\p{Script=Samaritan}|\p{Script=Mandaic}|\p{Script=Adlam}|\p{Script=Hanifi_Rohingya}|\p{Script=Yezidi}|[\u0640\u200F\u061C\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}])$/u;

/** Returns 'rtl' or 'ltr' from the first strong directional character in `text`, or undefined if none exists. */
export function textDir(text: string): 'rtl' | 'ltr' | undefined {
  const match = FIRST_STRONG.exec(text);
  if (!match) return undefined;

  return RTL_STRONG.test(match[0]) ? 'rtl' : 'ltr';
}

/** Tags whose contents are LTR code or non-prose and should be skipped when inferring container direction. */
const SKIP_TAGS = new Set(['code', 'pre', 'script', 'style']);

function findHastDir(node: HastNode): 'rtl' | 'ltr' | undefined {
  if (node.type === 'text' && node.value) return textDir(node.value);
  if (node.type === 'element' && node.tagName && SKIP_TAGS.has(node.tagName))
    return undefined;

  for (const child of node.children ?? []) {
    const dir = findHastDir(child);
    if (dir) return dir;
  }

  return undefined;
}

/**
 * Infers 'rtl' or 'ltr' for a markdown container element (ul, ol, blockquote, table) from its HAST tree.
 * HTML's native `dir="auto"` skips descendants that carry their own `dir` attribute, so containers wrapping
 * `<li dir="auto">` or `<p dir="auto">` need their direction computed explicitly.
 */
export function hastDir(node: HastNode | undefined): 'rtl' | 'ltr' | 'auto' {
  if (!node) return 'auto';

  return findHastDir(node) ?? 'auto';
}
