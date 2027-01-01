// Runs on AI chat sites. When text is pasted into the message box, the paste is held, the text is read by the
// Tarnkappe model inside this browser, and what was found is replaced by placeholders before the site sees it.
// Typed text, attached files and images are not touched.
import { DEFAULTS, countByGroup, loadSettings, redact, selected } from "./redact.js";

const MAX_CHARS = 200_000;         // about 50 seconds of model time; longer pastes go through with a notice
const UNDO_SELECT_LIMIT = 8000;
const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;

let settings = DEFAULTS;
const refresh = () => loadSettings().then((s) => { settings = s; }, () => {});
refresh();
chrome.storage.onChanged.addListener((_changes, area) => { if (area === "sync") refresh(); });

const ours = new WeakSet();        // paste events this script dispatched itself
let bypass = null;                 // { text, until }: the next paste of this text goes through unchanged

function editableOf(node) {
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el;
  // <input> is left alone: sign-in and search fields are where people paste their own email address on purpose
  if (el instanceof HTMLInputElement) return null;
  return el.isContentEditable ? el.closest("[contenteditable]:not([contenteditable='false'])") || el : null;
}

function snapshot(el) {
  if (el instanceof HTMLTextAreaElement) return { start: el.selectionStart, end: el.selectionEnd };
  const sel = el.getRootNode().getSelection?.() || getSelection();
  return { range: sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null };
}

function restore(el, at) {
  if (el instanceof HTMLTextAreaElement) {
    if (document.activeElement !== el) { el.focus(); el.setSelectionRange(at.start, at.end); }
    return;
  }
  const sel = getSelection();
  if (sel.rangeCount && el.contains(sel.anchorNode)) return;      // the caret is still in the box
  el.focus();
  if (at.range && at.range.startContainer.isConnected) { sel.removeAllRanges(); sel.addRange(at.range); }
}

/** Puts text at the caret the way a paste would, so the site's editor handles it as one. */
function insert(el, data) {
  const text = data["text/plain"] ?? "";
  if (el instanceof HTMLTextAreaElement) {
    if (!document.execCommand("insertText", false, text)) {
      el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
    }
    return;
  }
  const dt = new DataTransfer();
  for (const [type, value] of Object.entries(data)) dt.setData(type, value);
  const event = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
  ours.add(event);
  const sel = getSelection();
  const anchor = sel.anchorNode && el.contains(sel.anchorNode) ? sel.anchorNode : el;
  const target = anchor instanceof Element ? anchor : anchor.parentElement || el;
  // an editor that handles pastes itself (ProseMirror, Lexical, Quill) cancels the event; otherwise insert directly
  if (target.dispatchEvent(event)) document.execCommand("insertText", false, text);
}

function onPaste(e) {
  if (!settings.enabled || !e.isTrusted || ours.has(e)) return;
  const el = editableOf(e.composedPath()[0] || e.target);
  const dt = e.clipboardData;
  if (!el || !dt) return;
  const text = dt.getData("text/plain");
  if (!text || text.trim().length < 3) return;
  if (bypass && bypass.text === text && Date.now() < bypass.until) { bypass = null; return; }
  bypass = null;
  if (text.length > MAX_CHARS) { toast({ message: t("tooLong") }); return; }
  const data = {};
  for (const type of dt.types) if (type !== "Files") data[type] = dt.getData(type);
  e.preventDefault();
  e.stopImmediatePropagation();
  check(el, text, data, snapshot(el));
}

async function check(el, text, data, at) {
  const waiting = setTimeout(() => toast({ message: t("checking"), sticky: true }), 350);
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: "detect", text });
  } catch { /* the extension was reloaded or the model failed to start */ }
  clearTimeout(waiting);
  restore(el, at);
  if (!res?.ok) {
    insert(el, data);
    if (res?.error === "limit") {
      // the free allowance is used up: the paste goes through as it is, and the notice says so
      // sign-in is only offered while the extension has it; otherwise the notice points to the extension's menu
      toast({ message: t("limit"), sticky: true, ...(res.signIn && { action: t("signIn"), onAction: () => { hideToast(); chrome.runtime.sendMessage({ type: "account", action: "signIn" }).catch(() => {}); } }) });
    } else {
      toast({ message: t("failed") });
    }
    return;
  }
  const found = selected(res.entities, settings.groups);
  if (!found.length) {
    hideToast();
    insert(el, data);
    return;
  }
  const hidden = redact(text, found);
  insert(el, { "text/plain": hidden });
  chrome.runtime.sendMessage({ type: "hidden", count: found.length }).catch(() => {});
  toast({ message: summary(found), action: t("undo"), onAction: () => undo(el, hidden, text, data, found.length) });
}

function summary(found) {
  const head = found.length === 1 ? t("hidOne") : t("hidMany", [String(found.length)]);
  const parts = Object.entries(countByGroup(found)).map(([group, n]) => `${t("group_" + group)} ${n}`);
  return `${head} · ${parts.join(" · ")}`;
}

/** Selects the text just before the caret if it is `expected` (ignoring white space, which editors reshape). */
function selectBefore(expected) {
  const sel = getSelection();
  if (!sel.rangeCount || expected.length > UNDO_SELECT_LIMIT) return false;
  sel.collapseToEnd();
  const want = expected.replace(/\s+/g, "");
  let stalled = 0;
  for (let guard = expected.length * 2 + 50; guard > 0; guard--) {
    const before = sel.toString();
    const have = before.replace(/\s+/g, "");
    if (have.length >= want.length) return have === want;
    sel.modify("extend", "backward", "character");
    if (sel.toString() === before && ++stalled > 3) break;
  }
  sel.collapseToEnd();
  return false;
}

function undo(el, hidden, original, data, n) {
  let selectedIt = false;
  if (el.isConnected) {
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      const at = el.value.lastIndexOf(hidden);
      if (at >= 0) { el.setSelectionRange(at, at + hidden.length); selectedIt = true; }
    } else {
      selectedIt = selectBefore(hidden);
    }
  }
  if (selectedIt) {
    insert(el, data);
    chrome.runtime.sendMessage({ type: "hidden", count: -n }).catch(() => {});
    toast({ message: t("undone") });
  } else {
    // the editor moved the text (some sites turn long pastes into attachments): let the same paste through once
    bypass = { text: original, until: Date.now() + 60_000 };
    toast({ message: t("pasteAgain"), sticky: true });
  }
}

// ---- notice ------------------------------------------------------------------------------------
let host = null, hideTimer = null;
function toast({ message, action, onAction, sticky = false }) {
  hideToast();
  host = document.createElement("div");
  host.dataset.betterprivacy = "notice";
  host.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:0;right:0;bottom:24px;display:flex;justify-content:center;pointer-events:none";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    .card { pointer-events:auto; display:flex; align-items:center; gap:12px; max-width:min(640px, calc(100vw - 32px));
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color:#f4f6f5; background:#16201c;
      border:1px solid #2b3a34; border-radius:12px; padding:10px 12px 10px 14px; box-shadow:0 8px 28px rgba(0,0,0,.28); }
    .dot { flex:none; width:10px; height:10px; border-radius:50%; background:#00BD74; }
    .msg { flex:1; }
    button { font:inherit; cursor:pointer; border-radius:8px; border:1px solid #3b4d45; background:transparent; color:#f4f6f5; padding:5px 10px; }
    button:hover { background:#22302a; }
    button:focus-visible { outline:2px solid #00BD74; outline-offset:2px; }
    .close { border:none; padding:4px 8px; color:#a9b8b1; }
  `;
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("role", "status");
  card.setAttribute("aria-live", "polite");
  const dot = document.createElement("span");
  dot.className = "dot";
  const msg = document.createElement("span");
  msg.className = "msg";
  msg.textContent = message;
  card.append(dot, msg);
  if (action) {
    const b = document.createElement("button");
    b.textContent = action;
    b.addEventListener("click", () => onAction());
    card.append(b);
  }
  const close = document.createElement("button");
  close.className = "close";
  close.textContent = "×";
  close.setAttribute("aria-label", t("close"));
  close.addEventListener("click", hideToast);
  card.append(close);
  root.append(style, card);
  document.documentElement.append(host);
  if (!sticky) {
    const arm = () => { hideTimer = setTimeout(hideToast, 9000); };
    card.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    card.addEventListener("mouseleave", arm);
    arm();
  }
}
function hideToast() {
  clearTimeout(hideTimer);
  host?.remove();
  host = null;
}

document.addEventListener("paste", onPaste, true);
// load the model when the message box is first used, so the first paste does not wait for it
let warmed = false;
document.addEventListener("focusin", (e) => {
  if (warmed || !settings.enabled || !editableOf(e.target)) return;
  warmed = true;
  chrome.runtime.sendMessage({ type: "warm" }).catch(() => {});
}, true);
