// The free monthly allowance and the BetterPrivacy account behind it. The same rules as the desktop apps
// (core/src/account.rs): a number of uses per month are free, after that the extension needs a paid BetterPrivacy
// plan, connected by signing in (OAuth 2.0 authorization code with PKCE) or with an API key.
//
// The only requests made are to BetterPrivacy's sign-in pages and to /v1/usage. The pasted text is never part of
// one. The counter lives in this browser; it is a fair-use rule, not copy protection.

export const FREE_PER_MONTH = 100;          // one use = one paste in which something was hidden
export const RECHECK_MS = 24 * 3600 * 1000;      // a paid plan is confirmed once a day …
export const GRACE_MS = 7 * 24 * 3600 * 1000;    // … and stays valid for a week when BetterPrivacy cannot be reached
export const CHARGE_HITS = false;           // charging per hit comes later

const ACCOUNT = "https://betterprivacy.me";
const API = "https://api.betterprivacy.me";
const EMPTY = { period: "", used: 0, plan: "", paid: false, checked: 0 };

/** The calendar month of a time, as "2027-01" (UTC), the way /v1/usage names its period. */
export const period = (ms) => new Date(ms).toISOString().slice(0, 7);

/** { gate: "paid" | "free" | "limit", left, used, free, plan, stale } */
export function status(state, now = Date.now()) {
  const s = { ...EMPTY, ...state };
  const used = s.period === period(now) ? s.used : 0;
  const paid = s.paid && now < s.checked + GRACE_MS;
  const left = Math.max(0, FREE_PER_MONTH - used);
  return {
    gate: paid ? "paid" : left ? "free" : "limit",
    left: paid ? 0 : left, used, free: FREE_PER_MONTH, plan: s.plan,
    stale: now >= s.checked + RECHECK_MS || now < s.checked,
  };
}

/** Counts one use. A new month starts at zero. */
export function count(state, now = Date.now()) {
  const s = { ...EMPTY, ...state };
  const month = period(now);
  return { ...s, period: month, used: (s.period === month ? s.used : 0) + 1 };
}

/** What /v1/usage says about the plan, written into the state. */
export function withPlan(state, usage, now = Date.now()) {
  const plan = String(usage?.plan || "");
  return { ...EMPTY, ...state, plan, paid: usage?.active !== false && plan !== "" && plan.toLowerCase() !== "free", checked: now };
}

export const disconnected = (state) => ({ ...EMPTY, ...state, plan: "", paid: false, checked: 0 });

// ---- storage: the state and the credentials stay in this browser (chrome.storage.local is not synced) ----

export async function load() {
  const { account, credentials } = await chrome.storage.local.get({ account: EMPTY, credentials: null });
  return { state: { ...EMPTY, ...account }, credentials };
}
const store = (patch) => chrome.storage.local.set(patch);

// ---- sign-in ----

/**
 * Off until BetterPrivacy's website accepts this extension's redirect address
 * (https://<extension id>.chromiumapp.org/callback): today it refuses it when the extension registers, so the
 * button would only fail. That needs a fixed extension ID, allowed on the website. Until then an account is
 * connected with an API key. While this is off the popup and the limit notice do not offer sign-in, and a sign-in
 * asked for in any other way is refused. See docs/server-plan-endpoint.md.
 */
export const SIGN_IN_AVAILABLE = false;

const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

class Rejected extends Error {}

async function post(path, body, form = false) {
  const res = await fetch(ACCOUNT + path, {
    method: "POST",
    headers: { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" },
    body: form ? new URLSearchParams(body) : JSON.stringify(body),
  });
  if ([400, 401, 403].includes(res.status)) throw new Rejected();
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

const tokens = (t, clientId, old = {}) => ({
  client_id: clientId,
  access_token: t.access_token,
  refresh_token: t.refresh_token || old.refresh_token || "",
  expires: t.expires_in ? Date.now() + t.expires_in * 1000 : 0,
});

/**
 * Opens BetterPrivacy's sign-in page in a browser window; the person signs in there and allows the extension.
 * Chrome hands the answer back on the extension's own address (https://<id>.chromiumapp.org/).
 */
export async function signIn() {
  const redirect = chrome.identity.getRedirectURL("callback");
  const { client_id: clientId } = await post("/oauth/register", {
    client_name: "BetterPrivacy for Chrome",
    redirect_uris: [redirect],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "account",
  });
  if (!clientId) throw new Error("no client_id");
  const verifier = random(), state = random();
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const url = new URL(ACCOUNT + "/oauth/authorize");
  url.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirect, scope: "account", state,
    code_challenge: challenge, code_challenge_method: "S256",
  });
  const back = new URL(await chrome.identity.launchWebAuthFlow({ url: url.href, interactive: true }));
  const code = back.searchParams.get("code");
  // The state ties the answer to the sign-in this extension started.
  if (back.searchParams.get("state") !== state || !code) throw new Error(back.searchParams.get("error") || "no code");
  const t = await post("/oauth/token", { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier }, true);
  await store({ credentials: tokens(t, clientId) });
  return check();
}

/** Connects with an API key from betterprivacy.me/developers/keys instead. */
export async function useKey(key) {
  await store({ credentials: { api_key: String(key).trim() } });
  return check();
}

export async function signOut() {
  const { state } = await load();
  await chrome.storage.local.remove("credentials");
  await store({ account: disconnected(state) });
}

async function usage(credentials) {
  const res = await fetch(API + "/v1/usage", { headers: { Authorization: `Bearer ${credentials.api_key || credentials.access_token}` } });
  if ([400, 401, 403].includes(res.status)) throw new Rejected();
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

async function renew(credentials) {
  if (credentials.api_key || !credentials.refresh_token) throw new Rejected();
  const t = await post("/oauth/token", { grant_type: "refresh_token", refresh_token: credentials.refresh_token, client_id: credentials.client_id }, true);
  const renewed = tokens(t, credentials.client_id, credentials);
  await store({ credentials: renewed });
  return renewed;
}

/**
 * Asks BetterPrivacy which plan the account has. Returns { connected, error? } and stores the answer. When the
 * sign-in is no longer accepted it is forgotten; when BetterPrivacy cannot be reached nothing changes, so a paid
 * plan keeps working for a week.
 */
export async function check() {
  let { credentials } = await load();
  if (!credentials) return { connected: false };
  try {
    let renewed = false;
    if (credentials.expires && Date.now() + 60_000 >= credentials.expires) { credentials = await renew(credentials); renewed = true; }
    let answer;
    try {
      answer = await usage(credentials);
    } catch (e) {
      if (!(e instanceof Rejected) || renewed) throw e;
      answer = await usage(await renew(credentials));
    }
    // read the state again: pastes may have been counted while BetterPrivacy was answering
    await store({ account: withPlan((await load()).state, answer) });
    return { connected: true };
  } catch (e) {
    if (e instanceof Rejected) {
      await signOut();
      return { connected: false, error: "rejected" };
    }
    return { connected: true, error: "offline" };
  }
}

/** Where charging per hit will go. Does nothing while CHARGE_HITS is off. */
export async function reportHit(_details) {
  if (!CHARGE_HITS) return;
  // BetterPrivacy has no endpoint for this yet. When it does: one request with the number of details hidden,
  // never the text.
}

// ---- what the service worker asks ----

/** Whether a paste may be checked now. Looks at the plan again first when that could change the answer. */
export async function allowed() {
  let { state, credentials } = await load();
  let s = status(state);
  if (credentials && s.gate === "limit") {
    await check();
    s = status((await load()).state);
  } else if (credentials && s.stale) {
    check();                       // in the background; this paste does not wait for it
  }
  return s.gate !== "limit";
}

/** Counts one use, unless a paid plan covers it. */
export async function used(details) {
  const { state } = await load();
  if (status(state).gate !== "paid") await store({ account: count(state) });
  reportHit(details);
}

export async function summary() {
  const { state, credentials } = await load();
  return { ...status(state), connected: Boolean(credentials), signIn: SIGN_IN_AVAILABLE };
}
