//! The app's texts: shared/strings.json, the file the Mac app uses too.
use std::collections::HashMap;

pub const SHORTCUT: &str = "Ctrl+Alt+Shift+V";

pub struct Strings(HashMap<String, String>);

impl Strings {
    /// `language` is the primary language of a Windows LANGID (`GetUserDefaultUILanguage() & 0x3ff`).
    pub fn new(language: u16) -> Self {
        let code = match language {
            0x07 => "de",
            0x0a => "es",
            0x0c => "fr",
            _ => "en",
        };
        let table: serde_json::Value = serde_json::from_str(include_str!("../../shared/strings.json")).expect("strings.json");
        let column = table["languages"].as_array().and_then(|l| l.iter().position(|v| v == code)).unwrap_or(0);
        let strings = table["strings"].as_object().expect("strings");
        Self(strings.iter().map(|(k, v)| (k.clone(), v[column].as_str().unwrap_or_default().to_string())).collect())
    }

    /// A text with {0}, {1} filled in, and {shortcut} and {paste} the way Windows writes them.
    pub fn get(&self, key: &str, args: &[&str]) -> String {
        let mut text = self.0.get(key).cloned().unwrap_or_else(|| key.to_string()).replace("{shortcut}", SHORTCUT).replace("{paste}", "Ctrl+V");
        for (i, arg) in args.iter().enumerate() {
            text = text.replace(&format!("{{{i}}}"), arg);
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn languages_and_placeholders() {
        let (en, de) = (Strings::new(0x09), Strings::new(0x07));
        assert_eq!(en.get("hidMany", &["3"]), "3 personal details hidden");
        assert_eq!(de.get("hidMany", &["3"]), "3 persönliche Angaben verborgen");
        assert_eq!(en.get("freeLeft", &["97", "100"]), "97 of 100 free uses left this month");
        assert_eq!(en.get("pressPaste", &[]), "Press Ctrl+V to paste.");
        assert!(Strings::new(0x0c).get("noTextBody", &[]).contains(SHORTCUT));
        assert_eq!(Strings::new(0x11).get("quit", &[]), "Quit"); // Japanese falls back to English
    }

    /// Every key the app asks for exists, in every language, and no text is left with an unfilled placeholder.
    #[test]
    fn every_key_the_app_uses_exists() {
        let source = include_str!("app.rs");
        let mut keys: Vec<&str> = source.split("t(\"").skip(1).filter_map(|rest| rest.split('"').next()).collect();
        keys.extend(["group_names", "group_contact", "group_addresses", "group_numbers", "group_companies", "group_places"]);
        assert!(keys.len() > 20);
        for language in [0x09, 0x07, 0x0a, 0x0c] {
            let s = Strings::new(language);
            for key in &keys {
                let text = s.get(key, &["1", "2"]);
                assert!(text != *key && !text.contains('{'), "{key}: {text}");
            }
        }
    }
}
