// Tarnkappe's Detector (tarnkappe/detect.py), default profile: patterns for structured identifiers, the ONNX tagger
// for names, companies, places and addresses. The "pages" profile and its company check are for scanned web pages
// and are not ported: this runtime reads what a person is about to paste.
import P from "./patterns.json" with { type: "json" };
import { TYPES, featurize, tokenize, MAX_CHARS } from "./features.js";
import { finditer, isUpper, py, rstrip, search, test } from "./pyre.js";
import {
  PATTERNS as R, SETS as S, companyIdSpans, hasTwoLetters, identifierLabel, isLegalFormOnly, isStreet, legalFormSpans, notACompany,
  regexSpans, zipSpans,
} from "./rules.js";
import { Vectors } from "./vectors.js";

const MAX_TOKENS = P.const.MAX_TOKENS;
const NAME_PART = py(String.raw`[^\s,]+`);
const WORD_BEFORE = py(String.raw`(\w+)\.?\s*$`);
const SURNAME_WORD_FULL = py(String.raw`[^\W\d_][^\W\d_'-]+(?:-[^\W\d_]+)*`, { anchor: "full" });
const INITIAL_FULL = py(String.raw`[A-ZÀ-ÖØ-Þ]\.?`, { anchor: "full" });
const PUBLIC = { ORG: "ORGANIZATION" };
export const VERSION = P.version;

export class Detector {
  /**
   * ort: the onnxruntime module (onnxruntime-web in the extension and in the tests).
   * model: the bytes of tagger.int8.onnx. vectorsMeta, vectorsBuffer: assets/vectors.json and vectors.bin.
   * firstNames: the text of first_names.txt. thresholds: the parsed thresholds.json.
   */
  static async create({ ort, model, vectorsMeta, vectorsBuffer, firstNames, thresholds }) {
    const d = new Detector();
    d.ort = ort;
    d.session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    d.vectors = new Vectors(vectorsMeta, vectorsBuffer);
    d.firstNames = new Set(firstNames.split("\n"));
    d.thresholds = { ...Object.fromEntries(TYPES.map((t) => [t, 0.5])), ...thresholds };
    return d;
  }

  // ---- model ----
  /** Token index ranges covering the text. A window ends at the last line break in its second half, else at the
   *  last sentence end there, else at MAX_TOKENS. */
  static windows(text, toks, maxTokens = MAX_TOKENS) {
    const out = [];
    let start = 0;
    const n = toks.length;
    while (n - start > maxTokens) {
      let end = null, sentence = null;
      for (let i = start + maxTokens; i > start + Math.floor(maxTokens / 2); i--) {
        const gap = text.slice(toks[i - 1][2], toks[i][1]);
        if (toks[i - 1][0][0] === "\n") { end = i; break; }
        if (sentence === null && toks[i - 1][0].length === 1 && ".!?".includes(toks[i - 1][0]) && gap) sentence = i;
      }
      end = end || sentence || start + maxTokens;
      out.push([start, end]);
      start = end;
    }
    out.push([start, n]);
    return out;
  }

  /** Tag probabilities for every token: { toks, probs: Float32Array[T * 15] }. */
  async probs(text) {
    const toks = tokenize(text);
    if (!toks.length) return { toks, probs: null };
    const nTags = 1 + 2 * TYPES.length;
    const probs = new Float32Array(toks.length * nTags);
    const { Tensor } = this.ort;
    for (const [a, b] of Detector.windows(text, toks)) {
      const strs = toks.slice(a, b).map((t) => t[0]);
      const T = strs.length;
      const { words, chars } = featurize(strs);
      const out = await this.session.run({
        words: new Tensor("int64", words, [1, T]),
        chars: new Tensor("int64", chars, [1, T, MAX_CHARS]),
        vecs: new Tensor("float32", this.vectors.dense(strs), [1, T, this.vectors.dim]),
      });
      const logits = out.logits.data;
      for (let i = 0; i < T; i++) {                 // softmax, in float32 as numpy computes it
        let max = -Infinity, sum = 0;
        for (let k = 0; k < nTags; k++) max = Math.max(max, logits[i * nTags + k]);
        const row = (a + i) * nTags;
        for (let k = 0; k < nTags; k++) {
          const e = Math.fround(Math.exp(Math.fround(logits[i * nTags + k] - max)));
          probs[row + k] = e;
          sum = Math.fround(sum + e);
        }
        for (let k = 0; k < nTags; k++) probs[row + k] = probs[row + k] / sum;
      }
    }
    return { toks, probs };
  }

  /** A token is an entity when the probability that it is some entity reaches the threshold of its most likely
   *  type. Consecutive tokens of one type form one span (tags_to_spans in features.py). */
  static decode(toks, probs, thresholds) {
    const nTypes = TYPES.length, nTags = 1 + 2 * nTypes;
    const out = [];
    let cur = null, ps = [];
    const close = () => {
      if (!cur) return;
      cur.score = Math.round((ps.reduce((x, y) => x + y, 0) / ps.length) * 1e4) / 1e4;
      cur.source = "model";
      out.push(cur);
      cur = null;
    };
    for (let i = 0; i < toks.length; i++) {
      const row = i * nTags;
      let best = 0, bestP = -1;
      for (let t = 0; t < nTypes; t++) {
        const p = Math.fround(probs[row + 1 + 2 * t] + probs[row + 2 + 2 * t]);
        if (p > bestP) { bestP = p; best = t; }
      }
      const isEnt = Math.fround(1.0 - probs[row]) >= thresholds[TYPES[best]] && toks[i][0][0] !== "\n";
      const begin = probs[row + 1 + 2 * best] >= probs[row + 2 + 2 * best];
      const type = isEnt ? TYPES[best] : null;
      if (type && cur && cur.type === type && !begin) {
        cur.end = toks[i][2];
        ps.push(bestP);
      } else {
        close();
        if (type) { cur = { type, start: toks[i][1], end: toks[i][2] }; ps = [bestP]; }
      }
    }
    close();
    return out;
  }

  async modelSpans(text, thresholds) {
    const { toks, probs } = await this.probs(text);
    return probs ? Detector.decode(toks, probs, thresholds || this.thresholds) : [];
  }

  // ---- PERSON -> FIRST_NAME / LAST_NAME ----
  isFirstName(w) {
    if (test(INITIAL_FULL, w)) return true;
    w = rstrip(w, ".").toLowerCase();
    return this.firstNames.has(w) || (w.includes("-") && w.split("-").filter(Boolean).every((p) => this.firstNames.has(p)));
  }

  splitPerson(text, s) {
    const parts = [];
    for (const m of finditer(NAME_PART, text.slice(s.start, s.end))) parts.push([m[0], s.start + m.index, s.start + m.index + m[0].length]);
    let hadTitle = false;
    while (parts.length && (S.TITLES.has(rstrip(parts[0][0], ".").toLowerCase())
        || ((parts[0][0] === "don" || parts[0][0] === "doña") && parts.length > 1))) {
      parts.shift();
      hadTitle = true;
    }
    const window = text.slice(Math.max(0, s.start - 24), s.start);
    const before = search(WORD_BEFORE, window);   // a title just before the name
    hadTitle = hadTitle || Boolean(before && S.TITLES.has(before[1].toLowerCase())) || test(R.TITLE_MARK_BEFORE, window);
    if (!parts.length) return [];
    const mk = (type, a, b) => ({ type, start: a, end: b, score: s.score, source: "model" });
    const last = parts.at(-1);
    const comma = parts.length > 1 ? text.slice(parts[0][2], last[1]).includes(",") : false;
    if (parts.length === 1) {
      const w = parts[0][0].toLowerCase();
      return [mk(hadTitle || !this.firstNames.has(w) ? "LAST_NAME" : "FIRST_NAME", parts[0][1], parts[0][2])];
    }
    if (comma) return [mk("LAST_NAME", parts[0][1], parts[0][2]), mk("FIRST_NAME", parts[1][1], last[2])];   // "Last, First"
    // "DUPONT Marie": a surname of 3+ capital letters that is not itself a first name, then a written-out first name
    const caps = parts.map((p) => isUpper(p[0]) && hasTwoLetters(p[0]));
    if (caps[0] && !caps.at(-1) && (parts[0][0].length >= 3 || S.PARTICLES.has(parts[0][0].toLowerCase()))
        && !this.firstNames.has(parts[0][0].toLowerCase())
        && test(SURNAME_WORD_FULL, last[0]) && this.isFirstName(last[0])) {
      const k = caps.includes(false) ? caps.indexOf(false) : parts.length - 1;
      return [mk("LAST_NAME", parts[0][1], parts[k - 1][2]), mk("FIRST_NAME", parts[k][1], last[2])];
    }
    let cut = null;                                // last name from a particle ("van der ...", "de la Fuente")
    for (let i = 1; i < parts.length - 1; i++) {
      if (S.PARTICLES.has(parts[i][0].toLowerCase())) { cut = i; break; }
    }
    if (cut === null) {
      // first name = the leading known first names and initials, last name = the rest. At least one word each.
      let run = 0;
      while (run < parts.length - 1 && this.isFirstName(parts[run][0])) run++;
      cut = run || parts.length - 1;
    }
    return [mk("FIRST_NAME", parts[0][1], parts[cut - 1][2]), mk("LAST_NAME", parts[cut][1], last[2])];
  }

  // ---- public API ----
  /** [{ type, start, end, score, source, text }], sorted by start. */
  async detect(text, { minScore = null, splitNames = true } = {}) {
    const thr = minScore === null ? null : Object.fromEntries(TYPES.map((t) => [t, minScore]));
    const rx = regexSpans(text);
    rx.sort((x, y) => (x.start - x.end) - (y.start - y.end));      // longer regex hit wins
    let model = await this.modelSpans(text, thr);
    const sureZip = Array.from(finditer(R.ZIP_SURE, text), (m) => [m.index, m.index + m[0].length]);
    model = model.filter((s) => !(s.type === "ZIP" && sureZip.some(([a, b]) => s.start < b && s.end > a)));
    for (const [a, b] of sureZip) {                 // "CH-1204 Genève": the postcode wins over a place on "CH"
      for (const s of model) {
        if ((s.type === "LOCATION" || s.type === "STREET") && s.start < b && s.end > a) {
          if (s.start < a) s.end = a;
          else s.start = b;
          while (s.start < s.end && " ,-–".includes(text[s.start])) s.start++;
          while (s.end > s.start && " ,-–".includes(text[s.end - 1])) s.end--;
        }
      }
    }
    const word = (s) => text.slice(s.start, s.end);
    model = model.filter((s) => hasTwoLetters(word(s)) && !identifierLabel(text, s));
    for (const s of model) if (s.type === "ORG" && isStreet(word(s))) s.type = "STREET";   // a street is an address
    model = model.filter((s) => hasTwoLetters(word(s))             // not just "&", "B" or an emoji
      && !(s.type === "ORG" && isLegalFormOnly(word(s)))             // not "GmbH" alone
      && !(s.type === "ORG" && notACompany(text, s)));
    // "<Name> GmbH" is a company by rule, unless the tagger already has a longer company span around it
    const rules = legalFormSpans(text).filter((r) => !model.some((m) => m.type === "ORG" && m.start <= r.start && m.end >= r.end));
    // company registration numbers hold their place so that nothing is found inside them; dropped again below
    let kept = companyIdSpans(text).map(([a, b]) => ({ type: "_COMPANY_ID", start: a, end: b }));
    for (const s of [...rx, ...rules, ...model]) {
      if (kept.every((k) => s.end <= k.start || s.start >= k.end)) kept.push(s);
    }
    kept = kept.concat(zipSpans(text, kept)).filter((s) => s.type !== "_COMPANY_ID");
    let out = [];
    for (const s of kept) {
      if (s.type === "PERSON" && splitNames) out.push(...this.splitPerson(text, s));
      else { s.type = PUBLIC[s.type] || s.type; out.push(s); }
    }
    out.sort((x, y) => x.start - y.start);
    for (const s of out) s.text = text.slice(s.start, s.end);
    return out;
  }

  static redact(text, entities) {
    let out = "", pos = 0;
    for (const e of entities) {
      out += text.slice(pos, e.start) + `[${e.type}]`;
      pos = e.end;
    }
    return out + text.slice(pos);
  }
}
