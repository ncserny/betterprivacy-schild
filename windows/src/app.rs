//! The Windows side: a notification-area icon, its menu, the global shortcut, the clipboard, and where Windows
//! keeps things (settings in the registry under HKCU, the sign-in in Credential Manager).
use crate::strings::{SHORTCUT, Strings};
use schild_core::account::{self, Credentials, Endpoints, Gate, State};
use schild_core::update::{self, Update};
use schild_core::{Engine, Error, GROUPS, Groups, Hidden};
use std::cell::RefCell;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::time::Duration;
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError, GlobalFree, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;
use windows_sys::Win32::Security::Credentials::{CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW};
use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey, SendInput,
    VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::Shell::{
    NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_SHOWTIP, NIF_TIP, NIIF_LARGE_ICON, NIIF_USER, NIM_ADD, NIM_DELETE, NIM_MODIFY, NIM_SETVERSION, NIN_BALLOONUSERCLICK,
    NIN_SELECT, NOTIFYICON_VERSION_4, NOTIFYICONDATAW, Shell_NotifyIconW, ShellExecuteW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreateIconFromResourceEx, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DispatchMessageW, GetCursorPos, GetMessageW,
    GetSystemMetrics, HICON, HMENU, KillTimer, LR_DEFAULTCOLOR, MF_CHECKED, MF_GRAYED, MF_POPUP, MF_SEPARATOR, MF_STRING, MSG, PostMessageW, PostQuitMessage,
    RegisterClassW, RegisterWindowMessageW, SM_CXSMICON, SW_SHOWNORMAL, SetForegroundWindow, SetMenuDefaultItem, SetTimer, TPM_NONOTIFY, TPM_RETURNCMD,
    TPM_RIGHTBUTTON, TrackPopupMenuEx, TranslateMessage, WM_APP, WM_CONTEXTMENU, WM_DESTROY, WM_HOTKEY, WM_TIMER, WNDCLASSW,
};

const CF_UNICODETEXT: u32 = 13;
/// Enter or Space on the icon: NIN_SELECT | NINF_KEY.
const NIN_KEYSELECT: u32 = NIN_SELECT | 1;
const SETTINGS: &str = "Software\\BetterPrivacy\\Schild";
const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const CREDENTIAL: &str = "BetterPrivacy Schild";
const PLANS: &str = "https://betterprivacy.me/developers?utm_source=windows-app";

/// The icon tells us about clicks with this message.
const WM_TRAY: u32 = WM_APP + 1;
/// A background thread has an answer from BetterPrivacy (in `ANSWER`).
const WM_ACCOUNT: u32 = WM_APP + 2;

const TIMER_UNLOAD: usize = 1;
const TIMER_PASTE: usize = 2;
const TIMER_PUT_BACK: usize = 3;
const TIMER_FORGET: usize = 4;

const CMD_HIDE: usize = 1;
const CMD_RESTORE: usize = 2;
const CMD_PASTE_NOW: usize = 3;
const CMD_STARTUP: usize = 4;
const CMD_SIGN_IN: usize = 5;
const CMD_USE_KEY: usize = 6;
const CMD_SIGN_OUT: usize = 7;
const CMD_PLANS: usize = 8;
const CMD_QUIT: usize = 9;
const CMD_UPDATE: usize = 10;
const CMD_GROUP: usize = 100; // + the group's index

/// What a click on the notification does.
#[derive(Clone, Copy, PartialEq)]
enum Click {
    Nothing,
    Restore,
    SignIn,
    /// Opens the page with the newest version.
    Download,
}

/// What a background thread found out.
enum Answer {
    SignedIn(Result<Credentials, account::Error>),
    /// The plan check: the credentials (perhaps renewed), the state it wrote, and how it went.
    Checked(Credentials, State, Result<(), account::Error>),
    /// "Check for updates".
    Update(Result<Update, account::Error>),
}
static ANSWER: Mutex<Vec<Answer>> = Mutex::new(Vec::new());

struct App {
    hwnd: HWND,
    icon: HICON,
    strings: Strings,
    engine: Engine,
    groups: u32,
    paste_now: bool,
    hidden_total: u32,
    account: State,
    credentials: Option<Credentials>,
    /// The text that was in the clipboard before it was replaced. Kept in memory for two minutes at most.
    original: Option<String>,
    click: Click,
    signing_in: bool,
    checking_update: bool,
    hotkey: bool,
    /// How often TIMER_PASTE has waited for the shortcut's keys to be let go.
    paste_waits: u32,
    taskbar_created: u32,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

/// Runs `f` with the app. The menu's own message loop can call the window procedure while the app is in use;
/// such a call is skipped rather than answered twice.
fn with_app<R>(f: impl FnOnce(&mut App) -> R) -> Option<R> {
    APP.with(|cell| cell.try_borrow_mut().ok().and_then(|mut app| app.as_mut().map(f)))
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/// Copies a text into one of the fixed fields of NOTIFYICONDATAW, cut to fit.
fn fill(field: &mut [u16], text: &str) {
    let mut units: Vec<u16> = text.encode_utf16().take(field.len() - 1).collect();
    if units.last().is_some_and(|u| (0xD800..0xDC00).contains(u)) {
        units.pop(); // half of a character
    }
    field[..units.len()].copy_from_slice(&units);
    field[units.len()] = 0;
}

// ---- the registry ----

fn reg_u32(key: &str, name: &str) -> Option<u32> {
    let (mut value, mut size) = (0u32, 4u32);
    let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_DWORD, null_mut(), (&raw mut value).cast(), &mut size) };
    (status == 0).then_some(value)
}

fn reg_string(key: &str, name: &str) -> Option<String> {
    let mut size = 0u32;
    let (k, n) = (wide(key), wide(name));
    if unsafe { RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), n.as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), &mut size) } != 0 {
        return None;
    }
    let mut buffer = vec![0u16; size as usize / 2 + 1];
    let mut size = (buffer.len() * 2) as u32;
    if unsafe { RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), n.as_ptr(), RRF_RT_REG_SZ, null_mut(), buffer.as_mut_ptr().cast(), &mut size) } != 0 {
        return None;
    }
    let end = buffer.iter().position(|u| *u == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..end]))
}

fn set_reg_u32(key: &str, name: &str, value: u32) {
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), REG_DWORD, (&raw const value).cast(), 4) };
}

fn set_reg_string(key: &str, name: &str, value: &str) {
    let data = wide(value);
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), REG_SZ, data.as_ptr().cast(), (data.len() * 2) as u32) };
}

/// "Start with Windows": an entry under HKCU\…\Run, which Settings ▸ Apps ▸ Startup lists and can switch off.
fn starts_with_windows() -> bool {
    reg_string(RUN, "BetterPrivacy").is_some()
}

fn set_starts_with_windows(on: bool) {
    if on {
        if let Ok(exe) = std::env::current_exe() {
            set_reg_string(RUN, "BetterPrivacy", &format!("\"{}\"", exe.display()));
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide("BetterPrivacy").as_ptr()) };
    }
}

// ---- Credential Manager ----

fn read_credentials() -> Option<Credentials> {
    let mut found: *mut CREDENTIALW = null_mut();
    if unsafe { CredReadW(wide(CREDENTIAL).as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) } == 0 || found.is_null() {
        return None;
    }
    let json = unsafe {
        let c = &*found;
        let blob = if c.CredentialBlob.is_null() { &[][..] } else { std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize) };
        let json = String::from_utf8_lossy(blob).into_owned();
        CredFree(found.cast());
        json
    };
    Credentials::from_json(&json)
}

fn write_credentials(c: &Credentials) {
    let (mut target, mut user, mut blob) = (wide(CREDENTIAL), wide("BetterPrivacy"), c.to_json().into_bytes());
    let mut credential: CREDENTIALW = unsafe { std::mem::zeroed() };
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.as_mut_ptr();
    credential.UserName = user.as_mut_ptr();
    credential.CredentialBlobSize = blob.len() as u32;
    credential.CredentialBlob = blob.as_mut_ptr();
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    unsafe { CredWriteW(&credential, 0) };
}

fn delete_credentials() {
    unsafe { CredDeleteW(wide(CREDENTIAL).as_ptr(), CRED_TYPE_GENERIC, 0) };
}

// ---- the clipboard ----

/// Another program may have the clipboard open for a moment: try a few times.
fn open_clipboard(hwnd: HWND) -> bool {
    for _ in 0..10 {
        if unsafe { OpenClipboard(hwnd) } != 0 {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn clipboard_text(hwnd: HWND) -> Option<String> {
    if !open_clipboard(hwnd) {
        return None;
    }
    let text = unsafe {
        let handle = GetClipboardData(CF_UNICODETEXT);
        let pointer = if handle.is_null() { null() } else { GlobalLock(handle) as *const u16 };
        let text = (!pointer.is_null()).then(|| {
            let mut len = 0;
            while *pointer.add(len) != 0 {
                len += 1;
            }
            String::from_utf16_lossy(std::slice::from_raw_parts(pointer, len))
        });
        if !pointer.is_null() {
            GlobalUnlock(handle);
        }
        text
    };
    unsafe { CloseClipboard() };
    text
}

fn set_clipboard_text(hwnd: HWND, text: &str) -> bool {
    let data = wide(text);
    if !open_clipboard(hwnd) {
        return false;
    }
    let ok = unsafe {
        EmptyClipboard();
        let handle = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2);
        let pointer = if handle.is_null() { null_mut() } else { GlobalLock(handle) as *mut u16 };
        if pointer.is_null() {
            false
        } else {
            std::ptr::copy_nonoverlapping(data.as_ptr(), pointer, data.len());
            GlobalUnlock(handle);
            // from here on the clipboard owns the memory, unless it refuses it
            let set = !SetClipboardData(CF_UNICODETEXT, handle).is_null();
            if !set {
                GlobalFree(handle);
            }
            set
        }
    };
    unsafe { CloseClipboard() };
    ok
}

fn key_down(key: u16) -> bool {
    (unsafe { GetAsyncKeyState(i32::from(key)) }) < 0
}

/// Presses Ctrl+V for the person.
fn send_paste() {
    let key = |vk: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } },
    };
    let inputs = [key(VK_CONTROL, false), key(b'V'.into(), false), key(b'V'.into(), true), key(VK_CONTROL, true)];
    unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
}

fn open_url(url: &str) {
    unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL) };
}

impl App {
    fn t(&self, key: &str, args: &[&str]) -> String {
        self.strings.get(key, args)
    }

    // ---- the icon in the notification area ----

    fn icon_data(&self) -> NOTIFYICONDATAW {
        let mut data: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        data.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
        data.hWnd = self.hwnd;
        data.uID = 1;
        data
    }

    fn add_icon(&self) {
        let mut data = self.icon_data();
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
        data.uCallbackMessage = WM_TRAY;
        data.hIcon = self.icon;
        fill(&mut data.szTip, &format!("BetterPrivacy ({SHORTCUT})"));
        unsafe {
            Shell_NotifyIconW(NIM_ADD, &data);
            data.Anonymous.uVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIconW(NIM_SETVERSION, &data);
        }
    }

    /// A Windows notification from the icon. A click on it does `click`.
    fn notify(&mut self, title: &str, body: &str, click: Click) {
        self.click = click;
        let mut data = self.icon_data();
        data.uFlags = NIF_INFO | NIF_SHOWTIP;
        data.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON;
        data.hBalloonIcon = self.icon;
        fill(&mut data.szInfoTitle, title);
        fill(&mut data.szInfo, body);
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) };
    }

    // ---- settings ----

    fn save(&self) {
        set_reg_u32(SETTINGS, "Groups", self.groups);
        set_reg_u32(SETTINGS, "PasteRightAway", self.paste_now.into());
        set_reg_u32(SETTINGS, "HiddenTotal", self.hidden_total);
        set_reg_string(SETTINGS, "Account", &self.account.to_json());
    }

    // ---- hiding ----

    fn hide(&mut self, text: &str) -> Result<Hidden, Error> {
        // The model gives its memory back after five minutes without use.
        unsafe { SetTimer(self.hwnd, TIMER_UNLOAD, 300_000, None) };
        self.engine.hide(text, Groups(self.groups))
    }

    /// The shortcut, or "Hide personal data in clipboard" in the menu (`may_paste` false: the menu has taken the
    /// focus away from the program the person was in).
    fn hide_clipboard(&mut self, may_paste: bool) {
        let Some(text) = clipboard_text(self.hwnd).filter(|t| !t.trim().is_empty()) else {
            let (title, body) = (self.t("noTextTitle", &[]), self.t("noTextBody", &[]));
            return self.notify(&title, &body, Click::Nothing);
        };
        let now = account::now();
        if self.account.stale(now) {
            self.check_in_background();
        }
        if self.account.gate(now) == Gate::Limit && self.credentials.is_some() {
            self.check_now(); // perhaps the plan changed since the last look
        }
        if self.account.gate(now) == Gate::Limit {
            let free = account::FREE_PER_MONTH.to_string();
            let (title, body) = (self.t("limitTitle", &[]), self.t("limitBody", &[&free]));
            return self.notify(&title, &body, if self.credentials.is_some() { Click::Nothing } else { Click::SignIn });
        }
        let paste = may_paste && self.paste_now;
        match self.hide(&text) {
            Err(e) => {
                let (title, body) = (self.t("failedTitle", &[]), if e == Error::TooLong { self.t("tooLong", &[]) } else { self.t("failed", &[]) });
                self.notify(&title, &body, Click::Nothing);
            }
            Ok(hidden) if hidden.total == 0 => {
                if paste {
                    self.paste_soon(None);
                } else {
                    let (title, body) = (self.t("nothingFound", &[]), self.t("pressPaste", &[]));
                    self.notify(&title, &body, Click::Nothing);
                }
            }
            Ok(hidden) => {
                if !set_clipboard_text(self.hwnd, &hidden.text) {
                    let (title, body) = (self.t("failedTitle", &[]), self.t("failed", &[]));
                    return self.notify(&title, &body, Click::Nothing);
                }
                self.hidden_total = self.hidden_total.saturating_add(hidden.total as u32);
                if self.account.gate(now) != Gate::Paid {
                    self.account.count(now);
                }
                self.save();
                let total = hidden.total.to_string();
                let title = if hidden.total == 1 { self.t("hidOne", &[]) } else { self.t("hidMany", &[&total]) };
                let parts: Vec<String> = GROUPS.iter().zip(hidden.counts).filter(|(_, n)| *n > 0).map(|(g, n)| format!("{} {n}", self.t(&format!("group_{g}"), &[]))).collect();
                if paste {
                    self.paste_soon(Some(text));
                    self.notify(&title, &parts.join(" · "), Click::Nothing);
                } else {
                    self.original = Some(text);
                    unsafe { SetTimer(self.hwnd, TIMER_FORGET, 120_000, None) };
                    let body = format!("{}\n{} {}", parts.join(" · "), self.t("pressPaste", &[]), self.t("restoreHint", &[]));
                    self.notify(&title, &body, Click::Restore);
                }
            }
        }
    }

    /// Pastes once the keys of the shortcut are let go, then puts `original` back into the clipboard.
    fn paste_soon(&mut self, original: Option<String>) {
        self.original = original;
        self.paste_waits = 0;
        unsafe { SetTimer(self.hwnd, TIMER_PASTE, 25, None) };
    }

    fn on_timer(&mut self, id: usize) {
        match id {
            TIMER_UNLOAD => {
                unsafe { KillTimer(self.hwnd, id) };
                self.engine.unload();
            }
            TIMER_PASTE => {
                // A key still held would turn Ctrl+V into something else in the program in front.
                let held = [VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN, u16::from(b'V')].into_iter().any(key_down);
                self.paste_waits += 1;
                if held && self.paste_waits < 80 {
                    return;
                }
                unsafe { KillTimer(self.hwnd, id) };
                if !held {
                    send_paste();
                }
                if self.original.is_some() {
                    // the program in front reads the clipboard when it handles the paste: give it a moment
                    unsafe { SetTimer(self.hwnd, TIMER_PUT_BACK, 700, None) };
                }
            }
            TIMER_PUT_BACK => {
                unsafe { KillTimer(self.hwnd, id) };
                self.restore();
            }
            TIMER_FORGET => {
                unsafe { KillTimer(self.hwnd, id) };
                self.original = None;
                self.click = Click::Nothing;
            }
            _ => {}
        }
    }

    fn restore(&mut self) {
        if let Some(original) = self.original.take() {
            set_clipboard_text(self.hwnd, &original);
        }
        self.click = Click::Nothing;
    }

    // ---- updates ----

    /// Asks GitHub for the newest release, without holding up the menu. Only when the person chooses it.
    fn check_for_updates(&mut self) {
        if self.checking_update {
            return;
        }
        self.checking_update = true;
        let hwnd = self.hwnd as usize;
        std::thread::spawn(move || {
            let result = update::check(update::LATEST);
            ANSWER.lock().unwrap_or_else(|e| e.into_inner()).push(Answer::Update(result));
            unsafe { PostMessageW(hwnd as HWND, WM_ACCOUNT, 0, 0) };
        });
    }

    fn update_checked(&mut self, result: Result<Update, account::Error>) {
        self.checking_update = false;
        match result {
            Ok(u) if u.newer => {
                let (title, body) = (self.t("updateAvailable", &[&u.latest, &u.current]), self.t("updateClick", &[]));
                self.notify(&title, &body, Click::Download);
            }
            Ok(u) => {
                let body = self.t("upToDate", &[&u.current]);
                self.notify("BetterPrivacy", &body, Click::Nothing);
            }
            Err(_) => {
                let body = self.t("updateFailed", &[]);
                self.notify("BetterPrivacy", &body, Click::Nothing);
            }
        }
    }

    // ---- account ----

    fn sign_in(&mut self) {
        if self.signing_in {
            return;
        }
        self.signing_in = true;
        let hwnd = self.hwnd as usize;
        std::thread::spawn(move || {
            let result = account::sign_in(&Endpoints::default(), "BetterPrivacy for Windows", &account::open_browser, Duration::from_secs(300));
            ANSWER.lock().unwrap_or_else(|e| e.into_inner()).push(Answer::SignedIn(result));
            unsafe { PostMessageW(hwnd as HWND, WM_ACCOUNT, 0, 0) };
        });
        let (title, body) = (self.t("signIn", &[]), self.t("signInWaiting", &[]));
        self.notify(&title, &body, Click::Nothing);
    }

    fn connect(&mut self, credentials: Credentials) {
        write_credentials(&credentials);
        self.credentials = Some(credentials);
        self.check_now();
        if self.credentials.is_none() {
            return; // BetterPrivacy did not accept it; check_now has said so
        }
        let now = account::now();
        let plan = if self.account.plan.is_empty() { "free".to_string() } else { self.account.plan.clone() };
        let body = if self.account.gate(now) == Gate::Paid { self.t("planPaid", &[&plan]) } else { self.t("planNotPaid", &[&plan]) };
        let title = self.t("signedIn", &[]);
        self.notify(&title, &body, Click::Nothing);
    }

    fn sign_out(&mut self) {
        delete_credentials();
        self.credentials = None;
        self.account.disconnect();
        self.save();
    }

    /// Asks BetterPrivacy for the plan and waits for the answer (15 seconds at most).
    fn check_now(&mut self) {
        let Some(mut credentials) = self.credentials.clone() else { return };
        let mut state = self.account.clone();
        let result = account::check(&Endpoints::default(), &mut credentials, &mut state);
        self.checked(credentials, state, result);
    }

    /// The same without waiting: at start and once a day.
    fn check_in_background(&mut self) {
        let Some(mut credentials) = self.credentials.clone() else { return };
        let mut state = self.account.clone();
        // until the answer is in, do not start another check
        self.account.checked = account::now().saturating_sub(account::RECHECK_SECS - 120);
        let hwnd = self.hwnd as usize;
        std::thread::spawn(move || {
            let result = account::check(&Endpoints::default(), &mut credentials, &mut state);
            ANSWER.lock().unwrap_or_else(|e| e.into_inner()).push(Answer::Checked(credentials, state, result));
            unsafe { PostMessageW(hwnd as HWND, WM_ACCOUNT, 0, 0) };
        });
    }

    fn checked(&mut self, credentials: Credentials, state: State, result: Result<(), account::Error>) {
        match result {
            Ok(()) => {
                if self.credentials.as_ref() != Some(&credentials) {
                    write_credentials(&credentials); // a renewed sign-in
                }
                self.credentials = Some(credentials);
                self.account.plan = state.plan;
                self.account.paid = state.paid;
                self.account.checked = state.checked;
            }
            Err(account::Error::Rejected) => {
                delete_credentials();
                self.credentials = None;
                self.account.disconnect();
                let (title, body) = ("BetterPrivacy".to_string(), self.t("signedOutByServer", &[]));
                self.notify(&title, &body, Click::SignIn);
            }
            // offline: what was known before stays; a paid plan keeps working for a week
            Err(_) => {}
        }
        self.save();
    }

    fn on_answers(&mut self) {
        let answers: Vec<Answer> = std::mem::take(&mut *ANSWER.lock().unwrap_or_else(|e| e.into_inner()));
        for answer in answers {
            match answer {
                Answer::SignedIn(result) => {
                    self.signing_in = false;
                    match result {
                        Ok(credentials) => self.connect(credentials),
                        Err(e) => {
                            let body = if matches!(e, account::Error::Cancelled(_)) { self.t("signInCancelled", &[]) } else { self.t("signInFailed", &[]) };
                            self.notify("BetterPrivacy", &body, Click::Nothing);
                        }
                    }
                }
                Answer::Checked(credentials, state, result) => self.checked(credentials, state, result),
                Answer::Update(result) => self.update_checked(result),
            }
        }
    }

    // ---- the menu ----

    fn build_menu(&self) -> HMENU {
        let add = |menu: HMENU, id: usize, flags: u32, text: &str| unsafe { AppendMenuW(menu, MF_STRING | flags, id, wide(text).as_ptr()) };
        let check = |on: bool| if on { MF_CHECKED } else { 0 };
        let now = account::now();
        unsafe {
            let menu = CreatePopupMenu();
            let shortcut = if self.hotkey { format!("\t{SHORTCUT}") } else { String::new() };
            add(menu, CMD_HIDE, 0, &(self.t("hideClipboard", &[]) + &shortcut));
            SetMenuDefaultItem(menu, CMD_HIDE as u32, 0);
            if self.original.is_some() {
                add(menu, CMD_RESTORE, 0, &self.t("restore", &[]));
            }
            AppendMenuW(menu, MF_SEPARATOR, 0, null());

            let groups = CreatePopupMenu();
            for (i, group) in GROUPS.iter().enumerate() {
                add(groups, CMD_GROUP + i, check(Groups(self.groups).has(i)), &self.t(&format!("group_{group}"), &[]));
            }
            AppendMenuW(menu, MF_POPUP, groups as usize, wide(&self.t("whatToHide", &[])).as_ptr());
            add(menu, CMD_PASTE_NOW, check(self.paste_now), &self.t("pasteRightAway", &[]));
            add(menu, CMD_STARTUP, check(starts_with_windows()), &self.t("startWithWindows", &[]));
            AppendMenuW(menu, MF_SEPARATOR, 0, null());

            let free = account::FREE_PER_MONTH.to_string();
            let status = match self.account.gate(now) {
                Gate::Paid => self.t("planPaid", &[&self.account.plan]),
                Gate::Free(left) => self.t("freeLeft", &[&left.to_string(), &free]),
                Gate::Limit => self.t("limitTitle", &[]),
            };
            add(menu, 0, MF_GRAYED, &status);
            add(menu, 0, MF_GRAYED, &self.t("statTotal", &[&self.hidden_total.to_string()]));
            if self.credentials.is_some() {
                if self.account.gate(now) != Gate::Paid {
                    add(menu, CMD_PLANS, 0, &self.t("seePlans", &[]));
                }
                add(menu, CMD_SIGN_OUT, 0, &self.t("signOut", &[]));
            } else {
                add(menu, CMD_SIGN_IN, if self.signing_in { MF_GRAYED } else { 0 }, &self.t("signIn", &[]));
                add(menu, CMD_USE_KEY, 0, &self.t("useKeyFromClipboard", &[]));
            }
            AppendMenuW(menu, MF_SEPARATOR, 0, null());
            add(menu, CMD_UPDATE, if self.checking_update { MF_GRAYED } else { 0 }, &self.t("checkUpdates", &[]));
            add(menu, CMD_QUIT, 0, &self.t("quit", &[]));
            menu
        }
    }

    fn on_command(&mut self, id: usize) {
        match id {
            CMD_HIDE => self.hide_clipboard(false),
            CMD_RESTORE => self.restore(),
            CMD_PASTE_NOW => {
                self.paste_now = !self.paste_now;
                self.save();
            }
            CMD_STARTUP => set_starts_with_windows(!starts_with_windows()),
            CMD_SIGN_IN => self.sign_in(),
            CMD_USE_KEY => {
                // No window to type into: the key is taken from the clipboard, where "Copy" on the keys page put it.
                let key = clipboard_text(self.hwnd).unwrap_or_default();
                let key = key.trim();
                if key.is_empty() || key.len() > 200 || key.contains(char::is_whitespace) {
                    let body = self.t("keyMissing", &[]);
                    self.notify("BetterPrivacy", &body, Click::Nothing);
                } else {
                    self.connect(Credentials::with_key(key));
                }
            }
            CMD_SIGN_OUT => self.sign_out(),
            CMD_PLANS => open_url(PLANS),
            CMD_UPDATE => self.check_for_updates(),
            CMD_QUIT => unsafe { PostQuitMessage(0) },
            id if (CMD_GROUP..CMD_GROUP + GROUPS.len()).contains(&id) => {
                self.groups ^= 1 << (id - CMD_GROUP);
                self.save();
            }
            _ => {}
        }
    }
}

/// Shows the icon's menu at the pointer and runs what was chosen.
fn show_menu(hwnd: HWND) {
    let Some(menu) = with_app(|app| app.build_menu()) else { return };
    let mut at = POINT { x: 0, y: 0 };
    let chosen = unsafe {
        GetCursorPos(&mut at);
        // without this the menu stays open when the person clicks elsewhere
        SetForegroundWindow(hwnd);
        let chosen = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON, at.x, at.y, hwnd, null());
        DestroyMenu(menu);
        chosen
    };
    if chosen > 0 {
        with_app(|app| app.on_command(chosen as usize));
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_HOTKEY => {
            with_app(|app| app.hide_clipboard(true));
        }
        WM_TIMER => {
            with_app(|app| app.on_timer(wparam));
        }
        WM_ACCOUNT => {
            with_app(|app| app.on_answers());
        }
        WM_TRAY => match (lparam & 0xffff) as u32 {
            // a click, Enter or Space on the icon, or the menu key
            NIN_SELECT | NIN_KEYSELECT | WM_CONTEXTMENU => show_menu(hwnd),
            NIN_BALLOONUSERCLICK => {
                with_app(|app| match app.click {
                    Click::Restore => app.restore(),
                    Click::SignIn => app.sign_in(),
                    Click::Download => open_url(update::DOWNLOAD),
                    Click::Nothing => {}
                });
            }
            _ => {}
        },
        WM_DESTROY => unsafe { PostQuitMessage(0) },
        // Explorer restarted: the notification area is new and the icon has to be added again.
        m if with_app(|app| app.taskbar_created == m).unwrap_or(false) => {
            with_app(|app| app.add_icon());
        }
        _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    }
    0
}

/// The shield at the size of the notification area's icons on this screen.
fn load_icon() -> HICON {
    let size = unsafe { GetSystemMetrics(SM_CXSMICON) }.max(16);
    let png: &[u8] = match size {
        ..=16 => include_bytes!("../../extension/static/icons/16.png"),
        17..=32 => include_bytes!("../../extension/static/icons/32.png"),
        _ => include_bytes!("../../extension/static/icons/48.png"),
    };
    // icons made from PNG data are version 3 resources (0x00030000)
    unsafe { CreateIconFromResourceEx(png.as_ptr(), png.len() as u32, 1, 0x0003_0000, size, size, LR_DEFAULTCOLOR) }
}

pub fn run() {
    unsafe {
        // One BetterPrivacy per session: a second start does nothing.
        let mutex = CreateMutexW(null(), 0, wide("Local\\BetterPrivacySchild").as_ptr());
        if mutex.is_null() || GetLastError() == ERROR_ALREADY_EXISTS {
            return;
        }
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

        let instance = GetModuleHandleW(null());
        let class = wide("BetterPrivacySchild");
        let mut wc: WNDCLASSW = std::mem::zeroed();
        wc.lpfnWndProc = Some(window_proc);
        wc.hInstance = instance;
        wc.lpszClassName = class.as_ptr();
        RegisterClassW(&wc);
        // A window that is never shown: it receives the shortcut, the timers and the icon's messages.
        let hwnd = CreateWindowExW(0, class.as_ptr(), wide("BetterPrivacy").as_ptr(), 0, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
        if hwnd.is_null() {
            return;
        }

        // The model sits next to the program, in model\.
        let folder = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)).unwrap_or_default().join("model");
        let first_start = reg_u32(SETTINGS, "Groups").is_none();
        let mut app = App {
            hwnd,
            icon: load_icon(),
            strings: Strings::new(GetUserDefaultUILanguage() & 0x3ff),
            engine: Engine::new(&folder, &folder.join("onnxruntime.dll")),
            groups: reg_u32(SETTINGS, "Groups").unwrap_or(Groups::DEFAULT.0) & Groups::ALL.0,
            // Pasting for the person needs no permission on Windows, so it is on from the start.
            paste_now: reg_u32(SETTINGS, "PasteRightAway").unwrap_or(1) != 0,
            hidden_total: reg_u32(SETTINGS, "HiddenTotal").unwrap_or(0),
            account: State::from_json(&reg_string(SETTINGS, "Account").unwrap_or_default()),
            credentials: read_credentials(),
            original: None,
            click: Click::Nothing,
            signing_in: false,
            checking_update: false,
            hotkey: RegisterHotKey(hwnd, 1, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, u32::from(b'V')) != 0,
            paste_waits: 0,
            taskbar_created: RegisterWindowMessageW(wide("TaskbarCreated").as_ptr()),
        };
        app.add_icon();
        if app.credentials.is_none() {
            app.account.disconnect();
        }
        if first_start {
            app.save();
            let (title, body) = (app.t("firstRunTitle", &[]), if app.hotkey { app.t("intro", &[]) } else { app.t("shortcutTaken", &[]) });
            app.notify(&title, &body, Click::Nothing);
        } else if !app.hotkey {
            let body = app.t("shortcutTaken", &[]);
            app.notify("BetterPrivacy", &body, Click::Nothing);
        }
        if app.account.stale(account::now()) {
            app.check_in_background();
        }
        APP.with(|cell| *cell.borrow_mut() = Some(app));

        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        if let Some(app) = APP.with(|cell| cell.borrow_mut().take()) {
            Shell_NotifyIconW(NIM_DELETE, &app.icon_data());
        }
    }
}
