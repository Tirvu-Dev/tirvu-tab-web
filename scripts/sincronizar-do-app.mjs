#!/usr/bin/env node
/**
 * Traz o código do coletor (tirvu-app-tab/tirvutab) para cá.
 *
 *   npm run sincronizar                       (procura ../tirvu-app-tab/tirvutab)
 *   npm run sincronizar -- --de <pasta>       (outra cópia do app)
 *   npm run sincronizar -- --conferir         (só lista o que mudaria)
 *
 * O tirvu-tab-web é o MESMO app rodando no navegador (Expo web / react-native-web). O código
 * de telas, regras, i18n e serviços vem do app, sem edição: o que é só da web mora em `web/`
 * (substitutos dos módulos nativos e sobreposições de arquivos do app), e o metro.config.js
 * troca um pelo outro na hora do build. Por isso a sincronização pode espelhar as pastas do app
 * inteiras.
 *
 * Regras:
 *  - copia só os arquivos VERSIONADOS no git do app (nada de node_modules, build, .env);
 *  - fica de fora o que é nativo ou do próprio projeto web (ver FORA e PROPRIOS);
 *  - arquivo que saiu do app sai daqui também — mas só os que vieram de uma sincronização
 *    anterior (lista em .sincronizado.json); nada de `web/` ou dos PROPRIOS é apagado nunca.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const iDe = args.indexOf("--de");
const ORIGEM = path.resolve(iDe >= 0 ? args[iDe + 1] : path.join(RAIZ, "..", "tirvu-app-tab", "tirvutab"));
const SO_CONFERIR = args.includes("--conferir");
const LISTA = path.join(RAIZ, ".sincronizado.json");

/** Do app, mas não serve no navegador (nativo, build Android/iOS, documentação pesada). */
const FORA = [
  /^android\//,
  /^ios\//,
  /^plugins\//,
  /^patches\//,
  /^modules\/[^/]+\/(android|ios)\//,
  /^modules\/[^/]+\/expo-module\.config\.json$/,
  /^json-api-.*\.txt$/,
  /^eas\.json$/,
  /^react-native\.config\.js$/,
];

/** Arquivos com versão própria aqui (o projeto web) — nunca sobrescritos. */
const PROPRIOS = new Set([
  "package.json",
  "package-lock.json",
  "metro.config.js",
  "app.config.js",
  ".gitignore",
  "README.md",
  "Dockerfile",
  ".dockerignore",
]);

const ehProprio = (rel) => PROPRIOS.has(rel) || rel.startsWith("web/") || rel.startsWith("scripts/web/");

if (!fs.existsSync(path.join(ORIGEM, "app.json"))) {
  console.error(`[sincronizar] não achei o app em ${ORIGEM} (passe --de <pasta tirvutab>)`);
  process.exit(1);
}

const versionados = execFileSync("git", ["ls-files", "-z"], { cwd: ORIGEM, encoding: "utf8", maxBuffer: 1 << 28 })
  .split("\0")
  .filter(Boolean)
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => !FORA.some((re) => re.test(f)) && !ehProprio(f))
  .filter((f) => fs.existsSync(path.join(ORIGEM, f)));

const anteriores = fs.existsSync(LISTA) ? JSON.parse(fs.readFileSync(LISTA, "utf8")).arquivos ?? [] : [];
const agora = new Set(versionados);

const iguais = (a, b) => {
  if (!fs.existsSync(b)) return false;
  const sa = fs.statSync(a);
  const sb = fs.statSync(b);
  return sa.size === sb.size && fs.readFileSync(a).equals(fs.readFileSync(b));
};

let novos = 0;
let alterados = 0;
let removidos = 0;
for (const rel of versionados) {
  const de = path.join(ORIGEM, rel);
  const para = path.join(RAIZ, rel);
  if (iguais(de, para)) continue;
  const existia = fs.existsSync(para);
  console.log(`${existia ? "~" : "+"} ${rel}`);
  existia ? alterados++ : novos++;
  if (!SO_CONFERIR) {
    fs.mkdirSync(path.dirname(para), { recursive: true });
    fs.copyFileSync(de, para);
  }
}
for (const rel of anteriores) {
  if (agora.has(rel) || ehProprio(rel)) continue;
  const alvo = path.join(RAIZ, rel);
  if (!fs.existsSync(alvo)) continue;
  console.log(`- ${rel}`);
  removidos++;
  if (!SO_CONFERIR) fs.rmSync(alvo);
}

let commit = "";
try {
  commit = execFileSync("git", ["log", "-1", "--format=%h %ad %s", "--date=short"], { cwd: ORIGEM, encoding: "utf8" }).trim();
} catch {}

if (!SO_CONFERIR) {
  fs.writeFileSync(
    LISTA,
    JSON.stringify({ origem: "tirvu-app-tab/tirvutab", commit, arquivos: [...agora].sort() }, null, 2) + "\n",
  );
}

console.log(
  `\n[sincronizar] ${SO_CONFERIR ? "(só conferência) " : ""}${novos} novo(s), ${alterados} alterado(s), ${removidos} removido(s)` +
    (commit ? ` — app em ${commit}` : ""),
);
if (!SO_CONFERIR && (novos || alterados)) {
  console.log("[sincronizar] package.json do app mudou? Confira as dependências com: npm run sincronizar:deps");
}
