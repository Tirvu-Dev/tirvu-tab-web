#!/usr/bin/env node
// Frase quebrada em pedaços com "+" ("O tablet volta " + "a ter a tela...") não vira chave:
// cada pedaço sozinho não é frase. Este script junta a cadeia em UM literal (ou UM template,
// se algum pedaço tiver ${...}), o que dá exatamente o mesmo texto — e aí o envolver.js marca.
// Só mexe em cadeia em que TODOS os operandos são texto ("...", `...`); "a" + x fica como está.
//   node scripts/i18n/juntar-mais.js [--simular] <arquivo...>
// Depois: envolver.js e conferir.js (que trata "a" + "b" igual a "ab").
const fs = require("fs");
const path = require("path");
const ts = require(path.resolve(__dirname, "..", "..", "node_modules", "typescript"));

const simular = process.argv.includes("--simular");
const arquivos = process.argv.slice(2).filter((a) => a !== "--simular");

const ehTexto = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
const ehParen = (n) => ts.isParenthesizedExpression(n);
const desembrulha = (n) => { while (ehParen(n)) n = n.expression; return n; };

// operandos de uma cadeia a + b + c (só se todos forem texto)
function operandos(n) {
  n = desembrulha(n);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const e = operandos(n.left), d = operandos(n.right);
    return e && d ? [...e, ...d] : null;
  }
  return ehTexto(n) ? [n] : null;
}

// texto cru de template para um literal comum: escapa \ ` ${ e caracteres de controle
const paraCru = (s) => s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")
  .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
const cruDoTemplate = (t) => t.getText().slice(1, -1); // corpo entre as crases, como está no fonte

for (const arq of arquivos) {
  const arquivo = path.resolve(arq);
  const fonte = fs.readFileSync(arquivo, "utf8");
  const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, /x$/.test(arquivo) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edicoes = [];
  (function v(n) {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      // só a cadeia de cima (o pai não é outro "+" de texto)
      const pai = ehParen(n.parent) ? n.parent.parent : n.parent;
      const paiEhCadeia = ts.isBinaryExpression(pai) && pai.operatorToken.kind === ts.SyntaxKind.PlusToken && operandos(pai);
      const ops = !paiEhCadeia && operandos(n);
      // log não se traduz: cadeia dentro de console.* ou com prefixo "[Tag]" fica como está
      let emConsole = false;
      for (let p = n.parent; p && !ts.isSourceFile(p); p = p.parent)
        if (ts.isCallExpression(p) && /^console\.\w+$/.test(p.expression.getText())) { emConsole = true; break; }
      const ehLog = emConsole || (ops && /^\[[\w ÀÁ-ú]+\]/.test(ops[0].getText().slice(1)));
      // texto fixo (fora dos ${...}): é ele que precisa ter palavra
      const fixo = ops ? ops.map((o) => (ts.isTemplateExpression(o) ? [o.head.text, ...o.templateSpans.map((s) => s.literal.text)].join(" ") : o.text)).join(" ") : "";
      if (ops && !ehLog && ops.length > 1 && /[A-Za-zÀ-ÿ]{2,}/.test(fixo)) {
        const temVar = ops.some((o) => ts.isTemplateExpression(o));
        let novo;
        if (temVar) novo = "`" + ops.map((o) => (ts.isStringLiteral(o) ? paraCru(o.text) : cruDoTemplate(o))).join("") + "`";
        else novo = JSON.stringify(ops.map((o) => o.text).join(""));
        const ini = desembrulhaInicio(n), fim = n.getEnd();
        edicoes.push({ ini, fim, novo, linha: sf.getLineAndCharacterOfPosition(ini).line + 1 });
        return;
      }
    }
    ts.forEachChild(n, v);
  })(sf);
  function desembrulhaInicio(n) { return n.getStart(); }
  if (!edicoes.length) continue;
  let saida = fonte;
  for (const e of edicoes.sort((a, b) => b.ini - a.ini)) saida = saida.slice(0, e.ini) + e.novo + saida.slice(e.fim);
  const rel = path.relative(process.cwd(), arquivo).replace(/\\/g, "/");
  console.log(`== ${rel}: ${edicoes.length} cadeia(s) juntada(s)`);
  for (const e of edicoes.sort((a, b) => a.ini - b.ini)) console.log(`   ${e.linha}: ${e.novo.slice(0, 110)}`);
  if (!simular) fs.writeFileSync(arquivo, saida);
}
