// The rule layer of tarnkappe/detect.py and tarnkappe/scan.py: structured identifiers by pattern and checksum,
// postcodes, and companies written with their legal form. Kept line by line next to the Python so that a new
// Tarnkappe release can be followed function by function.
import { findPhones } from "./phone.js";
import P from "./patterns.json" with { type: "json" };
import { count, digitCount, finditer, isDigits, isLower, isTitle, isUpper, py, rstrip, split, strip, test } from "./pyre.js";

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
const FULL_DATE = py(String.raw`[0-3]?\d([./-])[01]?\d\1(?:19|20)\d\d`, { anchor: "full" });
const ID_LABEL_AFTER_AT_START = py(P.re.ID_LABEL_AFTER.source, { anchor: "start" });
const ID_LABEL_FULL = py(P.re.ID_LABEL.source, { anchor: "full" });
const PLATE_YEAR = / (?:19|20)\d\d$/;
const HAS_WORD_CHAR = /[\p{L}\p{N}_]/u, HAS_DIGIT = /\p{Nd}/u, HAS_LETTER = /\p{L}/u;
const LETTERS_ONLY = /^\p{L}+$/u, MASKED = /^[xX*•.]+$/, PIN = /^\p{Nd}{4,8}$/u, HEX_GROUP = /^[0-9A-Fa-f]{1,4}$/;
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

function rvnrOk(s) {
  s = s.replaceAll(" ", "");
  const day = Number(s.slice(2, 4)), month = Number(s.slice(4, 6));
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return false;
  const digits = s.slice(0, 8) + String(s.charCodeAt(8) - 64).padStart(2, "0") + s.slice(9, 11);
  const weights = [2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1];
  let total = 0;
  for (let i = 0; i < weights.length; i++) { const x = Number(digits[i]) * weights[i]; total += Math.floor(x / 10) + (x % 10); }
  return total % 10 === Number(s[11]);
}
function svnrOk(s) {
  const d = digitsOf(s);
  if (d.length !== 10) return false;
  const day = d[4] * 10 + d[5], month = d[6] * 10 + d[7];
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12)) return false;
  const body = d.slice(0, 3).concat(d.slice(4)), weights = [3, 7, 9, 5, 8, 4, 2, 1, 6];
  return body.reduce((sum, x, i) => sum + x * weights[i], 0) % 11 === d[3];
}
/** Check digit of ISO 7064 MOD 11,10, used by the German tax ID and VAT number. */
function mod1110(digits) {
  let p = 10;
  for (const c of digits) p = (((Number(c) + p) % 10 || 10) * 2) % 11;
  return (11 - p) % 10;
}
function steueridOk(s) {
  s = s.replace(/\D/g, "");
  const seen = {};
  for (const c of s.slice(0, 10)) seen[c] = (seen[c] || 0) + 1;
  const counts = Object.values(seen).sort((x, y) => x - y);
  return s.length === 11 && (counts.at(-1) === 2 || counts.at(-1) === 3) && counts.slice(0, -1).every((n) => n === 1)
    && mod1110(s.slice(0, 10)) === Number(s[10]);
}
function vatOk(s) {
  s = s.replaceAll(" ", "");
  if (s.startsWith("DE")) return s[2] !== "0" && mod1110(s.slice(2, 10)) === Number(s[10]);
  const d = Array.from(s.slice(3), Number);            // Austria: ATU + 8 digits
  const even = d[0] + d[2] + d[4] + d[6];
  const odd = [d[1], d[3], d[5]].reduce((sum, x) => sum + Math.floor(x / 5) + ((x * 2) % 10), 0);
  return (10 - ((even + odd + 4) % 10)) % 10 === d[7];
}
function vat2Ok(s) {
  const d = s.replace(/\D/g, "");
  if (s.startsWith("FR")) return (12 + 3 * mod(d.slice(2), 97)) % 97 === Number(d.slice(0, 2));   // key from the SIREN
  const weights = [5, 4, 3, 2, 7, 6, 5, 4];                                                           // Switzerland: mod 11
  const r = 11 - (weights.reduce((sum, w, i) => sum + Number(d[i]) * w, 0) % 11);
  return (r === 11 ? 0 : r) === Number(d[8]);
}
const vinOk = (s) => /[A-Z]/.test(s.slice(0, 3)) && Array.from(s).filter((c) => HAS_LETTER.test(c)).length >= 2;
/** ipaddress.IPv6Address for what IPV6_RE can match: hex groups and colons, at most one "::". */
function ipv6Ok(s) {
  if (!/[0-9]/.test(s)) return false;                   // "dead::beef", "a::b" in code
  const halves = s.split("::");
  if (halves.length > 2) return false;
  const groups = (h) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]), tail = halves.length === 2 ? groups(halves[1]) : [];
  if (![...head, ...tail].every((g) => HEX_GROUP.test(g))) return false;
  return halves.length === 2 ? head.length + tail.length <= 7 : head.length === 8;
}
function idcardOk(s) {
  const value = (c) => (c >= "0" && c <= "9" ? Number(c) : c.charCodeAt(0) - 55);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += value(s[i]) * [7, 3, 1][i % 3];
  return sum % 10 === Number(s[9]);
}

const end = (m) => m.index + m[0].length;
const apart = (spans) => (a, b) => spans.every(([x, y]) => b <= x || a >= y);

/** German tax identification number, German, Austrian, French and Swiss VAT numbers (check digit verified) and the
 *  German tax number after its keyword. A tax ID written as eleven plain digits counts only after a keyword. */
export function taxIdSpans(text) {
  const out = [];
  for (const m of finditer(R.STEUERID_RE, text)) {
    if (steueridOk(m[0]) && (!isDigits(m[0]) || test(R.STEUERID_CUE, text.slice(Math.max(0, m.index - 40), m.index)))) out.push([m.index, end(m)]);
  }
  for (const m of finditer(R.VAT_RE, text)) if (vatOk(m[0])) out.push([m.index, end(m)]);
  for (const m of finditer(R.VAT2_RE, text)) if (vat2Ok(m[0])) out.push([m.index, end(m)]);
  for (const m of finditer(R.STEUERNR_RE, text)) out.push(m.indices[1]);
  return out;
}

/** German identity card and passport numbers with a valid check digit, and any document number with a digit right
 *  after "Reisepass", "passport", "Führerschein" and the like. */
export function documentSpans(text) {
  const out = [];
  for (const m of finditer(R.IDCARD_RE, text)) if (idcardOk(m[0]) && digitCount(m[0]) >= 3) out.push([m.index, end(m)]);
  for (const m of finditer(R.DOC_RE, text)) if (HAS_DIGIT.test(m[1])) out.push(m.indices[1]);
  return out;
}

export function plateSpans(text) {
  const out = [];
  for (const m of finditer(R.PLATE_DE_RE, text)) {      // "MPI-MF 1965": four digits that read as a year
    if (!S.NOT_A_DISTRICT.has(m[1]) && !PLATE_YEAR.test(m[0])) out.push([m.index, end(m)]);
  }
  for (const m of finditer(R.PLATE_FR_RE, text)) out.push([m.index, end(m)]);
  for (const m of finditer(R.PLATE_CUE_RE, text)) out.push(m.indices[1]);
  return out;
}

export function credentialSpans(text) {
  const out = [];
  for (const m of finditer(R.SECRET_RE, text)) out.push([m.index, end(m)]);
  for (const m of finditer(R.CREDENTIAL_RE, text)) {
    const key = m[1].toLowerCase(), sep = Boolean(m[2]);
    let [a, b] = m.indices[3];
    while (b > a && ".,;)".includes(text[b - 1])) b--;
    const v = text.slice(a, b);
    if (v.length < 3 || S.NOT_A_SECRET.has(v.toLowerCase()) || !HAS_WORD_CHAR.test(v) || MASKED.test(v) || v.includes("://")) continue;
    const plain = LETTERS_ONLY.test(v) && (isLower(v) || isTitle(v));     // an ordinary word
    let ok;
    if (["pin", "puk", "tan"].includes(key)) ok = PIN.test(v);
    else if (["secret", "token", "zugangscode", "access code"].includes(key) || key.includes("key") || key.includes("client")) {
      ok = sep && v.length >= 8 && HAS_DIGIT.test(v);
    } else if (["benutzername", "username", "userid", "user id", "login", "identifiant", "usuario"].includes(key)) {
      ok = sep && !isUpper(v[0]);                                          // "Login: Max" is a name, left to the tagger
    } else ok = v.length >= 4 && (sep || !plain);                           // password words
    if (ok) out.push([a, b]);
  }
  return out;
}

/** The label of an identifier, or a field label on its own, is not a name: "Steuer" in "Steuer-ID", "TVA". */
export function identifierLabel(text, s) {
  const word = text.slice(s.start, s.end);
  return test(ID_LABEL_AFTER_AT_START, text.slice(s.end)) || test(ID_LABEL_FULL, word) || S.NOT_A_NAME.has(word.toLowerCase());
}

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

/** Spanish DNI/NIE, French NIR, Belgian national register number, Swiss AHV number and the German and Austrian
 *  social insurance numbers, checksum-verified. */
export function nationalIdSpans(text) {
  const out = [];
  for (const [rx, ok] of [[R.DNI_RE, dniOk], [R.NIR_RE, nirOk], [R.AHV_RE, ahvOk], [R.RVNR_RE, rvnrOk]]) {
    for (const m of finditer(rx, text)) if (ok(m[0])) out.push([m.index, end(m)]);
  }
  for (const m of finditer(R.SVNR_RE, text)) {
    if (svnrOk(m[0]) && (!isDigits(m[0]) || test(R.SVNR_CUE, text.slice(Math.max(0, m.index - 40), m.index)))) out.push([m.index, end(m)]);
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
  const tax = taxIdSpans(text).filter(([a, b]) => apart(ids)(a, b));
  for (const [a, b] of tax) out.push(["TAX_ID", a, b]);
  ids = ids.concat(tax, companyIdSpans(text));   // from here on: no phone or card inside an ID number
  for (const m of finditer(R.VIN_RE, text)) if (vinOk(m[0])) out.push(["VEHICLE_ID", m.index, end(m)]);
  for (const [a, b] of documentSpans(text)) if (apart(ids)(a, b)) out.push(["NATIONAL_ID", a, b]);
  for (const m of finditer(R.BIRTH_RE, text)) out.push(["DATE_OF_BIRTH", ...m.indices[1]]);
  for (const [a, b] of plateSpans(text)) out.push(["LICENSE_PLATE", a, b]);
  // "Identifiant : 12345678Z" stays an ID
  const known = out.filter(([t]) => t !== "PHONE" && t !== "CREDIT_CARD").map(([, a, b]) => [a, b]);
  for (const [a, b] of credentialSpans(text)) if (apart(known)(a, b)) out.push(["CREDENTIAL", a, b]);
  const taken = out.map(([, a, b]) => [a, b]);
  for (const m of finditer(R.CUSTOMER_RE, text)) {   // a number that is already something else keeps that type
    const [a, b] = m.indices[1];
    if (HAS_DIGIT.test(m[1]) && apart(taken)(a, b)) out.push(["CUSTOMER_ID", a, b]);
  }
  ids = ids.concat(out.filter(([t]) => ["NATIONAL_ID", "DATE_OF_BIRTH", "CUSTOMER_ID", "CREDENTIAL"].includes(t)).map(([, a, b]) => [a, b]));
  const notId = (a, b) => ids.every(([x, y]) => b <= x || a >= y);
  for (const m of finditer(R.CARD_RE, text)) if (luhn(m[0]) && notId(m.index, end(m))) out.push(["CREDIT_CARD", m.index, end(m)]);
  for (const m of finditer(R.IPV4_RE, text)) out.push(["IP_ADDRESS", m.index, end(m)]);
  for (const m of finditer(R.IPV6_RE, text)) if (ipv6Ok(m[0])) out.push(["IP_ADDRESS", m.index, end(m)]);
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
  // a full date is not a phone number: "03.04.2020", "09-10-2001"
  out = out.filter(([t, a, b]) => !(t === "PHONE" && test(FULL_DATE, text.slice(a, b))));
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
