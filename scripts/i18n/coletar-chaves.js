#!/usr/bin/env node
// Junta no i18n/traducoes.csv as chaves usadas no código (T/TJ/TC com texto fixo) que ainda
// não estão lá, com a coluna onde_aparece. Chave que some do código NÃO é apagada (pode ser
// usada por TM, que recebe o texto pronto do servidor ou de uma constante).
//   node scripts/i18n/coletar-chaves.js [--adm <traducoes.csv do ADM>] [arquivo...]
// Sem arquivos, varre app/ screens/ components/ contexts/ hooks/ services/ utils/ modules/.
// Com --adm, a chave nova que existe igual no ADM já entra com o EN e o ES de lá
// (mesmo texto = mesma tradução no sistema todo).
const fs = require("fs");
const path = require("path");
const RAIZ = path.resolve(__dirname, "..", "..");
const ts = require(path.join(RAIZ, "node_modules", "typescript"));
const { lerCsv, escreverCsv } = require("./csv");

const args = process.argv.slice(2);
const iAdm = args.indexOf("--adm");
const csvAdm = iAdm >= 0 ? args[iAdm + 1] : null;
let arquivos = args.filter((a, i) => !a.startsWith("--") && (iAdm < 0 || i !== iAdm + 1));

if (!arquivos.length) {
  const pastas = ["app", "screens", "components", "contexts", "hooks", "services", "utils", "modules"];
  const varrer = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) return e.name === "node_modules" ? [] : varrer(p);
      return /\.tsx?$/.test(e.name) ? [p] : [];
    });
  arquivos = pastas.filter((p) => fs.existsSync(path.join(RAIZ, p))).flatMap((p) => varrer(path.join(RAIZ, p)));
}

const usadas = new Map(); // chave → Set(arquivo)
for (const a of arquivos) {
  const abs = path.resolve(a);
  const rel = path.relative(RAIZ, abs).replace(/\\/g, "/");
  const sf = ts.createSourceFile(abs, fs.readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, abs.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  (function v(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["T", "TJ", "TC"].includes(n.expression.text)) {
      const a0 = n.arguments[0];
      if (a0 && (ts.isStringLiteral(a0) || ts.isNoSubstitutionTemplateLiteral(a0))) {
        // sem espaço nas pontas: T() procura pelo miolo e devolve os espaços
        const k = a0.text.trim();
        if (k && !usadas.has(k)) usadas.set(k, new Set());
        if (k) usadas.get(k).add(rel);
      }
    }
    ts.forEachChild(n, v);
  })(sf);
}

const caminho = path.join(RAIZ, "i18n", "traducoes.csv");
const linhas = lerCsv(caminho);
const existentes = new Map(linhas.map((l) => [l.chave, l]));

const adm = new Map();
if (csvAdm) for (const l of lerCsv(csvAdm)) if (l.chave) adm.set(l.chave, l);

let novas = 0;
let doAdm = 0;
for (const [chave, onde] of usadas) {
  const lista = [...onde].sort().join("; ");
  const atual = existentes.get(chave);
  if (atual) {
    const antes = new Set((atual.onde_aparece || "").split(/;\s*/).filter(Boolean));
    onde.forEach((o) => antes.add(o));
    atual.onde_aparece = [...antes].sort().join("; ");
    continue;
  }
  const a = adm.get(chave);
  if (a && (a.en || a.es)) doAdm++;
  const nova = { chave, pt: "", en: a ? a.en : "", es: a ? a.es : "", onde_aparece: lista };
  linhas.push(nova);
  existentes.set(chave, nova);
  novas++;
}

linhas.sort((x, y) => (x.chave < y.chave ? -1 : x.chave > y.chave ? 1 : 0));
escreverCsv(caminho, linhas);
const semTraducao = linhas.filter((l) => !l.en || !l.es).length;
console.log(`${usadas.size} chaves no código; ${novas} novas no CSV (${doAdm} com tradução do ADM); ${semTraducao} ainda sem EN ou ES.`);
