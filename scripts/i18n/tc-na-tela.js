#!/usr/bin/env node
// Acha valores marcados com TC (ficam em português) que chegam na TELA sem passar por TM.
// TC é só marcação: o texto segue em português para o código comparar/enviar, e a tradução
// tem que acontecer na exibição — TM(valor). Se a exibição esqueceu o TM, em inglês/espanhol
// aparece português. A prova do conferir.js não pega isso (em português tudo é identidade).
//
// Fontes (por arquivo e exportadas): propriedade "x: TC(...)", variável cujo valor contém TC,
// função que devolve TC. Exibição: filho de JSX, atributo de texto, Alert/Toast, variável de
// T(...,{...}). Avisa quando a expressão exibida usa uma fonte fora de T/TM/TJ.
//   node scripts/i18n/tc-na-tela.js            (lista os casos)
const fs = require("fs");
const path = require("path");
const ts = require(path.resolve(__dirname, "..", "..", "node_modules", "typescript"));

const RAIZ = path.resolve(__dirname, "..", "..");
const PASTAS = ["app", "components", "screens", "services", "utils", "hooks", "contexts"];
const ATRIB_TEXTO = new Set([
  "title", "subtitle", "label", "text", "placeholder", "message", "description", "descricao",
  "titulo", "subtitulo", "mensagem", "texto", "confirmText", "cancelText", "funcao", "headerTitle",
  "emptyText", "rotulo", "legenda", "aviso", "erro", "hint", "accessibilityLabel", "buttonText",
]);
const TRADUZ = new Set(["T", "TM", "TJ"]);
// LISTA.map(...)/LISTA.length/LISTA.find(...): a lista em si não é exibida (o item lido de dentro é
// que pode ser, e esse é pego pela propriedade ou pela exibição dentro do callback)
const METODOS_LISTA = /^(map|forEach|filter|find|findIndex|some|every|length|includes|indexOf|slice|keys|entries|values|reduce)$/;
const LEITURA_DE_LISTA = (n) => ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && METODOS_LISTA.test(n.parent.name.text);

function arquivos(dir, lista = []) {
  if (!fs.existsSync(dir)) return lista;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") arquivos(p, lista); }
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !p.endsWith(path.join("utils", "i18n.ts"))) lista.push(p);
  }
  return lista;
}

const nomeChamada = (n) => (ts.isCallExpression(n) && ts.isIdentifier(n.expression) ? n.expression.text : null);
function contemTC(n) {
  let achou = false;
  (function v(x) { if (achou) return; if (nomeChamada(x) === "TC") { achou = true; return; } ts.forEachChild(x, v); })(n);
  return achou;
}

const fontes = PASTAS.flatMap((d) => arquivos(path.join(RAIZ, d)));
const analise = fontes.map((f) => {
  const txt = fs.readFileSync(f, "utf8");
  return { f, txt, sf: ts.createSourceFile(f, txt, ts.ScriptTarget.Latest, true, /x$/.test(f) ? ts.ScriptKind.TSX : ts.ScriptKind.TS) };
});

// 1) fontes de TC
const exportados = new Map(); // nome -> arquivo
for (const a of analise) {
  a.props = new Set(); a.vars = new Set(); a.funcs = new Set();
  (function v(n) {
    if (ts.isPropertyAssignment(n) && n.name && contemTC(n.initializer) && !ts.isFunctionLike(n.initializer))
      a.props.add(n.name.getText().replace(/["']/g, ""));
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && contemTC(n.initializer)) {
      if (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) a.funcs.add(n.name.text);
      else a.vars.add(n.name.text);
    }
    if (ts.isFunctionDeclaration(n) && n.name && n.body && contemTC(n.body)) a.funcs.add(n.name.text);
    ts.forEachChild(n, v);
  })(a.sf);
  for (const nome of [...a.vars, ...a.funcs])
    if (new RegExp(`export\\s+(const|let|function|async function)\\s+${nome}\\b`).test(a.txt)) exportados.set(nome, a.f);
}
if (process.argv.includes("--exportados")) {
  for (const [nome, f] of exportados) console.log(nome.padEnd(34), path.relative(RAIZ, f).replace(/\\/g, "/"));
  process.exit(0);
}
// --global: propriedade com TC em QUALQUER arquivo vale em todos (objeto passado por prop para
// outro componente). Dá ruído (titulo/label do servidor), por isso é opcional, para revisar.
if (process.argv.includes("--global")) {
  const todas = new Set(analise.flatMap((a) => [...a.props]));
  for (const a of analise) a.props = new Set(todas);
}
// importados: o nome exportado com TC vale como fonte no arquivo que importa
for (const a of analise)
  for (const [nome, f] of exportados)
    if (f !== a.f && new RegExp(`import[^;]*\\b${nome}\\b[^;]*from`).test(a.txt)) a.vars.add(nome);

// derivados: LISTA.map((item) => ...) e const x = LISTA[i] / LISTA.find(...) — o item é do TC
for (const a of analise) {
  const ehLista = (e) => e && ts.isIdentifier(e) && a.vars.has(e.text);
  let mudou = true;
  while (mudou) {
    mudou = false;
    const add = (nome) => { if (!a.vars.has(nome)) { a.vars.add(nome); a.derivados = (a.derivados || new Set()).add(nome); mudou = true; } };
    (function v(n) {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ehLista(n.expression.expression) &&
          /^(map|forEach|filter|find|some|every)$/.test(n.expression.name.text)) {
        const cb = n.arguments[0];
        if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters[0] && ts.isIdentifier(cb.parameters[0].name))
          add(cb.parameters[0].name.text);
      }
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        let e = n.initializer;
        while (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
        if ((ts.isElementAccessExpression(e) && ehLista(e.expression)) ||
            (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ehLista(e.expression.expression) && e.expression.name.text === "find"))
          add(n.name.text);
      }
      ts.forEachChild(n, v);
    })(a.sf);
  }
}

// estado: const [x, setX] = useState(...) e setX(...) recebe valor com TC ou mensagem do servidor
// (resp.erros, .motivo, .message, .mensagem) → exibir x precisa de TM
const DO_SERVIDOR = /\.(erros|motivo|message|mensagem)\b/;
for (const a of analise) {
  const setters = new Map();
  (function v(n) {
    if (ts.isVariableDeclaration(n) && ts.isArrayBindingPattern(n.name) && n.initializer && ts.isCallExpression(n.initializer) &&
        /useState$/.test(n.initializer.expression.getText())) {
      const [x, set] = n.name.elements;
      if (x && set && ts.isBindingElement(x) && ts.isBindingElement(set) && ts.isIdentifier(x.name) && ts.isIdentifier(set.name))
        setters.set(set.name.text, x.name.text);
    }
    ts.forEachChild(n, v);
  })(a.sf);
  const usaTC = (e) => {
    let achou = false;
    (function v(x) {
      if (achou) return;
      const nc = nomeChamada(x);
      if (nc && TRADUZ.has(nc)) return;
      if (nc === "TC" || (nc && a.funcs.has(nc))) { achou = true; return; }
      if (ts.isPropertyAccessExpression(x) && a.props.has(x.name.text)) { achou = true; return; }
      if (ts.isIdentifier(x) && a.vars.has(x.text)) { achou = true; return; }
      if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) return;
      ts.forEachChild(x, v);
    })(e);
    return achou || DO_SERVIDOR.test(e.getText());
  };
  (function v(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && setters.has(n.expression.text) && n.arguments[0] &&
        !ts.isArrowFunction(n.arguments[0]) && usaTC(n.arguments[0])) {
      const nome = setters.get(n.expression.text);
      a.vars.add(nome);
      (a.estados = a.estados || new Set()).add(nome);
    }
    ts.forEachChild(n, v);
  })(a.sf);
}

// 2) exibições
const casos = [];
for (const a of analise) {
  const usaFonte = (expr) => {
    const achados = [];
    (function v(n, emTeste) {
      const nc = nomeChamada(n);
      if (nc && TRADUZ.has(nc)) return; // já traduz
      if (nc === "TC") return; // literal marcado direto na exibição: o conferir/envolver cuidam
      if (ts.isConditionalExpression(n)) { v(n.condition, true); v(n.whenTrue, false); v(n.whenFalse, false); return; }
      if (ts.isBinaryExpression(n) && /^(===|!==|==|!=|<|>|<=|>=)$/.test(n.operatorToken.getText())) return;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) { v(n.left, true); v(n.right, emTeste); return; }
      if (ts.isPropertyAccessExpression(n) && a.props.has(n.name.text) && !emTeste) achados.push(n.getText());
      else if (ts.isIdentifier(n) && (a.vars.has(n.text)) && !emTeste && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !LEITURA_DE_LISTA(n)) achados.push(n.text);
      if (nc && a.funcs.has(nc) && !emTeste) { achados.push(n.getText()); return; }
      if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return; // callbacks (onPress...) não são texto
      // JSX aninhado é visitado como exibição própria (sem relatar o bloco de fora inteiro)
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) return;
      ts.forEachChild(n, (c) => v(c, emTeste));
    })(expr, false);
    return achados;
  };
  const registra = (n, onde) => {
    const achados = usaFonte(n);
    if (achados.length) {
      const linha = a.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      casos.push(`${path.relative(RAIZ, a.f).replace(/\\/g, "/")}:${linha}  [${onde}]  ${[...new Set(achados)].join(", ")}  ⟵  ${n.getText().replace(/\s+/g, " ").slice(0, 110)}`);
    }
  };
  (function v(n) {
    if (ts.isJsxExpression(n) && n.expression) {
      const p = n.parent;
      if (ts.isJsxElement(p) || ts.isJsxFragment(p)) registra(n.expression, "jsx");
      else if (ts.isJsxAttribute(p) && ATRIB_TEXTO.has(p.name.getText())) registra(n.expression, p.name.getText());
    }
    if (ts.isCallExpression(n)) {
      const alvo = n.expression.getText();
      if (/(^|\.)Alert\.alert$/.test(alvo)) n.arguments.slice(0, 2).forEach((x) => registra(x, "alert"));
      // Utils.Alert não entra: ele mesmo passa título e mensagem por TM (utils/Utils.tsx)
      if (/Toast\.show$/.test(alvo) && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0]))
        for (const p of n.arguments[0].properties) if (ts.isPropertyAssignment(p) && /^text[12]$/.test(p.name.getText())) registra(p.initializer, "toast");
      if (nomeChamada(n) === "T" && n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1]))
        for (const p of n.arguments[1].properties) {
          if (ts.isPropertyAssignment(p)) registra(p.initializer, "var de T");
          else if (ts.isShorthandPropertyAssignment(p) && a.vars.has(p.name.text)) registra(p.name, "var de T");
        }
      if (/^set[A-Z]\w*(Erro|Error|Aviso|Mensagem|Msg|Titulo|Texto|Status)$/.test(alvo)) n.arguments.slice(0, 1).forEach((x) => registra(x, "setter"));
    }
    ts.forEachChild(n, v);
  })(a.sf);
}

console.log(casos.length ? casos.join("\n") : "nenhum caso");
console.log(`\n${casos.length} caso(s)`);
