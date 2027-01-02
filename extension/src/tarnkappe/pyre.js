// Python regular expressions and string methods, as JavaScript.
//
// Tarnkappe's rules are written for Python's `re` with Unicode strings. Three things differ in JavaScript and would
// change what the rules find: \w, \b and \s are ASCII-only (Python counts "é" and "ß" as word characters), `$` does
// not match before a final line break, and the `u` flag rejects escapes such as `\-` outside a class. py() rewrites a
// Python pattern so that it matches the same text.
const W = "\\p{L}\\p{N}_";
const WS = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const BOUNDARY = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
const KEEP_ESCAPED = "^$\\.*+?()[]{}|/";

/** "(?i:abc)" with the rest of the pattern case-sensitive: every letter of the group becomes a class of both its
 *  cases ("[aA][bB][cC]"), since not every browser knows scoped flags. Escapes (\\b, \\s) are left alone. */
function scopedIgnoreCase(src) {
  const both = (c) => { const l = c.toLowerCase(), u = c.toUpperCase(); return l === u ? null : l + u; };
  let out = "", i = 0;
  while (i < src.length) {
    if (!src.startsWith("(?i:", i)) { out += src[i++]; continue; }
    out += "(?:";
    i += 4;
    let depth = 1, inClass = false;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (c === "\\") { out += c + src[++i]; continue; }
      if (inClass) {
        if (c === "]") inClass = false;
        out += both(c) ?? c;
        continue;
      }
      if (c === "[") inClass = true;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      const pair = both(c);
      out += pair ? `[${pair}]` : c;
    }
  }
  return out;
}

export function translate(src) {
  let ignoreCase = false;
  if (src.startsWith("(?i)")) { src = src.slice(4); ignoreCase = true; }
  if (src.includes("(?i:")) src = ignoreCase ? src.replaceAll("(?i:", "(?:") : scopedIgnoreCase(src);
  // [^\W\d_...]: a word character that is no digit and no underscore, that is, a letter. Further characters in the
  // class ("'", "-") are not word characters anyway.
  src = src.replace(/\[\^\\W\\d_([^\]\\\p{L}\p{N}]*)\]/gu, "\\p{L}");
  let out = "", inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      const n = src[++i];
      if (n === "w") out += inClass ? W : `[${W}]`;
      else if (n === "s") out += inClass ? WS : `[${WS}]`;
      else if (n === "W" || n === "S" || n === "b") {
        if (inClass) throw new Error(`\\${n} inside a character class is not supported: ${src}`);
        out += n === "W" ? `[^${W}]` : n === "S" ? `[^${WS}]` : BOUNDARY;
      } else if (/[dD0-9tnrfvpxu]/.test(n)) out += "\\" + n;
      else if (KEEP_ESCAPED.includes(n) || (inClass && n === "-")) out += "\\" + n;
      else out += n;
    } else if (c === "[" && !inClass) {
      inClass = true;
      out += c;
      if (src[i + 1] === "^") { out += "^"; i++; }
      if (src[i + 1] === "]") { out += "\\]"; i++; }
    } else if (c === "]" && inClass) { inClass = false; out += c; }
    else if (c === "$" && !inClass) out += "(?=\\n?$)";
    else out += c;
  }
  return { source: out, ignoreCase };
}

/** A Python pattern as a RegExp. Always global (for matchAll) and with match indices. */
export function py(src, { ignoreCase = false, anchor = "" } = {}) {
  const t = translate(src);
  const body = anchor === "full" ? `^(?:${t.source})$` : anchor === "start" ? `^(?:${t.source})` : t.source;
  return new RegExp(body, "gud" + (ignoreCase || t.ignoreCase ? "i" : ""));
}

/** re.search: the first match or null. */
export function search(re, text) {
  re.lastIndex = 0;
  return re.exec(text);
}
export const test = (re, text) => search(re, text) !== null;
/** re.finditer. */
export const finditer = (re, text) => text.matchAll(re);

// ---- str methods -----------------------------------------------------------------------------
const HAS_UPPER = /\p{Uppercase}/u, HAS_LOWER = /\p{Lowercase}/u, HAS_TITLE = /\p{Lt}/u;
export const isUpper = (s) => HAS_UPPER.test(s) && !HAS_LOWER.test(s) && !HAS_TITLE.test(s);
export const isLower = (s) => HAS_LOWER.test(s) && !HAS_UPPER.test(s) && !HAS_TITLE.test(s);
/** str.istitle() for a word of letters only: an upper-case letter, then lower-case ones. */
export const isTitle = (s) => s.length > 0 && isUpper(s[0]) && (s.length === 1 || isLower(s.slice(1)));
export const isDigits = (s) => /^\p{Nd}+$/u.test(s);
export const isSpace = (c) => new RegExp(`^[${WS}]+$`, "u").test(c);
const WS_SPLIT = new RegExp(`[${WS}]+`, "u");
/** str.split() with no argument. */
export const split = (s) => s.split(WS_SPLIT).filter(Boolean);
const WS_L = new RegExp(`^[${WS}]+`, "u"), WS_R = new RegExp(`[${WS}]+$`, "u");
export function strip(s, chars) {
  if (chars === undefined) return s.replace(WS_L, "").replace(WS_R, "");
  return lstrip(rstrip(s, chars), chars);
}
export function rstrip(s, chars) {
  let e = s.length;
  while (e > 0 && chars.includes(s[e - 1])) e--;
  return s.slice(0, e);
}
export function lstrip(s, chars) {
  let a = 0;
  while (a < s.length && chars.includes(s[a])) a++;
  return s.slice(a);
}
/** str.capitalize(): first character in title case, the rest in lower case. */
export function capitalize(s) {
  if (!s) return s;
  const first = String.fromCodePoint(s.codePointAt(0));
  const head = first === "ß" ? "Ss" : first.toUpperCase();
  return head + s.slice(first.length).toLowerCase();
}
/** str.count(sub, start, end). */
export function count(s, sub, start = 0, end = s.length) {
  let n = 0;
  for (let i = s.indexOf(sub, start); i !== -1 && i + sub.length <= end; i = s.indexOf(sub, i + sub.length)) n++;
  return n;
}
export const digitCount = (s) => { let n = 0; for (const c of s) if (c >= "0" && c <= "9") n++; return n; };
