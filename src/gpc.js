// Global Privacy Control, page side: sites read navigator.globalPrivacyControl. The Sec-GPC request header is set by
// rules/gpc.json. Runs in the page's own world, before its scripts.
try {
  Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true, configurable: true, enumerable: true });
} catch { /* already defined by the browser or another extension */ }
