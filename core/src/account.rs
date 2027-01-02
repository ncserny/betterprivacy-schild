//! The free monthly allowance and the BetterPrivacy account behind it.
//!
//! Finding personal data always happens on the device. What this module adds is the freemium rule: a number of
//! uses per month are free, after that the app needs a paid BetterPrivacy plan. A person connects the app either by
//! signing in (OAuth 2.0 authorization code with PKCE and a loopback redirect, RFC 8252) or with an API key.
//! The only requests made are to BetterPrivacy's sign-in pages and to `/v1/usage`; the text being checked is never
//! part of one.
//!
//! The counter is kept by the app on the device. Anyone who builds the app from source can remove it; it is a
//! fair-use rule, not copy protection.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Free uses per calendar month (UTC). One use is one text in which something was hidden.
pub const FREE_PER_MONTH: u32 = 100;
/// A paid plan is confirmed with BetterPrivacy once a day …
pub const RECHECK_SECS: u64 = 24 * 3600;
/// … and stays valid for a week when BetterPrivacy cannot be reached.
pub const GRACE_SECS: u64 = 7 * 24 * 3600;
/// Charging per hit comes later. Until then [`report_hit`] does nothing.
pub const CHARGE_HITS: bool = false;

/// Where BetterPrivacy lives. Tests point this at a local server.
#[derive(Clone, Debug)]
pub struct Endpoints {
    /// The site with `/oauth/register`, `/oauth/authorize` and `/oauth/token`.
    pub account: String,
    /// The API with `/v1/usage`.
    pub api: String,
}
impl Default for Endpoints {
    fn default() -> Self {
        Self { account: "https://betterprivacy.me".into(), api: "https://api.betterprivacy.me".into() }
    }
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The calendar month of a Unix time, as "2027-01" (UTC), the way `/v1/usage` names its period.
pub fn period(unix: u64) -> String {
    // Howard Hinnant's civil-from-days.
    let z = (unix / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}")
}

/// What an app stores between starts, in its ordinary settings. Holds no secret.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    /// The month `used` counts.
    pub period: String,
    pub used: u32,
    /// The plan BetterPrivacy last reported, "" when not connected.
    pub plan: String,
    pub paid: bool,
    /// When BetterPrivacy last answered (Unix seconds).
    pub checked: u64,
}

/// Whether the next use is allowed, and why.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gate {
    /// A paid plan: no limit.
    Paid,
    /// Within the free allowance; this many uses are left, counting this one.
    Free(u32),
    /// The free allowance is used up.
    Limit,
}

impl State {
    pub fn from_json(s: &str) -> Self {
        serde_json::from_str(s).unwrap_or_default()
    }
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
    /// Uses counted in the month of `now`.
    pub fn used_in(&self, now: u64) -> u32 {
        if self.period == period(now) { self.used } else { 0 }
    }
    /// A paid plan counts for [`GRACE_SECS`] after BetterPrivacy last confirmed it.
    pub fn paid_at(&self, now: u64) -> bool {
        self.paid && now < self.checked.saturating_add(GRACE_SECS)
    }
    pub fn gate(&self, now: u64) -> Gate {
        if self.paid_at(now) {
            return Gate::Paid;
        }
        match FREE_PER_MONTH.saturating_sub(self.used_in(now)) {
            0 => Gate::Limit,
            left => Gate::Free(left),
        }
    }
    /// Counts one use. A new month starts at zero.
    pub fn count(&mut self, now: u64) {
        let month = period(now);
        if self.period != month {
            self.period = month;
            self.used = 0;
        }
        self.used = self.used.saturating_add(1);
    }
    /// Whether it is time to ask BetterPrivacy again.
    pub fn stale(&self, now: u64) -> bool {
        now >= self.checked.saturating_add(RECHECK_SECS) || now < self.checked
    }
    pub fn disconnect(&mut self) {
        self.plan.clear();
        self.paid = false;
        self.checked = 0;
    }
}

/// What connects an app to an account. The app keeps this in the system's secret store (Keychain, Credential
/// Manager), as the JSON of [`Credentials::to_json`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Credentials {
    /// An API key from betterprivacy.me/developers/keys, when the person entered one instead of signing in.
    pub api_key: String,
    pub client_id: String,
    pub access_token: String,
    pub refresh_token: String,
    /// Unix seconds; 0 when the server did not say.
    pub expires: u64,
}
impl Credentials {
    pub fn from_json(s: &str) -> Option<Self> {
        serde_json::from_str::<Self>(s).ok().filter(|c| !c.bearer().is_empty())
    }
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
    pub fn with_key(key: &str) -> Self {
        Self { api_key: key.trim().into(), ..Default::default() }
    }
    fn bearer(&self) -> &str {
        if self.api_key.is_empty() { &self.access_token } else { &self.api_key }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    /// BetterPrivacy could not be reached. A paid plan confirmed earlier stays valid for a while.
    Offline(String),
    /// The key or sign-in is no longer accepted: the app should ask the person to connect again.
    Rejected,
    /// The person closed the browser page, denied access or took too long.
    Cancelled(String),
    /// BetterPrivacy answered with something this version does not understand.
    Unexpected(String),
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Error::Offline(e) => write!(f, "BetterPrivacy could not be reached: {e}"),
            Error::Rejected => write!(f, "BetterPrivacy no longer accepts this sign-in"),
            Error::Cancelled(e) => write!(f, "sign-in was not completed: {e}"),
            Error::Unexpected(e) => write!(f, "unexpected answer from BetterPrivacy: {e}"),
        }
    }
}
impl std::error::Error for Error {}
impl Error {
    /// A short name for the C interface.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Offline(_) => "offline",
            Error::Rejected => "rejected",
            Error::Cancelled(_) => "cancelled",
            Error::Unexpected(_) => "unexpected",
        }
    }
}

pub(crate) fn agent() -> Result<ureq::Agent, Error> {
    let tls = native_tls::TlsConnector::new().map_err(|e| Error::Offline(e.to_string()))?;
    Ok(ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls))
        .timeout(Duration::from_secs(15))
        .redirects(0)
        .user_agent(concat!("betterprivacy-schild/", env!("CARGO_PKG_VERSION")))
        .build())
}

fn failed(e: ureq::Error) -> Error {
    match e {
        ureq::Error::Status(400 | 401 | 403, _) => Error::Rejected,
        ureq::Error::Status(code, _) if code >= 500 || code == 429 => Error::Offline(format!("status {code}")),
        ureq::Error::Status(code, _) => Error::Unexpected(format!("status {code}")),
        ureq::Error::Transport(t) => Error::Offline(t.to_string()),
    }
}

#[derive(Deserialize)]
struct Usage {
    plan: String,
    #[serde(default = "yes")]
    active: bool,
}
fn yes() -> bool {
    true
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
    #[serde(default)]
    expires_in: u64,
}

fn base64url(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(ABC[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn random() -> Result<String, Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| Error::Unexpected(e.to_string()))?;
    Ok(base64url(&bytes))
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        match hex {
            Some(v) => { out.push(v); i += 3; }
            None => { out.push(if b[i] == b'+' { b' ' } else { b[i] }); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn tokens(e: &Endpoints, form: &[(&str, &str)]) -> Result<Tokens, Error> {
    let res = agent()?.post(&format!("{}/oauth/token", e.account)).send_form(form).map_err(failed)?;
    res.into_json().map_err(|e| Error::Unexpected(e.to_string()))
}

const PAGE: &str = "<!doctype html><meta charset=utf-8><title>BetterPrivacy</title>\
<body style=\"font:16px system-ui,sans-serif;margin:15vh auto;max-width:28em;text-align:center\">";

/// Waits for the browser to come back to the loopback address and returns the authorization code.
fn callback(listener: &TcpListener, state: &str, deadline: Instant) -> Result<String, Error> {
    listener.set_nonblocking(true).map_err(|e| Error::Unexpected(e.to_string()))?;
    loop {
        let stream = match listener.accept() {
            Ok((s, _)) => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err(Error::Cancelled("no answer from the browser".into()));
                }
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(e) => return Err(Error::Unexpected(e.to_string())),
        };
        if let Some(done) = answer(stream, state) {
            return done;
        }
    }
}

/// Reads one request. `None` means it was not the sign-in coming back (a favicon, a port scan): keep waiting.
fn answer(mut stream: TcpStream, state: &str) -> Option<Result<String, Error>> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut line = String::new();
    BufReader::new(stream.try_clone().ok()?.take(8192)).read_line(&mut line).ok()?;
    let mut reply = |status: &str, body: &str| {
        let html = format!("{PAGE}{body}");
        let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{html}", html.len());
    };
    let query = line.strip_prefix("GET /callback?").and_then(|rest| rest.split(' ').next());
    let Some(query) = query else {
        reply("404 Not Found", "");
        return None;
    };
    let field = |name: &str| query.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| decode(v));
    // The state ties the answer to the sign-in this app started. Anything else is ignored.
    if field("state").as_deref() != Some(state) {
        reply("400 Bad Request", "");
        return None;
    }
    Some(match (field("code"), field("error")) {
        (Some(code), _) if !code.is_empty() => {
            reply("200 OK", "<h1>You are signed in</h1><p>You can close this page and go back to BetterPrivacy.</p>");
            Ok(code)
        }
        (_, error) => {
            reply("200 OK", "<h1>Sign-in was not completed</h1><p>You can close this page and try again from BetterPrivacy.</p>");
            Err(Error::Cancelled(error.unwrap_or_else(|| "no code".into())))
        }
    })
}

/// Signs a person in: registers this app with BetterPrivacy, opens the sign-in page through `open` and waits until
/// they have allowed the app (up to `wait`). Blocks; call it off the main thread. `app` is the name shown to the
/// person, such as "BetterPrivacy for Mac".
pub fn sign_in(e: &Endpoints, app: &str, open: &dyn Fn(&str), wait: Duration) -> Result<Credentials, Error> {
    // RFC 8252: a native app receives the answer on the loopback interface, on a port picked by the system.
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| Error::Unexpected(e.to_string()))?;
    let port = listener.local_addr().map_err(|e| Error::Unexpected(e.to_string()))?.port();
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let registered: serde_json::Value = agent()?
        .post(&format!("{}/oauth/register", e.account))
        .send_json(serde_json::json!({
            "client_name": app,
            "redirect_uris": [redirect],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
            "scope": "account",
        }))
        .map_err(failed)?
        .into_json()
        .map_err(|e| Error::Unexpected(e.to_string()))?;
    let client_id = registered["client_id"].as_str().ok_or_else(|| Error::Unexpected("no client_id".into()))?.to_string();

    let (verifier, state) = (random()?, random()?);
    let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
    open(&format!(
        "{}/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&scope=account&state={}&code_challenge={}&code_challenge_method=S256",
        e.account, encode(&client_id), encode(&redirect), state, challenge
    ));
    let code = callback(&listener, &state, Instant::now() + wait)?;
    let t = tokens(e, &[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", &redirect),
        ("client_id", &client_id),
        ("code_verifier", &verifier),
    ])?;
    Ok(Credentials {
        client_id,
        access_token: t.access_token,
        refresh_token: t.refresh_token,
        expires: if t.expires_in > 0 { now() + t.expires_in } else { 0 },
        ..Default::default()
    })
}

/// Opens an address in the person's browser.
pub fn open_browser(url: &str) {
    let mut command = if cfg!(target_os = "macos") {
        std::process::Command::new("/usr/bin/open")
    } else if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        std::process::Command::new("xdg-open")
    };
    let _ = command.arg(url).spawn();
}

fn refresh(e: &Endpoints, c: &mut Credentials) -> Result<(), Error> {
    if c.refresh_token.is_empty() {
        return Err(Error::Rejected);
    }
    let t = tokens(e, &[("grant_type", "refresh_token"), ("refresh_token", &c.refresh_token), ("client_id", &c.client_id)])?;
    c.access_token = t.access_token;
    if !t.refresh_token.is_empty() {
        c.refresh_token = t.refresh_token;
    }
    c.expires = if t.expires_in > 0 { now() + t.expires_in } else { 0 };
    Ok(())
}

fn usage(e: &Endpoints, c: &Credentials) -> Result<Usage, Error> {
    let res = agent()?.get(&format!("{}/v1/usage", e.api)).set("Authorization", &format!("Bearer {}", c.bearer())).call().map_err(failed)?;
    res.into_json().map_err(|e| Error::Unexpected(e.to_string()))
}

/// Asks BetterPrivacy which plan the account has and writes the answer into `state`. Renews the sign-in when it has
/// run out, in which case `credentials` changes and the app stores it again.
///
/// On [`Error::Rejected`] the state is set to "not connected"; on [`Error::Offline`] it is left as it was, so a
/// paid plan keeps working for [`GRACE_SECS`].
pub fn check(e: &Endpoints, credentials: &mut Credentials, state: &mut State) -> Result<(), Error> {
    let oauth = credentials.api_key.is_empty();
    let mut renewed = false;
    if oauth && credentials.expires != 0 && now() + 60 >= credentials.expires {
        match refresh(e, credentials) {
            Ok(()) => renewed = true,
            Err(Error::Rejected) => { state.disconnect(); return Err(Error::Rejected); }
            Err(other) => return Err(other),
        }
    }
    let mut answer = usage(e, credentials);
    if oauth && !renewed && answer.as_ref().err() == Some(&Error::Rejected) && refresh(e, credentials).is_ok() {
        answer = usage(e, credentials);
    }
    match answer {
        Ok(u) => {
            state.paid = u.active && !u.plan.eq_ignore_ascii_case("free") && !u.plan.is_empty();
            state.plan = u.plan;
            state.checked = now();
            Ok(())
        }
        Err(Error::Rejected) => { state.disconnect(); Err(Error::Rejected) }
        Err(other) => Err(other),
    }
}

/// Where charging per hit will go. Does nothing while [`CHARGE_HITS`] is off.
pub fn report_hit(_e: &Endpoints, _credentials: &Credentials, _details: usize) -> Result<(), Error> {
    if !CHARGE_HITS {
        return Ok(());
    }
    // BetterPrivacy has no endpoint for this yet. When it does: one request with the number of details hidden,
    // never the text.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JAN: u64 = 1_798_761_600; // 2027-01-01 00:00 UTC

    #[test]
    fn months() {
        assert_eq!(period(0), "1970-01");
        assert_eq!(period(JAN - 1), "2026-12");
        assert_eq!(period(JAN), "2027-01");
        assert_eq!(period(951_782_400), "2000-02"); // 29 February 2000
        assert_eq!(period(JAN + 59 * 86_400), "2027-03");
    }

    #[test]
    fn allowance_runs_out_and_comes_back_next_month() {
        let mut s = State::default();
        assert_eq!(s.gate(JAN), Gate::Free(FREE_PER_MONTH));
        for _ in 0..FREE_PER_MONTH - 1 {
            s.count(JAN);
        }
        assert_eq!(s.gate(JAN), Gate::Free(1));
        s.count(JAN);
        assert_eq!(s.gate(JAN + 30 * 86_400), Gate::Limit);
        assert_eq!(s.gate(JAN + 31 * 86_400), Gate::Free(FREE_PER_MONTH));
        s.count(JAN + 31 * 86_400);
        assert_eq!((s.period.as_str(), s.used), ("2027-02", 1));
    }

    #[test]
    fn paid_plan_has_no_limit_until_the_grace_period_ends() {
        let mut s = State { period: "2027-01".into(), used: FREE_PER_MONTH, plan: "pro".into(), paid: true, checked: JAN };
        assert_eq!(s.gate(JAN + 3600), Gate::Paid);
        assert!(!s.stale(JAN + 3600) && s.stale(JAN + RECHECK_SECS));
        assert_eq!(s.gate(JAN + GRACE_SECS), Gate::Limit);
        s.disconnect();
        assert_eq!(s.gate(JAN + 3600), Gate::Limit);
    }

    #[test]
    fn state_and_credentials_survive_storage() {
        let s = State { period: "2027-01".into(), used: 7, plan: "pro".into(), paid: true, checked: JAN };
        assert_eq!(State::from_json(&s.to_json()), s);
        assert_eq!(State::from_json("not json"), State::default());
        assert_eq!(State::from_json(r#"{"used":3,"later_field":1}"#).used, 3);
        let c = Credentials::with_key("  bp_live_x \n");
        assert_eq!(Credentials::from_json(&c.to_json()).unwrap().api_key, "bp_live_x");
        assert_eq!(Credentials::from_json("{}"), None);
    }

    #[test]
    fn encodings() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foob"), "Zm9vYg");
        assert_eq!(base64url(&[0xfb, 0xff, 0xfe]), "-__-");
        // RFC 7636, appendix B
        assert_eq!(base64url(&Sha256::digest(b"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(encode("http://127.0.0.1:5/callback"), "http%3A%2F%2F127.0.0.1%3A5%2Fcallback");
        assert_eq!(decode("a%2Fb+c%zz"), "a/b c%zz");
    }
}
