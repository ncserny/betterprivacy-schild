// Gives BetterPrivacy.exe its icon and version details. This needs the Windows resource compiler, so it only
// happens when building on Windows; a check from another system skips it.
fn main() {
    println!("cargo:rerun-if-changed=assets/app.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") || !cfg!(windows) {
        return;
    }
    let mut res = winresource::WindowsResource::new();
    res.set_icon("assets/app.ico")
        .set("ProductName", "BetterPrivacy")
        .set("FileDescription", "BetterPrivacy")
        .set("LegalCopyright", "© 2026 the betterprivacy-schild authors. Apache License 2.0.");
    if let Err(e) = res.compile() {
        println!("cargo:warning=BetterPrivacy.exe gets no icon: {e}");
    }
}
