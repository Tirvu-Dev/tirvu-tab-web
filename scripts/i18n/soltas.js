#!/usr/bin/env node
// Varredura larga: literais com cara de texto de tela que NÃO passaram por T/TC/TJ/TM —
// inclusive palavra solta ("Empresa", "Tipo") e frase sem acento, que o envolver.js não pega.
// Só relata; quem decide é a revisão (valor comparado, código e dado ficam em português).
//   node scripts/i18n/soltas.js [arquivo...]    (sem arquivos: o app inteiro)
const fs = require("fs");
const path = require("path");
const RAIZ = path.resolve(__dirname, "..", "..");
const ts = require(path.join(RAIZ, "node_modules", "typescript"));

const TECNICAS = /^(icone|icon|iconName|name|cor|color|bg|backgroundColor|tipo|type|id|key|route|rota|pathname|variant|mode|testID|codigo|code|valor|value|status|categoria|motivo|origem|method|headers|uri|url|source|fontFamily|fontWeight|position|textAlign|resizeMode|keyboardType|autoCapitalize|autoComplete|textContentType|returnKeyType|animationType|pointerEvents|accessibilityRole|canal|canalTipo|formato|mime|mimeType|extensao|path)$/;
const CHAMADAS_TECNICAS = /^(require|fetch|includes|startsWith|endsWith|indexOf|replace|replaceAll|split|match|test|getItem|setItem|removeItem|multiGet|join|padStart|padEnd|toLocaleString|toLocaleDateString|Number|parseInt|parseFloat|encodeURIComponent|decodeURIComponent|navigate|replace|setOptions|addEventListener|emit|on|off|get|post|put|delete|request|fetchJson|log|warn|error|info|debug)$/;
const PARTICULAS = new Set(["CPF", "CNPJ", "PIX", "GPS", "API", "URL", "OK", "PDF", "JSON", "UTC", "WhatsApp", "Tirvu", "TIRVU", "Tirvu+", "TIRVU+", "Email", "E-mail"]);

const parece = (t) => {
  t = t.trim();
  if (t.length < 3 || PARTICULAS.has(t)) return false;
  if (!/[A-Za-zÀ-ÿ]{3,}/.test(t)) return false;
  if (/^(https?:|file:|data:|#|\/|\.|@|\$\{)/.test(t)) return false;
  if (/^[a-z0-9_.\-/:]+$/.test(t)) return false; // identificador, chave, caminho
  if (/^[A-Z0-9_]+$/.test(t)) return false; // código (PENDENTE, ENTRADA)
  if (/^[a-z]+[A-Z][A-Za-z]*$/.test(t)) return false; // camelCase
  if (/[<>{};=]|=>/.test(t)) return false; // código / HTML / CSS
  return /[áéíóúâêôãõçÁÉÍÓÚÂÊÔÃÕÇ]/.test(t) || /^[A-ZÀ-Ú][a-zà-ú]/.test(t) || / [a-zà-ú]{2,} /.test(t);
};

const pastas = ["app", "screens", "components", "contexts", "hooks", "services", "utils"];
const varrer = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : varrer(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
let arquivos = process.argv.slice(2).map((a) => path.resolve(a));
if (!arquivos.length) arquivos = pastas.filter((p) => fs.existsSync(path.join(RAIZ, p))).flatMap((p) => varrer(path.join(RAIZ, p)));

for (const arq of arquivos) {
  const sf = ts.createSourceFile(arq, fs.readFileSync(arq, "utf8"), ts.ScriptTarget.Latest, true, arq.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = path.relative(RAIZ, arq).split(path.sep).join("/");
  (function v(n) {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isLiteralTypeNode(n) || ts.isTypeNode(n)) return;
    if (ts.isCallExpression(n)) {
      const nome = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : "";
      const alvo = n.expression.getText();
      if (["T", "TC", "TJ", "TM"].includes(nome) || /^console\./.test(alvo) || CHAMADAS_TECNICAS.test(nome)) return;
    }
    if (ts.isNewExpression(n) && n.expression.getText() === "Error") return; // erro interno
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const p = n.parent;
      const pula =
        (ts.isPropertyAssignment(p) && (p.name === n || TECNICAS.test(p.name.getText().replace(/["']/g, "")))) ||
        (ts.isJsxAttribute(p) && TECNICAS.test(p.name.getText())) ||
        (ts.isBinaryExpression(p) && /^(===|!==|==|!=)$/.test(p.operatorToken.getText())) ||
        ts.isCaseClause(p) || ts.isElementAccessExpression(p) || ts.isPropertyAccessExpression(p);
      if (!pula && parece(n.text)) {
        const lin = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
        console.log(`${rel}:${lin}  ${JSON.stringify(n.text).slice(0, 110)}  [${p.getText().replace(/\s+/g, " ").slice(0, 60)}]`);
      }
    }
    ts.forEachChild(n, v);
  })(sf);
}
