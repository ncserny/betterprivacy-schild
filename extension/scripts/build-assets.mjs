// Fetches the Tarnkappe model files and converts the word vectors for the browser.
//
//   node scripts/build-assets.mjs            fetches the pinned Tarnkappe release into .tarnkappe/
//   TARNKAPPE_DIR=../tarnkappe node ...      uses an existing checkout
//
// Python reads vectors.npz and looks words up through its own string hash. JavaScript has no such hash and a Map of
// 1.8 million strings would need several hundred MB, so the words are stored here as sorted 53-bit hashes (hash.js)
// next to their row numbers. The float16 tables are copied unchanged.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { hash53 } from "../src/tarnkappe/hash.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "https://github.com/ncserny/betterprivacy-tarnkappe";
const COMMIT = "b583a086f3edfd505a067a2dcf8edb4c143b2e6b";   // v0.8.4
const OUT = join(ROOT, "assets");

let src = process.env.TARNKAPPE_DIR;
if (!src) {
  src = join(ROOT, ".tarnkappe");
  // Fetches exactly the pinned commit, so the build keeps working however far Tarnkappe moves on. It also repairs a
  // .tarnkappe/ folder left behind by an earlier, failed run.
  const git = (...args) => execFileSync("git", ["-C", src, ...args], { stdio: "inherit" });
  mkdirSync(src, { recursive: true });
  if (!existsSync(join(src, ".git"))) git("init", "-q");
  git("fetch", "-q", "--depth", "1", REPO, COMMIT);
  git("checkout", "-q", "--detach", COMMIT);
}
const model = join(src, "tarnkappe", "model");
mkdirSync(OUT, { recursive: true });
for (const f of ["tagger.int8.onnx", "first_names.txt", "thresholds.json"]) copyFileSync(join(model, f), join(OUT, f));
copyFileSync(join(model, "LICENSE"), join(OUT, "MODEL-LICENSE.txt"));   // CC BY-SA 4.0, for the weights
copyFileSync(join(src, "NOTICE"), join(OUT, "MODEL-NOTICE.txt"));        // training-data and word-vector credits

/** One array from a .npy file (little-endian, C order). */
function npy(buf) {
  const major = buf[6];
  const headerLen = major === 1 ? buf[8] | (buf[9] << 8) : new DataView(buf.buffer, buf.byteOffset).getUint32(8, true);
  const start = (major === 1 ? 10 : 12) + headerLen;
  const header = new TextDecoder().decode(buf.subarray(major === 1 ? 10 : 12, start));
  const descr = /'descr':\s*'([^']+)'/.exec(header)[1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(header)[1].split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  return { descr, shape, data: buf.subarray(start) };
}

const zip = unzipSync(new Uint8Array(readFileSync(join(model, "vectors.npz"))));
const get = (name) => npy(zip[name + ".npy"]);
const langs = new TextDecoder().decode(get("langs").data).split(",");
const meta = { format: 1, langs: [], bytes: 0 };
const chunks = [];
let offset = 0;
const push = (bytes) => {            // every block starts on an 8-byte boundary
  const pad = (8 - (offset % 8)) % 8;
  if (pad) { chunks.push(new Uint8Array(pad)); offset += pad; }
  const at = offset;
  chunks.push(bytes);
  offset += bytes.byteLength;
  return at;
};
for (const lang of langs) {
  const words = new TextDecoder().decode(get(`${lang}_words`).data).split("\n");
  const rowsNpy = get(`${lang}_rows`);
  if (rowsNpy.descr !== "<i4") throw new Error(`unexpected rows type ${rowsNpy.descr}`);
  const rows = new Int32Array(rowsNpy.data.slice().buffer);
  const table = get(`${lang}_table`);
  if (table.descr !== "<f2") throw new Error(`unexpected table type ${table.descr}`);
  if (words.length !== rows.length) throw new Error(`${lang}: ${words.length} words, ${rows.length} rows`);
  const order = Array.from(words.keys());
  const hashes = new Float64Array(words.length);
  for (let i = 0; i < words.length; i++) hashes[i] = hash53(words[i]);
  order.sort((a, b) => hashes[a] - hashes[b]);
  const keys = new Float64Array(words.length);
  const sortedRows = new Uint16Array(words.length);
  let collisions = 0;
  order.forEach((k, i) => {
    keys[i] = hashes[k];
    sortedRows[i] = rows[k];
    if (rows[k] > 65535) throw new Error("row number does not fit 16 bits");
    if (i && keys[i] === keys[i - 1]) collisions++;
  });
  meta.langs.push({
    lang, words: words.length, tableRows: table.shape[0], dim: table.shape[1],
    keys: push(new Uint8Array(keys.buffer)),
    rows: push(new Uint8Array(sortedRows.buffer)),
    table: push(table.data),
  });
  console.log(`${lang}: ${words.length} words, table ${table.shape.join("x")}, ${collisions} hash collisions`);
}
meta.bytes = offset;
const out = new Uint8Array(offset);
let at = 0;
for (const c of chunks) { out.set(c, at); at += c.byteLength; }
writeFileSync(join(OUT, "vectors.bin"), out);
writeFileSync(join(OUT, "vectors.json"), JSON.stringify(meta));
console.log(`assets/vectors.bin: ${(offset / 1e6).toFixed(1)} MB`);
