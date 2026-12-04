#!/usr/bin/env node
/**
 * Compara as dependências do app (tirvu-app-tab/tirvutab/package.json) com as daqui, depois de
 * uma sincronização. O package.json deste projeto é PRÓPRIO (tem as bibliotecas de navegador e
 * não tem o patch-package dos módulos nativos), então a sincronização não o copia: este script
 * mostra o que o app ganhou, perdeu ou mudou de versão, para você decidir.
 *
 *   npm run sincronizar:deps [-- --de <pasta tirvutab>]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const iDe = args.indexOf("--de");
const ORIGEM = path.resolve(iDe >= 0 ? args[iDe + 1] : path.join(RAIZ, "..", "tirvu-app-tab", "tirvutab"));

/** Só existem aqui (navegador), ou só lá (nativo): não são diferença a corrigir. */
const SO_WEB = new Set(["@vladmandic/face-api", "onnxruntime-web", "jsqr", "@expo/metro-runtime", "@tensorflow/tfjs-tflite", "@tensorflow/tfjs-core"]);
const SO_NATIVO = new Set(["patch-package", "expo-build-properties"]);

const ler = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const app = ler(path.join(ORIGEM, "package.json"));
const web = ler(path.join(RAIZ, "package.json"));

let diferencas = 0;
for (const campo of ["dependencies", "devDependencies"]) {
  const a = app[campo] ?? {};
  const w = web[campo] ?? {};
  for (const [nome, versao] of Object.entries(a)) {
    if (SO_NATIVO.has(nome)) continue;
    const aqui = w[nome] ?? web.dependencies?.[nome] ?? web.devDependencies?.[nome];
    if (!aqui) {
      console.log(`+ ${nome}@${versao}  (o app tem, aqui não — ${campo})`);
      diferencas++;
    } else if (aqui !== versao) {
      console.log(`~ ${nome}: app ${versao} · web ${aqui}`);
      diferencas++;
    }
  }
  for (const nome of Object.keys(w)) {
    if (SO_WEB.has(nome) || a[nome] || app.dependencies?.[nome] || app.devDependencies?.[nome]) continue;
    console.log(`- ${nome}  (aqui tem, o app não — confira se ainda é usado)`);
    diferencas++;
  }
}
console.log(diferencas ? `\n${diferencas} diferença(s).` : "Dependências alinhadas com o app.");
