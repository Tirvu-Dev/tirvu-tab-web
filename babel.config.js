// babel.config.js — antes deste arquivo o projeto usava o default implícito do Expo
// (babel-preset-expo). Ele existe por UM motivo: remover console.log/info/debug dos
// builds de PRODUÇÃO (release/Play). O Hermes EXECUTA console.* em release (serialização
// de objetos grandes + I/O nativo) e o app tem ~560 chamadas, várias em caminhos quentes
// (sync, foco de tela, loops). console.warn e console.error são MANTIDOS de propósito —
// são os diagnósticos operacionais (ex.: "[Sync] SIGNATURE rejeitada", marcadores de
// perda) que aparecem no adb logcat em produção.
const fs = require("fs");
const path = require("path");

/**
 * O build de TESTE (`services/ModoTeste.ts`) precisa do oposto: ele existe para validar
 * o reconhecimento em campo, e é pelos `console.log` que saem os números que interessam
 * (ms, ciclos, distância, folga, provedor do ONNX Runtime, resumo da galeria). Com eles
 * removidos, o `adb logcat` fica mudo e o teste vira "pareceu que funcionou".
 *
 * ⚠️ A decisão é LIDA do `ModoTeste.ts`, de propósito, em vez de uma variável de ambiente
 * própria. Uma segunda chave seria uma chave a mais para alguém esquecer ligada — e o
 * estrago (build de produção gastando I/O com log em caminho quente) é silencioso.
 * Assim existe UM interruptor: desligar `MODO_SO_RECONHECIMENTO` devolve o app ao
 * comportamento de produção nas duas frentes de uma vez.
 */
const CAMINHO_MODO_TESTE = path.join(__dirname, "services", "ModoTeste.ts");

function ehBuildDeTeste() {
  try {
    const fonte = fs.readFileSync(CAMINHO_MODO_TESTE, "utf8");
    return /export\s+const\s+MODO_SO_RECONHECIMENTO\s*=\s*true\b/.test(fonte);
  } catch {
    // Sem o arquivo, o seguro é se comportar como produção.
    return false;
  }
}

module.exports = function (api) {
  // Sem isto o Babel guardaria a primeira decisão em cache e um build seguinte com a
  // chave trocada sairia com o comportamento antigo.
  api.cache.invalidate(ehBuildDeTeste);

  const deTeste = ehBuildDeTeste();
  if (deTeste) {
    console.warn(
      "[babel] MODO_SO_RECONHECIMENTO ligado: console.log MANTIDO no bundle. " +
        "Não use este build em produção.",
    );
  }

  return {
    presets: ["babel-preset-expo"],
    env: {
      production: {
        plugins: deTeste
          ? []
          : [["transform-remove-console", { exclude: ["error", "warn"] }]],
      },
    },
  };
};
