#!/usr/bin/env node
// Listas de texto do arquivo (meses, dias da semana...) que o código usa para MONTAR frases:
// os itens viram chave com TC (o valor segue em português) e cada leitura LISTA[i] passa por
// TM(...) — exceto quando o valor é comparado (===, !==, case) ou atribuído.
//   node scripts/i18n/listas.js <arquivo>:<LISTA>[,<LISTA2>] ...
// Depois: node scripts/i18n/conferir.js (TC e TM são identidade em português).
const fs = require("fs");
const path = require("path");
const ts = require(path.resolve(__dirname, "..", "..", "node_modules", "typescript"));
const MODULO = "@/utils/i18n";

for (const arg of process.argv.slice(2)) {
  const [arq, nomesTxt] = arg.split(/:(?=[^:\\/]+$)/);
  const nomes = new Set(nomesTxt.split(","));
  const arquivo = path.resolve(arq);
  const fonte = fs.readFileSync(arquivo, "utf8");
  const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, arquivo.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edicoes = [];
  let itens = 0;
  let leituras = 0;
  const puladas = [];

  (function v(n) {
    // declaração: const MESES = ["janeiro", ...]
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && nomes.has(n.name.text) && n.initializer && ts.isArrayLiteralExpression(n.initializer)) {
      for (const e of n.initializer.elements)
        if (ts.isStringLiteral(e) && /[A-Za-zÀ-ÿ]/.test(e.text)) {
          edicoes.push({ ini: e.getStart(), fim: e.getEnd(), novo: `TC(${JSON.stringify(e.text)})` });
          itens++;
        }
      return;
    }
    // leitura: MESES[i]
    if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && nomes.has(n.expression.text)) {
      const p = n.parent;
      const comparada =
        (ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText())) ||
        ts.isCaseClause(p) ||
        (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken);
      const linha = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      if (comparada) puladas.push(linha);
      else {
        edicoes.push({ ini: n.getStart(), fim: n.getEnd(), novo: `TM(${n.getText()})` });
        leituras++;
      }
      return;
    }
    ts.forEachChild(n, v);
  })(sf);

  if (!edicoes.length) {
    console.log(`== ${arq}: nada encontrado para ${nomesTxt}`);
    continue;
  }
  // import de TC e TM
  const eol = fonte.includes("\r\n") ? "\r\n" : "\n";
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const existente = imports.find((d) => d.moduleSpecifier.text === MODULO);
  const precisa = ["TC", "TM"];
  if (existente) {
    const nb = existente.importClause.namedBindings;
    const faltam = precisa.filter((x) => !nb.elements.some((e) => e.name.text === x));
    if (faltam.length) {
      const ult = nb.elements[nb.elements.length - 1];
      edicoes.push({ ini: ult.getEnd(), fim: ult.getEnd(), novo: ", " + faltam.join(", ") });
    }
  } else if (imports.length) {
    const ult = imports[imports.length - 1];
    edicoes.push({ ini: ult.getEnd(), fim: ult.getEnd(), novo: `${eol}import { TC, TM } from "${MODULO}";` });
  } else edicoes.push({ ini: 0, fim: 0, novo: `import { TC, TM } from "${MODULO}";${eol}` });

  edicoes.sort((a, b) => b.ini - a.ini);
  let saida = fonte;
  for (const e of edicoes) saida = saida.slice(0, e.ini) + e.novo + saida.slice(e.fim);
  const novo = ts.createSourceFile(arquivo, saida, ts.ScriptTarget.Latest, true, arquivo.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (novo.parseDiagnostics && novo.parseDiagnostics.length) {
    console.log(`== ${arq}: ERRO, o resultado não compilaria; nada gravado`);
    process.exitCode = 1;
    continue;
  }
  fs.writeFileSync(arquivo, saida, "utf8");
  console.log(`== ${arq}: ${itens} itens com TC, ${leituras} leituras com TM${puladas.length ? `, comparações deixadas: linhas ${puladas.join(", ")}` : ""}`);
}
