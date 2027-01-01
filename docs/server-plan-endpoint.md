# What Schild needs from BetterPrivacy's API

The Chrome extension and the Mac and Windows apps let a person sign in to BetterPrivacy so that a paid plan lifts
the free monthly limit. Sign-in works against the real service. Reading the plan afterwards does not, because no
endpoint that accepts a sign-in token returns it. This page says what the server has to do. The apps then work as
they are.

## Status

Written, not yet merged or deployed (1 January 2027):

- Website: [ncserny/privacy-guard-one#218](https://github.com/ncserny/privacy-guard-one/pull/218) adds
  `GET betterprivacy.me/oauth/plan`. Merge first.
- API: [ncserny/betterprivacy-api#20](https://github.com/ncserny/betterprivacy-api/pull/20) makes `/v1/usage`
  accept a sign-in token and ask the website.

Decided: only a recurring paid plan unlocks Schild. Today that is a paid developer API plan, reported by its own
name; everything else is `free`. The privacy scan's Full report is a one-time purchase and does not count.

Still open: the extension cannot sign in. The website accepts an https redirect only for its list of trusted
assistant hosts, so `https://<extension id>.chromiumapp.org/callback` is refused when the extension registers. It
needs a fixed extension ID (a `key` in the manifest, or the Chrome Web Store ID) and that one address added to the
website's allowlist. The API-key route works for the extension without it.

## What was observed (1 January 2027, against the live service)

| Step | Result |
|---|---|
| `POST betterprivacy.me/oauth/register` with a loopback redirect (`http://127.0.0.1:<port>/callback`) | Works |
| `betterprivacy.me/oauth/authorize`, code with PKCE (S256), scope `account` | Works |
| `POST betterprivacy.me/oauth/token` | Works: an opaque access token (about 2,100 characters, not a JWT), valid one hour, with a refresh token |
| `GET api.betterprivacy.me/v1/usage` with that token | **401**, `WWW-Authenticate: Bearer` |
| `POST betterprivacy.me/mcp/account` with that token | Accepted |

The token is issued for the resource `https://betterprivacy.me/mcp/account`. The API only knows project API keys.

## The change

**`GET https://api.betterprivacy.me/v1/usage` accepts an access token from `betterprivacy.me/oauth/token`** in the
same place it accepts an API key today:

    Authorization: Bearer <access token>

and answers for the account the token belongs to.

### Answer

`200` with JSON. The apps read two fields and ignore the rest, so today's body can stay as it is:

    { "plan": "pro", "active": true, ... }

| Field | Type | How the apps use it |
|---|---|---|
| `plan` | string | Shown to the person. Anything other than `free` (any case) or an empty string counts as paid |
| `active` | boolean | `false` means not paid, whatever the plan. Missing counts as `true` |

### Status codes

The apps act on the status, so these matter more than the body.

| Status | Meaning for the app | When the server should send it |
|---|---|---|
| `200` | Plan read | The token is valid, **including for an account that has no API project or no plan at all**: answer `"plan": "free"`. A `401` or `404` here would sign the person out |
| `400`, `401`, `403` | The sign-in is no longer accepted. The app renews the token once; if that fails too, it forgets the sign-in and says "sign in again" | Only for a token that is invalid, expired or revoked |
| `429`, `5xx` | BetterPrivacy cannot be reached. Nothing changes; a plan confirmed earlier keeps working for seven days | Overload, maintenance |
| anything else | Ignored; nothing changes | |

### How often it is called

- Once a day per installed app or browser while signed in.
- Once right after sign-in.
- Each time a person tries to use the app while the free uses are used up and the last answer was "not paid". This
  can be several times in a minute.

So the call should be cheap and should **not count against the account's request quota**.

### What it must not need

- No CORS headers: the extension calls from its service worker with host permission, the apps are not browsers.
- No cookies.

## Decisions for BetterPrivacy

1. **Which plan unlocks Schild.** The account endpoint's overview reports the plan of the privacy-scan product;
   `/v1/usage` reports the developer API plan. The apps take whatever `/v1/usage` says. If these are different plans,
   decide which one a Schild user pays for, and let `/v1/usage` report that one for sign-in tokens.
2. **Whether the plan name should decide "paid".** "Everything except `free`" is a guess on the apps' side. If that
   is wrong for some plan, the cleaner contract is an explicit field, for example `"schild": true`. The apps would
   need a small change to read it.

## Recommended, not required

- **A narrower scope.** The apps ask for the scope `account`, the only one on offer. A token with it can also call
  the account endpoint's tools, including ones that start a scan or change a finding's status. The apps need none
  of that. A scope such as `plan`, accepted by `/v1/usage` and refused by `/mcp/account`, would mean a token taken
  from someone's machine can read a plan name and nothing else. App change: the scope string, in
  `core/src/account.rs` and `extension/src/account.js`.
- **Loopback redirects on any port** (RFC 8252, section 7.3). The desktop apps listen on a port the system picks,
  so today they register a new client at every sign-in, and unused clients pile up on the server. If a client
  registered with `http://127.0.0.1/callback` were accepted on any port, the apps could register once and keep the
  client. Alternatively, clean up clients that never completed a sign-in.
- **A name people recognise on the consent page.** The apps register as "BetterPrivacy for Mac",
  "BetterPrivacy for Windows" and "BetterPrivacy for Chrome".

## Later: charging per hit

Not needed now. When it comes, the apps have one place each to call from (`report_hit` in `core/src/account.rs`,
`reportHit` in `extension/src/account.js`). A shape that fits them:

    POST https://api.betterprivacy.me/v1/schild/hits
    Authorization: Bearer <access token or API key>
    { "details": 4, "app": "mac" }

`details` is the number of personal details hidden in one text. The text itself is never sent. Open questions for
then: what one hit costs, what happens offline (the apps would have to queue counts), and whether a failed report
blocks the next use.

## How to check it

With a token from a real sign-in:

    curl -i https://api.betterprivacy.me/v1/usage -H "Authorization: Bearer $TOKEN"
    # 200, a JSON body with "plan"

    curl -i https://api.betterprivacy.me/v1/usage -H "Authorization: Bearer not-a-token"
    # 401

Then, in the Mac app: Sign In… in the menu bar window. The Account section should show the plan, and for a paid
one "no monthly limit". Signing in with an account that has never used the API should show the free allowance, not
"sign in again".

Not yet tried against the live service: the extension's sign-in (its redirect is
`https://<extension id>.chromiumapp.org/callback`) and the API-key route in any of the three.
