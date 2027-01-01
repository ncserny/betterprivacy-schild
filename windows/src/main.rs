//! BetterPrivacy for Windows: an icon in the notification area that hides personal data in the clipboard.
//!
//!   Ctrl+Alt+Shift+V anywhere   hides what is in the clipboard (and pastes it, unless switched off)
//!   the icon's menu             what to hide, start with Windows, the account
//!
//! Finding and replacing personal data, the free allowance and the account are the Rust core (../core), shared
//! with the Mac app. This crate is the Windows side: plain Win32, no UI toolkit.
#![cfg_attr(windows, windows_subsystem = "windows")]
// Checked from a Mac or Linux, only the texts are compiled.
#![cfg_attr(not(windows), allow(dead_code))]

#[cfg(windows)]
mod app;
mod strings;

fn main() {
    #[cfg(windows)]
    app::run();
    #[cfg(not(windows))]
    eprintln!("BetterPrivacy for Windows only runs on Windows. The Mac app is in mac/.");
}
