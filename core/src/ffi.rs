//! The C interface the Mac app uses. Declared in `include/schild.h`.
use crate::{Engine, Error, GROUPS, Groups};
use serde_json::json;
use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

fn out(v: serde_json::Value) -> *mut c_char {
    // JSON escapes NUL, so this cannot fail.
    CString::new(v.to_string()).unwrap_or_default().into_raw()
}

/// Creates an engine. Nothing is loaded until the first `schild_hide`. Returns null if a path is not UTF-8.
///
/// # Safety
/// Both arguments are NUL-terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_engine_new(model_dir: *const c_char, runtime: *const c_char) -> *mut Engine {
    if model_dir.is_null() || runtime.is_null() {
        return std::ptr::null_mut();
    }
    let (Ok(dir), Ok(lib)) = (unsafe { CStr::from_ptr(model_dir) }.to_str(), unsafe { CStr::from_ptr(runtime) }.to_str()) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(Box::new(Engine::new(Path::new(dir), Path::new(lib))))
}

/// # Safety
/// `engine` came from `schild_engine_new` and is not used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_engine_free(engine: *mut Engine) {
    if !engine.is_null() {
        drop(unsafe { Box::from_raw(engine) });
    }
}

/// Hides personal data in `text`. Returns JSON, to be freed with `schild_string_free`:
/// `{"ok":true,"text":"…","total":3,"counts":{"names":2,"contact":1,…}}` or
/// `{"ok":false,"error":"too_long"|"model","message":"…"}`.
///
/// # Safety
/// `engine` came from `schild_engine_new`, `text` is a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_hide(engine: *const Engine, text: *const c_char, groups: u32) -> *mut c_char {
    let fail = |error: &str, message: String| out(json!({ "ok": false, "error": error, "message": message }));
    if engine.is_null() || text.is_null() {
        return fail("model", "missing argument".into());
    }
    let Ok(text) = unsafe { CStr::from_ptr(text) }.to_str() else {
        return fail("model", "the text is not UTF-8".into());
    };
    let engine = unsafe { &*engine };
    match catch_unwind(AssertUnwindSafe(|| engine.hide(text, Groups(groups)))) {
        Ok(Ok(h)) => {
            let counts: serde_json::Map<_, _> = GROUPS.iter().zip(h.counts).map(|(g, n)| (g.to_string(), json!(n))).collect();
            out(json!({ "ok": true, "text": h.text, "total": h.total, "counts": counts }))
        }
        Ok(Err(Error::TooLong)) => fail("too_long", Error::TooLong.to_string()),
        Ok(Err(Error::Model(e))) => fail("model", e),
        Err(_) => fail("model", "the detector stopped unexpectedly".into()),
    }
}

/// Frees the model's memory; the next `schild_hide` loads it again.
///
/// # Safety
/// `engine` came from `schild_engine_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_unload(engine: *const Engine) {
    if !engine.is_null() {
        unsafe { &*engine }.unload();
    }
}

/// # Safety
/// `s` came from `schild_hide` and is not used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_string_free(s: *mut c_char) {
    if !s.is_null() {
        drop(unsafe { CString::from_raw(s) });
    }
}

// ---- the free allowance and the BetterPrivacy account (account.rs) ----

use crate::account::{self, Credentials, Endpoints, Gate, State};
use std::time::Duration;

unsafe fn text<'a>(s: *const c_char) -> &'a str {
    if s.is_null() { "" } else { unsafe { CStr::from_ptr(s) }.to_str().unwrap_or("") }
}

/// Where the app stands: `{"gate":"paid"|"free"|"limit","left":97,"used":3,"free":100,"plan":"","stale":false}`.
/// `state` is the JSON the app stores in its settings ("" at first start). `stale` says it is time to call
/// `schild_account_check`.
///
/// # Safety
/// `state` is a NUL-terminated string or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_account_status(state: *const c_char) -> *mut c_char {
    let s = State::from_json(unsafe { text(state) });
    let now = account::now();
    let (gate, left) = match s.gate(now) {
        Gate::Paid => ("paid", 0),
        Gate::Free(left) => ("free", left),
        Gate::Limit => ("limit", 0),
    };
    out(json!({ "gate": gate, "left": left, "used": s.used_in(now), "free": account::FREE_PER_MONTH, "plan": s.plan, "stale": s.stale(now) }))
}

/// Counts one use and returns the new state to store.
///
/// # Safety
/// `state` is a NUL-terminated string or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_account_count(state: *const c_char) -> *mut c_char {
    let mut s = State::from_json(unsafe { text(state) });
    s.count(account::now());
    CString::new(s.to_json()).unwrap_or_default().into_raw()
}

/// Opens BetterPrivacy's sign-in page in the browser and waits, for up to five minutes, until the person has
/// allowed the app. Blocks: call it off the main thread. Returns `{"ok":true,"credentials":"…"}`, where
/// `credentials` goes into the Keychain as it is, or `{"ok":false,"error":"cancelled"|"offline"|…,"message":"…"}`.
///
/// # Safety
/// `app` is a NUL-terminated string: the name the person sees on the sign-in page.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_account_sign_in(app: *const c_char) -> *mut c_char {
    let app = unsafe { text(app) };
    match catch_unwind(|| account::sign_in(&Endpoints::default(), app, &account::open_browser, Duration::from_secs(300))) {
        Ok(Ok(c)) => out(json!({ "ok": true, "credentials": c.to_json() })),
        Ok(Err(e)) => out(json!({ "ok": false, "error": e.code(), "message": e.to_string() })),
        Err(_) => out(json!({ "ok": false, "error": "unexpected", "message": "sign-in stopped unexpectedly" })),
    }
}

/// Asks BetterPrivacy for the account's plan. Blocks for up to 15 seconds. Returns
/// `{"ok":true|false,"error":"…","state":"…","credentials":"…"}`: store both strings again, they may have changed
/// (a renewed sign-in). With the error "rejected" the app forgets the credentials.
/// An API key is passed as `{"api_key":"…"}`.
///
/// # Safety
/// Both arguments are NUL-terminated strings or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn schild_account_check(credentials: *const c_char, state: *const c_char) -> *mut c_char {
    let mut s = State::from_json(unsafe { text(state) });
    let Some(mut c) = Credentials::from_json(unsafe { text(credentials) }) else {
        s.disconnect();
        return out(json!({ "ok": false, "error": "rejected", "message": "not connected", "state": s.to_json(), "credentials": "" }));
    };
    let result = catch_unwind(AssertUnwindSafe(|| account::check(&Endpoints::default(), &mut c, &mut s)));
    let (ok, error, message) = match result {
        Ok(Ok(())) => (true, "", String::new()),
        Ok(Err(e)) => (false, e.code(), e.to_string()),
        Err(_) => (false, "unexpected", "the check stopped unexpectedly".into()),
    };
    out(json!({ "ok": ok, "error": error, "message": message, "state": s.to_json(), "credentials": c.to_json() }))
}

// ---- "Check for updates" (update.rs) ----

/// Asks GitHub for the newest release. Blocks for up to 15 seconds: call it off the main thread. Returns
/// `{"ok":true,"current":"0.1.1","latest":"0.1.2","newer":true,"url":"…"}`, where `url` is the download page, or
/// `{"ok":false,"error":"offline"|"unexpected","message":"…","current":"0.1.1","url":"…"}`.
#[unsafe(no_mangle)]
pub extern "C" fn schild_update_check() -> *mut c_char {
    use crate::update::{self, CURRENT, DOWNLOAD, LATEST};
    match catch_unwind(|| update::check(LATEST)) {
        Ok(Ok(u)) => out(json!({ "ok": true, "current": u.current, "latest": u.latest, "newer": u.newer, "url": DOWNLOAD })),
        Ok(Err(e)) => out(json!({ "ok": false, "error": e.code(), "message": e.to_string(), "current": CURRENT, "url": DOWNLOAD })),
        Err(_) => out(json!({ "ok": false, "error": "unexpected", "message": "the check stopped unexpectedly", "current": CURRENT, "url": DOWNLOAD })),
    }
}
