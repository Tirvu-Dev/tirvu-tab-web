/**
 * A regra do coletor faz o certo? Roda `services/PontoRegras.ts` de verdade — o arquivo é
 * puro, então aqui não há mock nenhum, só entrada e saída.
 *
 * Ênfase nos dois pontos que mais doem na folha:
 *  A · TURNO NOTURNO — a batida que atravessa a meia-noite tem de ficar na competência do
 *      dia em que a jornada COMEÇOU. O coletor não manda competência: quem grava é o
 *      T-Consumer, pela mesma regra e a partir do `data_log`. Se o instante usado for o da
 *      SINCRONIZAÇÃO em vez do EVENTO, a batida troca de dia — ver A3.
 *  B · INTERVALO PRÉ-ASSINALADO — a jornada vira 2 cards (Entrada e Saída) e a saída
 *      recebe o tipo 4, pulando 2 e 3.
 */
const { DIAS, data, diaDe, batida, pessoa, jornada, criarPlacar } = require("./comum");

module.exports = function suite({ Coletor: R }) {
  const { chk, info, fechar } = criarPlacar("Cenários da regra do coletor");

  /** Roda avaliarBatida e resume o resultado. */
  const avaliar = (p, j, posto, pontos, agora) => {
    const a = R.avaliarBatida({ pessoa: p, jornada: j, posto, pontos, agora: data(agora) });
    return {
      recusa: a.recusa ? a.recusa.motivo : null,
      limite: a.recusa ? a.recusa.limite : null,
      competencia: a.competencia,
      tipo: a.proximo ? a.proximo.ordem : null,
      rotulo: a.proximo ? a.proximo.rotulo : null,
      resumo: a.recusa
        ? `RECUSA:${a.recusa.motivo}${a.recusa.limite ? ` até ${a.recusa.limite}` : ""}`
        : `comp=${a.competencia} tipo=${a.proximo && a.proximo.ordem}`,
    };
  };

  // 2026-09-18 é sexta. A escala noturna começa sexta 19:00 e termina sábado 07:00.
  const SEX = "2026-09-18";
  const SAB = "2026-09-19";
  const DOM = "2026-09-20";
  const SEG = "2026-09-21";

  // ── A · TURNO NOTURNO ────────────────────────────────────────────────────
  // Escala 12x36 lançada só na sexta: entrada 19:00, saída 07:00.
  const jNoturna = jornada([diaDe(SEX)], ["19:00", "07:00"], {
    permite_antes_tolerancia: "S",
    tolerancia_ponto: "10",
    interjornada: "11:00",
  });

  {
    const r = avaliar(pessoa(), jNoturna, null, [], `${SEX} 19:00:00`);
    chk("A1 entrada 19:00 sexta → competência sexta, tipo 1", `${r.competencia}|${r.tipo}`, `${SEX}|1`);
  }
  {
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX)];
    const r = avaliar(pessoa(), jNoturna, null, pontos, `${SAB} 07:00:00`);
    chk("A2 saída 07:00 SÁBADO → competência continua SEXTA", `${r.competencia}|${r.tipo}`, `${SEX}|2`);
  }

  // A3 — o instante de referência é o do EVENTO, nunca o do dreno.
  // A rede só volta no domingo: se a competência saísse do relógio da sincronização, a
  // batida das 07:00 de sábado seria lançada no domingo.
  {
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX)];
    const noEvento = avaliar(pessoa(), jNoturna, null, pontos, `${SAB} 07:00:00`);
    const noDreno = avaliar(pessoa(), jNoturna, null, pontos, `${DOM} 10:00:00`);
    info(`competência pelo EVENTO (07:00 sáb) = ${noEvento.competencia}`);
    info(`competência pelo DRENO  (10:00 dom) = ${noDreno.competencia}  ← seria o erro`);
    chk("A3a pelo instante do evento → sexta", noEvento.competencia, SEX);
    chk("A3b pelo instante do dreno → domingo (por isso 'agora' é o data_log)", noDreno.competencia, DOM);
  }

  // A4 — fronteira exata: entrada 19:00 + (12h + 4h) = 11:00 sáb; saída presumida 07:00 sáb
  // + interjornada 11h = 18:00 sáb. Vale o MAIOR: 18:00 de sábado.
  {
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX)];
    chk("A4a 17:59 sáb (último minuto da vigência) → sexta",
      avaliar(pessoa(), jNoturna, null, pontos, `${SAB} 17:59:00`).competencia, SEX);
    chk("A4b 18:01 sáb (vigência encerrada) → sábado",
      avaliar(pessoa(), jNoturna, null, pontos, `${SAB} 18:01:00`).competencia, SAB);
  }

  // A5 — noturno com pausa batida: 19:00, 23:00, 00:00, 07:00.
  {
    const j = jornada([diaDe(SEX)], ["19:00", "23:00", "00:00", "07:00"], {
      permite_antes_tolerancia: "S",
      interjornada: "11:00",
    });
    const pontos = [
      batida(`${SEX} 19:00:00`, 1, SEX),
      batida(`${SEX} 23:00:00`, 2, SEX),
      batida(`${SAB} 00:05:00`, 3, SEX),
    ];
    const r = avaliar(pessoa(), j, null, pontos, `${SAB} 07:00:00`);
    chk("A5 saída 07:00 sáb da jornada de 4 batidas → sexta, tipo 4", `${r.competencia}|${r.tipo}`, `${SEX}|4`);
  }

  // A6 — intervalo mínimo atravessando a meia-noite: saída 23:00 sex + 1h → libera 00:00 sáb.
  // A trava compara INSTANTES; com HH:mm o "agora" reiniciaria em 0 e travaria por horas.
  {
    const j = jornada([diaDe(SEX)], ["19:00", "23:00", "00:00", "07:00"], {
      permite_antes_tolerancia: "S",
      bloqueio_intervalo: "01:00",
      interjornada: "11:00",
    });
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX), batida(`${SEX} 23:00:00`, 2, SEX)];
    const cedo = avaliar(pessoa(), j, null, pontos, `${SAB} 23:40:00`);
    const tarde = avaliar(pessoa(), j, null, pontos, `${SAB} 00:20:00`);
    chk("A6 retorno 00:20 sáb (1h20 após a saída) → liberado, a meia-noite não trava", tarde.recusa, null);
    info(`23:40 do mesmo sábado (já fora da jornada) → ${cedo.resumo}`);
  }

  // A7 — escala noturna lançada em TODOS os dias e o coletor NÃO conhece a entrada.
  // Às 02:00 a competência é do próprio sábado, cuja hora1 é 19:00. No app do colaborador a
  // tolerância bloqueia (a pessoa vê os cards dela). No COLETOR, "esqueceu a entrada" e
  // "bateu a entrada no outro tablet do local" são indistinguíveis — e recusar o segundo
  // caso impedia a saída de um noturno (achado APP-05). Faltando ~17h para o horário
  // liberado não é entrada antecipada: a batida passa e o servidor decide.
  {
    const j = jornada(DIAS, ["19:00", "07:00"], {
      permite_antes_tolerancia: "N",
      tolerancia_ponto: "10",
      interjornada: "11:00",
    });
    const r = avaliar(pessoa(), j, null, [], `${SAB} 02:00:00`);
    info(`noturno sem entrada, 02:00 sáb → ${r.resumo}`);
    chk("A7 coletor não recusa o noturno cuja entrada ele não conhece (02:00)", r.recusa, null);
    const saida = avaliar(pessoa(), j, null, [], `${SAB} 07:00:00`);
    chk("A7b saída 07:00 com a entrada feita noutro aparelho → aceita", saida.recusa, null);
    const cedo = avaliar(pessoa(), j, null, [], `${SAB} 18:20:00`);
    chk("A7c entrada antecipada de verdade (18:20, limite 18:50) → bloqueada", cedo.recusa, "bloqueado_entrada");
    const semTipo = avaliar(pessoa(), j, null, [batida(`${SEX} 19:00:00`, 0, SEX)], `${SAB} 07:00:00`);
    chk("A7d entrada local SEM tipo (fila da 1.1.8) → a saída 07:00 não é recusada", semTipo.recusa, null);
  }

  // A8 — sábado também é jornada: a saída das 07:00 continua sendo de SEXTA.
  {
    const j = jornada(DIAS, ["19:00", "07:00"], { permite_antes_tolerancia: "S", interjornada: "11:00" });
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX)];
    chk("A8 saída 07:00 sáb com jornada TAMBÉM no sábado → sexta",
      avaliar(pessoa(), j, null, pontos, `${SAB} 07:00:00`).competencia, SEX);
  }

  // A9 — a entrada da noite seguinte não pode ser lida como continuação da anterior.
  {
    const j = jornada(DIAS, ["19:00", "07:00"], { permite_antes_tolerancia: "S", interjornada: "11:00" });
    const pontos = [batida(`${SEX} 19:00:00`, 1, SEX), batida(`${SAB} 07:00:00`, 2, SEX)];
    const r = avaliar(pessoa(), j, null, pontos, `${SAB} 19:00:00`);
    chk("A9 entrada da 2ª noite (19:00 sáb) → competência sábado, tipo 1", `${r.competencia}|${r.tipo}`, `${SAB}|1`);
  }

  // ── B · INTERVALO PRÉ-ASSINALADO ─────────────────────────────────────────
  const jDiurna = (extra = {}) =>
    jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"], {
      permite_antes_tolerancia: "S",
      interjornada: "11:00",
      ...extra,
    });

  {
    const semPre = R.cardsDaJornada(jDiurna(), data(SEG));
    const comPre = R.cardsDaJornada(jDiurna({ pre_assinalado: "S" }), data(SEG));
    chk("B1a sem pré-assinalado → 4 cards (1,2,3,4)", semPre.map((c) => c.ordem).join(","), "1,2,3,4");
    chk("B1b com pré-assinalado → 2 cards (1,4)", comPre.map((c) => c.ordem).join(","), "1,4");
    chk("B1c o 2º card é SAÍDA, tipo 4", `${comPre[1].tipo}|${comPre[1].ordem}`, "SAIDA|4");
  }
  {
    const j = jDiurna({ pre_assinalado: "S" });
    const r1 = avaliar(pessoa(), j, null, [], `${SEG} 08:00:00`);
    chk("B2a 1ª batida → tipo 1", `${r1.competencia}|${r1.tipo}`, `${SEG}|1`);

    const p1 = [batida(`${SEG} 08:00:00`, 1, SEG)];
    const r2 = avaliar(pessoa(), j, null, p1, `${SEG} 17:00:00`);
    chk("B2b 2ª batida → tipo 4, PULANDO 2 e 3", `${r2.competencia}|${r2.tipo}`, `${SEG}|4`);

    const p2 = [...p1, batida(`${SEG} 17:00:00`, 4, SEG)];
    const r3 = avaliar(pessoa(), j, null, p2, `${SEG} 17:40:00`);
    chk("B2c 3ª batida além da jornada → ACEITA, tipo 5", `${r3.recusa}|${r3.tipo}`, "null|5");
  }

  // ── D · BATIDA ALÉM DA JORNADA ───────────────────────────────────────────
  // A jornada é a escala, não um teto: jornada de 2 pontos e a pessoa faz 4 → o coletor
  // aceita as 4, em sequência. Nem tolerância nem intervalo mínimo seguram as extras.
  {
    const j = jornada(DIAS, ["08:00", "12:00"], {
      permite_antes_tolerancia: "N",
      tolerancia_ponto: "10",
      bloqueio_intervalo: "01:00",
      interjornada: "11:00",
    });
    const p2 = [batida(`${SEG} 08:00:00`, 1, SEG), batida(`${SEG} 12:00:00`, 2, SEG)];
    const r3 = avaliar(pessoa(), j, null, p2, `${SEG} 12:30:00`);
    chk("D1 3ª batida (jornada de 2 pontos) → aceita, tipo 3", `${r3.recusa}|${r3.competencia}|${r3.tipo}`, `null|${SEG}|3`);

    const p3 = [...p2, batida(`${SEG} 12:30:00`, 3, SEG)];
    const r4 = avaliar(pessoa(), j, null, p3, `${SEG} 17:00:00`);
    chk("D2 4ª batida → aceita, tipo 4", `${r4.recusa}|${r4.competencia}|${r4.tipo}`, `null|${SEG}|4`);

    chk("D3 a de 10 minutos continua valendo além da jornada",
      avaliar(pessoa(), j, null, p2, `${SEG} 12:05:00`).recusa, "duplicado");
  }
  {
    // A trava de intervalo mínimo olha a batida de tipo 2; no pré-assinalado ela não existe,
    // então a saída não pode ser segurada por um intervalo que ninguém bate.
    const j = jDiurna({ pre_assinalado: "S", bloqueio_intervalo: "01:00" });
    const p1 = [batida(`${SEG} 08:00:00`, 1, SEG)];
    const r = avaliar(pessoa(), j, null, p1, `${SEG} 12:30:00`);
    chk("B3 pré-assinalado com bloqueio_intervalo → saída liberada", `${r.recusa}|${r.tipo}`, "null|4");
  }
  {
    // O cruzamento dos dois assuntos: pré-assinalado NOTURNO.
    const j = jornada(DIAS, ["19:00", "23:00", "00:00", "07:00"], {
      pre_assinalado: "S",
      permite_antes_tolerancia: "S",
      interjornada: "11:00",
    });
    chk("B4a cards do noturno pré-assinalado → 1,4",
      R.cardsDaJornada(j, data(SEX)).map((c) => c.ordem).join(","), "1,4");
    const r1 = avaliar(pessoa(), j, null, [], `${SEX} 19:00:00`);
    chk("B4b entrada 19:00 sexta → sexta, tipo 1", `${r1.competencia}|${r1.tipo}`, `${SEX}|1`);
    const r2 = avaliar(pessoa(), j, null, [batida(`${SEX} 19:00:00`, 1, SEX)], `${SAB} 07:00:00`);
    chk("B4c saída 07:00 sábado → SEXTA, tipo 4", `${r2.competencia}|${r2.tipo}`, `${SEX}|4`);
  }
  {
    chk("B5 pré-assinalado sem jornada no dia → 2 cards (1,4)",
      R.cardsDaJornada({ pre_assinalado: "S" }, data(SEG)).map((c) => c.ordem).join(","), "1,4");
  }
  {
    // cardsDaJornada compara o flag do dia de forma ESTRITA ("S" exato), igual ao app
    // (`jornadaHoje[diaNome] === "S"`). Um "S " com espaço cai no padrão de 4 cards.
    const base = jornada(DIAS, ["08:00", "12:00", "13:00", "17:00"]);
    const cards = R.cardsDaJornada({ ...base, [diaDe(SEG)]: "S " }, data(SEG));
    chk("B6 flag do dia 'S ' cai no padrão 1,2,3,4 (estrito, como o app)",
      cards.map((c) => c.ordem).join(","), "1,2,3,4");
  }

  // ── C · TRAVAS DE CADASTRO E HORÁRIO ─────────────────────────────────────
  {
    const j = jDiurna();
    chk("C1 batida 5 min depois → duplicado (janela de 10 min)",
      avaliar(pessoa(), j, null, [batida(`${SEG} 08:00:00`, 1, SEG)], `${SEG} 08:05:00`).recusa, "duplicado");
    chk("C2 registra_ponto='N' → sem_permissao",
      avaliar(pessoa({ registra_ponto: "N" }), j, null, [], `${SEG} 08:00:00`).recusa, "sem_permissao");
    chk("C3 desligado em 01/09 → inativo",
      avaliar(pessoa({ ativo_inativo: "I", data_demissao: "2026-09-01" }), j, null, [], `${SEG} 08:00:00`).recusa, "inativo");
    chk("C4 desligamento FUTURO → continua batendo",
      avaliar(pessoa({ ativo_inativo: "I", data_demissao: "2026-12-31" }), j, null, [], `${SEG} 08:00:00`).recusa, null);
    chk("C5 lançamento operacional vigente → lancamento",
      avaliar(pessoa({ lancamentos: [{ inicio: `${SEG} 07:00:00`, fim: `${SEG} 12:00:00`, motivo: "FÉRIAS" }] }),
        j, null, [], `${SEG} 08:00:00`).recusa, "lancamento");
  }
  {
    const j = jDiurna({ permite_antes_tolerancia: "N", tolerancia_ponto: "10" });
    const cedo = avaliar(pessoa(), j, null, [], `${SEG} 07:30:00`);
    chk("C6a 07:30 com hora1=08:00 e tolerância 10 → bloqueado até 07:50",
      `${cedo.recusa}|${cedo.limite}`, "bloqueado_entrada|07:50");
    chk("C6b 07:55 → liberado", avaliar(pessoa(), j, null, [], `${SEG} 07:55:00`).recusa, null);
  }
  {
    // Bloqueio do POSTO vale mesmo com permite_antes_tolerancia='S'.
    const j = jDiurna({ permite_antes_tolerancia: "S" });
    const posto = { bloqueio_entrada: "07:00", bloqueio_intervalo: "00:00" };
    const r = avaliar(pessoa(), j, posto, [], `${SEG} 06:30:00`);
    chk("C7 bloqueio de entrada do POSTO → recusa com origem posto",
      `${r.recusa}|${r.limite}`, "bloqueado_entrada|07:00");
  }
  {
    // Sem regras da pessoa (servidor antigo, vínculo recente): só a trava de 10 minutos.
    const semRegras = avaliar(null, null, null, [], `${SEG} 08:00:00`);
    chk("C8a sem regras da pessoa → batida segue (sem travas de jornada)", semRegras.recusa, null);
    chk("C8b sem regras, mas batida repetida → ainda recusa por duplicidade",
      avaliar(null, null, null, [batida(`${SEG} 08:00:00`, 1, SEG)], `${SEG} 08:03:00`).recusa, "duplicado");
  }

  return fechar();
};
