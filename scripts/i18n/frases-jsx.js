#!/usr/bin/env node
// Segunda passada, depois do envolver.js: frase de JSX misturada com valor ou com outro elemento
// vira UMA chave com TJ, para cada idioma pôr as partes na ordem da sua gramática.
//   <Text>Total: {n} itens</Text>             → <Text>{TJ("Total: {0} itens", [n])}</Text>
//   <Text>Ao clicar em <Text style={b}>{T("Entendi")}</Text>, você...</Text>
//                                              → <Text>{TJ("Ao clicar em {0}, você...", [<Text style={b}>{T("Entendi")}</Text>])}</Text>
// TJ devolve exatamente os mesmos filhos em português (conferir.js prova). Literal de texto dentro
// de uma parte (ramo de ?: / || / ??) ganha T(); texto em qualquer outro lugar da parte → à mão.
// Fica para revisar à mão: texto com { } ou entidade HTML e parte com texto fora de ramo de ?:.
//
//   node scripts/i18n/frases-jsx.js [--simular] <arquivo...>
const fs = require("fs");
const path = require("path");
const ts = require(path.resolve(__dirname, "..", "..", "node_modules", "typescript"));

const MODULO = "@/utils/i18n";
const temLetra = (s) => /[A-Za-zÀ-ÿ]{2,}/.test(s);

// Mesma regra do JSX (Babel/TS) para o texto entre tags (igual ao envolver.js).
function textoJsx(bruto) {
  const linhas = bruto.split(/\r\n|\n|\r/);
  let ultima = 0;
  linhas.forEach((l, i) => {
    if (/[^ \t]/.test(l)) ultima = i;
  });
  let s = "";
  linhas.forEach((l, i) => {
    let t = l.replace(/\t/g, " ");
    if (i !== 0) t = t.replace(/^[ ]+/, "");
    if (i !== linhas.length - 1) t = t.replace(/[ ]+$/, "");
    if (t) s += i !== ultima ? t + " " : t;
  });
  return s;
}

function processar(arquivo, simular) {
  const fonte = fs.readFileSync(arquivo, "utf8");
  const tsx = arquivo.endsWith(".tsx");
  if (!tsx) return { arquivo, feitos: 0, revisar: [] };
  const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const linha = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const res = { arquivo: path.relative(process.cwd(), arquivo).replace(/\\/g, "/"), feitos: 0, revisar: [], erro: null };
  const edicoes = [];

  // Literais de texto nos ramos exibidos de uma expressão (?:, ||, ??, && à direita).
  const ramos = (e, out) => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
      if (temLetra(e.text)) out.push(e);
    } else if (ts.isConditionalExpression(e)) {
      ramos(e.whenTrue, out);
      ramos(e.whenFalse, out);
    } else if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        ramos(e.left, out);
        ramos(e.right, out);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) ramos(e.right, out);
    }
    return out;
  };
  const literaisComLetra = (no) => {
    let n = 0;
    (function v(x) {
      if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && ["T", "TJ", "TM", "TC"].includes(x.expression.text)) return;
      if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x) || ts.isJsxFragment(x)) return; // elemento: o envolver.js já cuidou do que tem dentro
      if ((ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) || ts.isTemplateExpression(x)) && temLetra(x.getText())) n++;
      ts.forEachChild(x, v);
    })(no);
    return n;
  };

  (function visitar(n) {
    if ((ts.isJsxElement(n) || ts.isJsxFragment(n)) && n.children.length) {
      const sig = n.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces && /[\r\n]/.test(c.getFullText())) && !(ts.isJsxExpression(c) && !c.expression));
      const textos = sig.filter((c) => ts.isJsxText(c) && temLetra(textoJsx(c.getFullText())));
      if (textos.length && sig.length > 1) {
        let chave = "";
        const partes = [];
        let problema = null;
        for (const c of sig) {
          if (ts.isJsxText(c)) {
            const t = textoJsx(c.getFullText());
            if (/[{}]|&\w+;|&#/.test(t)) problema = "texto com { } ou entidade";
            chave += t;
          } else if (ts.isJsxExpression(c) && (ts.isStringLiteral(c.expression) || ts.isNoSubstitutionTemplateLiteral(c.expression))) {
            if (temLetra(c.expression.text)) problema = "literal de texto solto no meio da frase";
            chave += c.expression.text; // {" "}
          } else {
            const e = ts.isJsxExpression(c) ? c.expression : c;
            let txt = e.getText();
            if (ts.isJsxExpression(c)) {
              const lits = ramos(e, []);
              if (literaisComLetra(e) !== lits.length) problema = "parte com texto fora de ramo de ?:";
              const base = e.getStart();
              lits.sort((a, b) => b.getStart() - a.getStart()).forEach((l) => {
                txt = txt.slice(0, l.getStart() - base) + `T(${JSON.stringify(l.text)})` + txt.slice(l.getEnd() - base);
              });
            }
            chave += `{${partes.length}}`;
            partes.push(txt);
          }
        }
        if (!problema && !temLetra(chave.replace(/\{\d+\}/g, ""))) problema = "sem texto";
        if (problema) res.revisar.push({ linha: linha(textos[0].getStart()), motivo: problema, texto: chave.slice(0, 120) });
        else {
          const ini = sig[0].getStart();
          const fim = sig[sig.length - 1].getEnd();
          edicoes.push({ ini, fim, novo: `{TJ(${JSON.stringify(chave)}, [${partes.join(", ")}])}` });
          res.feitos++;
          return; // o que está dentro já entrou como parte
        }
      }
    }
    ts.forEachChild(n, visitar);
  })(sf);

  if (!edicoes.length) return res;

  const eol = fonte.includes("\r\n") ? "\r\n" : "\n";
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const existente = imports.find((d) => d.moduleSpecifier.text === MODULO);
  const precisaT = edicoes.some((e) => /\bT\(/.test(e.novo.slice(4)));
  const nomes = ["TJ"].concat(precisaT ? ["T"] : []);
  if (existente) {
    const nb = existente.importClause && existente.importClause.namedBindings;
    if (!nb || !ts.isNamedImports(nb)) {
      res.erro = "import de @/utils/i18n num formato inesperado; nada foi mexido";
      return res;
    }
    const faltam = nomes.filter((x) => !nb.elements.some((e) => e.name.text === x));
    if (faltam.length) {
      const ult = nb.elements[nb.elements.length - 1];
      edicoes.push({ ini: ult.getEnd(), fim: ult.getEnd(), novo: ", " + faltam.join(", ") });
    }
  } else if (imports.length) {
    const ult = imports[imports.length - 1];
    edicoes.push({ ini: ult.getEnd(), fim: ult.getEnd(), novo: `${eol}import { ${nomes.join(", ")} } from "${MODULO}";` });
  } else edicoes.push({ ini: 0, fim: 0, novo: `import { ${nomes.join(", ")} } from "${MODULO}";${eol}` });

  edicoes.sort((a, b) => b.ini - a.ini);
  for (let i = 1; i < edicoes.length; i++)
    if (edicoes[i].fim > edicoes[i - 1].ini && edicoes[i].ini !== edicoes[i - 1].ini) {
      res.erro = "edições sobrepostas; nada foi mexido";
      return res;
    }
  let saida = fonte;
  for (const e of edicoes) saida = saida.slice(0, e.ini) + e.novo + saida.slice(e.fim);
  const novo = ts.createSourceFile(arquivo, saida, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (novo.parseDiagnostics && novo.parseDiagnostics.length) {
    res.erro = "o resultado não compilaria; nada foi gravado";
    return res;
  }
  if (!simular) fs.writeFileSync(arquivo, saida, "utf8");
  return res;
}

const args = process.argv.slice(2);
const simular = args.includes("--simular");
let falhou = false;
for (const a of args.filter((x) => !x.startsWith("--"))) {
  const r = processar(path.resolve(a), simular);
  if (!r.feitos && !r.revisar.length && !r.erro) continue;
  console.log(`\n== ${r.arquivo}: ${r.feitos} frases em TJ${simular ? " (simulação)" : ""}, ${r.revisar.length} para revisar à mão`);
  if (r.erro) {
    falhou = true;
    console.log("   ERRO: " + r.erro);
  }
  for (const x of r.revisar) console.log(`   ${x.linha}: [${x.motivo}] ${x.texto}`);
}
process.exit(falhou ? 1 : 0);
