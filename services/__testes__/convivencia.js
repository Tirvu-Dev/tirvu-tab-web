/**
 * CONVIVÊNCIA — o parque atualiza aos poucos, aparelho por aparelho, e os dois caminhos
 * gravam no MESMO banco do tenant enquanto isso:
 *
 *   coletor ANTIGO → monólito tab.tirvumais.com.br, que decide no SQL dele:
 *                    tipo = MAX(tipo < 4) + 1 · competência pela janela de 13h
 *   coletor NOVO   → T-ARC → RabbitMQ → T-Consumer, que decide pela regra do APP:
 *                    tipo = próximo card da jornada · competência = descobrirCompetencia
 *
 * Esta suíte roda as DUAS regras sobre o mesmo histórico e MEDE onde elas discordam. Não é
 * um teste de "passou/falhou" da regra nova: a nova está certa nos dois casos em que elas
 * divergem. É o mapa de risco da migração — quais jornadas não podem ter o mesmo
 * colaborador batendo em aparelhos de versões diferentes na MESMA competência.
 *
 * Como ler: cada linha marcada DIVERGE é uma jornada que, hoje, o caminho antigo já grava
 * errado. A divergência só vira problema real quando as batidas de UMA jornada se dividem
 * entre um coletor velho e um novo — daí a regra de rollout ser por POSTO inteiro.
 */
const { DIAS, data, diaDe, batida, jornada, criarPlacar } = require("./comum");

/** Competência do monólito: a da última batida se < 13h; senão o dia do evento. */
const competenciaMonolito = (R, pontos, agora) => {
  let ultimaTs = null;
  let ultimaComp = null;
  for (const p of pontos) {
    const t = R.pontoParaTimestamp(p);
    if (!Number.isFinite(t) || t > agora.getTime()) continue;
    if (ultimaTs == null || t > ultimaTs) {
      ultimaTs = t;
      ultimaComp = p.data_competencia;
    }
  }
  if (ultimaTs != null && agora.getTime() - ultimaTs < 13 * 3600000) return ultimaComp;
  return R.ymd(agora);
};

/** Tipo do monólito: MAX(id_rh_ponto_tipo < 4) + 1 dentro da competência. */
const tipoMonolito = (pontos, comp) => {
  let max = 0;
  for (const p of pontos) {
    if (p.data_competencia !== comp) continue;
    const t = Number(p.id_rh_ponto_tipo) || 0;
    if (t < 4 && t > max) max = t;
  }
  return max + 1;
};

module.exports = function suite({ Coletor: R }) {
  const { info } = criarPlacar("Convivência: coletor antigo × coletor novo");

  const SEX = "2026-09-18";
  const SAB = "2026-09-19";
  const SEG = "2026-09-21";

  const jDiurna = jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], { interjornada: "11:00" });
  const jPre = jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], { interjornada: "11:00", pre_assinalado: "S" });
  const jNoturna = jornada(DIAS, ["19:00", "07:00"], { interjornada: "11:00" });
  const jNoturnaPre = jornada(DIAS, ["19:00", "23:00", "00:00", "07:00"], { interjornada: "11:00", pre_assinalado: "S" });
  const j6 = jornada(DIAS, ["06:00", "10:00", "10:20", "14:00", "14:20", "18:00"], { interjornada: "11:00" });

  const CASOS = [
    ["diurno 4 batidas · 2ª (12:00)", jDiurna, [batida(`${SEG} 08:00:00`, 1, SEG)], `${SEG} 12:00:00`],
    ["diurno 4 batidas · 4ª (17:00)", jDiurna,
      [batida(`${SEG} 08:00:00`, 1, SEG), batida(`${SEG} 12:00:00`, 2, SEG), batida(`${SEG} 13:00:00`, 3, SEG)],
      `${SEG} 17:00:00`],
    ["PRÉ-ASSINALADO · 2ª batida = a saída", jPre, [batida(`${SEG} 08:00:00`, 1, SEG)], `${SEG} 17:00:00`],
    ["PRÉ-ASSINALADO · 3ª batida (já fechada)", jPre,
      [batida(`${SEG} 08:00:00`, 1, SEG), batida(`${SEG} 17:00:00`, 4, SEG)], `${SEG} 17:40:00`],
    ["noturno · saída 07:00 sáb", jNoturna, [batida(`${SEX} 19:00:00`, 1, SEX)], `${SAB} 07:00:00`],
    ["noturno · saída atrasada 09:30 sáb (14h30)", jNoturna, [batida(`${SEX} 19:00:00`, 1, SEX)], `${SAB} 09:30:00`],
    ["noturno PRÉ-ASSINALADO · saída 07:00 sáb", jNoturnaPre, [batida(`${SEX} 19:00:00`, 1, SEX)], `${SAB} 07:00:00`],
    ["jornada de 6 batidas · 5ª (14:20)", j6,
      [batida(`${SEG} 06:00:00`, 1, SEG), batida(`${SEG} 10:00:00`, 2, SEG),
       batida(`${SEG} 10:20:00`, 3, SEG), batida(`${SEG} 14:00:00`, 4, SEG)], `${SEG} 14:20:00`],
    ["jornada de 6 batidas · 6ª (18:00)", j6,
      [batida(`${SEG} 06:00:00`, 1, SEG), batida(`${SEG} 10:00:00`, 2, SEG),
       batida(`${SEG} 10:20:00`, 3, SEG), batida(`${SEG} 14:00:00`, 4, SEG),
       batida(`${SEG} 14:20:00`, 5, SEG)], `${SEG} 18:00:00`],
  ];

  info(`${"cenário".padEnd(42)} ${"ANTIGO".padEnd(20)} ${"NOVO".padEnd(20)}`);
  let divergem = 0;
  for (const [nome, j, pontos, agoraStr] of CASOS) {
    const agora = data(agoraStr);
    const compA = competenciaMonolito(R, pontos, agora);
    const tipoA = tipoMonolito(pontos, compA);

    const compN = R.descobrirCompetencia(pontos, j, j.interjornada, agora);
    const { proximo } = R.proximoCard(pontos, j, compN);
    const compNs = R.ymd(compN);
    const tipoN = proximo ? proximo.ordem : null;

    const igual = compA === compNs && tipoA === tipoN;
    if (!igual) divergem++;
    info(
      `${nome.padEnd(42)} ${`${compA} t=${tipoA}`.padEnd(20)} ` +
        `${`${compNs} t=${tipoN === null ? "recusa" : tipoN}`.padEnd(20)} ${igual ? "igual" : "DIVERGE"}`,
    );
  }

  console.log(
    `  ── ${CASOS.length - divergem}/${CASOS.length} idênticos · ${divergem} jornada(s) em que ` +
      "misturar versões no MESMO colaborador grava tipos diferentes",
  );
  // Levantamento, não veredito: a divergência é do caminho ANTIGO, e some sozinha
  // quando o último coletor da base for atualizado. Nada aqui reprova a suíte.
  return 0;
};
