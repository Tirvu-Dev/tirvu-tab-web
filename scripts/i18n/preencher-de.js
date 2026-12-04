#!/usr/bin/env node
// Preenche EN/ES VAZIOS do i18n/traducoes.csv com a tradução de outro dicionário no mesmo
// formato (chave;pt;en;es;onde_aparece) quando a chave é o MESMO texto. Não mexe em tradução
// que já existe. Ordem dos arquivos = prioridade (o primeiro que tiver ganha).
//   node scripts/i18n/preencher-de.js <traducoes.csv do app> <traducoes.csv do ADM>
const path = require("path");
const { lerCsv, escreverCsv } = require("./csv");

const destino = path.resolve(__dirname, "..", "..", "i18n", "traducoes.csv");
const fontes = process.argv.slice(2).map((f) => {
  const mapa = new Map();
  for (const l of lerCsv(f)) if (l.chave && l.en && l.es) mapa.set(l.chave, l);
  return { f, mapa };
});
const linhas = lerCsv(destino);
const porFonte = {};
let vazias = 0;
for (const l of linhas) {
  if (l.en && l.es) continue;
  const achou = fontes.find((x) => x.mapa.has(l.chave));
  if (!achou) { vazias++; continue; }
  const r = achou.mapa.get(l.chave);
  if (!l.en) l.en = r.en;
  if (!l.es) l.es = r.es;
  porFonte[achou.f] = (porFonte[achou.f] || 0) + 1;
}
escreverCsv(destino, linhas);
for (const [f, n] of Object.entries(porFonte)) console.log(`${n} preenchida(s) de ${f}`);
console.log(`${vazias} ainda sem EN ou ES, de ${linhas.length}.`);
