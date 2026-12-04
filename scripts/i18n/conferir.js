#!/usr/bin/env node
// PROVA de que a tradução não mudou o app em português.
//
// Para cada arquivo mexido, compila a versão de antes (git) e a de agora para JavaScript,
// troca na de agora cada T("chave") pelo texto em português (pt.json, ou a própria chave),
// T("Olá {nome}", { nome }) por `Olá ${nome}`, TM(x) por x, e tira o import do i18n.
// As duas têm que sair IGUAIS. Qualquer outra diferença (um ")" perdido, um trecho que
// sumiu, um texto trocado) aparece aqui, com o diff.
//
// Também confere:
//   - toda chave usada em T("...") existe no i18n/traducoes.csv;
//   - T() fora de função (roda na carga do arquivo: trocar o idioma não atualiza o texto).
//
//   node scripts/i18n/conferir.js                    (arquivos alterados em relação ao origin/main)
//   node scripts/i18n/conferir.js --base <ref> [arquivo...]
// Sai com erro (1) se algum arquivo não estiver idêntico ou faltar chave.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const RAIZ = path.resolve(__dirname, "..", "..");
const ts = require(path.join(RAIZ, "node_modules", "typescript"));
const { lerCsv } = require("./csv");

const MODULO = "@/utils/i18n";
const args = process.argv.slice(2);
const iBase = args.indexOf("--base");
const base = iBase >= 0 ? args[iBase + 1] : "origin/main";
const listados = args.filter((a, i) => !a.startsWith("--") && (iBase < 0 || i !== iBase + 1));

const git = (...a) => execFileSync("git", a, { cwd: RAIZ, encoding: "utf8", maxBuffer: 1 << 28 });
const prefixo = git("rev-parse", "--show-prefix").trim(); // "tirvumais/"

const pt = JSON.parse(fs.readFileSync(path.join(RAIZ, "i18n", "pt.json"), "utf8"));
const chavesCsv = new Set(lerCsv(path.join(RAIZ, "i18n", "traducoes.csv")).map((l) => (l.chave || "").trim()));

let arquivos = listados.length
  ? listados.map((a) => path.relative(RAIZ, path.resolve(a)).replace(/\\/g, "/"))
  : git("diff", "--name-only", "--relative", base, "--", "*.ts", "*.tsx")
      .split("\n")
      .filter(Boolean);
arquivos = arquivos.filter((a) => a !== "utils/i18n.ts" && !a.startsWith("scripts/"));

const printer = ts.createPrinter({ removeComments: true });
const textoLiteral = (s) => printer.printNode(ts.EmitHint.Expression, ts.factory.createStringLiteral(s), ts.createSourceFile("x.js", "", ts.ScriptTarget.Latest));

function paraJs(fonte, nome) {
  const r = ts.transpileModule(fonte, {
    fileName: nome,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
    },
  });
  return { js: r.outputText, erros: (r.diagnostics || []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")) };
}

// Normaliza o JS: aspas e escapes de todos os literais iguais; na versão nova, desfaz T/TM.
function normalizar(js, desfazerT) {
  const sf = ts.createSourceFile("x.js", js, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const trocas = new Map(); // marcador → texto
  let seq = 0;
  const marcador = (texto) => {
    const id = `__I18N_${seq++}__`;
    trocas.set(id, texto);
    return ts.factory.createIdentifier(id);
  };
  const imprimir = (no) => printer.printNode(ts.EmitHint.Expression, no, sf);
  // Miolo (sem as crases) de um template já normalizado, ou null se o nó não é um.
  const miolo = (no) => {
    if (!no || !ts.isIdentifier(no) || !trocas.has(no.text)) return null;
    const t = trocas.get(no.text);
    return t.startsWith("`") && t.endsWith("`") ? t.slice(1, -1) : null;
  };

  const transformar = (ctx) => (raiz) => {
    const visitar = (n) => {
      if (desfazerT && ts.isImportDeclaration(n) && n.moduleSpecifier.text === MODULO) {
        const nb = n.importClause && n.importClause.namedBindings;
        if (nb && ts.isNamedImports(nb)) {
          const resto = nb.elements.filter((e) => !["T", "TM", "TJ", "TC"].includes(e.name.text));
          if (!resto.length) return undefined;
          return ts.factory.updateImportDeclaration(n, n.modifiers,
            ts.factory.updateImportClause(n.importClause, n.importClause.isTypeOnly, n.importClause.name, ts.factory.updateNamedImports(nb, resto)),
            n.moduleSpecifier, n.attributes);
        }
      }
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return n;
      if (desfazerT && ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const nome = n.expression.text;
        const a = n.arguments;
        if (nome === "TM" && a.length === 1) return ts.visitNode(a[0], visitar);
        // TC("x") só marca a chave: devolve o próprio texto, em qualquer idioma
        if (nome === "TC" && a.length === 1 && ts.isStringLiteral(a[0])) return ts.factory.createStringLiteral(a[0].text);
        // TJ("a {0} b", [x]) → ["a ", x, " b"] (os pedaços que o <Text> de fora recebe)
        if (nome === "TJ" && a.length === 2 && ts.isStringLiteral(a[0]) && ts.isArrayLiteralExpression(a[1])) {
          const s = Object.prototype.hasOwnProperty.call(pt, a[0].text) ? pt[a[0].text] : a[0].text;
          const partes = a[1].elements.map((e) => ts.visitNode(e, visitar));
          const itens = [];
          s.split(/\{(\d+)\}/).forEach((pedaco, i) => {
            if (i % 2 === 0) {
              if (pedaco) itens.push(ts.factory.createStringLiteral(pedaco));
            } else itens.push(partes[Number(pedaco)] || ts.factory.createIdentifier("__PARTE_INEXISTENTE__"));
          });
          return ts.factory.createArrayLiteralExpression(itens);
        }
        // T(valor) com valor dinâmico (rótulo que vem de uma lista, ex.: "ENTRADA"): em português
        // devolve o próprio valor. Fica na lista de avisos "chave que não é texto fixo".
        if (nome === "T" && a.length === 1 && !ts.isStringLiteral(a[0])) return ts.visitNode(a[0], visitar);
        if (nome === "T" && a[0] && ts.isStringLiteral(a[0])) {
          const s = Object.prototype.hasOwnProperty.call(pt, a[0].text) ? pt[a[0].text] : a[0].text;
          if (a.length === 1) return ts.factory.createStringLiteral(s);
          if (a.length === 2 && ts.isObjectLiteralExpression(a[1]) && !s.includes(", plural,")) {
            const vars = {};
            for (const p of a[1].properties) {
              if (ts.isPropertyAssignment(p)) {
                const vn = ts.visitNode(p.initializer, visitar);
                // variável que é um template entra achatada (`${`${a}`} de` = `${a} de`)
                vars[p.name.getText().replace(/^["']|["']$/g, "")] = miolo(vn) !== null ? { miolo: miolo(vn) } : imprimir(vn);
              }
              else if (ts.isShorthandPropertyAssignment(p)) vars[p.name.text] = p.name.text;
              else return ts.visitEachChild(n, visitar, ctx);
            }
            const partes = s.split(/(\{\w+\})/);
            const temVar = partes.some((p) => /^\{\w+\}$/.test(p) && vars[p.slice(1, -1)] !== undefined);
            if (!temVar) return ts.factory.createStringLiteral(s);
            const tpl = partes
              .map((p) => {
                const v = /^\{(\w+)\}$/.exec(p);
                if (v && vars[v[1]] !== undefined) return typeof vars[v[1]] === "object" ? vars[v[1]].miolo : "${" + vars[v[1]] + "}";
                return p.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
              })
              .join("");
            return marcador("`" + tpl + "`");
          }
        }
      }
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return ts.factory.createStringLiteral(n.text);
      // Template num formato só, dos dois lados: `${"x"}` entra no texto (`${n} ${T("batida(s)")}`
      // = `${n} batida(s)` em português).
      if (ts.isTemplateExpression(n)) {
        const esc = (s) => s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
        let texto = esc(n.head.text);
        let cozido = n.head.text;
        let soTexto = true;
        for (const sp of n.templateSpans) {
          const e = ts.visitNode(sp.expression, visitar);
          if (ts.isStringLiteral(e)) {
            texto += esc(e.text);
            cozido += e.text;
          } else if (miolo(e) !== null) {
            // template dentro de template (`${`${a}${b}`} de ${c}` = `${a}${b} de ${c}`)
            texto += miolo(e);
            soTexto = false;
          } else {
            texto += "${" + imprimir(e) + "}";
            soTexto = false;
          }
          texto += esc(sp.literal.text);
          cozido += sp.literal.text;
        }
        return soTexto ? ts.factory.createStringLiteral(cozido) : marcador("`" + texto + "`");
      }
      // "a" + "b" vira "ab" dos dois lados (frase quebrada em duas linhas e juntada numa chave só)
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const e = ts.visitNode(n.left, visitar);
        const d = ts.visitNode(n.right, visitar);
        if (ts.isStringLiteral(e) && ts.isStringLiteral(d)) return ts.factory.createStringLiteral(e.text + d.text);
        // template + "texto" (e o contrário) é a mesma string que um template só
        const esc = (s) => s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
        const me = ts.isStringLiteral(e) ? esc(e.text) : miolo(e);
        const md = ts.isStringLiteral(d) ? esc(d.text) : miolo(d);
        if (me !== null && md !== null && (miolo(e) !== null || miolo(d) !== null)) return marcador("`" + me + md + "`");
        return ts.factory.updateBinaryExpression(n, e, n.operatorToken, d);
      }
      // _jsxs (filhos fixos) e _jsx (filhos de uma expressão, como o TJ) desenham igual.
      if (ts.isIdentifier(n) && n.text === "_jsxs") return ts.factory.createIdentifier("_jsx");
      // Filhos de um elemento JSX: textos vizinhos aparecem colados na tela ("Competência:" + " "
      // = "Competência: "), então são juntados antes de comparar. Só em `children` de _jsx/_jsxs.
      if (ts.isPropertyAssignment(n) && n.name.getText() === "children" &&
          ts.isCallExpression(n.parent.parent) && ts.isIdentifier(n.parent.parent.expression) && /^_jsxs?$/.test(n.parent.parent.expression.text)) {
        const init = ts.visitNode(n.initializer, visitar);
        if (!ts.isArrayLiteralExpression(init)) return ts.factory.updatePropertyAssignment(n, n.name, init);
        const juntos = [];
        for (const e of init.elements) {
          const ant = juntos[juntos.length - 1];
          if (ant && ts.isStringLiteral(ant) && ts.isStringLiteral(e)) juntos[juntos.length - 1] = ts.factory.createStringLiteral(ant.text + e.text);
          else juntos.push(e);
        }
        return ts.factory.updatePropertyAssignment(n, n.name, ts.factory.createArrayLiteralExpression(juntos));
      }
      return ts.visitEachChild(n, visitar, ctx);
    };
    return ts.visitNode(raiz, visitar);
  };

  const out = ts.transform(sf, [transformar]).transformed[0];
  let texto = printer.printFile(out);
  // marcadores podem estar dentro de outros: substitui até acabar
  for (let i = 0; i < 10 && /__I18N_\d+__/.test(texto); i++)
    texto = texto.replace(/__I18N_\d+__/g, (m) => trocas.get(m));
  return canonico(texto);
}

// Sequência de tokens do código, sem formatação: a mesma coisa escrita em 1 ou 3 linhas sai
// igual. Quebra de linha depois de ; { } só para o diff ficar legível.
function canonico(texto) {
  const sf = ts.createSourceFile("y.js", texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let s = "";
  (function v(n) {
    const filhos = n.getChildren(sf);
    if (!filhos.length) {
      if (n.kind === ts.SyntaxKind.EndOfFileToken) return;
      const t = n.getText(sf);
      s += t + (t === ";" || t === "{" || t === "}" ? "\n" : " ");
      return;
    }
    filhos.forEach(v);
  })(sf);
  return s;
}

// T("...") fora de função e chaves que não estão no CSV.
function chavesEAvisos(fonte, nome) {
  const sf = ts.createSourceFile(nome, fonte, ts.ScriptTarget.Latest, true, nome.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const faltando = [];
  const naCarga = [];
  const naoLiteral = [];
  (function v(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["T", "TJ", "TC"].includes(n.expression.text)) {
      const lin = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const a0 = n.arguments[0];
      if (a0 && ts.isStringLiteral(a0)) {
        if (!chavesCsv.has(a0.text.trim())) faltando.push(`${lin}: ${a0.text}`); // o CSV guarda sem espaço nas pontas
      } else naoLiteral.push(`${lin}: ${n.getText().slice(0, 100)}`);
      let p = n.parent;
      while (p && !ts.isFunctionLike(p)) p = p.parent;
      if (!p && n.expression.text !== "TC") naCarga.push(`${lin}: ${n.getText().slice(0, 100)}`);
    }
    ts.forEachChild(n, v);
  })(sf);
  return { faltando, naCarga, naoLiteral };
}

let falhou = false;
let identicos = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-conferir-"));
for (const rel of arquivos) {
  const absoluto = path.join(RAIZ, rel);
  if (!fs.existsSync(absoluto)) continue;
  const agora = fs.readFileSync(absoluto, "utf8");
  let antes;
  try {
    antes = git("show", `${base}:${prefixo}${rel}`);
  } catch {
    console.log(`-- ${rel}: arquivo novo (sem versão anterior para comparar)`);
    continue;
  }
  // Quebra de linha: o git guarda LF e o disco tem CRLF; o JS trata as duas como uma só.
  const A = paraJs(antes.replace(/\r\n?/g, "\n"), rel);
  const B = paraJs(agora.replace(/\r\n?/g, "\n"), rel);
  if (B.erros.length) {
    falhou = true;
    console.log(`XX ${rel}: NÃO COMPILA: ${B.erros.join(" | ")}`);
    continue;
  }
  // T/TJ/TC/TM desfeitos dos DOIS lados: a versão de antes pode já ter i18n (bloco anterior),
  // e em português aquele T() também devolve o próprio texto.
  const na = normalizar(A.js, true);
  const nb = normalizar(B.js, true);
  const { faltando, naCarga, naoLiteral } = chavesEAvisos(agora, rel);
  if (na === nb) {
    identicos++;
    console.log(`ok ${rel}: idêntico em português`);
  } else {
    falhou = true;
    const fa = path.join(tmp, "antes.js");
    const fb = path.join(tmp, "agora.js");
    fs.writeFileSync(fa, na);
    fs.writeFileSync(fb, nb);
    const d = spawnSync("git", ["diff", "--no-index", "--no-color", "-U1", fa, fb], { encoding: "utf8", maxBuffer: 1 << 28 });
    let k = 0;
    while (k < na.length && na[k] === nb[k]) k++;
    const ctx = (s) => JSON.stringify(s.slice(Math.max(0, k - 120), k + 120));
    const corpo = (d.stdout || "").split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l)).join("\n");
    console.log(`XX ${rel}: DIFERENTE em português:\n` + (corpo.trim() ? corpo : `(diferença invisível no diff, posição ${k})
  antes: ${ctx(na)}
  agora: ${ctx(nb)}`));
  }
  if (faltando.length) {
    falhou = true;
    console.log(`   ${rel}: ${faltando.length} chave(s) fora do traducoes.csv:\n     ` + faltando.join("\n     "));
  }
  if (naCarga.length) console.log(`   ${rel}: T() na carga do arquivo (não acompanha a troca de idioma):\n     ` + naCarga.join("\n     "));
  if (naoLiteral.length) console.log(`   ${rel}: T() com chave que não é texto fixo:\n     ` + naoLiteral.join("\n     "));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${identicos} de ${arquivos.length} arquivo(s) idênticos em português.`);
process.exit(falhou ? 1 : 0);
