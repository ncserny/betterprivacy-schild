//! The engine with the real model. Needs the files written by `cargo run -p schild-assets`; without them the
//! tests say so and pass, so that `cargo test` works on a fresh checkout. CI sets SCHILD_REQUIRE_MODEL.
use schild_core::{Engine, Error, Groups, MAX_CHARS, ffi};
use std::ffi::{CStr, CString};
use std::path::PathBuf;

fn paths() -> Option<(PathBuf, PathBuf)> {
    let dir = std::env::var_os("SCHILD_MODEL")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../model"));
    let lib = dir.join(if cfg!(windows) { "onnxruntime.dll" } else if cfg!(target_os = "macos") { "libonnxruntime.dylib" } else { "libonnxruntime.so" });
    if lib.exists() {
        return Some((dir, lib));
    }
    assert!(std::env::var_os("SCHILD_REQUIRE_MODEL").is_none(), "no model in {}", dir.display());
    eprintln!("skipped: no model in {} (run `cargo run -p schild-assets`)", dir.display());
    None
}

const TEXT: &str = "Hi, I am Laura Becker from Hamburg. Call me on +49 171 3920045 or write to laura.becker@nordwind.de. \
My IBAN is DE89 3704 0044 0532 0130 00. Grüße aus München, Laura Becker";

#[test]
fn hides_personal_data() {
    let Some((dir, lib)) = paths() else { return };
    let engine = Engine::new(&dir, &lib);
    assert!(!engine.loaded());
    let h = engine.hide(TEXT, Groups::DEFAULT).unwrap();
    assert_eq!(
        h.text,
        "Hi, I am [PERSON_1] from Hamburg. Call me on [PHONE_1] or write to [EMAIL_1]. \
My IBAN is [IBAN_1]. Grüße aus München, [PERSON_1]"
    );
    assert_eq!((h.total, h.counts), (5, [2, 2, 0, 1, 0, 0]));
    let all = engine.hide(TEXT, Groups::ALL).unwrap();
    assert!(all.text.contains("from [LOCATION_1]") && all.text.contains("aus [LOCATION_2]"), "{}", all.text);

    // Offsets stay right behind characters that take more than one byte.
    let h = engine.hide("Schöne Grüße 🙂 – schreib an zoë@müller.example oder laura.becker@nordwind.de, bitte.", Groups::DEFAULT).unwrap();
    assert!(h.text.ends_with(" 🙂 – schreib an [EMAIL_1] oder [EMAIL_2], bitte."), "{}", h.text);

    // The kinds Tarnkappe 0.8.4 added are hidden with the other numbers.
    let h = engine.hide("geb. 12.03.1985, Kennzeichen B-MW 507, Kundennummer: 4711-2234, Passwort: Sommer2024!", Groups::DEFAULT).unwrap();
    assert_eq!(h.text, "geb. [DATE_OF_BIRTH_1], Kennzeichen [LICENSE_PLATE_1], Kundennummer: [CUSTOMER_ID_1], Passwort: [CREDENTIAL_1]");
    assert_eq!(h.counts[3], 4);

    assert_eq!(engine.hide("", Groups::ALL).unwrap().total, 0);
    assert_eq!(engine.hide("Please summarise the attached report.\r\n", Groups::ALL).unwrap().total, 0);
    assert_eq!(engine.hide(&"a ".repeat(MAX_CHARS), Groups::ALL), Err(Error::TooLong));

    engine.unload();
    assert!(!engine.loaded());
    assert_eq!(engine.hide(TEXT, Groups::DEFAULT).unwrap().total, 5);
}

#[test]
fn c_interface() {
    let Some((dir, lib)) = paths() else { return };
    let c = |s: &str| CString::new(s).unwrap();
    unsafe {
        let engine = ffi::schild_engine_new(c(dir.to_str().unwrap()).as_ptr(), c(lib.to_str().unwrap()).as_ptr());
        assert!(!engine.is_null());
        let raw = ffi::schild_hide(engine, c(TEXT).as_ptr(), Groups::DEFAULT.0);
        let v: serde_json::Value = serde_json::from_str(CStr::from_ptr(raw).to_str().unwrap()).unwrap();
        ffi::schild_string_free(raw);
        assert_eq!(v["ok"], true);
        assert_eq!(v["total"], 5);
        assert_eq!(v["counts"]["names"], 2);
        assert!(v["text"].as_str().unwrap().starts_with("Hi, I am [PERSON_1] from Hamburg."));
        ffi::schild_unload(engine);
        ffi::schild_engine_free(engine);

        // a wrong folder is an error, not a crash
        let broken = ffi::schild_engine_new(c("/nowhere").as_ptr(), c(lib.to_str().unwrap()).as_ptr());
        let raw = ffi::schild_hide(broken, c(TEXT).as_ptr(), Groups::DEFAULT.0);
        let v: serde_json::Value = serde_json::from_str(CStr::from_ptr(raw).to_str().unwrap()).unwrap();
        ffi::schild_string_free(raw);
        assert_eq!((&v["ok"], &v["error"]), (&serde_json::json!(false), &serde_json::json!("model")));
        ffi::schild_engine_free(broken);
    }
}
