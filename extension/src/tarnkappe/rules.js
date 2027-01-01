// The rule layer of tarnkappe/detect.py and tarnkappe/scan.py: structured identifiers by pattern and checksum,
// postcodes, and companies written with their legal form. Kept line by line next to the Python so that a new
// Tarnkappe release can be followed function by function.
import { findPhones } from "./phone.js";
import P from "./patterns.json" with { type: "json" };
import { count, digitCount, finditer, isDigits, isLower, py, rstrip, split, strip, test } from "./pyre.js";

const R = Object.fromEntries(Object.entries(P.re).map(([k, v]) => [k, py(v.source, { ignoreCase: v.ignoreCase })]));
const S = Object.fromEntries(Object.entries(P.sets).map(([k, v]) => [k, new Set(v)]));
export const PATTERNS = R, SETS = S;
export const LEGAL = P.const.LEGAL;
const LEGAL_FULL = py(LEGAL, { anchor: "full" });
const STREET_FIRST_AT_START = py(P.re.STREET_FIRST.source, { ignoreCase: true, anchor: "start" });
const SIREN_AFTER_AT_START = py(P.re.SIREN_AFTER.source, { anchor: "start" });
const PHONE_AFTER_AT_START = py(P.re.PHONE_AFTER.source, { anchor: "start" });
const USERNAME_FULL = py(P.re.USERNAME.source, { anchor: "full" });
const YEAR_FULL = py(P.re.YEAR.source, { anchor: "full" });
const DATE_FULL = py(String.raw`(?:19|20)\d\d[-./]\d\d?[-./]\d\d?|\d\d?[-./]\d\d?[-./](?:19|20)?\d\d`, { anchor: "full" });
const LAW_NUMBER_FULL = py(String.raw`[1-9]\d{0,2}/(?:19|20)\d\d`, { anchor: "full" });
const DOTTED_ZIP_FULL = /^\d{2}\.\d{3}$/;
const DASH_BETWEEN = py(String.raw`\s[–—]\s`);
const TWO_LETTERS = /\p{L}{2}/u;
export const hasTwoLetters = (s) => TWO_LETTERS.test(s);

const digitsOf = (s) => Array.from(s).filter((c) => c >= "0" && c <= "9").map(Number);
const luhnSum = (s) => digitsOf(s).reverse().reduce((sum, x, i) => sum + (i % 2 ? Math.floor((2 * x) / 10) + ((2 * x) % 10) : x), 0);
const luhn = (s) => digitsOf(s).length >= 13 && luhnSum(s) % 10 === 0;
const luhnAny = (s) => luhnSum(s) % 10 === 0;
/** A decimal string modulo m (the numbers are longer than a double holds). */
const mod = (digits, m) => { let r = 0; for (const c of digits) r = (r * 10 + (c.charCodeAt(0) - 48)) % m; return r; };
const allDigits = (s) => /^[0-9]+$/.test(s);

function ibanOk(s) {
  s = s.replaceAll(" ", "");
  if (s.length < 15 || s.length > 34) return false;
  const n = Array.from(s.slice(4) + s.slice(0, 4)).map((c) => String(parseInt(c, 36))).join("");
  return mod(n, 97) === 1;
}
function dniOk(s) {
  s = s.toUpperCase().replace(/[- ]/g, "");
  const num = s.slice(0, -1).replace("X", "0").replace("Y", "1").replace("Z", "2");
  return allDigits(num) && "TRWAGMYFPDXBNJZSQVHLCKE"[mod(num, 23)] === s.at(-1);
}
function nirOk(s) {
  s = s.toUpperCase().replace(/[ .]/g, "");
  const body = s.slice(0, 13).replace("2A", "19").replace("2B", "18");
  return allDigits(body) && 97 - mod(body, 97) === Number(s.slice(13));
}
function nrnOk(s) {
  s = s.replace(/\D/g, "");
  const body = Number(s.slice(0, 9)), check = Number(s.slice(9));
  const month = Number(s.slice(2, 4));
  if (!((month >= 1 && month <= 12) || s.slice(2, 4) === "00") || Number(s.slice(4, 6)) > 31) return false;
  return 97 - (body % 97) === check || 97 - ((2000000000 + body) % 97) === check;
}
function ahvOk(s) {
  const d = digitsOf(s);
  return d.length === 13 && (10 - (d.slice(0, 12).reduce((sum, x, i) => sum + x * (i % 2 ? 3 : 1), 0) % 10)) % 10 === d[12];
}
function bceOk(s) {
  let d = s.replace(/\D/g, "");
  if (d.length === 9) d = d.padStart(10, "0");
  return d.length === 10 && 97 - (Number(d.slice(0, 8)) % 97) === Number(d.slice(8));
}

const end = (m) => m.index + m[0].length;

/** French SIREN/SIRET and Belgian company numbers. Returned only to keep other rules off them. */
export function companyIdSpans(text) {
  const out = [];
  for (const m of finditer(R.SIREN_RE, text)) {
    if (luhnAny(m[0]) && (test(R.SIREN_CUE, text.slice(Math.max(0, m.index - 50), m.index)) || test(SIREN_AFTER_AT_START, text.slice(end(m))))) {
      out.push([m.index, end(m)]);
    }
  }
  for (const m of finditer(R.BCE_RE, text)) {
    const sure = m[0].includes(".") || m[0].startsWith("BE");
    if (bceOk(m[0]) && (sure || test(R.BCE_CUE, text.slice(Math.max(0, m.index - 40), m.index)))) out.push([m.index, end(m)]);
  }
  return out;
}

/** Spanish DNI/NIE, French NIR, Belgian national register number and Swiss AHV number, checksum-verified. */
export function nationalIdSpans(text) {
  const out = [];
  for (const [rx, ok] of [[R.DNI_RE, dniOk], [R.NIR_RE, nirOk], [R.AHV_RE, ahvOk]]) {
    for (const m of finditer(rx, text)) if (ok(m[0])) out.push([m.index, end(m)]);
  }
  for (const m of finditer(R.NRN_RE, text)) {
    const plain = isDigits(m[0]);
    if (nrnOk(m[0]) && (!plain || test(R.NRN_CUE, text.slice(Math.max(0, m.index - 40), m.index)))) out.push([m.index, end(m)]);
  }
  out.sort((x, y) => (x[0] - x[1]) - (y[0] - y[1]));
  const kept = [];
  for (const [a, b] of out) if (kept.every(([x, y]) => b <= x || a >= y)) kept.push([a, b]);
  return kept.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

export function regexSpans(text, regions = P.const.PHONE_REGIONS) {
  let out = [];
  for (const m of finditer(R.EMAIL_RE, text)) out.push(["EMAIL", m.index, end(m)]);
  for (const m of finditer(R.IBAN_RE, text)) if (ibanOk(m[0])) out.push(["IBAN", m.index, end(m)]);
  let ids = nationalIdSpans(text);
  for (const [a, b] of ids) out.push(["NATIONAL_ID", a, b]);
  ids = ids.concat(companyIdSpans(text));        // from here on: no phone or card inside an ID number
  const notId = (a, b) => ids.every(([x, y]) => b <= x || a >= y);
  for (const m of finditer(R.CARD_RE, text)) if (luhn(m[0]) && notId(m.index, end(m))) out.push(["CREDIT_CARD", m.index, end(m)]);
  for (const m of finditer(R.IPV4_RE, text)) out.push(["IP_ADDRESS", m.index, end(m)]);
  for (const rx of [R.PHONE_RE, R.PHONE2_RE]) {    // clear formats only; the model covers the rest
    for (const m of finditer(rx, text)) if (digitCount(m[0]) >= 8 && notId(m.index, end(m))) out.push(["PHONE", m.index, end(m)]);
  }
  for (const m of finditer(R.PHONE3_RE, text)) {   // any format, when a phone word stands right next to it
    const g = rstrip(m[0], " (-.");
    const digits = digitCount(g);
    if (digits < 7 || digits > 15 || test(DATE_FULL, strip(g))) continue;
    const gEnd = m.index + g.length;
    if (!notId(m.index, gEnd)) continue;
    if (test(R.PHONE_BEFORE, text.slice(Math.max(0, m.index - 30), m.index)) || test(PHONE_AFTER_AT_START, text.slice(gEnd))) {
      if (!out.some(([t, a, b]) => t === "PHONE" && a < gEnd && b > m.index)) out.push(["PHONE", m.index, gEnd]);
    }
  }
  if (digitCount(text) >= 7) {
    const seen = new Set(out.filter(([t]) => t === "PHONE").map(([, a, b]) => `${a}:${b}`));
    for (const region of regions) {
      for (const m of findPhones(text, region)) {
        const key = `${m.start}:${m.end}`;
        // " – " between digits separates two numbers in a list, it is not part of one
        if (!seen.has(key) && notId(m.start, m.end) && !test(DASH_BETWEEN, text.slice(m.start, m.end))) {
          seen.add(key);
          out.push(["PHONE", m.start, m.end]);
        }
      }
    }
  }
  // "Ley 34/2002": a law number and its year are not a phone
  out = out.filter(([t, a, b]) => !(t === "PHONE" && test(LAW_NUMBER_FULL, text.slice(a, b))));
  return out.map(([type, start, e]) => ({ type, start, end: e, score: 1.0, source: "regex" }));
}

/** Postcodes by country pattern. Plain numbers count only next to a detected street or location, after a US state
 *  abbreviation, or after a keyword such as "PLZ" or "ZIP". */
export function zipSpans(text, entities) {
  const free = (a, b) => entities.every((e) => b <= e.start || a >= e.end);
  const places = entities.filter((e) => e.type === "LOCATION" || e.type === "STREET");
  const out = [];
  for (const m of finditer(R.ZIP_SURE, text)) if (free(m.index, end(m))) out.push([m.index, end(m)]);
  for (const m of finditer(R.ZIP_MAYBE, text)) {
    const a = m.index, b = end(m);
    if (!free(a, b) || out.some(([x, y]) => a < y && b > x)) continue;
    const before = text.slice(Math.max(0, a - 24), a), after = text.slice(b, b + 6);
    const isDigit = (c) => c !== "" && /^\p{Nd}$/u.test(c);
    if (("-/.:".includes(after.slice(0, 1)) && after.slice(0, 1) !== "" && isDigit(after.slice(1, 2)))
        || (before.slice(-1) !== "" && "/-:.#€$".includes(before.slice(-1)))) continue;   // part of a date, time, amount or id
    const num = m[0];
    const nearAfter = places.some((e) => e.type === "LOCATION" && e.start >= b && test(R.GAP, text.slice(b, e.start)));
    const nearBefore = places.some((e) => e.end <= a && test(R.GAP, text.slice(e.end, a)));
    const afterCity = places.some((e) => e.type === "LOCATION" && e.end <= a && test(R.GAP_CODE, text.slice(e.end, a)));
    // address blocks: the number alone on its line, with a street or city on a line next to it
    const ls = text.lastIndexOf("\n", a - 1) + 1;
    let le = text.indexOf("\n", b);
    if (le < 0) le = text.length;
    const alone = strip(text.slice(ls, le)) === num;
    const block = alone && places.some((e) => Math.abs(e.start - a) < 120
      && count(text, "\n", Math.min(e.end, a), Math.max(e.start, b)) <= 2);
    const keyword = test(R.ZIP_KEYWORD, before);
    if (DOTTED_ZIP_FULL.test(num)) {               // dotted: only right before a town
      if (keyword || nearAfter) out.push([a, b]);
      continue;
    }
    const four = num.length === 4 && allDigits(num), three = num.length === 3 && allDigits(num);
    const ok = three
      ? keyword || block
      : keyword || nearAfter || (nearBefore && !four) || block || (afterCity && !(four && test(YEAR_FULL, num)))
        || (test(R.US_STATE, before) && num.length === 5);
    if (ok) out.push([a, b]);
  }
  return out.map(([start, e]) => ({ type: "ZIP", start, end: e, score: 1.0, source: "regex" }));
}

const isStreet = (word) => test(R.STREETISH, word) || test(STREET_FIRST_AT_START, word);
export { isStreet };
const WS_CHAR = /^\s$/u;

/** Never a company: a street name or a user name ("jdoe-dev", "@jdoe", "max_1990"). */
export function notACompany(text, s) {
  const word = text.slice(s.start, s.end);
  if (isStreet(word)) return true;
  if (s.start > 0 && text[s.start - 1] === "@") return true;
  let a = s.start, b = s.end;                      // the whole word around the span ("jdoe" in "jdoe-dev")
  while (a > 0 && !WS_CHAR.test(text[a - 1])) a--;
  while (b < text.length && !WS_CHAR.test(text[b])) b++;
  const whole = rstrip(text.slice(a, b), ".,;:!?)");
  if (whole.startsWith("@")) return true;
  return test(USERNAME_FULL, whole) && /[-_\d]/.test(whole) && !whole.includes(".");
}
export const isLegalFormOnly = (word) => test(LEGAL_FULL, word);

const leading = (w) => S.LEADING.has(w.toLowerCase()) || S.LEADING_LOWER.has(w);

/** Companies written with their legal form. This is a rule, not a guess: "<Name> GmbH" is a company. */
export function legalFormSpans(text) {
  const out = [];
  for (const m of finditer(R.COMPANY, text)) {
    let a = m.index;
    let words = split(m[1]);
    const cut = words.slice(0, -1).map((w, i) => (S.CUT.has(w) ? i : -1)).filter((i) => i >= 0);
    if (cut.length) {                              // "I'm Laura Becker from Nordwind GmbH" -> "Nordwind GmbH"
      const last = cut.at(-1);
      for (const w of words.slice(0, last + 1)) a = text.indexOf(w, a) + w.length;
      a = text.indexOf(words[last + 1], a);
      words = words.slice(last + 1);
    }
    while (words.length > 1 && leading(words[0])) {  // "Die Nordwind GmbH" -> "Nordwind GmbH"
      a = text.indexOf(words[1], a + words[0].length);
      words.shift();
    }
    if (leading(words[0]) || leading(words.at(-1)) || words.join(" ").length < 3) continue;
    const mEnd = end(m);
    const form = strip(text.slice(m.indices[1][1], mEnd), " \t,");
    if (S.RISKY.has(form) && (words.some((w) => isLower(w[0])) || isDigits(words.at(-1)))) continue;   // "iPhone SE"
    out.push({ type: "ORGANIZATION", start: a, end: mEnd, score: 1.0, source: "rule", text: text.slice(a, mEnd) });
  }
  return out;
}
