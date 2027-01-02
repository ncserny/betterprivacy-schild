// What gets hidden, and how. Shared by the content script and the popup.

/** Groups the user can switch on and off, with the Tarnkappe types in each. */
export const GROUPS = {
  names: ["FIRST_NAME", "LAST_NAME", "PERSON"],
  contact: ["EMAIL", "PHONE"],
  addresses: ["STREET", "ZIP"],
  numbers: [
    "IBAN", "CREDIT_CARD", "NATIONAL_ID", "IP_ADDRESS", "TAX_ID", "VEHICLE_ID", "DATE_OF_BIRTH", "LICENSE_PLATE", "CUSTOMER_ID",
    "CREDENTIAL",
  ],
  companies: ["ORGANIZATION"],
  places: ["LOCATION"],
};
// Companies and places stay visible by default: "a cover letter for Siemens in Munich" needs both, and neither
// identifies a person the way a name, an address or a phone number does.
export const DEFAULTS = {
  enabled: true,
  groups: { names: true, contact: true, addresses: true, numbers: true, companies: false, places: false },
  gpc: false,
  links: false,
};
const GROUP_OF = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, types]) => types.map((t) => [t, g])));

export const selected = (entities, groups) => entities.filter((e) => groups[GROUP_OF[e.type]]);

/**
 * Replaces each entity with a numbered placeholder. The same text gets the same number ("[LAST_NAME_1]" both
 * times Weber is mentioned), so an assistant can still tell people apart and its answer stays coherent.
 */
export function redact(text, entities) {
  const numbers = {};
  let out = "", pos = 0;
  for (const e of entities) {
    if (e.start < pos) continue;
    const seen = (numbers[e.type] ||= new Map());
    const key = text.slice(e.start, e.end).toLowerCase().replace(/\s+/g, " ");
    if (!seen.has(key)) seen.set(key, seen.size + 1);
    out += text.slice(pos, e.start) + `[${e.type}_${seen.get(key)}]`;
    pos = e.end;
  }
  return out + text.slice(pos);
}

/** { names: 2, contact: 1 } */
export function countByGroup(entities) {
  const out = {};
  for (const e of entities) out[GROUP_OF[e.type]] = (out[GROUP_OF[e.type]] || 0) + 1;
  return out;
}

export async function loadSettings() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  return { ...DEFAULTS, ...s, groups: { ...DEFAULTS.groups, ...s.groups } };
}
