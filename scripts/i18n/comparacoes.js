#!/usr/bin/env node
// Caça o erro que a prova em português NÃO pega: valor traduzido (T) sendo comparado com o
// texto em português. Em português os dois lados são iguais; em inglês a comparação falha.
// Lista toda comparação (===, !==, ==, !=, case, includes...) cujo literal é uma chave do
// dicionário, com o lado de lá, para revisão. Não altera nada.
//   node scripts/i18n/comparacoes.js
const fs = require("fs");
const path = require("path");
const RAIZ = path.resolve(__dirname, "..", "..");
const ts = require(path.join(RAIZ, "node_modules", "typescript"));
const { lerCsv } = require("./csv");

const chaves = new Set(lerCsv(path.join(RAIZ, "i18n", "traducoes.csv")).map((l) => l.chave.trim()));
const pastas = ["app", "screens", "components", "contexts", "hooks", "services", "utils", "modules"];
const varrer = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : varrer(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });

for (const arq of pastas.filter((p) => fs.existsSync(path.join(RAIZ, p))).flatMap((p) => varrer(path.join(RAIZ, p)))) {
  const sf = ts.createSourceFile(arq, fs.readFileSync(arq, "utf8"), ts.ScriptTarget.Latest, true, arq.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(RAIZ, arq).split(path.sep).join("/");
  (function v(n) {
    let lit = null;
    let outro = null;
    if (ts.isBinaryExpression(n) && /^(===|!==|==|!=)$/.test(n.operatorToken.getText())) {
      if (ts.isStringLiteral(n.right)) {
        lit = n.right;
        outro = n.left;
      } else if (ts.isStringLiteral(n.left)) {
        lit = n.left;
        outro = n.right;
      }
    } else if (ts.isCaseClause(n) && ts.isStringLiteral(n.expression)) {
      lit = n.expression;
      outro = n.parent.parent.expression;
    } else if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      /^(includes|startsWith|endsWith|indexOf)$/.test(n.expression.name.text) &&
      n.arguments[0] && ts.isStringLiteral(n.arguments[0])
    ) {
      lit = n.arguments[0];
      outro = n.expression.expression;
    }
    if (lit && chaves.has(lit.text.trim()) && /[A-Za-zÀ-ÿ]{2,}/.test(lit.text)) {
      const lin = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      console.log(`${rel}:${lin}  ${JSON.stringify(lit.text)}  <->  ${outro.getText().replace(/\s+/g, " ").slice(0, 70)}`);
    }
    ts.forEachChild(n, v);
  })(sf);
}
