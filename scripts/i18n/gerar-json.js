#!/usr/bin/env node
// Gera i18n/{pt,en,es}.json a partir de i18n/traducoes.csv (a única fonte editável).
//   node scripts/i18n/gerar-json.js
// - en.json / es.json: a tradução de cada chave (tradução vazia = o app mostra o português; avisa).
// - pt.json: SÓ as chaves cujo texto em português é diferente da chave (chave de contexto,
//   ex.: "Ponto (mapa)" → "Ponto"). Nas outras, T() devolve a própria chave.
// - Variáveis ({nome}, {n}) têm que aparecer igual nos três idiomas.
// Sai com erro (1) se houver aviso.
const fs = require("fs");
const path = require("path");
const { lerCsv } = require("./csv");

const RAIZ = path.resolve(__dirname, "..", "..");
const CSV = path.join(RAIZ, "i18n", "traducoes.csv");
const IDIOMAS = ["pt", "en", "es"];

function variaveis(texto) {
  const semRamos = texto.replace(/\b(?:zero|one|two|few|many|other|=\d+)\s*\{[^{}]*\}/g, "");
  const s = new Set();
  for (const m of semRamos.matchAll(/\{(\w+)\}/g)) s.add(m[1]);
  for (const m of texto.matchAll(/\{(\w+),\s*plural,/g)) s.add(m[1]);
  return [...s].sort().join(",");
}

const avisos = [];
const dados = { pt: {}, en: {}, es: {} };
const vistas = new Set();

lerCsv(CSV).forEach((linha, i) => {
  const n = i + 2;
  const chave = (linha.chave || "").trim();
  if (!chave) return avisos.push(`linha ${n}: chave vazia`);
  if (vistas.has(chave)) return avisos.push(`linha ${n}: chave duplicada "${chave}"`);
  vistas.add(chave);
  const varsChave = variaveis(chave);
  for (const lang of IDIOMAS) {
    const valor = (linha[lang] || "").trim() || (lang === "pt" ? chave : "");
    if (!valor) {
      avisos.push(`linha ${n}: sem tradução em "${lang}": ${chave}`);
      continue;
    }
    if (variaveis(valor) !== varsChave)
      avisos.push(`linha ${n}: variáveis diferentes em "${lang}": ${chave}`);
    if (lang !== "pt" || valor !== chave) dados[lang][chave] = valor;
  }
});

for (const lang of IDIOMAS) {
  const ordenado = Object.fromEntries(
    Object.entries(dados[lang]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  fs.writeFileSync(
    path.join(RAIZ, "i18n", `${lang}.json`),
    JSON.stringify(ordenado, null, 2) + "\n",
    "utf8",
  );
  console.log(`${lang}.json: ${Object.keys(ordenado).length} entradas`);
}

if (avisos.length) {
  console.log("\nAvisos:");
  avisos.forEach((a) => console.log("  - " + a));
  process.exit(1);
}
console.log("\nOK, sem avisos.");
