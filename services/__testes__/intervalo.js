/**
 * Os quatro botões da pergunta do coletor (16/11/2026): ENTRADA, SAÍDA INTERVALO, RETORNO
 * INTERVALO e SAÍDA na ordem dos cards, como a tela de registro do app do colaborador.
 *
 * Cada botão só fica liberado quando a batida vai CAIR no card dele (a sequência da regra, ou o
 * LugarPeloSentido para ENTRADA/SAÍDA, igual ao T-Consumer). O próximo fica em destaque; o já
 * batido trava com a hora; o que ficou para trás é "pulado"; os de depois pedem o anterior. Pular
 * adiante pede confirmação. Sem como saber (sem regras, batida de tipo desconhecido), os quatro
 * ficam liberados. Jornada sem intervalo batido não mostra os botões do intervalo.
 */
const { DIAS, data, batida, pessoa, jornada, criarPlacar } = require("./comum");

module.exports = function suite({ Coletor: R }) {
  const { chk, fechar } = criarPlacar("Botões da pergunta: ENTRADA, intervalo e SAÍDA na ordem do app");

  /** Um botão em poucas letras: PROX = próximo, ok = liberado, PULA = confirma antes. */
  const um = (b) => {
    if (b.liberado) return `${b.proximo ? "PROX" : "ok"}${b.pula ? "+PULA" : ""}${b.competencia ? "@" + b.competencia.slice(5) : ""}`;
    if (b.motivo === "registrado") return `reg ${b.hora}`;
    if (b.motivo === "falta") return `falta ${b.antes}`;
    return b.motivo;
  };
  /** Os extras: "5EE PROX@05-03, 6SE falta EE" (o número do par quando passa do 1º). */
  const lista = (xs) =>
    xs.map((x) => `${x.tipo}${x.sentido}${x.par > 1 ? x.par : ""} ${um(x.estado)}`).join(", ") || "-";
  /** "E | SI | RI | S" (sem o intervalo quando a jornada não tem), e os extras quando houver. */
  const botoes = (j, pontos, agora, quem = pessoa()) => {
    const r = R.botoesDaPergunta({ pessoa: quem, jornada: j, pontos, agora: data(agora) });
    const s = r.intervalo ? ["E", "SI", "RI", "S"] : ["E", "S"];
    const principais = (r.intervalo ? "" : "[sem intervalo] ") + s.map((k) => um(r.botoes[k])).join(" | ");
    return r.extras.length || r.maisExtras.length
      ? `${principais} || extras: ${lista(r.extras)} || mais: ${lista(r.maisExtras)}`
      : principais;
  };
  const avaliar = (j, pontos, agora, sentido) => {
    const a = R.avaliarBatida({ pessoa: pessoa(), jornada: j, posto: null, pontos, agora: data(agora), sentido });
    return a.recusa ? `RECUSA:${a.recusa.motivo}` : `${a.competencia}/${a.proximo && a.proximo.ordem}`;
  };

  // Comercial com almoço batido, e o dia anterior completo (a SAÍDA não "fecha" o dia de ontem).
  const j4 = jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], { interjornada: "11:00" });
  const ontem = [
    batida("2027-05-02 07:59:00", 1, "2027-05-02"), batida("2027-05-02 12:00:00", 2, "2027-05-02"),
    batida("2027-05-02 13:00:00", 3, "2027-05-02"), batida("2027-05-02 17:00:00", 4, "2027-05-02"),
  ];
  const e = batida("2027-05-03 07:58:00", 1, "2027-05-03");
  const si = batida("2027-05-03 12:01:00", 2, "2027-05-03");
  const ri = batida("2027-05-03 13:02:00", 3, "2027-05-03");
  const s = batida("2027-05-03 17:01:00", 4, "2027-05-03");

  chk("chegando: só a ENTRADA (próxima); o resto pede a entrada",
    botoes(j4, ontem, "2027-05-03 07:55:00"), "PROX@05-03 | falta E | falta E | falta E");
  chk("depois da entrada: SAÍDA INTERVALO é a próxima; a SAÍDA (último) pede o intervalo",
    botoes(j4, [...ontem, e], "2027-05-03 12:00:00"), "reg 07:58 | PROX@05-03 | falta SI | falta SI");
  chk("depois da saída do intervalo: RETORNO é o próximo; SAÍDA só pulando o retorno, com confirmação",
    botoes(j4, [...ontem, e, si], "2027-05-03 13:00:00"), "reg 07:58 | reg 12:01 | PROX@05-03 | ok+PULA@05-03");
  chk("depois do retorno: só a SAÍDA",
    botoes(j4, [...ontem, e, si, ri], "2027-05-03 16:59:00"), "reg 07:58 | reg 12:01 | reg 13:02 | PROX@05-03");
  chk("dia completo: tudo batido, e 'Registrar mais pontos' oferece ENTRADA/SAÍDA EXTRA (5 e 6)",
    botoes(j4, [...ontem, e, si, ri, s], "2027-05-03 18:00:00"),
    "reg 07:58 | reg 12:01 | reg 13:02 | reg 17:01 || extras: - || mais: 5EE PROX@05-03, 6SE falta EE");
  chk("bateu a entrada e o retorno sem a saída do intervalo: ela é 'pulado'",
    botoes(j4, [...ontem, e, ri], "2027-05-03 15:00:00"), "reg 07:58 | pulado | reg 13:02 | PROX@05-03");
  chk("esqueceu a entrada e está saindo às 17:00: SAÍDA liberada com confirmação (pula a entrada)",
    botoes(j4, ontem, "2027-05-03 17:00:00"), "PROX@05-03 | falta E | falta E | ok+PULA@05-03");

  // O card já batido, como o do app: hora, data e "Aguardando envio" para a que não saiu do aparelho.
  const cardReg = (pontos) => {
    const r = R.botoesDaPergunta({ pessoa: pessoa(), jornada: j4, pontos, agora: data("2027-05-03 12:00:00") });
    const b = r.botoes.E;
    return `${b.hora} ${b.data} ${b.pendente ? "aguardando envio" : "registrado"}`;
  };
  chk("card registrado: hora e data; vinda do servidor = Registrado",
    cardReg([...ontem, e]), "07:58 03/05/2027 registrado");
  chk("card registrado: batida deste coletor ainda no aparelho = Aguardando envio",
    cardReg([...ontem, { ...e, pendente: true }]), "07:58 03/05/2027 aguardando envio");

  // Registros EXTRAS, como no app: de 2 em 2, até 4 a mais, nunca além do tipo 8.
  const dia = [...ontem, e, si, ri, s];
  const x5 = batida("2027-05-03 19:00:00", 5, "2027-05-03");
  const x6 = batida("2027-05-03 21:00:00", 6, "2027-05-03");
  const x7 = batida("2027-05-03 21:30:00", 7, "2027-05-03");
  const x8 = batida("2027-05-03 22:30:00", 8, "2027-05-03");
  chk("entrada extra batida: o par aparece sozinho e a SAÍDA EXTRA é a próxima",
    botoes(j4, [...dia, x5], "2027-05-03 20:00:00"),
    "reg 07:58 | reg 12:01 | reg 13:02 | reg 17:01 || extras: 5EE reg 19:00, 6SE PROX@05-03 || mais: -");
  chk("1º par completo: dá para liberar o 2º (7 e 8)",
    botoes(j4, [...dia, x5, x6], "2027-05-03 21:20:00"),
    "reg 07:58 | reg 12:01 | reg 13:02 | reg 17:01 || extras: 5EE reg 19:00, 6SE reg 21:00 || mais: 7EE2 PROX@05-03, 8SE2 falta EE");
  chk("4 extras batidos: chegou no tipo 8, não libera mais",
    botoes(j4, [...dia, x5, x6, x7, x8], "2027-05-03 23:00:00"),
    "reg 07:58 | reg 12:01 | reg 13:02 | reg 17:01 || extras: 5EE reg 19:00, 6SE reg 21:00, 7EE2 reg 21:30, 8SE2 reg 22:30 || mais: -");
  chk("12x36 completo: os extras começam no tipo 3",
    botoes(jornada(DIAS, ["06:30", "18:30"]), [batida("2027-05-03 06:25:00", 1, "2027-05-03"), batida("2027-05-03 18:31:00", 2, "2027-05-03")],
      "2027-05-03 19:00:00"),
    "[sem intervalo] reg 06:25 | reg 18:31 || extras: - || mais: 3EE PROX@05-03, 4SE falta EE");
  const j6 = jornada(DIAS, ["06:00", "10:00", "11:00", "14:00", "15:00", "18:00"], { interjornada: "11:00" });
  chk("jornada de 6 marcações completa: só cabe 1 par (7 e 8)",
    botoes(j6, [1, 2, 3, 4, 5, 6].map((t) => batida(`2027-05-03 ${String(5 + t * 2).padStart(2, "0")}:00:00`, t, "2027-05-03")),
      "2027-05-03 18:30:00").split(" || mais: ")[1], "7EE PROX@05-03, 8SE falta EE");
  chk("bateu a ENTRADA EXTRA: cai no tipo 5, sem trava de horário",
    avaliar(j4, dia, "2027-05-03 19:00:00", "EE"), "2027-05-03/5");
  chk("bateu a SAÍDA EXTRA: cai no tipo 6",
    avaliar(j4, [...dia, x5], "2027-05-03 21:00:00", "SE"), "2027-05-03/6");
  chk("o extra não vai ao servidor como sentido (segue a sequência)",
    [R.sentidoParaServidor("EE"), R.sentidoParaServidor("SE")].join(","), ",");

  // Quando os botões do intervalo nem aparecem.
  chk("12x36 (2 marcações): só ENTRADA e SAÍDA",
    botoes(jornada(DIAS, ["06:30", "18:30"]), [batida("2027-05-03 06:25:00", 1, "2027-05-03")], "2027-05-03 18:31:00"),
    "[sem intervalo] reg 06:25 | PROX@05-03");
  chk("pré-assinalado: o intervalo não se bate",
    botoes(jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], { pre_assinalado: "S" }), [e], "2027-05-03 17:00:00"),
    "[sem intervalo] reg 07:58 | PROX@05-03");

  // Quando o coletor não tem como saber: libera.
  chk("sem regras da pessoa: os quatro liberados (o servidor decide)",
    botoes(j4, [], "2027-05-03 12:00:00", null), "ok | ok | ok | ok");
  chk("batida de tipo desconhecido nas últimas 24h: os quatro liberados",
    botoes(j4, [batida("2027-05-03 07:58:00", 0, null)], "2027-05-03 12:00:00"), "ok | ok | ok | ok");

  // Noturno com o intervalo virando a meia-noite: a competência é a da noite.
  const jNoite4 = jornada(DIAS, ["19:00", "23:00", "00:00", "07:00"], { interjornada: "11:00" });
  const eNoite = batida("2027-05-10 18:55:00", 1, "2027-05-10");
  chk("noturno: às 23:05 a SAÍDA INTERVALO da noite de 10/05",
    botoes(jNoite4, [eNoite], "2027-05-10 23:05:00"), "reg 18:55 | PROX@05-10 | falta SI | falta SI");
  chk("noturno: à 00:05 o RETORNO é da mesma noite",
    botoes(jNoite4, [eNoite, batida("2027-05-10 23:02:00", 2, "2027-05-10")], "2027-05-11 00:05:00"),
    "reg 18:55 | reg 23:02 | PROX@05-10 | ok+PULA@05-10");
  chk("SAÍDA depois da saída do intervalo cai no card 4 (pula o retorno), como o botão avisa",
    avaliar(j4, [e, si], "2027-05-03 13:00:00", "S"), "2027-05-03/4");

  // Escala de ciclo: a noite espelhada continua coberta.
  const j12 = jornada(DIAS, ["06:30", "18:30"], { ciclo: "S", interjornada: "11:00" });
  chk("ciclo, noturno sem a entrada às 06:20: SAÍDA fecha a noite de 05/05 (com confirmação)",
    botoes(j12, [], "2027-05-06 06:20:00"), "[sem intervalo] PROX@05-06 | ok+PULA@05-05");
  chk("ciclo, 18:20 de coletor antigo no card 1: às 06:21 a ENTRADA abre 11/05 e a SAÍDA fecha 10/05",
    botoes(j12, [batida("2027-05-10 18:20:00", 1, "2027-05-10")], "2027-05-11 06:21:00"),
    "[sem intervalo] ok@05-11 | PROX@05-10");

  // O que vai ao servidor: só ENTRADA e SAÍDA.
  chk("sentidoParaServidor: E e S vão; intervalo e vazio não",
    ["E", "S", "SI", "RI", null, undefined].map((x) => R.sentidoParaServidor(x)).join(","), "E,S,,,,");

  // A batida com o botão tocado cai onde o botão disse.
  chk("SAÍDA INTERVALO depois da entrada vai para o card 2",
    avaliar(j4, [e], "2027-05-03 12:01:00", "SI"), "2027-05-03/2");
  chk("RETORNO INTERVALO depois da saída do intervalo vai para o card 3",
    avaliar(j4, [e, si], "2027-05-03 13:02:00", "RI"), "2027-05-03/3");
  chk("SAÍDA depois do retorno vai para o card 4",
    avaliar(j4, [e, si, ri], "2027-05-03 17:01:00", "S"), "2027-05-03/4");
  chk("SAÍDA sem a entrada às 17:00 vai para o último card (o que o botão prometeu)",
    avaliar(j4, ontem, "2027-05-03 17:00:00", "S"), "2027-05-03/4");
  chk("RETORNO INTERVALO antes do mínimo: a trava do intervalo mínimo recusa",
    avaliar({ ...j4, bloqueio_intervalo: "01:00" }, [e, si], "2027-05-03 12:40:00", "RI"),
    "RECUSA:intervalo_minimo");

  return fechar();
};
