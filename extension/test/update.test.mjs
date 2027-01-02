// "Check for updates": the same rules as the desktop apps (core/src/update.rs).
//   node --test test/update.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { LATEST, checkForUpdate, newer } from "../src/update.js";

test("a later version is newer, anything unreadable is not", () => {
  for (const [a, b] of [["0.1.2", "0.1.1"], ["v0.2.0", "0.1.9"], ["0.1.10", "0.1.9"], ["1.0", "0.9.9"], ["0.1.1.1", "0.1.1"]]) assert.ok(newer(a, b), `${a} > ${b}`);
  for (const [a, b] of [["0.1.1", "0.1.1"], ["0.1.0", "0.1.1"], ["0.1", "0.1.0"], ["0.2.0-beta", "0.1.1"], ["", "0.1.1"], ["latest", "0.1.1"], ["1..2", "0.1.1"]]) assert.ok(!newer(a, b), `${a} is not newer than ${b}`);
});

test("the check reads GitHub's answer and sends nothing about the person", async () => {
  const seen = [];
  const answer = (status, body) => async (url, options) => { seen.push([url, options]); return { ok: status === 200, json: async () => JSON.parse(body) }; };
  assert.deepEqual(await checkForUpdate("0.1.1", answer(200, '{"tag_name":"v0.1.2"}')), { ok: true, current: "0.1.1", latest: "0.1.2", newer: true });
  assert.deepEqual(await checkForUpdate("0.1.2", answer(200, '{"tag_name":"v0.1.2"}')), { ok: true, current: "0.1.2", latest: "0.1.2", newer: false });
  assert.deepEqual(await checkForUpdate("0.1.1", answer(403, "{}")), { ok: false, current: "0.1.1" });
  assert.deepEqual(await checkForUpdate("0.1.1", answer(200, '{"tag_name":"nightly"}')), { ok: false, current: "0.1.1" });
  assert.deepEqual(await checkForUpdate("0.1.1", answer(200, "<html>")), { ok: false, current: "0.1.1" });
  assert.deepEqual(await checkForUpdate("0.1.1", async () => { throw new Error("offline"); }), { ok: false, current: "0.1.1" });
  const [url, options] = seen[0];
  assert.equal(url, LATEST);
  assert.equal(options.credentials, "omit");
  assert.deepEqual(Object.keys(options.headers), ["Accept"]);
});
