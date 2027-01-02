// "Check for updates": asks GitHub which release is the newest, when the person clicks the link in the popup.
// The same rules as the desktop apps (core/src/update.rs). Nothing is downloaded: the popup links to the page.
export const LATEST = "https://api.github.com/repos/ncserny/betterprivacy-schild/releases/latest";
export const DOWNLOAD = "https://github.com/ncserny/betterprivacy-schild/releases/latest";

// The numbers of "0.1.2" or "v0.1.2"; null for anything else, a pre-release suffix included.
function numbers(version) {
  const v = String(version ?? "").trim().replace(/^v/, "");
  const parts = v.split(".");
  if (!v || parts.length > 4 || !parts.every((p) => /^\d+$/.test(p))) return null;
  return parts.map(Number);
}

// Whether `latest` is a later version than `current`. A version that cannot be read is never "newer".
export function newer(latest, current) {
  const a = numbers(latest), b = numbers(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

// { ok: true, current, latest, newer } or { ok: false, current }.
export async function checkForUpdate(current, fetcher = fetch) {
  try {
    const res = await fetcher(LATEST, { headers: { Accept: "application/vnd.github+json" }, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, current };
    const latest = String((await res.json()).tag_name ?? "").trim().replace(/^v/, "");
    if (!numbers(latest)) return { ok: false, current };
    return { ok: true, current, latest, newer: newer(latest, current) };
  } catch {
    return { ok: false, current };
  }
}
