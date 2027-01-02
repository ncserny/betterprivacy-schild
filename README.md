# BetterPrivacy Schild

[![Code: Apache 2.0](https://img.shields.io/badge/code-Apache%202.0-blue)](LICENSE)
[![Model weights: CC BY-SA 4.0](https://img.shields.io/badge/model%20weights-CC%20BY--SA%204.0-lightgrey)](https://creativecommons.org/licenses/by-sa/4.0/)

Hides personal data before it is pasted into an AI chat ("Schild" is German for shield). The text is read on your
device with the [Tarnkappe](https://github.com/ncserny/betterprivacy-tarnkappe) model, and names, email addresses,
phone numbers, addresses, bank, card and ID numbers, birth dates and passwords are replaced with placeholders. The same text gets the same
placeholder, so the assistant's answer stays coherent.

    Hi, I am Laura Becker from Hamburg. Call me on +49 171 3920045 or write to laura.becker@nordwind.de.
    Hi, I am [PERSON_1] from Hamburg. Call me on [PHONE_1] or write to [EMAIL_1].

This repository holds three ways to use it:

| | Where | How it works | Folder |
|---|---|---|---|
| **Chrome extension** | ChatGPT, Claude, Gemini, Copilot and other chat sites | Replaces personal data the moment you paste | [`extension/`](extension/) |
| **Mac app** | Any app, macOS 13 or later, Apple silicon | Menu bar app: copy, press ⌃⌘V, paste. Also in the Services menu | [`mac/`](mac/) |
| **Windows app** | Any app, Windows 10 or 11, 64-bit | Notification-area app: copy, press Ctrl+Alt+Shift+V | [`windows/`](windows/) |

> **Status: early versions (0.1.2).** None of the three is in a store yet and the downloads are not signed, so your
> system asks before it opens them: [Download](#download) says what to click. They find most personal data, not all
> of it: read [Not done yet](#not-done-yet) and Tarnkappe's
> [limits](https://github.com/ncserny/betterprivacy-tarnkappe#limits) before relying on them.

The text you check never leaves your device. [PRIVACY.md](PRIVACY.md) lists what is read, what is stored and the
few requests that are made for the account.

## Download

The newest version is on the [releases page](https://github.com/ncserny/betterprivacy-schild/releases/latest).

**Mac** (macOS 13 or later, Apple silicon): download `BetterPrivacy-mac-arm64.zip`, open it and move
BetterPrivacy to Applications. The app is not signed by a registered Apple developer yet, so macOS refuses the first
start. Open System Settings, Privacy & Security, scroll to Security and click "Open Anyway" next to BetterPrivacy.
You do this once.

**Windows** (10 or 11, 64-bit): download `BetterPrivacy-windows-x64.zip`, extract all of it and start
`BetterPrivacy.exe` from the extracted folder; the `model` folder has to stay next to it. The program is not signed
yet, so Windows shows "Windows protected your PC": click "More info", then "Run anyway".

**Chrome**: download `BetterPrivacy-chrome-extension.zip` and extract it. Open `chrome://extensions`, switch on
"Developer mode", click "Load unpacked" and choose the extracted folder. Chrome does not update an extension loaded
this way; for a new version, replace the folder and click the reload arrow.

All three have a "Check for updates" link: in the Mac app's window, in the Windows app's menu and at the bottom of the
extension's popup. It asks GitHub for the newest version's number when you click it, and only then, and shows a link
to the download if there is a newer one. Nothing updates by itself.

Or build them yourself: the sections on each app below say how.

## Free and paid

Finding personal data always happens on the device, whether you pay or not.

- **Free:** 100 uses per calendar month in each app or browser. One use is one text in which something was hidden.
  The try-it boxes do not count.
- **After that** the app needs a paid BetterPrivacy plan. Connect it by signing in (the app opens BetterPrivacy in
  your browser and you allow it there) or with an API key from
  [betterprivacy.me/developers/keys](https://betterprivacy.me/developers/keys). The app then asks BetterPrivacy once a
  day which plan the account has. A paid plan lifts the limit; if BetterPrivacy cannot be reached, a confirmed plan
  keeps working for a week. The extension takes an API key only for now: see [Not done yet](#not-done-yet).
- **When the free uses are used up and no paid plan is connected,** the desktop apps leave the clipboard as it is
  and say so. The extension lets the paste through unchanged and its notice says so.
- **Charging per hit** is planned. The place for it exists in the code (`report_hit` in `core/src/account.rs`,
  `reportHit` in `extension/src/account.js`) and is switched off.

The counter is kept on the device and the code is open, so this is a fair-use rule, not copy protection.

## Mac app

A menu bar app written in Swift (SwiftUI and AppKit) on top of the Rust core.

- **⌃⌘V** hides the personal data in the clipboard. A notification says what was hidden and offers
  "Restore Original". With "Paste right away" switched on, the app also presses ⌘V for you and then puts the original
  back into the clipboard; macOS asks for the Accessibility permission for that.
- **Services ▸ Hide Personal Data** replaces the selected text in any app.
- The window under the menu bar icon has what to hide, "Open at login" (a login item, listed in System Settings), a
  try-it box and the account. The sign-in is kept in the Keychain.

Build it (needs Xcode's command line tools and Rust 1.88 or later):

    cargo run --release -p schild-assets     # fetches the model and ONNX Runtime into model/
    mac/build.sh                              # writes build/BetterPrivacy.app, signed for this Mac only
    open build/BetterPrivacy.app

## Windows app

A notification-area app written in Rust against plain Win32, with the core linked in.

- **Ctrl+Alt+Shift+V** hides the personal data in the clipboard, pastes the result into the program in front and puts
  the original back into the clipboard. A Windows notification says what was hidden. With "Paste right away" switched
  off, the hidden text stays in the clipboard and a click on the notification restores the original.
- The icon's menu has what to hide, "Start with Windows" (an entry under `HKCU\…\Run`, which Settings ▸ Apps ▸
  Startup lists) and the account. Settings are in the registry under `HKCU\Software\BetterPrivacy\Schild`, the
  sign-in is in Credential Manager.

Build it on Windows (needs Rust 1.88 or later with the MSVC tools):

    powershell -File windows\package.ps1     # writes build\BetterPrivacy-windows-x64\ and a .zip of it
    build\BetterPrivacy-windows-x64\BetterPrivacy.exe

## Chrome extension

See [`extension/`](extension/README.md).

## How it is put together

| Part | Folder | What it is |
|---|---|---|
| Core | [`core/`](core/) | Rust. Runs Tarnkappe's Rust runtime (a pinned commit), replaces what it finds with numbered placeholders, keeps the free allowance's rules and talks to BetterPrivacy for sign-in and the plan. Has a C interface (`core/include/schild.h`) for Swift |
| Model files | [`tools/assets/`](tools/assets/) | Rust. Fetches the Tarnkappe commit the core pins and the official ONNX Runtime build (checked against a SHA-256), and converts the word vectors |
| Mac app | [`mac/`](mac/) | Swift package: `SchildKit` wraps the C interface, `BetterPrivacy` is the app |
| Windows app | [`windows/`](windows/) | Rust, `windows-sys` |
| Texts | [`shared/strings.json`](shared/strings.json) | The desktop apps' texts in English, German, Spanish and French |
| Extension | [`extension/`](extension/) | JavaScript. Its detector is a port of Tarnkappe's Python detector and runs in the browser |

The desktop apps and the extension do not find exactly the same things. The extension ports Tarnkappe's Python
detector, which splits names into `[FIRST_NAME_1]` and `[LAST_NAME_1]` and checks phone numbers with libphonenumber.
The desktop apps use Tarnkappe's Rust runtime, which labels a whole name `[PERSON_1]`, uses its own phone rules and
differs on a few formats. Both follow Tarnkappe 0.8.4 and know the same types, among them birth dates, licence plates,
customer numbers and passwords. Tarnkappe's
[Rust notes](https://github.com/ncserny/betterprivacy-tarnkappe/tree/main/rust#known-gaps) list the differences.

The model takes about 0.2 seconds to load and 150 MB of memory. The desktop apps load it on first use and let it go
after five minutes without use.

## Tests

    cargo test --workspace                       # core: placeholders, allowance, sign-in against a stand-in server;
                                                 # with model/ present, the real model too
    cargo check -p schild-windows --target x86_64-pc-windows-msvc    # the Windows app, from any system
    (cd mac && swift test)                       # the Swift side of the C interface, with the real model
    (cd extension && npm test && npm run test:e2e)

The workflow in `.github/workflows/test.yml` runs these on Linux, macOS and Windows and keeps the built Mac app, Windows
app and extension as artifacts.

## Not done yet

- **Signing in with a paid plan has not been tried end to end.** The Mac and Windows apps sign in at
  betterprivacy.me and read the plan from the API's `/v1/usage`; the server side for that was added on
  1 January 2027 ([docs/server-plan-endpoint.md](docs/server-plan-endpoint.md)). A paid developer plan lifts the
  limit. Connecting with an API key has not been tried against the real service either.
- **The extension does not offer sign-in.** BetterPrivacy's website refuses the extension's redirect address, so the
  button is switched off (`SIGN_IN_AVAILABLE` in `extension/src/account.js`) and the popup offers the API key only.
  It needs a fixed extension ID, allowed on the website.
- **The Windows app builds on Windows and its logic is tested, but nobody has started it on a Windows machine yet.**
- **The Mac app's ⌃⌘V and "Paste right away"** have not been tried by hand in other apps; the Services entry and
  everything behind the shortcut have.
- Signed, notarised downloads: a Developer ID for the Mac app (`SIGN_IDENTITY=… mac/build.sh` is prepared), a code
  signing certificate and an installer (MSIX or winget) for Windows. Unsigned builds are blocked by Gatekeeper and
  flagged by SmartScreen when downloaded.
- Changing the keyboard shortcut.
- An Intel build of the Mac app (ONNX Runtime 1.24 ships for Apple silicon only) and an Arm build for Windows.
- On Windows, "Paste right away" puts back only the text of the original clipboard, not other formats.
- The desktop apps are about 160 MB, most of it word vectors stored as 32-bit numbers.
- Putting the original values back into the assistant's answer. Screenshots and files.
- Extension: see [its list](extension/README.md#not-done-yet).

## Licence

- **Code:** [Apache License 2.0](LICENSE).
- **Model weights** (downloaded at build time, part of the built apps and extension): CC BY-SA 4.0, from Tarnkappe.
  You may use them commercially; if you publish modified weights they must carry the same licence and the credits.
- **Bundled libraries:** ONNX Runtime (MIT) in all three; libphonenumber-js (MIT) in the extension; the Rust crates
  the core uses (MIT or Apache 2.0). Texts: `extension/THIRD-PARTY-LICENSES.txt` and, in the built desktop apps,
  the `model/` folder.
- **Name and logo:** "BetterPrivacy" and its logo are not covered by the Apache licence. A modified version that you
  give to others needs its own name and icon.

Credits and details: [NOTICE](NOTICE).
