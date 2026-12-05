# What the extension does with your data

Short version: the text you paste is read on your device and goes nowhere else.

## Pasted text

- When you paste into a text box on one of the supported AI chat sites, the extension reads the pasted text to look
  for personal data. This happens inside your browser, with a model that is part of the extension.
- The text is not sent to BetterPrivacy or to anyone else, and it is not written to disk.
- The one exception is "Paste original": while the notice is on screen the extension holds the original text in
  memory so it can put it back, and for up to a minute after you press the button if it has to ask you to paste
  again.

## What is stored

In your browser's extension storage, and nowhere else:

- your settings (on or off, what to hide, the two all-sites switches); Chrome may sync these between your own
  devices if you use Chrome sync;
- one number: how many personal details have been hidden so far.

## Network requests

The extension makes none. The model files are inside the extension package; nothing is downloaded after installation.
There is no analytics, no error reporting and no account.

The link "See where your data is public" in the popup opens betterprivacy.me in a new tab when you click it.

## Permissions

| Permission | Why |
|---|---|
| Read and change data on the listed AI chat sites | To hold a paste, read it and insert the hidden text |
| Storage | Settings and the counter |
| Offscreen | A hidden extension page that holds the model in memory |
| Scripting, declarativeNetRequestWithHostAccess | Only for the two all-sites switches below |
| All sites (optional, asked for when you switch one on) | "Tell sites not to sell or share my data" adds the `Sec-GPC: 1` header to requests and sets `navigator.globalPrivacyControl`; "Remove tracking codes from links" strips parameters such as `utm_source` and `fbclid` from addresses. Neither reads page content. |

## What it does not protect

- Text you type instead of paste, and files, images and screenshots you attach.
- Personal data the model misses. It finds most names, addresses and numbers, not all: see the
  [accuracy figures and limits](https://github.com/ncserny/betterprivacy-tarnkappe#limits) of Tarnkappe.
- Anything outside the supported sites.

You can check all of this in the source: `src/content.js` (the paste), `src/offscreen.js` (the model),
`src/background.js` (the switches) and `static/manifest.json` (the permissions).
