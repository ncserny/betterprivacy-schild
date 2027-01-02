//! "Check for updates": asks GitHub which release of BetterPrivacy Schild is the newest. Made only when the person
//! asks for it; nothing is downloaded or installed, the person gets a link to the download page.
use crate::account::{self, Error};
use serde::Deserialize;

/// GitHub's answer names the newest release that is not a draft or a pre-release.
pub const LATEST: &str = "https://api.github.com/repos/ncserny/betterprivacy-schild/releases/latest";
/// The page the person downloads the newest version from.
pub const DOWNLOAD: &str = "https://github.com/ncserny/betterprivacy-schild/releases/latest";
/// This app's version.
pub const CURRENT: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Update {
    pub current: String,
    /// The newest release's version, without the "v" of its tag.
    pub latest: String,
    pub newer: bool,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
}

/// The numbers of a version such as "0.1.2" or "v0.1.2"; None for anything else, a pre-release suffix included.
fn numbers(version: &str) -> Option<Vec<u64>> {
    let v = version.trim();
    let parts: Option<Vec<u64>> = v.strip_prefix('v').unwrap_or(v).split('.').map(|p| p.parse().ok()).collect();
    parts.filter(|p| !p.is_empty() && p.len() <= 4)
}

/// Whether `latest` is a later version than `current`. A version that cannot be read is never "newer".
pub fn newer(latest: &str, current: &str) -> bool {
    match (numbers(latest), numbers(current)) {
        (Some(mut a), Some(mut b)) => {
            let n = a.len().max(b.len());
            a.resize(n, 0);
            b.resize(n, 0);
            a > b
        }
        _ => false,
    }
}

/// Asks `url` (normally [`LATEST`]) for the newest release. Blocks for up to 15 seconds.
pub fn check(url: &str) -> Result<Update, Error> {
    let res = account::agent()?.get(url).set("Accept", "application/vnd.github+json").call().map_err(|e| match e {
        // GitHub answers 403 or 429 when an address has asked too often: try again later, nothing is wrong with the app
        ureq::Error::Status(code, _) => Error::Offline(format!("status {code}")),
        ureq::Error::Transport(t) => Error::Offline(t.to_string()),
    })?;
    let release: Release = res.into_json().map_err(|e| Error::Unexpected(e.to_string()))?;
    let latest = release.tag_name.trim().trim_start_matches('v').to_string();
    if numbers(&latest).is_none() {
        return Err(Error::Unexpected(format!("version {latest:?}")));
    }
    Ok(Update { current: CURRENT.to_string(), newer: newer(&latest, CURRENT), latest })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn versions() {
        assert!(newer("0.1.2", "0.1.1") && newer("v0.2.0", "0.1.9") && newer("0.1.10", "0.1.9") && newer("1.0", "0.9.9"));
        assert!(newer("0.1.1.1", "0.1.1"));
        assert!(!newer("0.1.1", "0.1.1") && !newer("0.1.0", "0.1.1") && !newer("0.1", "0.1.0"));
        // not a version this app understands: never reported as an update
        assert!(!newer("0.2.0-beta", "0.1.1") && !newer("", "0.1.1") && !newer("latest", "0.1.1") && !newer("1..2", "0.1.1"));
    }

    /// Answers one request with `body` and returns the address to ask.
    fn serve(status: &'static str, body: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/releases/latest", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() > 2 {
                line.clear();
            }
            write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        url
    }

    #[test]
    fn asks_for_the_newest_release() {
        let u = check(&serve("200 OK", r#"{"tag_name":"v99.0.1","name":"x","assets":[]}"#.into())).unwrap();
        assert_eq!((u.latest.as_str(), u.newer, u.current.as_str()), ("99.0.1", true, CURRENT));
        let u = check(&serve("200 OK", format!(r#"{{"tag_name":"v{CURRENT}"}}"#))).unwrap();
        assert!(!u.newer);
        assert!(matches!(check(&serve("403 Forbidden", "{}".into())), Err(Error::Offline(_))));
        assert!(matches!(check(&serve("200 OK", r#"{"tag_name":"nightly"}"#.into())), Err(Error::Unexpected(_))));
        assert!(matches!(check(&serve("200 OK", "<html>".into())), Err(Error::Unexpected(_))));
        assert!(matches!(check("http://127.0.0.1:1/none"), Err(Error::Offline(_))));
    }
}
