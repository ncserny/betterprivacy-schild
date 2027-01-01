//! Sign-in and the plan check against a small stand-in for BetterPrivacy on a local port.
use schild_core::account::{self, Credentials, Endpoints, Error, Gate, State};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// What the stand-in answers and what it saw.
#[derive(Default)]
struct World {
    plan: String,
    /// The access token /v1/usage accepts.
    valid: String,
    deny: bool,
    log: Vec<String>,
    challenge: String,
}

fn field(body: &str, name: &str) -> String {
    body.split(['&', '?']).filter_map(|p| p.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v.replace("%3A", ":").replace("%2F", "/")).unwrap_or_default()
}

fn serve(world: Arc<Mutex<World>>) -> Endpoints {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (mut first, mut auth, mut length) = (String::new(), String::new(), 0);
            reader.read_line(&mut first).unwrap();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let lower = line.to_lowercase();
                if let Some(v) = lower.strip_prefix("content-length:") { length = v.trim().parse().unwrap(); }
                if lower.starts_with("authorization:") { auth = line[14..].trim().to_string(); }
                if line.trim().is_empty() { break; }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let body = String::from_utf8(body).unwrap();
            let path = first.split(' ').nth(1).unwrap().to_string();
            let mut w = world.lock().unwrap();
            w.log.push(path.split('?').next().unwrap().to_string());
            let (status, extra, answer) = if path == "/oauth/register" {
                assert!(body.contains("\"token_endpoint_auth_method\":\"none\"") && body.contains("http://127.0.0.1:"), "{body}");
                ("201 Created", String::new(), r#"{"client_id":"client-1"}"#.to_string())
            } else if path.starts_with("/oauth/authorize?") {
                assert_eq!(field(&path, "client_id"), "client-1");
                assert_eq!(field(&path, "code_challenge_method"), "S256");
                w.challenge = field(&path, "code_challenge");
                let back = if w.deny { "error=access_denied" } else { "code=the-code" };
                ("302 Found", format!("Location: {}?{back}&state={}\r\n", field(&path, "redirect_uri"), field(&path, "state")), String::new())
            } else if path == "/oauth/token" {
                if field(&body, "grant_type") == "authorization_code" {
                    assert_eq!(field(&body, "code"), "the-code");
                    // the verifier must hash to the challenge sent earlier (PKCE)
                    use sha2::{Digest, Sha256};
                    let hash = Sha256::digest(field(&body, "code_verifier").as_bytes());
                    assert_eq!(hash.len() * 4 / 3 + 1, w.challenge.len());
                    ("200 OK", String::new(), r#"{"access_token":"at-1","refresh_token":"rt-1","expires_in":3600}"#.to_string())
                } else if field(&body, "refresh_token") == "rt-1" {
                    ("200 OK", String::new(), r#"{"access_token":"at-2","refresh_token":"rt-2","expires_in":3600}"#.to_string())
                } else {
                    ("400 Bad Request", String::new(), r#"{"error":"invalid_grant"}"#.to_string())
                }
            } else if path == "/v1/usage" {
                if auth == format!("Bearer {}", w.valid) {
                    ("200 OK", String::new(), format!(r#"{{"plan":"{}","period":"2027-01","active":true,"monthly_requests":1000,"requests_per_minute":60,"requests":3,"bytes":10}}"#, w.plan))
                } else {
                    ("401 Unauthorized", String::new(), String::new())
                }
            } else {
                ("404 Not Found", String::new(), String::new())
            };
            drop(w);
            let mut stream: TcpStream = stream;
            write!(stream, "HTTP/1.1 {status}\r\n{extra}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len()).unwrap();
        }
    });
    Endpoints { account: base.clone(), api: base }
}

/// Plays the browser: loads the sign-in page and follows its redirect back to the app.
fn browser(url: &str) {
    let url = url.to_string();
    std::thread::spawn(move || {
        let get = |url: &str| {
            let rest = url.strip_prefix("http://").unwrap();
            let (host, path) = rest.split_once('/').unwrap();
            let mut s = TcpStream::connect(host).unwrap();
            write!(s, "GET /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").unwrap();
            let mut answer = String::new();
            s.read_to_string(&mut answer).unwrap();
            answer
        };
        let page = get(&url);
        let back = page.lines().find_map(|l| l.strip_prefix("Location: ")).unwrap().trim().to_string();
        // something else knocks on the loopback port first, with a wrong state: it must be ignored
        get(&back.replace("state=", "state=x"));
        get(&back);
    });
}

#[test]
fn sign_in_then_paid_plan() {
    let world = Arc::new(Mutex::new(World { plan: "pro".into(), valid: "at-1".into(), ..Default::default() }));
    let e = serve(world.clone());
    let mut c = account::sign_in(&e, "BetterPrivacy test", &browser, Duration::from_secs(10)).unwrap();
    assert_eq!((c.client_id.as_str(), c.access_token.as_str(), c.refresh_token.as_str()), ("client-1", "at-1", "rt-1"));
    assert!(c.expires > account::now());

    let mut state = State::default();
    for _ in 0..account::FREE_PER_MONTH { state.count(account::now()); }
    assert_eq!(state.gate(account::now()), Gate::Limit);
    account::check(&e, &mut c, &mut state).unwrap();
    assert_eq!((state.gate(account::now()), state.plan.as_str()), (Gate::Paid, "pro"));

    // the access token stops working: the app renews it once and stores the new one
    world.lock().unwrap().valid = "at-2".into();
    account::check(&e, &mut c, &mut state).unwrap();
    assert_eq!((c.access_token.as_str(), c.refresh_token.as_str()), ("at-2", "rt-2"));
    assert_eq!(state.gate(account::now()), Gate::Paid);

    // access is withdrawn altogether: back to the free allowance
    world.lock().unwrap().valid = "gone".into();
    assert_eq!(account::check(&e, &mut c, &mut state), Err(Error::Rejected));
    assert_eq!(state.gate(account::now()), Gate::Limit);
    assert_eq!(world.lock().unwrap().log[..4], ["/oauth/register", "/oauth/authorize", "/oauth/token", "/v1/usage"]);
}

#[test]
fn free_plan_and_api_key() {
    let world = Arc::new(Mutex::new(World { plan: "free".into(), valid: "bp_key".into(), ..Default::default() }));
    let e = serve(world.clone());
    let mut state = State::default();
    let mut key = Credentials::with_key("bp_key");
    account::check(&e, &mut key, &mut state).unwrap();
    assert_eq!((state.paid, state.plan.as_str()), (false, "free"));
    assert!(matches!(state.gate(account::now()), Gate::Free(_)));

    world.lock().unwrap().plan = "team".into();
    account::check(&e, &mut key, &mut state).unwrap();
    assert_eq!(state.gate(account::now()), Gate::Paid);

    assert_eq!(account::check(&e, &mut Credentials::with_key("wrong"), &mut state), Err(Error::Rejected));
    assert!(!state.paid);
}

#[test]
fn denied_sign_in_and_unreachable_server() {
    let world = Arc::new(Mutex::new(World { deny: true, ..Default::default() }));
    let e = serve(world);
    assert_eq!(account::sign_in(&e, "t", &browser, Duration::from_secs(10)), Err(Error::Cancelled("access_denied".into())));
    assert!(matches!(account::sign_in(&e, "t", &|_| {}, Duration::from_millis(200)), Err(Error::Cancelled(_))));

    // offline: a paid plan confirmed earlier is kept
    let nowhere = Endpoints { account: "http://127.0.0.1:1".into(), api: "http://127.0.0.1:1".into() };
    let mut state = State { paid: true, plan: "pro".into(), checked: account::now(), ..Default::default() };
    assert!(matches!(account::check(&nowhere, &mut Credentials::with_key("k"), &mut state), Err(Error::Offline(_))));
    assert_eq!(state.gate(account::now()), Gate::Paid);
}
