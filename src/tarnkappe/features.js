// Tokenisation and features, as in tarnkappe/features.py. The tagger was trained on exactly these numbers, so every
// step here has to give what the Python code gives (test/parity.test.mjs checks it).
import P from "./patterns.json" with { type: "json" };
import { finditer, py } from "./pyre.js";

export const TYPES = P.const.TYPES;
export const MAX_CHARS = P.const.MAX_CHARS;
const WORD_BUCKETS = P.const.WORD_BUCKETS;
const TOKEN_RE = py(P.re.TOKEN_RE.source);

/** [[token, start, end], ...] */
export function tokenize(text) {
  const out = [];
  for (const m of finditer(TOKEN_RE, text)) out.push([m[0], m.index, m.index + m[0].length]);
  return out;
}

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c >>> 0;
}
const utf8 = new TextEncoder();
function crc32(str) {
  let c = 0xffffffff;
  for (const b of utf8.encode(str)) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** tokens: string[] -> { words: BigInt64Array[T], chars: BigInt64Array[T * MAX_CHARS] } */
export function featurize(tokens) {
  const n = tokens.length;
  const words = new BigInt64Array(n);
  const chars = new BigInt64Array(n * MAX_CHARS);
  for (let i = 0; i < n; i++) {
    let tok = tokens[i];
    if (tok[0] === "\n") tok = "\n";
    words[i] = BigInt((crc32(tok.toLowerCase()) % (WORD_BUCKETS - 1)) + 1);
    let j = 0;
    for (const ch of tok) {                       // by code point, as Python does
      if (j >= MAX_CHARS) break;
      const o = ch.codePointAt(0);
      chars[i * MAX_CHARS + j++] = BigInt(o > 0 && o < 256 ? o : 256 + (o % 64));
    }
  }
  return { words, chars };
}
