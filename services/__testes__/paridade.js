/**
 * PARIDADE app × coletor — a exigência do projeto é "faça exatamente igual ao app".
 * Esta suíte faz a MESMA pergunta às duas implementações reais e compara:
 *
 *   app     · tirvumais-app-colaborador/services/PontoJornada.ts → descobrirCompetencia()
 *   coletor · tirvutab/services/PontoRegras.ts                   → descobrirCompetencia()
 *
 * O app lê o relógio por `new Date()`; o coletor recebe o instante por parâmetro — é a
 * única diferença deliberada entre os dois, porque no coletor a regra roda para o instante
 * da BATIDA (o `data_log`), e não para o relógio corrente. Por isso o relógio global é
 * congelado no instante do cenário antes de chamar o app.
 *
 * Mudou a regra no app? Esta suíte acusa. Ela é o alarme do "mudou em um, muda nos três"
 * (app, coletor e T-Consumer/CompetenciaPonto.cs).
 */
const { DIAS, data, diaDe, batida, jornada, comRelogioEm, criarPlacar } = require("./comum");

module.exports = function suite({ Coletor, App }) {
  if (!App) {
    console.log("\n═══ Paridade app × coletor ═══\n  (pulada — repo do app do colaborador ausente)");
    return 0;
  }
  const { chk, fechar } = criarPlacar("Paridade app × coletor (competência)");

  const SEX = "2026-09-18";
  const SAB = "2026-09-19";
  const DOM = "2026-09-20";
  const SEG = "2026-09-21";
  const TER = "2026-09-22";

  const noturnaSoSex = jornada([diaDe(SEX)], ["19:00", "07:00"], { interjornada: "11:00" });
  const noturna12x36 = jornada(DIAS, ["19:00", "07:00"], { interjornada: "11:00" });
  const noturnaPausa = jornada(DIAS, ["19:00", "23:00", "00:00", "07:00"], { interjornada: "11:00" });
  const noturnaPre = jornada(DIAS, ["19:00", "23:00", "00:00", "07:00"], { interjornada: "11:00", pre_assinalado: "S" });
  const diurna = jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], { interjornada: "11:00" });
  const semInterj = jornada(DIAS, ["19:00", "07:00"], {}); // ausente → fallback jornada − 2h
  const interjZero = jornada(DIAS, ["19:00", "07:00"], { interjornada: "00:00" }); // 0h é valor REAL

  const E1 = [batida(`${SEX} 19:00:00`, 1, SEX)];
  const E2 = [...E1, batida(`${SEX} 23:00:00`, 2, SEX)];
  const E3 = [...E2, batida(`${SAB} 00:05:00`, 3, SEX)];
  const E4 = [...E3, batida(`${SAB} 07:00:00`, 4, SEX)];
  const D1 = [batida(`${SEG} 08:00:00`, 1, SEG)];

  const CASOS = [
    ["noturno · entrada 19:00 sex, sem histórico", [], noturnaSoSex, `${SEX} 19:00:00`],
    ["noturno · saída 07:00 sáb", E1, noturnaSoSex, `${SAB} 07:00:00`],
    ["noturno · fronteira 17:59 sáb", E1, noturnaSoSex, `${SAB} 17:59:00`],
    ["noturno · fronteira 18:01 sáb", E1, noturnaSoSex, `${SAB} 18:01:00`],
    ["noturno · dreno tardio dom 10:00", E1, noturnaSoSex, `${DOM} 10:00:00`],
    ["12x36 · saída 07:00 sáb (sáb tbm é jornada)", E1, noturna12x36, `${SAB} 07:00:00`],
    ["12x36 · entrada da 2ª noite 19:00 sáb", E4, noturna12x36, `${SAB} 19:00:00`],
    ["12x36 · madrugada 02:00 sáb sem entrada", [], noturna12x36, `${SAB} 02:00:00`],
    ["noturno c/ pausa · retorno 00:05 sáb", E2, noturnaPausa, `${SAB} 00:05:00`],
    ["noturno c/ pausa · saída 07:00 sáb", E3, noturnaPausa, `${SAB} 07:00:00`],
    ["noturno c/ pausa · jornada fechada, 08:00 sáb", E4, noturnaPausa, `${SAB} 08:00:00`],
    ["noturno PRÉ-ASSINALADO · saída 07:00 sáb", E1, noturnaPre, `${SAB} 07:00:00`],
    ["interjornada AUSENTE (fallback jornada − 2h)", E1, semInterj, `${SAB} 17:00:00`],
    ["interjornada 00:00 (valor real, não nulo)", E1, interjZero, `${SAB} 11:30:00`],
    ["diurno · 12:00 seg com entrada 08:00", D1, diurna, `${SEG} 12:00:00`],
    ["diurno · 23:00 seg (fora da vigência)", D1, diurna, `${SEG} 23:00:00`],
    ["diurno · madrugada 03:00 ter", D1, diurna, `${TER} 03:00:00`],
    ["sem jornada nenhuma · 10:00 seg", [], {}, `${SEG} 10:00:00`],
    ["batida sem data_competencia (só `data`)",
      [{ data: "18/09/2026", hora: "19:00", data_log: `${SEX} 19:00:00`, id_rh_ponto_tipo: 1 }],
      noturnaSoSex, `${SAB} 07:00:00`],
  ];

  for (const [nome, pontos, j, agora] of CASOS) {
    const doApp = comRelogioEm(agora, () =>
      App.descobrirCompetencia(pontos, j, j && j.interjornada).competenciaDate,
    );
    const doColetor = Coletor.descobrirCompetencia(pontos, j, j && j.interjornada, data(agora));
    chk(`${nome} → ${Coletor.ymd(doApp)}`, Coletor.ymd(doColetor), Coletor.ymd(doApp));
  }

  return fechar();
};
