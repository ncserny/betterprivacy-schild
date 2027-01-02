# What BetterPrivacy Schild does with your data

This covers the Chrome extension, the Mac app and the Windows app.

Short version: the text you check is read on your device and goes nowhere else. The only requests any of the three
makes are for your BetterPrivacy account, if you connect one, and they never contain your text.

## Your text

- **Extension:** when you paste into a text box on one of the supported AI chat sites, the extension reads the
  pasted text to look for personal data, inside your browser, with a model that is part of the extension.
- **Mac and Windows apps:** when you press the shortcut (or choose Services ▸ Hide Personal Data on a Mac), the app
  reads the text in the clipboard, or the selected text, with a model that is part of the app. The apps do not
  watch the clipboard; they read it only at that moment.
- The text is not sent to BetterPrivacy or to anyone else, and it is not written to disk.
- The one exception to "not kept": so that you can get the original back, it is held in memory. The extension holds
  it while its notice is on screen, and for up to a minute after "Paste original" if it has to ask you to paste
  again. The desktop apps hold it for up to two minutes, or until you restore it.

## What is stored

On your device, and nowhere else:

- your settings (what to hide and the other switches). Chrome may sync the extension's settings between your own
  devices if you use Chrome sync;
- how many personal details have been hidden so far, and how many uses were counted this month for the free
  allowance. Only the numbers, nothing about the texts;
- if you connect an account: the plan BetterPrivacy last reported, and the sign-in or API key. The Mac app keeps
  the sign-in in the Keychain, the Windows app in Credential Manager, the extension in its local (not synced)
  storage.

## Network requests

None of the three has analytics or error reporting, and nothing is downloaded after installation: the model files
are inside the app or extension.

Without an account, no request is made on its own. One is made when you click "Check for updates":

| When | Request | What it contains |
|---|---|---|
| You click "Check for updates" | `api.github.com/repos/ncserny/betterprivacy-schild/releases/latest` | Nothing about you or your texts. GitHub sees your IP address and the time, as for any request. The desktop apps also name themselves and their version (`betterprivacy-schild/0.1.2`); the extension sends what your browser sends to any site |

The answer is the newest version's number. Nothing is downloaded or installed: if there is a newer version, you get a
link to the download page. None of the three checks for updates by itself.

With an account, these are made, all to BetterPrivacy:

| When | Request | What it contains |
|---|---|---|
| You choose "Sign in" | `betterprivacy.me/oauth/register`, then the sign-in page in your browser, then `betterprivacy.me/oauth/token` | The app's name and the address the answer comes back to; the one-time code from the sign-in |
| Once a day while connected, and when the free uses are used up | `api.betterprivacy.me/v1/usage` | Your sign-in or API key. The answer names your plan |
| When a sign-in has run out | `betterprivacy.me/oauth/token` | The renewal token from the sign-in |

BetterPrivacy sees these requests as it sees any other: with your IP address and the time. It does not learn what
you checked, how often, or in which app you pasted. If charging per use is switched on in a later version, that
version will send the number of details hidden, never the text, and this page will say so first.

The link "See where your data is public" in the extension's popup and "See plans" in the apps open betterprivacy.me
in your browser when you click them. "Download", shown after an update check found a newer version, opens the
releases page on github.com.

## Permissions

**Extension**

| Permission | Why |
|---|---|
| Read and change data on the listed AI chat sites | To hold a paste, read it and insert the hidden text |
| betterprivacy.me and api.betterprivacy.me | The account requests in the table above |
| Identity | To show BetterPrivacy's sign-in page and receive its answer |
| Storage | Settings, the counters and the sign-in |
| Offscreen | A hidden extension page that holds the model in memory |
| Scripting, declarativeNetRequestWithHostAccess | Only for the two all-sites switches below |
| All sites (optional, asked for when you switch one on) | "Tell sites not to sell or share my data" adds the `Sec-GPC: 1` header to requests and sets `navigator.globalPrivacyControl`; "Remove tracking codes from links" strips parameters such as `utm_source` and `fbclid` from addresses. Neither reads page content. |

**Mac app**

| Permission | Why |
|---|---|
| Notifications | To say what was hidden and offer "Restore Original" |
| Accessibility (only if you switch on "Paste right away") | To press ⌘V for you. The app does not read other apps' windows or your typing |

**Windows app:** none to grant. It reads the clipboard when you press the shortcut and, with "Paste right away",
presses Ctrl+V for you.

## What it does not protect

- Text you type instead of paste, and files, images and screenshots you attach.
- With the desktop apps: anything you paste with the ordinary shortcut instead of the app's.
- Personal data the model misses. It finds most names, addresses and numbers, not all: see the
  [accuracy figures and limits](https://github.com/ncserny/betterprivacy-tarnkappe#limits) of Tarnkappe.
- With the extension: anything outside the supported sites, and pastes after the month's free uses are used up
  (the notice says so each time).

You can check all of this in the source: `extension/src/content.js` (the paste), `extension/src/account.js` and
`core/src/account.rs` (every request to BetterPrivacy), `extension/src/update.js` and `core/src/update.rs` (the
update check), `mac/Sources/BetterPrivacy/Shield.swift` and `windows/src/app.rs` (the
clipboard), and `extension/static/manifest.json` (the extension's permissions).
