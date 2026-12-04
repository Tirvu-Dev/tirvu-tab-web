#!/usr/bin/env node
// Marca com T() os textos de tela de um arquivo, lendo o código como ÁRVORE (TypeScript),
// nunca por busca de texto, e só nas posições em que o texto vai para a tela:
//   - texto JSX que é o único filho do elemento:      <Text>Salvar</Text>  → <Text>{T("Salvar")}</Text>
//   - atributo de texto (placeholder, titulo...):     placeholder="Busque" → placeholder={T("Busque")}
//   - literal num {…} de JSX, inclusive nos ramos de ?: / || / ??
//   - Toast.show({ text1, text2 }), Alert.alert(título, mensagem, [{ text }]), Utils.Alert(tipo, mensagem, título)
// Todo o resto (frase com variável, texto misturado com outro elemento, literal solto no código)
// NÃO é mexido: sai na lista "para revisar à mão".
//
//   node scripts/i18n/envolver.js <arquivo...>          (grava)
//   node scripts/i18n/envolver.js --simular <arquivo...> (só relata)
//
// Depois, SEMPRE: node scripts/i18n/conferir.js (prova que em português nada mudou).
const fs = require("fs");
const path = require("path");
const ts = require(path.resolve(__dirname, "..", "..", "node_modules", "typescript"));

const MODULO = "@/utils/i18n";

// Atributos JSX que carregam texto de tela.
const ATRIBUTOS = new Set([
  "placeholder", "accessibilityLabel", "accessibilityHint", "pageTitle", "pageLabel",
  "titulo", "subtitulo", "rotulo", "texto", "vazioTitulo", "vazioSubtitulo", "title",
  "subtitle", "label", "hint", "buscaPlaceholder", "sub", "descricao", "mensagem",
  "message", "description", "funcao", "text", "confirmText", "cancelText",
]);

// Propriedades de objeto que carregam texto de tela (cards, passos do tour, opções...).
const PROPRIEDADES = new Set([
  "titulo", "title", "subtitulo", "subtitle", "descricao", "description", "desc", "texto", "text",
  "label", "rotulo", "mensagem", "message", "cta", "ajuda", "dica", "resumo", "detalhe", "placeholder",
  "hint", "botao", "vazio", "aviso", "text1", "text2",
]);

// Não são traduzidos (marca, siglas): não viram chave.
const NAO_TRADUZ = new Set(["Tirvu+", "Tirvu", "CPF", "CNPJ", "RG", "CNH", "CTPS", "PIS", "CEP", "UF", "OK", "QR Code", "E-mail", "Email", "PDF"]);

const temLetra = (s) => /[A-Za-zÀ-ÿ]{2,}/.test(s);
// Em posição de tela (texto JSX, valor exibido): qualquer coisa com letras, menos marca/sigla e URL.
const exibivel = (s) => temLetra(s) && !NAO_TRADUZ.has(s.trim()) && !/^(https?:|[#@/.])/.test(s.trim());
// Literal solto no código: só o que tem cara de frase (identificador, chave e URL ficam de fora).
const pareceTexto = (s) => exibivel(s) && !/^[a-z0-9_.\-/:]+$/.test(s);

// Mesma regra do JSX (Babel/TS) para o texto entre tags: linhas aparadas, linhas vazias somem,
// quebras viram um espaço.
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

function nomeChamada(e) {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return nomeChamada(e.expression) + "." + e.name.text;
  return "";
}

function declaraNome(sf, nomes) {
  let achou = null;
  (function v(n) {
    if (achou) return;
    const nome =
      (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) ||
        ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isImportSpecifier(n) ||
        ts.isImportClause(n) || ts.isNamespaceImport(n) || ts.isEnumDeclaration(n)) &&
      n.name && ts.isIdentifier(n.name) ? n.name.text : null;
    if (nome && nomes.includes(nome)) {
      const imp = ts.isImportSpecifier(n) && n.parent.parent.parent.moduleSpecifier.text === MODULO;
      if (!imp) achou = `${nome} (linha ${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1})`;
    }
    ts.forEachChild(n, v);
  })(sf);
  return achou;
}

function processar(arquivo, simular, forcadas = new Set()) {
  const fonte = fs.readFileSync(arquivo, "utf8");
  const tsx = arquivo.endsWith(".tsx");
  const sf = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(process.cwd(), arquivo).replace(/\\/g, "/");
  const linha = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const res = { arquivo: rel, auto: [], revisar: [], erro: null };

  if (sf.parseDiagnostics && sf.parseDiagnostics.length) {
    res.erro = "o arquivo já não compila; nada foi mexido";
    return res;
  }
  const conflito = declaraNome(sf, ["T", "TM", "TJ", "TC"]);
  if (conflito) {
    res.erro = `já existe um nome ${conflito} no arquivo; nada foi mexido`;
    return res;
  }

  const edicoes = []; // { ini, fim, novo }
  const marcados = new Set();
  const usados = new Set(); // funções do i18n usadas pelas edições (T, TC)
  const relatados = new Set();
  const dentroDeRelatado = (no) => {
    for (let p = no; p; p = p.parent) if (relatados.has(p)) return true;
    return false;
  };
  const revisar = (no, motivo) => {
    if (dentroDeRelatado(no)) return;
    relatados.add(no);
    res.revisar.push({ linha: linha(no.getStart()), motivo, texto: no.getText().slice(0, 140).replace(/\s+/g, " ") });
  };

  const envolverLiteral = (lit) => {
    if (marcados.has(lit)) return;
    if (!exibivel(lit.text)) return;
    marcados.add(lit);
    // Fora de função o literal é avaliado na carga do arquivo: só marca a chave (TC) e quem
    // exibe traduz com TM(valor).
    let f = lit.parent;
    while (f && !ts.isFunctionLike(f)) f = f.parent;
    // --tc: o valor segue em português (mensagem que viaja até a tela e é traduzida lá, por TM)
    const fn = f && !FORCAR_TC ? "T" : "TC";
    usados.add(fn);
    edicoes.push({ ini: lit.getStart(), fim: lit.getEnd(), novo: `${fn}(${JSON.stringify(lit.text)})` });
    res.auto.push({ linha: linha(lit.getStart()), texto: lit.text });
    if (!f) res.revisar.push({ linha: linha(lit.getStart()), motivo: "TC na carga do arquivo: traduzir com TM(valor) onde aparece", texto: lit.text });
  };

  // Literais que são o VALOR exibido de uma expressão (não a condição de um ?:, nem argumento de função).
  const literaisExibidos = (e, contexto) => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return envolverLiteral(e);
    if (ts.isConditionalExpression(e)) {
      literaisExibidos(e.whenTrue, contexto);
      literaisExibidos(e.whenFalse, contexto);
      return;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        literaisExibidos(e.left, contexto);
        literaisExibidos(e.right, contexto);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) literaisExibidos(e.right, contexto);
      else if (op === ts.SyntaxKind.PlusToken && temLetra(e.getText())) revisar(e, `frase montada com + (${contexto})`);
      return;
    }
    if (ts.isTemplateExpression(e)) return envolverTemplate(e, contexto);
  };

  // `às ${p.hora}` → T("às {hora}", { hora: p.hora }). Só quando o texto fixo tem letras e
  // nenhuma das expressões tem texto dentro (senão a frase sairia pela metade).
  const nomeDaVar = (e) => {
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    if (ts.isCallExpression(e)) return nomeDaVar(e.expression);
    return "v";
  };
  const envolverTemplate = (tpl, contexto) => {
    if (marcados.has(tpl)) return;
    const fixo = tpl.head.text + tpl.templateSpans.map((sp) => sp.literal.text).join("");
    // Texto dentro da variável: só se der para traduzir no lugar (ramo de ?: / || / ??, como
    // `${n === 1 ? "minuto" : "minutos"}`); texto em qualquer outro lugar dela → à mão.
    const internos = [];
    let comTexto = 0;
    tpl.templateSpans.forEach((sp) => {
      (function v(n) {
        if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && temLetra(n.getText())) comTexto++;
        ts.forEachChild(n, v);
      })(sp.expression);
      (function exib(e) {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
          if (temLetra(e.text)) internos.push(e);
        } else if (ts.isConditionalExpression(e)) {
          exib(e.whenTrue);
          exib(e.whenFalse);
        } else if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(e.operatorToken.kind)) {
          exib(e.left);
          exib(e.right);
        }
      })(sp.expression);
    });
    if (!temLetra(fixo)) {
      // `${n} ${n === 1 ? "registro" : "registros"}`: sem frase em volta, só as palavras de dentro
      if (comTexto === internos.length) internos.forEach(envolverLiteral);
      else if (comTexto) revisar(tpl, `texto dentro da variável (${contexto})`);
      return;
    }
    if (comTexto !== internos.length || /[{}]/.test(fixo)) return revisar(tpl, `frase com texto dentro da variável (${contexto})`);
    // texto da expressão com os literais internos já em T(...)
    const comT = (expr) => {
      let txt = expr.getText();
      const base = expr.getStart();
      internos
        .filter((l) => l.getStart() >= base && l.getEnd() <= expr.getEnd())
        .sort((a, b) => b.getStart() - a.getStart())
        .forEach((l) => {
          txt = txt.slice(0, l.getStart() - base) + `T(${JSON.stringify(l.text)})` + txt.slice(l.getEnd() - base);
        });
      return txt;
    };
    const usados = new Map();
    const props = [];
    let chave = tpl.head.text;
    tpl.templateSpans.forEach((sp) => {
      let nome = nomeDaVar(sp.expression).replace(/^_+/, "") || "v";
      if (/^(n|length|size|count)$/.test(nome) || nome === "toString" || nome === "toFixed" || nome === "padStart" || nome === "join") nome = nome === "join" ? "lista" : "n";
      const expr = comT(sp.expression);
      const base = nome;
      let k = 2;
      while (usados.has(nome) && usados.get(nome) !== expr) nome = base + k++;
      if (!usados.has(nome)) {
        usados.set(nome, expr);
        props.push(nome === expr ? nome : `${nome}: ${expr}`);
      }
      chave += `{${nome}}` + sp.literal.text;
    });
    internos.forEach((l) => marcados.add(l));
    marcados.add(tpl);
    edicoes.push({ ini: tpl.getStart(), fim: tpl.getEnd(), novo: `T(${JSON.stringify(chave)}, { ${props.join(", ")} })` });
    res.auto.push({ linha: linha(tpl.getStart()), texto: chave });
  };

  // Há literal de texto nos ramos exibidos? (sem marcar nada; para o relato de conteúdo misto)
  const temLiteralExibido = (e) => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isTemplateExpression(e)) return temLetra(e.getText());
    if (ts.isConditionalExpression(e)) return temLiteralExibido(e.whenTrue) || temLiteralExibido(e.whenFalse);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return temLiteralExibido(e.left) || temLiteralExibido(e.right);
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return temLiteralExibido(e.right);
      if (op === ts.SyntaxKind.PlusToken) return temLetra(e.getText());
    }
    return false;
  };

  const filhosSignificativos = (pai) =>
    (pai.children || []).filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));

  (function visitar(n) {
    // Já está dentro de T()/TM(): não mexe.
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["T", "TM", "TJ", "TC"].includes(n.expression.text)) return;

    if (ts.isJsxText(n) && !n.containsOnlyTriviaWhiteSpaces) {
      const bruto = n.getFullText();
      const valor = textoJsx(bruto);
      if (exibivel(valor)) {
        const pai = n.parent;
        const nucleo = bruto.trim();
        const iniNucleo = n.getFullStart() + bruto.indexOf(nucleo);
        const sig = filhosSignificativos(pai);
        const rotulo = sig.length > 1 && sig[0] === n && /:\s*$/.test(bruto) && !/[\r\n]/.test(bruto.slice(bruto.indexOf(nucleo) + nucleo.length));
        if (rotulo && textoJsx(nucleo) === nucleo && !/[{}<>&]/.test(nucleo)) {
          // só o rótulo vira chave; o espaço depois dele continua como texto do JSX
          edicoes.push({ ini: iniNucleo, fim: iniNucleo + nucleo.length, novo: `{T(${JSON.stringify(nucleo)})}` });
          res.auto.push({ linha: linha(iniNucleo), texto: nucleo });
        } else if (sig.length !== 1) revisar(n, "texto junto com variável ou outro elemento");
        else if (/&\w+;|&#/.test(valor) || /[{}<>]/.test(valor)) revisar(n, "texto com entidade ou chave");
        else if (textoJsx(nucleo) !== valor) revisar(n, "espaço no começo ou no fim que o JSX mantém");
        else {
          edicoes.push({ ini: iniNucleo, fim: iniNucleo + nucleo.length, novo: `{T(${JSON.stringify(valor)})}` });
          res.auto.push({ linha: linha(iniNucleo), texto: valor });
        }
      }
    }

    if (ts.isJsxAttribute(n) && n.initializer) {
      const nome = n.name.getText();
      const ini = n.initializer;
      if (ts.isStringLiteral(ini)) {
        if (ATRIBUTOS.has(nome) && exibivel(ini.text)) {
          if (/&\w+;|&#|\\/.test(ini.text)) revisar(ini, `atributo ${nome} com entidade ou barra`);
          else {
            edicoes.push({ ini: ini.getStart(), fim: ini.getEnd(), novo: `{T(${JSON.stringify(ini.text)})}` });
            res.auto.push({ linha: linha(ini.getStart()), texto: ini.text });
          }
        } else if (!ATRIBUTOS.has(nome) && /\s/.test(ini.text) && pareceTexto(ini.text) && !/^(style|className|name|testID|source|mode|type|keyboardType)$/.test(nome))
          revisar(ini, `atributo "${nome}" fora da lista`);
        return;
      }
      if (ts.isJsxExpression(ini) && ini.expression && ATRIBUTOS.has(nome)) literaisExibidos(ini.expression, `atributo ${nome}`);
    }

    if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
      if (filhosSignificativos(n.parent).length === 1) literaisExibidos(n.expression, "filho de JSX");
      else {
        if (temLiteralExibido(n.expression)) revisar(n, "texto junto com variável ou outro elemento");
      }
    }

    if (ts.isPropertyAssignment(n) && PROPRIEDADES.has(n.name.getText().replace(/["']/g, "")) && temLiteralExibido(n.initializer)) {
      // dentro de função vira T(); fora (constante do arquivo) vira TC() e entra no relato
      literaisExibidos(n.initializer, `propriedade ${n.name.getText()}`);
    }

    if (ts.isCallExpression(n)) {
      const c = nomeChamada(n.expression);
      if (/^set\w*(Erro|Error|Aviso|Mensagem|Msg|Titulo|Texto|Label|Rotulo|Dica)\w*$/.test(c) && n.arguments[0]) literaisExibidos(n.arguments[0], c);
      const a = n.arguments;
      if (c === "Toast.show" && a[0] && ts.isObjectLiteralExpression(a[0])) {
        for (const p of a[0].properties)
          if (ts.isPropertyAssignment(p) && /^text[12]$/.test(p.name.getText())) literaisExibidos(p.initializer, "Toast");
      }
      if (c === "Alert.alert") {
        if (a[0]) literaisExibidos(a[0], "Alert");
        if (a[1]) literaisExibidos(a[1], "Alert");
        if (a[2] && ts.isArrayLiteralExpression(a[2]))
          for (const b of a[2].elements)
            if (ts.isObjectLiteralExpression(b))
              for (const p of b.properties)
                if (ts.isPropertyAssignment(p) && p.name.getText() === "text") literaisExibidos(p.initializer, "botão do Alert");
      }
      if (c === "Utils.Alert") {
        if (a[1]) literaisExibidos(a[1], "Utils.Alert");
        if (a[2]) literaisExibidos(a[2], "Utils.Alert");
      }
      if (/^console\./.test(c)) return; // log não se traduz
    }

    // Literal em português em qualquer outro lugar do código: só relata.
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && !marcados.has(n) && !dentroDeRelatado(n)) {
      const p = n.parent;
      const ignorar =
        ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p) ||
        (ts.isPropertyAssignment(p) && p.name === n) || ts.isElementAccessExpression(p) ||
        ts.isJsxAttribute(p) || ts.isExternalModuleReference(p);
      const texto = ts.isTemplateExpression(n) ? n.getText() : n.text;
      // na linha indicada, valor de propriedade técnica (ícone, cor, rota...) nunca é texto
      // ...nem argumento com cara de nome de campo (getUserValue("posto", "posto_servico"))
      const tecnica =
        (ts.isPropertyAssignment(p) && /^(icone|icon|name|cor|color|bg|tipo|type|id|key|route|rota|pathname|variant|mode|testID|codigo|code|valor|value)$/.test(p.name.getText())) ||
        (ts.isCallExpression(p) && p.arguments.includes(n) && ts.isStringLiteral(n) && /^[a-z][a-zA-Z0-9_]*$/.test(n.text));
      if (!ignorar && ((forcadas.has(linha(n.getStart())) && !tecnica) || (/[áéíóúâêôãõçÁÉÍÓÚÂÊÔÃÕÇ]|\b(de|do|da|não|para|com|seu|sua|sem|ao|no|na|um|uma)\b|^[A-ZÀ-Ú][a-zà-ú]+( [a-zà-ú]+)+/.test(texto) && pareceTexto(texto)))) {
        const comparacao = ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText());
        // onde o literal está: argumento de quem, valor de qual propriedade/variável
        let onde = "";
        for (let q = n, pq = n.parent; pq && !onde; q = pq, pq = pq.parent) {
          if (ts.isCallExpression(pq) && pq.arguments.includes(q)) onde = `arg ${pq.arguments.indexOf(q)} de ${nomeChamada(pq.expression) || "?"}()`;
          else if (ts.isPropertyAssignment(pq)) onde = `prop ${pq.name.getText()}`;
          else if (ts.isVariableDeclaration(pq)) onde = `var ${pq.name.getText()}`;
          else if (ts.isReturnStatement(pq)) onde = "return";
          else if (ts.isBinaryExpression(pq) && pq.operatorToken.kind === ts.SyntaxKind.EqualsToken) onde = `= ${pq.left.getText().slice(0, 30)}`;
          else if (ts.isArrayLiteralExpression(pq)) onde = "item de array";
          else if (ts.isBlock(pq) || ts.isSourceFile(pq)) break;
        }
        if (!comparacao && !tecnica && forcadas.has(linha(n.getStart()))) {
          // linha indicada por quem revisou (arquivo:linha): é texto de tela
          if (ts.isTemplateExpression(n)) envolverTemplate(n, "linha indicada");
          else envolverLiteral(n);
          return;
        }
        revisar(n, (comparacao ? "COMPARAÇÃO (valor, não traduzir aqui)" : "literal no código") + (onde ? ` · ${onde}` : ""));
      }
      if (ts.isTemplateExpression(n)) return;
    }

    ts.forEachChild(n, visitar);
  })(sf);

  if (!edicoes.length) return res;

  // Import do T: junto do último import do topo do arquivo.
  const eol = fonte.includes("\r\n") ? "\r\n" : "\n";
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const existente = imports.find((d) => d.moduleSpecifier.text === MODULO);
  if (edicoes.some((e) => /^\{?T\(/.test(e.novo))) usados.add("T");
  const nomes = ["T", "TC"].filter((x) => usados.has(x));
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

  const novo = ts.createSourceFile(arquivo, saida, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (novo.parseDiagnostics && novo.parseDiagnostics.length) {
    res.erro = "o resultado não compilaria; nada foi gravado: " + novo.parseDiagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")).join(" | ");
    return res;
  }
  if (!simular) fs.writeFileSync(arquivo, saida, "utf8");
  return res;
}

const args = process.argv.slice(2);
const simular = args.includes("--simular");
var FORCAR_TC = args.includes("--tc");
// "arquivo:12,40" = além do automático, marca os literais que começam nessas linhas
// (só os que a lista "para revisar" apontou como literal no código; comparação nunca).
const arquivos = args.filter((a) => !a.startsWith("--"));
let falhou = false;
for (const item of arquivos) {
  const m = /^(.*):([\d,]+)$/.exec(item);
  const a = m ? m[1] : item;
  const forcadas = new Set(m ? m[2].split(",").map(Number) : []);
  const r = processar(path.resolve(a), simular, forcadas);
  console.log(`\n== ${r.arquivo}: ${r.auto.length} marcados${simular ? " (simulação)" : ""}, ${r.revisar.length} para revisar à mão`);
  if (r.erro) {
    falhou = true;
    console.log("   ERRO: " + r.erro);
  }
  for (const x of r.revisar) console.log(`   ${x.linha}: [${x.motivo}] ${x.texto}`);
}
process.exit(falhou ? 1 : 0);
