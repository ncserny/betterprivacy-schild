// The JavaScript port must find what the Python Tarnkappe finds. test/fixtures/expected.json holds the Python
// results (scripts/make_fixtures.py); run `npm run assets` first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Detector, VERSION } from "../src/tarnkappe/detector.js";
import { featurize, tokenize } from "../src/tarnkappe/features.js";
import { Vectors } from "../src/tarnkappe/vectors.js";
import { hash53 } from "../src/tarnkappe/hash.js";
import { capitalize } from "../src/tarnkappe/pyre.js";
import { ROOT, loadDetector } from "./load.mjs";

const expected = JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "expected.json"), "utf-8"));
const detector = await loadDetector();
// Python counts characters, JavaScript UTF-16 units: offsets only compare in texts without characters above U+FFFF.
const astral = (s) => /[\u{10000}-\u{10FFFF}]/u.test(s);

test("patterns and fixtures are from the same Tarnkappe version", () => {
  assert.equal(VERSION, expected.version);
});

test("tokens, hashed word ids and word-vector rows match Python", () => {
  for (const c of expected.cases) {
    const toks = tokenize(c.text).map((t) => t[0]);
    assert.deepEqual(toks, c.tokens);
    assert.deepEqual(Array.from(featurize(toks).words, Number), c.words);
    const rows = toks.map((t) => detector.vectors.langs.map((lang) => {
      for (const key of [hash53(t), hash53(t.toLowerCase()), hash53(capitalize(t))]) {
        const row = Vectors.row(lang, key);
        if (row) return row;
      }
      return 0;
    }));
    assert.deepEqual(rows, c.vector_rows);
  }
});

test("detections match Python", async () => {
  let entities = 0, differing = [];
  for (const c of expected.cases) {
    const got = await detector.detect(c.text);
    const offsets = !astral(c.text);
    const key = (e) => `${e.type}|${e.text}|${e.source}` + (offsets ? `|${e.start}-${e.end}` : "");
    const want = c.entities.map(key), have = got.map(key);
    entities += want.length;
    if (JSON.stringify(want) !== JSON.stringify(have)) {
      differing.push({ text: c.text.slice(0, 80), missing: want.filter((k) => !have.includes(k)), extra: have.filter((k) => !want.includes(k)) });
    } else {
      assert.equal(Detector.redact(c.text, got), c.redacted);
    }
  }
  console.log(`${expected.cases.length} texts, ${entities} entities`);
  assert.deepEqual(differing, []);
});
