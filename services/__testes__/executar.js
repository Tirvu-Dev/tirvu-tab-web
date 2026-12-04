/**
 * Runner das suítes de regra de ponto do coletor. Sem dependência nenhuma: usa o `tsc`
 * que já está no projeto para transpilar os arquivos PUROS e roda tudo no Node.
 *
 *   npm run test:ponto
 *
 * As três suítes respondem perguntas diferentes:
 *   cenarios.js     — a regra faz o certo? (noturno, pré-assinalado, travas)
 *   paridade.js     — a regra é IGUAL à do app do colaborador? (a exigência do projeto)
 *   convivencia.js  — onde o coletor novo e o antigo discordam durante a atualização?
 *   galeria.js      — a galeria facial põe o rosto no NOME CERTO? (dono por identidade,
 *                     corrida do reprocessamento, par JSON+binário, cadastro, 1:1,
 *                     vínculo do cache, migração do formato 1, carga em lotes)
 *
 * A paridade precisa do repo do app do colaborador ao lado. Se ele não estiver na máquina,
 * a suíte é PULADA com aviso — as outras duas rodam do mesmo jeito.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const AQUI = __dirname;
const TIRVUTAB = path.resolve(AQUI, "..", "..");
const REPO = path.resolve(TIRVUTAB, "..");

/** O repo do app do colaborador — origem da regra que o coletor porta. */
const APP_COLABORADOR =
  process.env.APP_COLABORADOR ||
  path.resolve(REPO, "..", "tirvumais-app-colaborador", "tirvumais");

// O compilador é chamado pelo .js da lib, não pelo atalho de node_modules/.bin:
// no Windows o atalho é um .cmd e o spawn direto dele falha com EINVAL.
const tsc = path.join(TIRVUTAB, "node_modules", "typescript", "lib", "tsc.js");
if (!fs.existsSync(tsc)) {
  console.error(`[ponto] typescript não encontrado em ${tsc} — rode 'npm install' antes.`);
  process.exit(1);
}

const saida = fs.mkdtempSync(path.join(os.tmpdir(), "regras-ponto-"));

/** Transpila um .ts PURO (sem imports) para CommonJS em `saida`. */
const transpilar = (arquivo) => {
  execFileSync(
    process.execPath,
    [tsc, arquivo, "--target", "es2020", "--module", "commonjs", "--outDir", saida, "--skipLibCheck"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  return path.join(saida, path.basename(arquivo).replace(/\.ts$/, ".js"));
};

const coletorTs = path.join(TIRVUTAB, "services", "PontoRegras.ts");
const appTs = path.join(APP_COLABORADOR, "services", "PontoJornada.ts");

let Coletor;
try {
  Coletor = require(transpilar(coletorTs));
} catch (e) {
  console.error("[ponto] falha ao transpilar services/PontoRegras.ts:\n", String(e.stdout || e));
  process.exit(1);
}

let App = null;
if (fs.existsSync(appTs)) {
  try {
    App = require(transpilar(appTs));
  } catch (e) {
    console.warn("[ponto] não consegui transpilar o PontoJornada.ts do app:", String(e.stdout || e));
  }
} else {
  console.warn(
    `[ponto] repo do app do colaborador não encontrado em ${APP_COLABORADOR}\n` +
      "        → a suíte de PARIDADE será pulada. Defina APP_COLABORADOR para apontar o caminho.",
  );
}

// O formulário do checklist do terminal (puro, sem imports).
let Checklist = null;
try {
  Checklist = require(transpilar(path.join(TIRVUTAB, "services", "ChecklistTerminalForm.ts")));
} catch (e) {
  console.error("[ponto] falha ao transpilar services/ChecklistTerminalForm.ts:\n", String(e.stdout || e));
}

// As regras do carimbo de foto/vídeo do checklist (puro, sem imports).
let Carimbo = null;
try {
  Carimbo = require(transpilar(path.join(TIRVUTAB, "services", "CarimboMidia.ts")));
} catch (e) {
  console.error("[ponto] falha ao transpilar services/CarimboMidia.ts:\n", String(e.stdout || e));
}

const ctx = { Coletor, App, Checklist, Carimbo };
let falhas = 0;
for (const suite of ["cenarios", "paridade", "convivencia", "galeria", "ciclo", "intervalo", "checklistTerminal", "carimboMidia"]) {
  const mod = require(path.join(AQUI, `${suite}.js`));
  falhas += mod(ctx) || 0;
}

fs.rmSync(saida, { recursive: true, force: true });

console.log(
  falhas === 0
    ? "\n✓ Todas as suítes passaram.\n"
    : `\n✗ ${falhas} verificação(ões) falharam.\n`,
);
process.exit(falhas === 0 ? 0 : 1);
