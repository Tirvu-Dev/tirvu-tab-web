#!/usr/bin/env node
/**
 * Copia as bibliotecas de navegador (e seus WASM/pesos) de node_modules para public/vendor/,
 * que o build web serve como estão. Roda no postinstall (e portanto no `npm ci` do Docker).
 *
 * Elas são carregadas por <script> em tempo de execução (web/shims/carregar.ts), FORA do Metro:
 * o ONNX Runtime e o tfjs-tflite buscam os próprios .wasm/.mjs por import dinâmico de URL, o
 * que o empacotador não sabe resolver — e o tab web do portal já roda o ORT exatamente assim.
 *
 *   public/vendor/ort/       onnxruntime-web (ArcFace w600k_mbf, o motor de identidade)
 *   public/vendor/face-api/  @vladmandic/face-api + pesos (detector + 68 pontos)
 *   public/vendor/tfjs/      tfjs-core + backend-cpu + tfjs-tflite e o WASM do TFLite
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NM = path.join(RAIZ, "node_modules");
const VENDOR = path.join(RAIZ, "public", "vendor");

const copias = [
  ["onnxruntime-web/dist/ort.wasm.min.js", "ort/ort.wasm.min.js"],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", "ort/ort-wasm-simd-threaded.mjs"],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "ort/ort-wasm-simd-threaded.wasm"],

  ["@vladmandic/face-api/dist/face-api.js", "face-api/face-api.js"],
  ["@vladmandic/face-api/model/tiny_face_detector_model-weights_manifest.json", "face-api/model/tiny_face_detector_model-weights_manifest.json"],
  ["@vladmandic/face-api/model/tiny_face_detector_model.bin", "face-api/model/tiny_face_detector_model.bin"],
  ["@vladmandic/face-api/model/face_landmark_68_model-weights_manifest.json", "face-api/model/face_landmark_68_model-weights_manifest.json"],
  ["@vladmandic/face-api/model/face_landmark_68_model.bin", "face-api/model/face_landmark_68_model.bin"],

  ["@tensorflow/tfjs-core/dist/tf-core.min.js", "tfjs/tf-core.min.js"],
  ["@tensorflow/tfjs-backend-cpu/dist/tf-backend-cpu.min.js", "tfjs/tf-backend-cpu.min.js"],
  ["@tensorflow/tfjs-tflite/dist/tf-tflite.min.js", "tfjs/tf-tflite.min.js"],
];

let copiados = 0;
const faltando = [];
for (const [de, para] of copias) {
  const origem = path.join(NM, de);
  if (!fs.existsSync(origem)) {
    faltando.push(de);
    continue;
  }
  const destino = path.join(VENDOR, para);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.copyFileSync(origem, destino);
  copiados++;
}

// WASM do TFLite: a pasta inteira (o tfjs-tflite escolhe simd/threaded em tempo de execução).
const wasmTflite = path.join(NM, "@tensorflow/tfjs-tflite/wasm");
if (fs.existsSync(wasmTflite)) {
  const destino = path.join(VENDOR, "tfjs", "wasm");
  fs.mkdirSync(destino, { recursive: true });
  for (const f of fs.readdirSync(wasmTflite)) {
    fs.copyFileSync(path.join(wasmTflite, f), path.join(destino, f));
    copiados++;
  }
} else {
  faltando.push("@tensorflow/tfjs-tflite/wasm");
}

console.log(`[vendor] ${copiados} arquivo(s) em public/vendor`);
if (faltando.length) {
  console.warn(`[vendor] não encontrados (rode npm install): ${faltando.join(", ")}`);
}
