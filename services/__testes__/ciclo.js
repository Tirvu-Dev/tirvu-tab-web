/**
 * Escala de ciclo (4x4, 7x7): a pessoa toca ENTRADA ou SAÍDA depois do reconhecimento, e a
 * resposta muda o lugar previsto da batida (o mesmo que o T-Consumer grava,
 * CompetenciaPonto.LugarPeloSentido) e as travas desta batida. Sem resposta, nada muda.
 */
const { DIAS, data, batida, pessoa, jornada, criarPlacar } = require("./comum");

module.exports = function suite({ Coletor: R }) {
  const { chk, fechar } = criarPlacar("Escala de ciclo: ENTRADA/SAÍDA tocada pela pessoa");

  const avaliar = (j, pontos, agora, sentido, posto = null) => {
    const a = R.avaliarBatida({ pessoa: pessoa(), jornada: j, posto, pontos, agora: data(agora), sentido });
    return a.recusa ? `RECUSA:${a.recusa.motivo}` : `${a.competencia}/${a.proximo && a.proximo.ordem}`;
  };

  // 7x7 da BRAVA: 06:30-18:30, 2 marcações, todos os dias.
  const j12 = jornada(DIAS, ["06:30", "18:30"], { ciclo: "S", interjornada: "11:00" });
  // 4x4 com o almoço batido.
  const j4 = jornada(DIAS, ["07:00", "11:00", "12:00", "19:00"], { ciclo: "S", interjornada: "11:00" });
  // noite de 12h.
  const jNoite = jornada(DIAS, ["19:00", "07:00"], { ciclo: "S", interjornada: "11:00" });

  chk("jornadaEhCiclo: 'S' sim; 'N', vazio e sem jornada não",
    [R.jornadaEhCiclo(j12), R.jornadaEhCiclo({ ciclo: "N" }), R.jornadaEhCiclo({}), R.jornadaEhCiclo(null)].join(","),
    "true,false,false,false");

  chk("diurno sem a entrada: 18:20 SAÍDA vai para a saída do próprio dia",
    avaliar(j12, [], "2027-05-03 18:20:00", "S"), "2027-05-03/2");
  chk("a mesma 18:20 sem resposta: a regra de sempre (abre o dia como entrada)",
    avaliar(j12, [], "2027-05-03 18:20:00", null), "2027-05-03/1");
  chk("na manhã seguinte, 06:21 ENTRADA abre o dia (sem cadeia)",
    avaliar(j12, [batida("2027-05-03 18:20:00", 2, "2027-05-03")], "2027-05-04 06:21:00", "E"), "2027-05-04/1");
  chk("noturno sem a entrada: 06:20 SAÍDA é a saída da noite anterior",
    avaliar(j12, [], "2027-05-06 06:20:00", "S"), "2027-05-05/2");

  const cadeia = [batida("2027-05-10 18:20:00", 1, "2027-05-10")];
  chk("18:20 de coletor antigo no card 1 + 06:21 ENTRADA: esta abre 11/05",
    avaliar(j12, cadeia, "2027-05-11 06:21:00", "E"), "2027-05-11/1");
  chk("a mesma forma com 06:21 SAÍDA: é a saída da noite de 10/05",
    avaliar(j12, cadeia, "2027-05-11 06:21:00", "S"), "2027-05-10/2");

  chk("ENTRADA de novo no mesmo turno: sem lugar coerente, fica o da regra (2)",
    avaliar(j12, [batida("2027-05-12 06:20:00", 1, "2027-05-12")], "2027-05-12 08:00:00", "E"), "2027-05-12/2");

  chk("4x4: SAÍDA às 18:50 sem a volta do almoço vai para o card 4",
    avaliar(j4, [batida("2027-05-14 07:00:00", 1, "2027-05-14"), batida("2027-05-14 11:00:00", 2, "2027-05-14")],
      "2027-05-14 18:50:00", "S"), "2027-05-14/4");
  chk("4x4: ENTRADA na volta do almoço (a regra já dava 3)",
    avaliar(j4, [batida("2027-05-14 07:00:00", 1, "2027-05-14"), batida("2027-05-14 11:00:00", 2, "2027-05-14")],
      "2027-05-14 12:01:00", "E"), "2027-05-14/3");

  chk("noite de 12h sem a entrada: 07:02 SAÍDA fecha a noite de 16/05",
    avaliar(jNoite, [], "2027-05-17 07:02:00", "S"), "2027-05-16/2");

  // A tolerância de entrada é de quem ENTRA.
  const jTol = jornada(DIAS, ["06:30", "18:30"], {
    ciclo: "S", interjornada: "11:00", permite_antes_tolerancia: "N", tolerancia_ponto: "10",
  });
  chk("05:50 sem resposta: a tolerância de entrada recusa (o coletor acha que é entrada)",
    avaliar(jTol, [], "2027-05-20 05:50:00", null), "RECUSA:bloqueado_entrada");
  chk("05:50 SAÍDA: a tolerância de entrada não vale (é a saída da noite de 19/05)",
    avaliar(jTol, [], "2027-05-20 05:50:00", "S"), "2027-05-19/2");
  chk("05:50 ENTRADA: a tolerância de entrada continua valendo",
    avaliar(jTol, [], "2027-05-20 05:50:00", "E"), "RECUSA:bloqueado_entrada");

  chk("a de 10 minutos vale com qualquer resposta",
    avaliar(j12, [batida("2027-05-21 06:20:00", 1, "2027-05-21")], "2027-05-21 06:25:00", "S"), "RECUSA:duplicado");

  return fechar();
};
