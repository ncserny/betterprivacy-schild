//! What the BetterPrivacy Schild desktop apps share.
//!
//! [`Engine`] finds personal data in a text with the Tarnkappe model and [`hide`] replaces it with numbered
//! placeholders. The Mac app calls this through the C interface in [`ffi`] (`include/schild.h`), the Windows app
//! links the crate directly. Nothing here touches the network or the disk, apart from reading the model files.
pub mod account;
pub mod ffi;
pub mod update;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tarnkappe::Detector;

/// Longer texts are not checked, as in the browser extension.
pub const MAX_CHARS: usize = 200_000;

/// The groups a person can switch on and off, in the order of their bits in [`Groups`].
pub const GROUPS: [&str; 6] = ["names", "contact", "addresses", "numbers", "companies", "places"];

/// Which groups to hide: bit `i` stands for `GROUPS[i]`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Groups(pub u32);

impl Groups {
    /// Companies and places stay visible by default: "a cover letter for Siemens in Munich" needs both, and
    /// neither identifies a person the way a name, an address or a phone number does.
    pub const DEFAULT: Groups = Groups(0b001111);
    pub const ALL: Groups = Groups(0b111111);
    pub fn has(self, group: usize) -> bool {
        self.0 & (1 << group) != 0
    }
}

/// The group of a Tarnkappe entity type, as an index into [`GROUPS`].
pub fn group_of(kind: &str) -> Option<usize> {
    Some(match kind {
        "PERSON" => 0,
        "EMAIL" | "PHONE" => 1,
        "STREET" | "ZIP" => 2,
        "IBAN" | "CREDIT_CARD" | "NATIONAL_ID" | "TAX_ID" | "VEHICLE_ID" | "IP_ADDRESS" | "DATE_OF_BIRTH" | "LICENSE_PLATE"
        | "CUSTOMER_ID" | "CREDENTIAL" => 3,
        "ORG" => 4,
        "LOCATION" => 5,
        _ => return None,
    })
}

/// A piece of personal data: its type and its byte range in the text.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Span {
    pub kind: &'static str,
    pub start: usize,
    pub end: usize,
}

/// A text with its personal data replaced.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct Hidden {
    pub text: String,
    /// How many details were replaced.
    pub total: usize,
    /// The same, per entry of [`GROUPS`].
    pub counts: [usize; 6],
}

/// Replaces each span of a selected group with a numbered placeholder. The same text gets the same number
/// ("[PERSON_1]" both times Laura Becker is mentioned), so an assistant can still tell people apart and its answer
/// stays coherent. Spans must be sorted by start; one that overlaps its predecessor is skipped.
pub fn hide(text: &str, spans: &[Span], groups: Groups) -> Hidden {
    let mut numbers: HashMap<&str, HashMap<String, usize>> = HashMap::new();
    let mut out = Hidden { text: String::with_capacity(text.len()), ..Default::default() };
    let mut pos = 0;
    for s in spans {
        let Some(group) = group_of(s.kind) else { continue };
        if !groups.has(group) || s.start < pos || s.end > text.len() || s.start >= s.end {
            continue;
        }
        let Some(value) = text.get(s.start..s.end) else { continue };
        let key = value.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
        let seen = numbers.entry(s.kind).or_default();
        let next = seen.len() + 1;
        let number = *seen.entry(key).or_insert(next);
        out.text.push_str(&text[pos..s.start]);
        out.text.push_str(&format!("[{}_{}]", s.kind, number));
        out.total += 1;
        out.counts[group] += 1;
        pos = s.end;
    }
    out.text.push_str(&text[pos..]);
    out
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    /// More than [`MAX_CHARS`] characters.
    TooLong,
    /// The model files or ONNX Runtime could not be loaded, or the model failed.
    Model(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Error::TooLong => write!(f, "the text is too long to check"),
            Error::Model(e) => write!(f, "{e}"),
        }
    }
}
impl std::error::Error for Error {}

/// The Tarnkappe model, loaded on first use. Loading takes about 0.2 s and 150 MB of memory, so an app that sits
/// in the menu bar or the notification area calls [`Engine::unload`] after a while without use.
pub struct Engine {
    model_dir: PathBuf,
    runtime: PathBuf,
    detector: Mutex<Option<Detector>>,
}

// The detector is only ever used behind the mutex, by one thread at a time.
unsafe impl Send for Engine {}
unsafe impl Sync for Engine {}

impl Engine {
    /// `model_dir` holds the files written by `tools/assets`, `runtime` is the ONNX Runtime library in it.
    pub fn new(model_dir: &Path, runtime: &Path) -> Self {
        Self { model_dir: model_dir.into(), runtime: runtime.into(), detector: Mutex::new(None) }
    }

    /// Finds personal data in `text`, as byte ranges sorted by start.
    pub fn detect(&self, text: &str) -> Result<Vec<Span>, Error> {
        if text.len() > MAX_CHARS && text.chars().count() > MAX_CHARS {
            return Err(Error::TooLong);
        }
        let mut slot = self.detector.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            // Loads the library once per process; later calls find it loaded and change nothing.
            ort::init_from(&self.runtime).map_err(|e| Error::Model(e.to_string()))?.commit();
            *slot = Some(Detector::load(&self.model_dir).map_err(|e| Error::Model(e.to_string()))?);
        }
        let report = slot.as_mut().unwrap().analyze(text).map_err(|e| Error::Model(e.to_string()))?;
        // Tarnkappe counts in characters, Rust slices in bytes. Entities are sorted and do not overlap, so one
        // walk through the text converts them all.
        let mut chars = text.char_indices();
        let (mut seen, mut byte) = (0, 0);
        let mut offset = |target: usize| {
            while seen < target {
                match chars.next() {
                    Some((i, c)) => byte = i + c.len_utf8(),
                    None => break,
                }
                seen += 1;
            }
            byte
        };
        let mut spans = Vec::with_capacity(report.entities.len());
        for e in &report.entities {
            let start = offset(e.start);
            spans.push(Span { kind: e.kind, start, end: offset(e.end) });
        }
        Ok(spans)
    }

    /// Finds personal data in `text` and replaces what belongs to `groups`.
    pub fn hide(&self, text: &str, groups: Groups) -> Result<Hidden, Error> {
        Ok(hide(text, &self.detect(text)?, groups))
    }

    /// Frees the model's memory. The next call loads it again.
    pub fn unload(&self) {
        *self.detector.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    pub fn loaded(&self) -> bool {
        self.detector.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(text: &str, kind: &'static str, value: &str, from: usize) -> Span {
        let start = from + text[from..].find(value).unwrap();
        Span { kind, start, end: start + value.len() }
    }

    #[test]
    fn same_text_same_number() {
        let text = "Laura Becker wrote to Jonas Weber. Then laura  becker called Jonas Weber.";
        let spans = [
            span(text, "PERSON", "Laura Becker", 0),
            span(text, "PERSON", "Jonas Weber", 0),
            span(text, "PERSON", "laura  becker", 0),
            span(text, "PERSON", "Jonas Weber", 40),
        ];
        let h = hide(text, &spans, Groups::DEFAULT);
        assert_eq!(h.text, "[PERSON_1] wrote to [PERSON_2]. Then [PERSON_1] called [PERSON_2].");
        assert_eq!((h.total, h.counts), (4, [4, 0, 0, 0, 0, 0]));
    }

    #[test]
    fn numbers_count_per_type() {
        let text = "a@b.de, c@d.de, +49 171 3920045";
        let spans = [span(text, "EMAIL", "a@b.de", 0), span(text, "EMAIL", "c@d.de", 0), span(text, "PHONE", "+49 171 3920045", 0)];
        assert_eq!(hide(text, &spans, Groups::DEFAULT).text, "[EMAIL_1], [EMAIL_2], [PHONE_1]");
    }

    #[test]
    fn groups_that_are_off_stay_visible() {
        let text = "Laura Becker, Siemens, München";
        let spans = [span(text, "PERSON", "Laura Becker", 0), span(text, "ORG", "Siemens", 0), span(text, "LOCATION", "München", 0)];
        assert_eq!(hide(text, &spans, Groups::DEFAULT).text, "[PERSON_1], Siemens, München");
        assert_eq!(hide(text, &spans, Groups::ALL).text, "[PERSON_1], [ORG_1], [LOCATION_1]");
        assert_eq!(hide(text, &spans, Groups(0)), Hidden { text: text.into(), ..Default::default() });
    }

    #[test]
    fn overlapping_and_broken_spans_are_skipped() {
        let text = "Zoë Müller";
        let spans = [
            Span { kind: "PERSON", start: 0, end: 12 },
            Span { kind: "PERSON", start: 5, end: 12 },   // overlaps the one before
            Span { kind: "PERSON", start: 2, end: 3 },    // behind the cursor
            Span { kind: "PERSON", start: 5, end: 99 },   // past the end
            Span { kind: "UNKNOWN", start: 0, end: 2 },
        ];
        assert_eq!(hide(text, &spans, Groups::ALL).text, "[PERSON_1]");
        // a range that cuts a character in half is left alone instead of panicking
        assert_eq!(hide(text, &[Span { kind: "PERSON", start: 0, end: 3 }], Groups::ALL).text, text);
    }

    #[test]
    fn every_tarnkappe_type_has_a_group() {
        for kind in ["PERSON", "ORG", "LOCATION", "STREET", "ZIP", "EMAIL", "PHONE", "IBAN", "CREDIT_CARD", "IP_ADDRESS", "NATIONAL_ID", "TAX_ID", "VEHICLE_ID",
            "DATE_OF_BIRTH", "LICENSE_PLATE", "CUSTOMER_ID", "CREDENTIAL"] {
            assert!(group_of(kind).is_some(), "{kind}");
        }
    }
}
