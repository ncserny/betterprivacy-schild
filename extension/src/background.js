// Service worker: starts the model page when it is needed, passes text to it, and switches the two all-sites
// extras (Global Privacy Control, tracking codes in links) on and off.
import * as account from "./account.js";
import { DEFAULTS } from "./redact.js";

const OFFSCREEN = "offscreen.html";
let creating = null;
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (contexts.length) return;
  creating ||= chrome.offscreen.createDocument({
    url: OFFSCREEN,
    reasons: ["WORKERS"],
    justification: "Runs the Tarnkappe model on this device to find personal data in pasted text.",
  }).finally(() => { creating = null; });
  await creating;
}

async function toModel(msg) {
  await ensureOffscreen();
  // The model page may exist before its script has run and can take messages: try again for a few seconds.
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.runtime.sendMessage({ ...msg, target: "offscreen" });
    } catch (e) {
      if (attempt >= 40 || !/Receiving end does not exist/.test(String(e?.message))) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const ALL_SITES = { origins: ["<all_urls>"] };

/** Makes the browser match the stored settings. Without the all-sites permission both extras are off. */
async function applyExtras() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  const allowed = await chrome.permissions.contains(ALL_SITES);
  const gpc = allowed && s.gpc, links = allowed && s.links;
  await chrome.declarativeNetRequest.updateEnabledRulesets({
    enableRulesetIds: [gpc && "gpc", links && "links"].filter(Boolean),
    disableRulesetIds: [!gpc && "gpc", !links && "links"].filter(Boolean),
  });
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: ["gpc"] });
  if (gpc && !registered.length) {
    // the page-side half of the signal: navigator.globalPrivacyControl
    await chrome.scripting.registerContentScripts([{
      id: "gpc", js: ["gpc.js"], matches: ["<all_urls>"], runAt: "document_start", world: "MAIN", allFrames: true,
    }]);
  } else if (!gpc && registered.length) {
    await chrome.scripting.unregisterContentScripts({ ids: ["gpc"] });
  }
  if (!allowed && (s.gpc || s.links)) await chrome.storage.sync.set({ gpc: false, links: false });
  return { gpc, links };
}

chrome.runtime.onInstalled.addListener(() => { applyExtras(); });
chrome.runtime.onStartup.addListener(() => { applyExtras(); });
chrome.permissions.onRemoved.addListener(() => { applyExtras(); });

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || msg.target === "offscreen") return;
  if (msg.type === "detect" || msg.type === "warm") {
    // A paste on a chat site counts against the free allowance; the popup's try-it box does not.
    const gate = msg.type === "detect" && sender.tab ? account.allowed().catch(() => true) : Promise.resolve(true);
    gate.then((ok) => (ok ? toModel(msg) : { ok: false, error: "limit", signIn: account.SIGN_IN_AVAILABLE }))
      .then(respond, (e) => respond({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg.type === "hidden") {          // running total for the popup
    chrome.storage.local.get({ hidden: 0 }).then(({ hidden }) => chrome.storage.local.set({ hidden: hidden + msg.count }));
    if (msg.count > 0) account.used(msg.count).catch(() => {});      // "Paste original" (a negative count) is not refunded
    return;
  }
  if (msg.type === "account") {
    const work = { status: () => account.summary(), signIn: account.SIGN_IN_AVAILABLE ? () => account.signIn() : null, useKey: () => account.useKey(msg.key), signOut: () => account.signOut(), check: () => account.check() }[msg.action];
    if (!work) return;
    work().then((result) => account.summary().then((summary) => respond({ ok: true, result, summary })),
      (e) => respond({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg.type === "applyExtras") {
    applyExtras().then((state) => respond({ ok: true, ...state }), (e) => respond({ ok: false, error: String(e?.message || e) }));
    return true;
  }
});
