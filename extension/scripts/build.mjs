// Builds the unpacked extension into dist/ (load it at chrome://extensions with "Load unpacked").
//   node scripts/build.mjs          the extension as shipped
//   node scripts/build.mjs --test   dist-test/, which also runs on http://127.0.0.1 for test/e2e.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const testBuild = process.argv.includes("--test");
const OUT = join(ROOT, testBuild ? "dist-test" : "dist");
if (!existsSync(join(ROOT, "assets", "vectors.bin"))) {
  console.error("Model files are missing. Run `npm run assets` first.");
  process.exit(1);
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const common = { bundle: true, minify: !testBuild, target: "chrome116", logLevel: "warning", legalComments: "none" };
await build({ ...common, entryPoints: { background: join(ROOT, "src/background.js"), offscreen: join(ROOT, "src/offscreen.js"), popup: join(ROOT, "src/ui/popup.js") }, outdir: OUT, format: "esm" });
await build({ ...common, entryPoints: { content: join(ROOT, "src/content.js") }, outdir: OUT, format: "iife" });

cpSync(join(ROOT, "static"), OUT, { recursive: true });
cpSync(join(ROOT, "assets"), join(OUT, "assets"), { recursive: true });
for (const f of ["src/offscreen.html", "src/ui/popup.html", "src/ui/popup.css", "src/gpc.js"]) cpSync(join(ROOT, f), join(OUT, f.split("/").at(-1)));
// licences travel with the extension: Apache 2.0 for the code, MIT for the bundled libraries, CC BY-SA 4.0 for the
// model weights (in assets/)
for (const f of ["../LICENSE", "../NOTICE", "THIRD-PARTY-LICENSES.txt"]) cpSync(join(ROOT, f), join(OUT, f.includes(".txt") ? f : f.slice(3) + ".txt"));
// the ONNX runtime's WebAssembly binary and its loader, which the runtime imports from ort/ at start
mkdirSync(join(OUT, "ort"));
for (const f of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
  cpSync(join(ROOT, "node_modules/onnxruntime-web/dist", f), join(OUT, "ort", f));
}

const manifest = JSON.parse(readFileSync(join(OUT, "manifest.json"), "utf-8"));
manifest.version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")).version;
if (testBuild) {
  manifest.content_scripts[0].matches.push("http://127.0.0.1/*");
  manifest.host_permissions = ["<all_urls>"];     // so the test can switch the all-sites extras on without Chrome's prompt
}
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`built ${OUT}`);
