# BetterPrivacy Schild for Chrome

[![Code: Apache 2.0](https://img.shields.io/badge/code-Apache%202.0-blue)](../LICENSE)
[![Model weights: CC BY-SA 4.0](https://img.shields.io/badge/model%20weights-CC%20BY--SA%204.0-lightgrey)](https://creativecommons.org/licenses/by-sa/4.0/)

A browser extension that hides personal data before it is pasted into an AI chat ("Schild" is German for shield).
When you paste text into ChatGPT, Claude, Gemini, Copilot and similar sites, the extension reads it with the
[Tarnkappe](https://github.com/ncserny/betterprivacy-tarnkappe) model inside the browser and replaces names, email
addresses, phone numbers, addresses, bank, card and ID numbers, birth dates and passwords with placeholders such as `[LAST_NAME_1]`. The same
text gets the same placeholder, so the assistant's answer stays coherent. A notice says what was hidden and offers
"Paste original".

    Hi, I am Laura Becker from Hamburg. Call me on +49 171 3920045 or write to laura.becker@nordwind.de.
    Hi, I am [FIRST_NAME_1] [LAST_NAME_1] from Hamburg. Call me on [PHONE_1] or write to [EMAIL_1].

> **Status: early version (0.1.1).** It is not in the Chrome Web Store yet and has been tested on a local test page,
> not on each chat site. It finds most personal data, not all of it: read [Not done yet](#not-done-yet) and
> Tarnkappe's [limits](https://github.com/ncserny/betterprivacy-tarnkappe#limits) before relying on it.

The text you paste is never sent anywhere: the model (about 70 MB) ships inside the extension and runs in a hidden
extension page. [PRIVACY.md](../PRIVACY.md) lists what is read, what is stored, the requests the extension makes for
the account, and what each permission is for.

100 pastes a month in which something is hidden are free. After that the extension needs a paid BetterPrivacy plan,
connected in the popup with an API key (sign-in is switched off for now): see [Free and paid](../README.md#free-and-paid). The try-it
box in the popup is always free.

Two extras work on all sites and are off until switched on in the popup, which is when Chrome asks for access to all
sites: the Global Privacy Control signal ("do not sell or share my data") and removing tracking codes (`utm_…`,
`fbclid`, `gclid`, …) from links.

## Build and load

Needs Node 22 and git. Run these in `extension/`.

    npm install
    npm run assets     # fetches the Tarnkappe model files (pinned release) and converts the word vectors
    npm run build      # writes dist/

Then open `chrome://extensions`, switch on "Developer mode", choose "Load unpacked" and pick `dist/`.

## Tests

    npm test           # the JavaScript detector against the Python Tarnkappe: 160 texts, 1,109 detections;
                       # the free allowance's rules
    npm run test:e2e   # the built extension in Chromium: paste, undo, popup, the two extras
                       # (once before: npx playwright install chromium)

## How it is put together

| Part | File | What it does |
|---|---|---|
| Detector | `src/tarnkappe/` | Tarnkappe's default profile in JavaScript: tokeniser, features, word vectors, ONNX tagger, rules, first/last name split |
| Model page | `src/offscreen.js` | Holds the model (ONNX Runtime Web, WebAssembly, one thread) and answers "what is in this text?" |
| Service worker | `src/background.js` | Starts the model page on demand, switches the all-sites extras |
| Content script | `src/content.js` | Holds a paste, asks the model, inserts the hidden text, shows the notice |
| Account | `src/account.js` | The free monthly allowance, sign-in (OAuth with PKCE through `chrome.identity`), the plan check |
| Popup | `src/ui/` | Main switch, what to hide, a try-it box, the two extras, the account |

The detector is a port, not a second implementation of its own:

- `src/tarnkappe/patterns.json` is written by `scripts/export_patterns.py` from the Python package, so no regular
  expression or word list is copied by hand. `pyre.js` turns Python's regex dialect into JavaScript's.
- `scripts/build-assets.mjs` converts `vectors.npz` into `vectors.bin`: sorted 53-bit word hashes, row numbers and
  the unchanged float16 tables.
- `test/fixtures/expected.json` is written by `scripts/make_fixtures.py` and holds what the Python model finds.

To follow a new Tarnkappe release: set the commit in `scripts/build-assets.mjs`, run `npm run assets`, both Python
scripts, then `npm test`, and carry over any change in `tarnkappe/detect.py` and `features.py` to `detector.js`,
`rules.js` and `features.js`.

## Decisions

- **Paste only.** Typed text, attached files and images are not read.
- **Text boxes only.** `<input>` fields are left alone: that is where people paste their own email address to sign in.
- **Companies and cities stay visible by default.** "A cover letter for Siemens in Munich" needs both. They can be
  switched on in the popup.
- **If the check fails, the text is pasted unchanged** and the notice says so. Pastes over 200,000 characters are
  not checked.
- **Phone numbers** come from libphonenumber-js, which is more lenient than the Python `phonenumbers` matcher
  (it accepts postcodes and dates). `src/tarnkappe/phone.js` adds the missing national-prefix check.
- The "pages" profile and its company check (`orgcheck.onnx`) are for scanned web pages and are not ported.

## Not done yet

- Not tested on the real chat sites, only on a local page with a textarea, a plain editable element and an editor
  that handles pastes itself. Each site's editor needs a manual pass.
- Putting the original values back into the assistant's answer.
- Screenshots and uploaded files.
- Firefox and Safari.
- Chrome Web Store listing, privacy policy entry for the extension.
- Sign-in is switched off (`SIGN_IN_AVAILABLE` in `src/account.js`) until BetterPrivacy's website accepts the
  extension's redirect address: see [Not done yet](../README.md#not-done-yet) in the repository's README.

## Licence

See the [repository's README](../README.md#licence). The texts of the bundled libraries' licences are in
[THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
