// Frozen pretrained word vectors, one table per language. See scripts/build-assets.mjs for the file layout.
import { hash53 } from "./hash.js";
import { capitalize } from "./pyre.js";

// float16 bits -> float32 value, for all 65536 patterns (256 KB)
let HALF = null;
function halfTable() {
  if (HALF) return HALF;
  HALF = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
    HALF[h] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024);
  }
  return HALF;
}

export class Vectors {
  /** meta: assets/vectors.json; buffer: ArrayBuffer of assets/vectors.bin */
  constructor(meta, buffer) {
    if (meta.format !== 1) throw new Error("unknown vectors.bin format");
    this.langs = meta.langs.map((l) => ({
      keys: new Float64Array(buffer, l.keys, l.words),
      rows: new Uint16Array(buffer, l.rows, l.words),
      table: new Uint16Array(buffer, l.table, l.tableRows * l.dim),
      dim: l.dim,
    }));
    this.dim = this.langs.reduce((n, l) => n + l.dim, 0);
    this.half = halfTable();
  }

  static row(lang, key) {
    const { keys, rows } = lang;
    let lo = 0, hi = keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid] < key) lo = mid + 1;
      else if (keys[mid] > key) hi = mid - 1;
      else return rows[mid];
    }
    return 0;
  }

  /** tokens -> Float32Array[T * dim]. Each word is looked up as written, then in lower case, then Capitalised. */
  dense(tokens) {
    const out = new Float32Array(tokens.length * this.dim);
    const half = this.half;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      const cand = [hash53(t), hash53(t.toLowerCase()), hash53(capitalize(t))];
      let at = i * this.dim;
      for (const lang of this.langs) {
        let row = 0;
        for (const key of cand) if ((row = Vectors.row(lang, key)) !== 0) break;
        const from = row * lang.dim;
        for (let d = 0; d < lang.dim; d++) out[at + d] = half[lang.table[from + d]];
        at += lang.dim;
      }
    }
    return out;
  }
}
