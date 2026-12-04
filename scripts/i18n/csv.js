// Leitura e escrita do i18n/traducoes.csv (separador ";", aspas como no Excel).
// Mesmo formato do traducoes.csv do ADM: chave;pt;en;es;onde_aparece
const fs = require("fs");

const COLUNAS = ["chave", "pt", "en", "es", "onde_aparece"];

function lerCsv(caminho) {
  const texto = fs.readFileSync(caminho, "utf8").replace(/^﻿/, "");
  const linhas = [];
  let campo = "";
  let linha = [];
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ";") {
      linha.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && texto[i + 1] === "\n") i++;
      linha.push(campo);
      campo = "";
      if (linha.some((x) => x !== "")) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  if (campo !== "" || linha.length) {
    linha.push(campo);
    if (linha.some((x) => x !== "")) linhas.push(linha);
  }
  const [cab, ...resto] = linhas;
  // Quebra de linha dentro de um campo é sempre \n: no Windows o git devolve o CSV com CRLF e a
  // chave "PREPARANDO\r\nREGISTRO" deixaria de bater com a do código ("PREPARANDO\nREGISTRO").
  return resto.map((l) => Object.fromEntries(cab.map((k, i) => [k, (l[i] ?? "").replace(/\r\n/g, "\n")])));
}

function campoCsv(v) {
  const s = String(v ?? "");
  return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function escreverCsv(caminho, registros) {
  const corpo = registros
    .map((r) => COLUNAS.map((k) => campoCsv(r[k])).join(";"))
    .join("\n");
  fs.writeFileSync(caminho, "﻿" + COLUNAS.join(";") + "\n" + corpo + (corpo ? "\n" : ""), "utf8");
}

module.exports = { lerCsv, escreverCsv, COLUNAS };
