// The page that holds the Tarnkappe model. A service worker is stopped after 30 seconds without work and would
// reload 70 MB each time, so the model lives in this hidden extension page instead. Text arrives from the service
// worker, is read here, and only the positions of what was found go back. Nothing is sent anywhere.
import * as ort from "onnxruntime-web/wasm";
import { Detector, VERSION } from "./tarnkappe/detector.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = chrome.runtime.getURL("ort/");

const asset = (name) => fetch(chrome.runtime.getURL(`assets/${name}`));
let ready = null;
function load() {
  ready ||= (async () => {
    const [model, meta, vectors, names, thresholds] = await Promise.all([
      asset("tagger.int8.onnx").then((r) => r.arrayBuffer()),
      asset("vectors.json").then((r) => r.json()),
      asset("vectors.bin").then((r) => r.arrayBuffer()),
      asset("first_names.txt").then((r) => r.text()),
      asset("thresholds.json").then((r) => r.json()),
    ]);
    return Detector.create({ ort, model: new Uint8Array(model), vectorsMeta: meta, vectorsBuffer: vectors, firstNames: names, thresholds });
  })();
  ready.catch(() => { ready = null; });
  return ready;
}

let queue = Promise.resolve();     // one text at a time: the ONNX session is not re-entrant
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.target !== "offscreen") return;
  if (msg.type === "warm") {
    load().then(() => respond({ ok: true, version: VERSION }), (e) => respond({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === "detect") {
    queue = queue.then(async () => {
      try {
        const detector = await load();
        const started = performance.now();
        const entities = await detector.detect(msg.text);
        respond({ ok: true, version: VERSION, ms: Math.round(performance.now() - started),
          entities: entities.map(({ type, start, end }) => ({ type, start, end })) });
      } catch (e) {
        respond({ ok: false, error: String(e?.message || e) });
      }
    });
    return true;
  }
});
load();
