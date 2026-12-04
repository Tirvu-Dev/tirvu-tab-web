#!/usr/bin/env node
// Os dois pontos cegos do soltas.js (que pula texto curto e texto TODO MAIÚSCULO, por causa dos
// códigos como PENDENTE/ENTRADA):
//   1) template com palavra de ligação: `${data} às ${hora}`, `${dia} de ${mes}`, `${h}h`
//   2) literal TODO MAIÚSCULO com palavra de verdade: "ASSINADO", "EM CAMPO", "[ TODOS ]"
// Só relata, com o contexto: "comparado" (===, case, includes) é valor e fica em português;
// o resto precisa de revisão — se só vai para a tela, T/TC na origem + TM na exibição.
//   node scripts/i18n/pontos-cegos.js
const fs = require("fs");
const path = require("path");
const RAIZ = path.resolve(__dirname, "..", "..");
const ts = require(path.join(RAIZ, "node_modules", "typescript"));
const PASTAS = ["app", "components", "screens", "services", "utils", "hooks", "contexts"];
const TRADUZ = new Set(["T", "TJ", "TM", "TC"]);
const IGNORA_CHAMADA = /^(console\.\w+|require|fetch|Number|parseInt|parseFloat|encodeURIComponent|new Date|Date|RegExp)$/;
const IGNORA_PROP = /^(key|id|testID|uri|url|path|pathname|route|rota|style|name|icon|icone|nativeID|cacheKey|fileName|filename|nome_arquivo)$/;
const LIGACAO = /(^|[\s(])(às|as|de|do|da|dos|das|a|e|em|até|h|min|dias?|horas?|ponto|pontos)(?=$|[\s,.):])/;
const PALAVRA_MAIUSC = /[A-ZÀ-Ú]{4,}/;
const CODIGO = /^[A-Z0-9_]+$/; // um token só, sem espaço/acento: código (ex.: PENDENTE) — vai como "código?"

function arquivos(dir, lista = []) {
  if (!fs.existsSync(dir)) return lista;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") arquivos(p, lista); }
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !p.endsWith(path.join("utils", "i18n.ts"))) lista.push(p);
  }
  return lista;
}

const saida = { template: [], maiusculo: [] };
for (const f of PASTAS.flatMap((d) => arquivos(path.join(RAIZ, d)))) {
  const txt = fs.readFileSync(f, "utf8");
  const sf = ts.createSourceFile(f, txt, ts.ScriptTarget.Latest, true, /x$/.test(f) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(RAIZ, f).replace(/\\/g, "/");
  const linha = (n) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;

  const contexto = (n) => {
    // sobe até achar algo que decide: tradução, comparação, chamada técnica, prop técnica
    let filho = n;
    for (let p = n.parent; p; filho = p, p = p.parent) {
      if (ts.isCallExpression(p)) {
        const nome = p.expression.getText();
        if (TRADUZ.has(nome)) return "traduzido";
        if (IGNORA_CHAMADA.test(nome)) return "tecnico";
        if (/\.(includes|indexOf|startsWith|endsWith)$/.test(nome)) return "comparado";
      }
      if (ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText())) return "comparado";
      if (ts.isCaseClause(p) && p.expression === filho) return "comparado";
      if (ts.isPropertyAssignment(p) && p.initializer === filho && IGNORA_PROP.test(p.name.getText())) return "tecnico";
      if (ts.isJsxAttribute(p) && IGNORA_PROP.test(p.name.getText())) return "tecnico";
      if (ts.isPropertyAssignment(p) && p.name === filho) return "tecnico"; // chave de objeto
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return "tecnico";
      if (ts.isTypeNode(p) || ts.isLiteralTypeNode(p)) return "tecnico";
      if (ts.isStatement(p) || ts.isJsxExpression(p)) break;
    }
    return "revisar";
  };

  (function v(n) {
    if (ts.isTemplateExpression(n)) {
      const textos = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(" ¦ ");
      if (LIGACAO.test(textos) && /[A-Za-zÀ-ÿ]/.test(textos)) {
        const c = contexto(n);
        if (c === "revisar") saida.template.push(`${rel}:${linha(n)}  ${n.getText().replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && PALAVRA_MAIUSC.test(n.text) && n.text === n.text.toUpperCase() && /[A-ZÀ-Ú]/.test(n.text)) {
      const c = contexto(n);
      if (c === "revisar") saida.maiusculo.push(`${rel}:${linha(n)}  ${JSON.stringify(n.text)}${CODIGO.test(n.text) ? "  (código?)" : ""}  [${n.parent.getText().replace(/\s+/g, " ").slice(0, 90)}]`);
    }
    ts.forEachChild(n, v);
  })(sf);
}
console.log("== 1) templates com palavra de ligação, fora de T/TM ==");
console.log(saida.template.join("\n") || "(nenhum)");
console.log(`\n== 2) literais MAIÚSCULOS fora de T/TC/TM e de comparação ==`);
console.log(saida.maiusculo.join("\n") || "(nenhum)");
console.log(`\n${saida.template.length} template(s), ${saida.maiusculo.length} maiúsculo(s)`);
