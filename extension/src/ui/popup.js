import { GROUPS, loadSettings, redact, selected } from "../redact.js";
import { DOWNLOAD, checkForUpdate } from "../update.js";

const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
document.documentElement.lang = chrome.i18n.getUILanguage();
$("try-in").placeholder = t("tryPlaceholder");
$("scan").href = "https://betterprivacy.me/?utm_source=extension";
$("source").href = "https://betterprivacy.me/open-source";

let settings = await loadSettings();
const save = (patch) => { settings = { ...settings, ...patch }; return chrome.storage.sync.set(patch); };

// ---- main switch and running total ----
$("enabled").checked = settings.enabled;
$("enabled").addEventListener("change", (e) => save({ enabled: e.target.checked }));
const { hidden } = await chrome.storage.local.get({ hidden: 0 });
$("stat").innerHTML = "";
$("stat").append(...statNodes(hidden));
function statNodes(n) {
  const [before, after] = t("stat", ["{n}"]).split("{n}");
  const b = document.createElement("b");
  b.textContent = n.toLocaleString();
  return [before, b, after ?? ""];
}

// ---- what to hide ----
for (const group of Object.keys(GROUPS)) {
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = settings.groups[group];
  box.addEventListener("change", () => save({ groups: { ...settings.groups, [group]: box.checked } }));
  label.append(box, t("group_" + group));
  $("groups").append(label);
}

// ---- try it ----
$("try-run").addEventListener("click", async () => {
  const text = $("try-in").value;
  if (!text.trim()) return;
  $("try-run").disabled = true;
  const res = await chrome.runtime.sendMessage({ type: "detect", text }).catch(() => null);
  $("try-run").disabled = false;
  $("try-out").hidden = false;
  if (!res?.ok) { $("try-out").textContent = t("failed"); return; }
  const found = selected(res.entities, settings.groups);
  $("try-out").textContent = found.length ? redact(text, found) : t("nothingFound");
  $("try-copy").hidden = !found.length;
});
$("try-copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("try-out").textContent);
  $("try-copy").textContent = t("copied");
});

// ---- extras on all sites: need the all-sites permission, asked for only when one is switched on ----
for (const key of ["gpc", "links"]) {
  $(key).checked = settings[key];
  $(key).addEventListener("change", async (e) => {
    let on = e.target.checked;
    if (on) on = await chrome.permissions.request({ origins: ["<all_urls>"] }).catch(() => false);
    await save({ [key]: on });
    const state = await chrome.runtime.sendMessage({ type: "applyExtras" }).catch(() => null);
    e.target.checked = Boolean(state?.[key]);
    if (!settings.gpc && !settings.links) chrome.permissions.remove({ origins: ["<all_urls>"] }).catch(() => {});
  });
}

// ---- account: the free monthly allowance, sign-in, API key ----
$("plans").href = "https://betterprivacy.me/developers?utm_source=extension";
$("key").placeholder = t("keyPlaceholder");
const ask = (action, extra) => chrome.runtime.sendMessage({ type: "account", action, ...extra }).catch(() => null);
function showAccount(a, note) {
  if (!a) return;
  $("allowance").textContent = a.gate === "paid" ? t("planPaid", [a.plan]) : a.gate === "free" ? t("freeLeft", [String(a.left), String(a.free)]) : t("limit");
  $("allowance-bar").hidden = a.gate === "paid";
  $("allowance-bar").max = a.free;
  $("allowance-bar").value = a.used;
  $("signed-out").hidden = a.connected;
  $("sign-in").hidden = !a.signIn;                 // without sign-in, "Use an API key" is the way to connect
  $("signed-in").hidden = !a.connected;
  $("plans").hidden = a.gate === "paid";
  if (a.connected) $("key-row").hidden = true;
  if (!note && a.connected && a.gate !== "paid") note = t("planNotPaid", [a.plan || "free"]);
  $("account-note").hidden = !note;
  $("account-note").textContent = note || "";
}
async function run(action, extra) {
  for (const id of ["sign-in", "key-save", "sign-out"]) $(id).disabled = true;
  const res = await ask(action, extra);
  for (const id of ["sign-in", "key-save", "sign-out"]) $(id).disabled = false;
  const error = res?.ok ? res.result?.error : "failed";
  showAccount(res?.summary ?? (await ask("status"))?.result, error === "rejected" ? t("rejected") : error ? t("signInFailed") : "");
}
showAccount((await ask("status"))?.result);
$("sign-in").addEventListener("click", () => run("signIn"));
$("key-toggle").addEventListener("click", () => { $("key-row").hidden = !$("key-row").hidden; $("key").focus(); });
$("key-save").addEventListener("click", () => { const key = $("key").value.trim(); if (key) { $("key").value = ""; run("useKey", { key }); } });
$("sign-out").addEventListener("click", () => run("signOut"));

// ---- check for updates: one request to GitHub, only on a click ----
$("update-link").href = DOWNLOAD;
$("update-check").addEventListener("click", async () => {
  $("update-check").disabled = true;
  $("update-link").hidden = true;
  $("update-note").textContent = t("updateChecking");
  const u = await checkForUpdate(chrome.runtime.getManifest().version);
  $("update-check").disabled = false;
  $("update-note").textContent = !u.ok ? t("updateFailed") : u.newer ? t("updateAvailable", [u.latest, u.current]) : t("upToDate", [u.current]);
  $("update-link").hidden = !(u.ok && u.newer);
});
