// Loads the detector in Node with onnxruntime-web (the same runtime as in the browser).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-web";
import { Detector } from "../src/tarnkappe/detector.js";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export async function loadDetector() {
  const a = (f) => readFileSync(join(ROOT, "assets", f));
  ort.env.wasm.numThreads = 1;
  const bin = a("vectors.bin");
  return Detector.create({
    ort,
    model: a("tagger.int8.onnx"),
    vectorsMeta: JSON.parse(a("vectors.json")),
    vectorsBuffer: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength),
    firstNames: a("first_names.txt").toString("utf-8"),
    thresholds: JSON.parse(a("thresholds.json")),
  });
}
