// Phone numbers in free text, as Python's phonenumbers.PhoneNumberMatcher finds them (leniency VALID).
//
// libphonenumber-js ports Google's matcher but differs from it in two ways that matter here:
//  - it skips the check that a number in national format carries its national prefix ("skipped for simplicity" in
//    its Leniency.js), so postcodes and dates pass as phone numbers: "50674" is a valid Austrian number without its 0;
//  - it reads ", 020" after a number as an extension, which joins two numbers of a list into one. Google's matcher
//    takes a comma only before a written-out label (", ext. 12").
// Both are put right here.
import { Metadata, findPhoneNumbersInText } from "libphonenumber-js/core";
import metadata from "libphonenumber-js/metadata.full";

const meta = new Metadata(metadata);
const LIST_COMMA = /[,;](?![ \u00A0\t,]*(?:e?xt|ｅ?ｘｔ|доб|anexo))/gi;
const digitsOf = (s) => s.replace(/[^0-9]/g, "");

function formatFor(formats, nationalNumber) {
  for (const f of formats) {
    const leading = f.leadingDigitsPatterns();
    if (leading.length && nationalNumber.search(new RegExp(`^(?:${leading.at(-1)})`)) !== 0) continue;
    if (new RegExp(`^(?:${f.pattern()})$`).test(nationalNumber)) return f;
  }
  return null;
}

/** False for a number written without the national prefix its country always writes ("30 1234567" in Germany). */
function nationalPrefixPresentIfRequired(number, raw) {
  const text = raw.trim();
  if (/^[+＋]/.test(text)) return true;                         // international format
  let digits = digitsOf(number.ext ? text.slice(0, text.toLowerCase().lastIndexOf(number.ext.toLowerCase())) : text);
  if (!digits.endsWith(number.nationalNumber)) digits = digitsOf(text);
  const prefix = digits.endsWith(number.nationalNumber) ? digits.slice(0, digits.length - number.nationalNumber.length) : "";
  if (prefix.endsWith(number.countryCallingCode)) return true;  // "0049 30 ...", "49 30 ...": the country code is written
  meta.selectNumberingPlan(number.countryCallingCode);
  const format = formatFor(meta.numberingPlan.formats(), number.nationalNumber);
  if (!format || !format.nationalPrefixFormattingRule()) return true;
  if (format.nationalPrefixIsOptionalWhenFormattingInNationalFormat() || !format.usesNationalPrefix()) return true;
  return prefix.length > 0;
}

/** [{ start, end }] of valid phone numbers when read as written in `region`. */
export function findPhones(text, region) {
  const out = [];
  // "|" has the same length as the comma it replaces and is no phone punctuation
  for (const m of findPhoneNumbersInText(text.replace(LIST_COMMA, "|"), { defaultCountry: region }, metadata)) {
    if (nationalPrefixPresentIfRequired(m.number, text.slice(m.startsAt, m.endsAt))) out.push({ start: m.startsAt, end: m.endsAt });
  }
  return out;
}
