// Loads the built extension (dist-test/) in Chromium and pastes into a local test page.
//   npm run test:e2e
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(ROOT, "dist-test");
const shots = process.env.SHOTS;      // a directory for screenshots, optional

const requests = [];                  // what the server was sent, to check the all-sites extras
const server = createServer((req, res) => {
  requests.push({ url: req.url, gpc: req.headers["sec-gpc"] });
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(readFileSync(join(ROOT, "test/pages/index.html")));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "bp-ext-")), {
  channel: "chromium",
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 900, height: 800 },
  deviceScaleFactor: shots ? 2 : 1,
});
const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
const extensionId = new URL(worker.url()).host;
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });

const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(origin);

const PASTE = "Hi, I am Laura Becker from Hamburg. Call me on +49 171 3920045 or write to laura.becker@nordwind.de. Ask Laura Becker.";
const SECRETS = ["Laura", "Becker", "3920045", "nordwind.de"];
const copy = (text) => page.evaluate((t) => navigator.clipboard.writeText(t), text);
const paste = async (selector) => { await page.click(selector); await page.keyboard.press("ControlOrMeta+V"); };
const notice = () => page.evaluate(() => document.querySelector("[data-betterprivacy]")?.shadowRoot.querySelector(".msg")?.textContent ?? null);
const hasNoSecrets = (s) => SECRETS.every((x) => !s.includes(x));
let step = 0;
const ok = (name) => console.log(`ok ${++step} - ${name}`);

// 1. textarea
await copy(PASTE);
const t0 = Date.now();
await paste("#ta");
await page.waitForFunction(() => document.getElementById("ta").value.includes("[FIRST_NAME_1]"), null, { timeout: 30000 });
const firstPasteMs = Date.now() - t0;
let value = await page.inputValue("#ta");
assert.ok(hasNoSecrets(value), value);
assert.ok(value.includes("from Hamburg"), "cities stay by default");
assert.equal(value.split("[LAST_NAME_1]").length, 3, "the same name gets the same placeholder");
assert.match(await notice(), /6 personal details hidden/);
if (shots) await page.screenshot({ path: join(shots, "paste-notice.png") });
ok(`textarea paste is hidden (first paste, model loading included: ${firstPasteMs} ms): ${value}`);

// 2. undo
await page.evaluate(() => document.querySelector("[data-betterprivacy]").shadowRoot.querySelector("button").click());
await page.waitForFunction((t) => document.getElementById("ta").value === t, PASTE);
ok("'Paste original' puts the original text back");

// 3. plain contenteditable
await copy(PASTE);
const t1 = Date.now();
await paste("#plain");
await page.waitForFunction(() => document.getElementById("plain").innerText.includes("[EMAIL_1]"));
const warmPasteMs = Date.now() - t1;
assert.ok(hasNoSecrets(await page.innerText("#plain")));
ok(`plain editable paste is hidden (${warmPasteMs} ms)`);

// 4. undo in a contenteditable
await page.evaluate(() => document.querySelector("[data-betterprivacy]").shadowRoot.querySelector("button").click());
await page.waitForFunction((t) => document.getElementById("plain").innerText.trim() === t, PASTE);
ok("'Paste original' works in an editable element");

// 5. an editor with its own paste handler; the page's scripts must never see the original
await page.evaluate(() => { window.seen = []; });
await copy(PASTE);
await paste("#editor");
await page.waitForFunction(() => document.getElementById("editor").innerText.includes("[PHONE_1]"));
const seen = await page.evaluate(() => window.seen);
assert.equal(seen.length, 1);
assert.ok(hasNoSecrets(seen[0]), seen[0]);
ok("an editor that handles pastes itself receives only the hidden text");

// 6. text without personal data passes unchanged, with no notice
await page.evaluate(() => { document.getElementById("ta").value = ""; document.querySelector("[data-betterprivacy]")?.remove(); });
const plainText = "The quarterly report shows a 12% increase in revenue.\nThe new version ships in March.";
await copy(plainText);
await paste("#ta");
await page.waitForFunction((t) => document.getElementById("ta").value === t, plainText);
assert.equal(await notice(), null);
ok("text without personal data is pasted unchanged");

// 7. sign-in fields are left alone
await copy("laura.becker@nordwind.de");
await paste("#login");
await page.waitForFunction(() => document.getElementById("login").value === "laura.becker@nordwind.de");
ok("an <input> keeps what is pasted into it");

// 7b. the free monthly allowance: three pastes were counted; once it is used up a paste goes through unchanged and
// the notice points to the extension's menu (sign-in is switched off); afterwards the count is put back so the checks below see a fresh month
const month = new Date().toISOString().slice(0, 7);
const stored = () => worker.evaluate(() => chrome.storage.local.get("account").then((s) => s.account));
assert.deepEqual([(await stored()).period, (await stored()).used], [month, 3]);
await worker.evaluate((period) => chrome.storage.local.set({ account: { period, used: 100, plan: "", paid: false, checked: 0 } }), month);
await page.evaluate(() => { document.getElementById("ta").value = ""; document.querySelector("[data-betterprivacy]")?.remove(); });
await copy(PASTE);
await paste("#ta");
await page.waitForFunction((t) => document.getElementById("ta").value === t, PASTE);
assert.match(await notice(), /free uses are used up.*in the extension's menu/);
assert.deepEqual(await page.evaluate(() => [...document.querySelector("[data-betterprivacy]").shadowRoot.querySelectorAll("button")].map((b) => b.textContent)), ["×"], "no sign-in button, only close");
assert.equal((await stored()).used, 100);
await worker.evaluate((period) => chrome.storage.local.set({ account: { period, used: 3, plan: "", paid: false, checked: 0 } }), month);
await page.evaluate(() => { document.getElementById("ta").value = ""; document.querySelector("[data-betterprivacy]")?.remove(); });
ok("when the free allowance is used up the paste is left unchanged and the notice says where to connect a plan");

// 8. popup: try-it box, then switch the extension off
const popup = await context.newPage();
popup.on("pageerror", (e) => errors.push(String(e)));
await popup.setViewportSize({ width: 360, height: 760 });
await popup.goto(`chrome-extension://${extensionId}/popup.html`);
await popup.fill("#try-in", "Dear Dr. Schneider, my IBAN is DE89 3704 0044 0532 0130 00 and I live at Lindenstraße 12, 50674 Köln.");
await popup.click("#try-run");
await popup.waitForSelector("#try-out:not([hidden])");
const tried = await popup.textContent("#try-out");
assert.match(tried, /\[IBAN_1\]/);
assert.match(tried, /\[STREET_1\], \[ZIP_1\] Köln/);
assert.match(await popup.textContent("#stat"), /^6 /);
assert.equal(await popup.textContent("#allowance"), "97 of 100 free uses left this month", "the try-it box is free");
assert.ok(!(await popup.isVisible("#sign-in")), "sign-in is not offered while the website refuses the extension's redirect");
assert.ok(await popup.isVisible("#key-toggle") && !(await popup.isVisible("#sign-out")));
if (shots) await popup.screenshot({ path: join(shots, "popup.png"), fullPage: true });
ok(`popup try-it box: ${tried}`);

await popup.uncheck("#enabled");
await page.bringToFront();
await page.evaluate(() => { document.getElementById("ta").value = ""; });
await copy(PASTE);
await page.waitForTimeout(300);
await paste("#ta");
await page.waitForFunction((t) => document.getElementById("ta").value === t, PASTE);
ok("switched off: pastes are not changed");

// 10. the all-sites extras
await popup.bringToFront();
await popup.check("#gpc");
await popup.check("#links");
await popup.waitForFunction(() => document.getElementById("gpc").checked && document.getElementById("links").checked);
await page.waitForTimeout(300);
requests.length = 0;
await page.goto(`${origin}/?utm_source=newsletter&id=7&fbclid=abc123`);
assert.equal(new URL(page.url()).search, "?id=7");
assert.equal(requests.at(-1).gpc, "1");
assert.equal(await page.evaluate(() => navigator.globalPrivacyControl), true);
ok("Global Privacy Control is sent and tracking codes are removed from links");

await popup.uncheck("#gpc");
await popup.uncheck("#links");
await page.waitForTimeout(300);
requests.length = 0;
await page.goto(`${origin}/?utm_source=newsletter&id=7`);
assert.equal(new URL(page.url()).search, "?utm_source=newsletter&id=7");
assert.equal(requests.at(-1).gpc, undefined);
ok("both extras switch off again");

const { version } = JSON.parse(readFileSync(join(ROOT, "static/manifest.json"), "utf8"));
// 13. check for updates: one request, only on a click, answered here in place of GitHub
const asked = [];
await popup.route("https://api.github.com/**", (route) => {
  asked.push(route.request().url());
  route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ tag_name: asked.length === 1 ? "v99.0.0" : `v${version}` }) });
});
await popup.bringToFront();
assert.equal(asked.length, 0, "no update check before the click");
await popup.click("#update-check");
await popup.waitForSelector("#update-link:not([hidden])");
assert.equal(await popup.textContent("#update-note"), `Version 99.0.0 is available. You have ${version}.`);
assert.equal(await popup.getAttribute("#update-link", "href"), "https://github.com/ncserny/betterprivacy-schild/releases/latest");
await popup.click("#update-check");
await popup.waitForFunction(() => !document.getElementById("update-check").disabled);
assert.equal(await popup.textContent("#update-note"), `You have the newest version (${version}).`);
assert.deepEqual(asked, Array(2).fill("https://api.github.com/repos/ncserny/betterprivacy-schild/releases/latest"));
ok("check for updates: a newer version gets a download link, the same version does not");

assert.deepEqual(errors, []);
await context.close();
server.close();
console.log(`# ${step} checks passed`);
