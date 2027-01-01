// The free monthly allowance: the same rules as the desktop apps (core/src/account.rs).
//   node --test test/account.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FREE_PER_MONTH, GRACE_MS, RECHECK_MS, count, disconnected, period, status, withPlan } from "../src/account.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JAN = Date.UTC(2027, 0, 1), DAY = 86_400_000;

test("the allowance runs out and comes back next month", () => {
  let s = {};
  assert.deepEqual(status(s, JAN), { gate: "free", left: FREE_PER_MONTH, used: 0, free: FREE_PER_MONTH, plan: "", stale: true });
  for (let i = 0; i < FREE_PER_MONTH - 1; i++) s = count(s, JAN);
  assert.equal(status(s, JAN).left, 1);
  s = count(s, JAN + DAY);
  assert.equal(status(s, JAN + 30 * DAY).gate, "limit");
  assert.equal(status(s, JAN + 31 * DAY).gate, "free");
  s = count(s, JAN + 31 * DAY);
  assert.deepEqual([s.period, s.used], ["2027-02", 1]);
  assert.equal(period(JAN - 1), "2026-12");
});

test("a paid plan has no limit until the grace period ends", () => {
  let s = { period: "2027-01", used: FREE_PER_MONTH };
  s = withPlan(s, { plan: "pro", active: true }, JAN);
  assert.equal(status(s, JAN + 3_600_000).gate, "paid");
  assert.equal(status(s, JAN + 3_600_000).stale, false);
  assert.equal(status(s, JAN + RECHECK_MS).stale, true);
  assert.equal(status(s, JAN + GRACE_MS).gate, "limit");
  assert.equal(status(disconnected(s), JAN).gate, "limit");
  assert.equal(disconnected(s).used, FREE_PER_MONTH, "signing out keeps this month's count");
  for (const usage of [{ plan: "free", active: true }, { plan: "Free" }, { plan: "pro", active: false }, { plan: "" }, null]) {
    assert.equal(withPlan(s, usage, JAN).paid, false, JSON.stringify(usage));
  }
});

test("the numbers are the ones the desktop apps use", () => {
  const rust = readFileSync(join(ROOT, "..", "core", "src", "account.rs"), "utf-8");
  const number = (name) => Number(new RegExp(`pub const ${name}: \\w+ = ([^;]+);`).exec(rust)[1].split("*").reduce((a, b) => a * Number(b), 1));
  assert.equal(number("FREE_PER_MONTH"), FREE_PER_MONTH);
  assert.equal(number("RECHECK_SECS") * 1000, RECHECK_MS);
  assert.equal(number("GRACE_SECS") * 1000, GRACE_MS);
});
