/**
 * As REGRAS da batida no coletor — as mesmas do app do colaborador, rodando no aparelho
 * para valerem sem rede.
 *
 * ── Por que existem aqui ──────────────────────────────────────────────────────
 * A batida do coletor vai pelo T-ARC → RabbitMQ → T-Consumer, e essa rota não devolve
 * veredito: o servidor enfileira e responde na hora. Quem decide tipo e competência é o
 * T-Consumer (Utils/CompetenciaPonto.cs, porte desta mesma regra), e ele não tem como
 * avisar quem está na frente do coletor. As travas que o app aplica ANTES de bater —
 * lançamento operacional, 10 minutos entre batidas, tolerância de entrada, intervalo
 * mínimo do almoço, desligado — rodam então aqui, antes de a batida existir, com ou sem
 * internet. A "jornada completa" do app NÃO: no coletor a pessoa bate além da escala.
 *
 * ── Fontes — MANTER EM SINCRONIA ─────────────────────────────────────────────
 *  • tirvumais-app-colaborador  services/PontoJornada.ts  (descobrirCompetencia)
 *  • tirvumais-app-colaborador  screens/Registro.tsx       (cards, tolerância, intervalo, 10 min)
 *  • T-Consumer                 Utils/CompetenciaPonto.cs  (o servidor, que grava)
 * Fiel de propósito, inclusive no que parece discutível: se o coletor valida com uma regra e
 * o servidor grava com outra, a tela diz "registrado" para uma batida que cai no tipo errado.
 *
 * Tudo aqui é PURO (sem I/O): recebe regras, batidas e o instante; devolve a decisão.
 */

// Arquivo PURO de propósito: services/__testes__ transpila e roda no Node, sem imports.
// A tradução entra por injeção — app/_layout.tsx chama usarTradutor(T) na abertura. Sem
// tradutor (testes), T devolve a chave com as variáveis aplicadas: o português de sempre.
type VarsTraducao = Record<string, string | number | null | undefined>;
let traduzir = (chave: string, vars?: VarsTraducao): string =>
  vars
    ? chave.replace(/\{(\w+)\}/g, (inteiro, nome) =>
        Object.prototype.hasOwnProperty.call(vars, nome) ? String(vars[nome]) : inteiro,
      )
    : chave;
const T = (chave: string, vars?: VarsTraducao): string => traduzir(chave, vars);
/** Marca a chave e devolve o português (valor gravado/comparado); a tela traduz com TM. */
const TC = (chave: string): string => chave;
/** O app injeta o T de utils/i18n.ts (app/_layout.tsx). */
export const usarTradutor = (t: (chave: string, vars?: VarsTraducao) => string): void => {
  traduzir = t;
};

/** Uma batida conhecida — do servidor ou deste coletor. */
export type BatidaRegra = {
  /** "YYYY-MM-DD HH:mm:ss" (ou "DD/MM/YYYY HH:mm:ss"). */
  data_log: string;
  /** "YYYY-MM-DD" (ou "DD/MM/YYYY"). */
  data_competencia?: string | null;
  /** "DD/MM/YYYY" — reserva de competência de batida local sem previsão. */
  data?: string | null;
  hora?: string | null;
  id_rh_ponto_tipo: number;
  /** Batida deste coletor que ainda não saiu do aparelho ("Aguardando envio" no card). */
  pendente?: boolean;
};

/** A jornada como o /iniciar entrega: flags e horários dos 7 dias e os campos de regra. */
export type JornadaRegra = Record<string, string | null | undefined>;

export type PessoaRegra = {
  id_adm_colaborador: number;
  id_adm_cliente: number;
  ativo_inativo: "A" | "I";
  registra_ponto: "S" | "N";
  /** "YYYY-MM-DD" ou "". */
  data_demissao: string;
  id_jornada: number;
  /** Lançamentos operacionais que IMPEDEM o ponto ("YYYY-MM-DD HH:mm:ss"). */
  lancamentos: { inicio: string; fim: string; motivo: string }[];
};

export type PostoRegra = {
  /** "HH:mm[:ss]" — antes disso a ENTRADA não é aceita (config do posto). */
  bloqueio_entrada: string;
  /** "HH:mm[:ss]" de duração — tempo mínimo de intervalo (config do posto). */
  bloqueio_intervalo: string;
};

export type TipoCard = "ENTRADA" | "SAIDA_PAUSA" | "RETORNO_PAUSA" | "SAIDA";

/** Um "card" da jornada: `ordem` é o id_rh_ponto_tipo que a batida recebe. */
export type CardPonto = { ordem: number; tipo: TipoCard; rotulo: string };

export type MotivoRecusa =
  | "sem_permissao"
  | "inativo"
  | "lancamento"
  | "duplicado"
  | "bloqueado_entrada"
  | "intervalo_minimo";

export type RecusaPonto = {
  motivo: MotivoRecusa;
  /** A frase por extenso — vai para o log e para o card. */
  texto: string;
  /** A partir de quando libera ("HH:mm" ou "dd/MM HH:mm") — tolerância e intervalo. */
  limite?: string;
  origem?: "jornada" | "posto";
  /** Motivo do lançamento operacional. */
  lancamento?: string;
};

export type AvaliacaoBatida = {
  recusa: RecusaPonto | null;
  /** Competência prevista ("YYYY-MM-DD"); null quando não há regras da pessoa. */
  competencia: string | null;
  /** Card previsto para a batida; null quando não há regras da pessoa. */
  proximo: CardPonto | null;
};

/** Batida de tipo desconhecido nesta janela torna incertas as travas que dependem do card. */
const JANELA_INCERTEZA_MS = 24 * 60 * 60 * 1000;

/**
 * Chegar mais que isto antes do horário liberado não é entrada antecipada: é a saída de
 * um turno cuja entrada o coletor não conhece (a do noturno às 07h fica ~12h antes das
 * 18:50). 4h cobre quem chega cedo de verdade sem confundir os dois casos.
 */
const ANTECEDENCIA_MAXIMA_ENTRADA_MIN = 4 * 60;

/** Minutos de `agora` até o limite "HH:mm" do mesmo dia. */
const antecedenciaMin = (limite: string, agora: Date): number => {
  const [h, m] = String(limite).split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m - (agora.getHours() * 60 + agora.getMinutes());
};

/** Janela de duplicidade — o mesmo valor do app, do tab web e do servidor. */
export const JANELA_DUPLICIDADE_MS = 10 * 60 * 1000;

const DIAS_JORNADA = [
  "domingo",
  "segunda_feira",
  "terca_feira",
  "quarta_feira",
  "quinta_feira",
  "sexta_feira",
  "sabado",
] as const;

const COMPETENCIA_MARGEM_H = 4; // janela de competência = jornada + 4h (desde a entrada)
const INTERJORNADA_DELTA_H = 2; // interjornada padrão (fallback) = jornada − 2h (desde a saída)
const DURACAO_JORNADA_PADRAO_H = 8; // duração assumida quando o dia não tem jornada definida

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" de uma data local. */
export const ymd = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ─── Datas (PontoJornada.ts) ──────────────────────────────────────────────────

// Converte "DD/MM/YYYY" OU "YYYY-MM-DD" (com ou sem hora/T) numa Date local à meia-noite.
export const parseDataFlex = (s: any): Date | null => {
  const str = String(s ?? "").trim();
  if (!str) return null;
  let m = str.match(/^(\d{4})-(\d{2})-(\d{2})/); // ISO YYYY-MM-DD[...]
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/); // BR DD/MM/YYYY[...]
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]);
  return null;
};

export const mesmoDia = (a: Date | null, b: Date | null): boolean =>
  !!a &&
  !!b &&
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

// Timestamp (ms) de um ponto: prefere `data_log` (ISO/BR), cai em `data` + `hora`.
export const pontoParaTimestamp = (p: any): number => {
  const parseStr = (s: any): number => {
    const str = String(s ?? "").trim();
    if (!str) return NaN;
    let m = str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/); // ISO
    if (m)
      return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime();
    m = str.match(
      /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/,
    ); // BR
    if (m)
      return new Date(
        +m[3],
        +m[2] - 1,
        +m[1],
        +(m[4] ?? 0),
        +(m[5] ?? 0),
        +(m[6] ?? 0),
      ).getTime();
    return NaN;
  };
  const fromLog = parseStr(p?.data_log);
  if (Number.isFinite(fromLog)) return fromLog;
  const dm = String(p?.data ?? "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const hm = String(p?.hora ?? "").match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (dm && hm)
    return new Date(
      +dm[3],
      +dm[2] - 1,
      +dm[1],
      +hm[1],
      +hm[2],
      +(hm[3] ?? 0),
    ).getTime();
  return NaN;
};

// ─── Competência (PontoJornada.ts → descobrirCompetencia) ────────────────────

const parseHoras = (v: any): number | null => {
  const m = String(v ?? "")
    .trim()
    .match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
  return m ? +m[1] + +m[2] / 60 + +(m[3] ?? 0) / 3600 : null;
};

/** Horas entre dois "HH:mm" (com wrap de 24h se a saída for no dia seguinte). */
const horasEntreHHMM = (ini: string, fim: string): number => {
  const p = (s: string) => {
    const m = String(s).match(/^(\d{1,2}):(\d{2})/);
    return m ? +m[1] * 60 + +m[2] : 0;
  };
  let d = p(fim) - p(ini);
  if (d <= 0) d += 1440;
  return d / 60;
};

/** Combina um dia (Date) + "HH:mm" num timestamp local (ms), ou null se inválido. */
const combineDataHora = (date: Date, hhmm: string): number | null => {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    +m[1],
    +m[2],
    0,
  ).getTime();
};

/** Horários (HH:mm) agendados da jornada para o dia da semana de `date` (vazio se não há). */
const horasDoDiaJornada = (
  jornada0: JornadaRegra | null | undefined,
  date: Date,
): string[] => {
  const diaNome = DIAS_JORNADA[date.getDay()];
  if (!jornada0 || String(jornada0[diaNome] ?? "").trim().toUpperCase() !== "S")
    return [];
  const horas: string[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = jornada0[`hora_${diaNome}${i}`];
    if (v != null && String(v).trim()) horas.push(String(v).substring(0, 5));
  }
  return horas;
};

/** Duração (horas) da jornada do dia: vão da 1ª à última batida agendada; senão padrão. */
const jornadaHorasDe = (
  jornada0: JornadaRegra | null | undefined,
  date: Date,
): number => {
  const horas = horasDoDiaJornada(jornada0, date);
  if (horas.length >= 2) {
    const span = horasEntreHHMM(horas[0], horas[horas.length - 1]);
    if (span > 0) return span;
  }
  return DURACAO_JORNADA_PADRAO_H;
};

/**
 * Interjornada (horas) desde a SAÍDA: do backend; sem nada (null/vazio), `jornada − 2h`.
 * "00:00:00" é um valor REAL (0h), por isso `??` + parseHoras — nada ≠ 00:00.
 */
const interjornadaHorasDe = (
  interjornadaRaw: any,
  jornada0: JornadaRegra | null | undefined,
  jornadaHoras: number,
): number =>
  parseHoras(interjornadaRaw) ??
  parseHoras(jornada0?.interjornada) ??
  Math.max(0, jornadaHoras - INTERJORNADA_DELTA_H);

type GrupoDia = {
  date: Date;
  entradaTs: number | null;
  saidaTs: number | null;
  earliestTs: number;
};

/**
 * A DATA DE COMPETÊNCIA da jornada vigente em `agora`.
 *
 * Agrupa as batidas por dia de competência. Para cada dia a jornada é VIGENTE enquanto
 * agora ≤ max(entrada + jornada + 4h, saída + interjornada), com entrada e saída reais
 * ou presumidas pela jornada do dia. Competência = a MAIOR data vigente; nenhuma → hoje.
 *
 * Única diferença para o app: o instante vem por parâmetro (lá é `new Date()`), porque
 * aqui a regra roda para o instante da BATIDA (o relógio do aparelho no carimbo).
 */
export function descobrirCompetencia(
  ultimosPontos: BatidaRegra[] | undefined | null,
  jornada0: JornadaRegra | null | undefined,
  interjornadaRaw: any,
  agora: Date,
): Date {
  const hojeDate = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  const nowMs = agora.getTime();

  const pontos = Array.isArray(ultimosPontos) ? ultimosPontos : [];
  const compDe = (p: any) => String(p?.data_competencia || p?.data || "").trim();
  const tipoDe = (p: any) => Number(p?.id_rh_ponto_tipo) || 0;

  // Agrupa batidas por dia de competência.
  const byDay = new Map<string, GrupoDia>();
  for (const p of pontos) {
    const comp = parseDataFlex(compDe(p));
    if (!comp) continue;
    const ts = pontoParaTimestamp(p);
    if (!Number.isFinite(ts)) continue;
    const key = `${comp.getFullYear()}-${comp.getMonth()}-${comp.getDate()}`;
    let g = byDay.get(key);
    if (!g) {
      g = { date: comp, entradaTs: null, saidaTs: null, earliestTs: ts };
      byDay.set(key, g);
    }
    g.earliestTs = Math.min(g.earliestTs, ts);
    const tipo = tipoDe(p);
    if (tipo === 1) g.entradaTs = g.entradaTs == null ? ts : Math.min(g.entradaTs, ts);
    if (tipo === 4) g.saidaTs = g.saidaTs == null ? ts : Math.max(g.saidaTs, ts);
  }

  let competenciaDate: Date | null = null;
  for (const g of byDay.values()) {
    const jHoras = jornadaHorasDe(jornada0, g.date);
    const janelaCompMs = (jHoras + COMPETENCIA_MARGEM_H) * 3600000;
    const interjMs = interjornadaHorasDe(interjornadaRaw, jornada0, jHoras) * 3600000;

    // ENTRADA real ou presumida pela jornada (EXCEÇÃO 1).
    const horas = horasDoDiaJornada(jornada0, g.date);
    const agendadaEntrada = horas.length ? combineDataHora(g.date, horas[0]) : null;
    const entradaTs =
      g.entradaTs != null ? g.entradaTs : agendadaEntrada ?? g.earliestTs;

    // SAÍDA real ou presumida pela jornada (EXCEÇÃO 2): a SAÍDA AGENDADA do dia, com wrap
    // de 24h quando a escala cruza a meia-noite; sem jornada no dia, entrada + duração.
    let saidaPresumidaTs = entradaTs + jHoras * 3600000;
    if (horas.length >= 2 && agendadaEntrada != null) {
      const agendadaSaida = combineDataHora(g.date, horas[horas.length - 1]);
      if (agendadaSaida != null)
        saidaPresumidaTs =
          agendadaSaida <= agendadaEntrada ? agendadaSaida + 86400000 : agendadaSaida;
    }
    const saidaTs = g.saidaTs != null ? g.saidaTs : saidaPresumidaTs;

    const lifecycleEnd = Math.max(entradaTs + janelaCompMs, saidaTs + interjMs);
    if (nowMs <= lifecycleEnd) {
      if (!competenciaDate || g.date.getTime() > competenciaDate.getTime())
        competenciaDate = g.date;
    }
  }

  return competenciaDate ?? hojeDate; // nenhuma jornada vigente → hoje
}

// ─── Cards da jornada (Registro.tsx → registros / proximoIndice) ─────────────

/** Rótulo do tipo, no mesmo esquema dos cards do app. */
export const rotuloDoTipo = (tipo: number): string => {
  if (tipo === 1) return "Entrada";
  if (tipo === 2) return TC("Saída pausa");
  if (tipo === 3) return TC("Retorno pausa");
  if (tipo === 4) return TC("Saída");
  if (tipo > 4) return tipo % 2 === 0 ? `Saída ${tipo}` : `Entrada ${tipo}`;
  return "";
};

const tipoDoCard = (i: number): TipoCard =>
  i === 1
    ? "ENTRADA"
    : i === 2
      ? "SAIDA_PAUSA"
      : i === 3
        ? "RETORNO_PAUSA"
        : i === 4
          ? "SAIDA"
          : i % 2 === 0
            ? "SAIDA"
            : "ENTRADA";

/** Os cards da jornada na competência — `ordem` é o tipo que a batida recebe. */
export function cardsDaJornada(
  jornada: JornadaRegra | null | undefined,
  competenciaDate: Date,
): CardPonto[] {
  const diaNome = DIAS_JORNADA[competenciaDate.getDay()];
  let cards: CardPonto[] = [];

  // Estrito como no app (`jornadaHoje[diaNome] === "S"`, sem trim).
  if (jornada && jornada[diaNome] === "S") {
    for (let i = 1; i <= 8; i++) {
      if (jornada[`hora_${diaNome}${i}`]) {
        cards.push({ ordem: i, tipo: tipoDoCard(i), rotulo: rotuloDoTipo(i) });
      }
    }
  }

  // Sem jornada no dia → os 4 pontos padrão (REGISTROS_BASE).
  if (cards.length === 0) {
    cards = [1, 2, 3, 4].map((i) => ({
      ordem: i,
      tipo: tipoDoCard(i),
      rotulo: rotuloDoTipo(i),
    }));
  }

  // Pré-assinalado: só a Entrada e a Saída (a última), inclusive no padrão.
  const preAssinalado =
    String(jornada?.pre_assinalado ?? "").trim().toUpperCase() === "S";
  if (preAssinalado && cards.length > 2) {
    const saida = cards[cards.length - 1];
    cards = [cards[0], { ...saida, tipo: "SAIDA", rotulo: T("Saída") }];
  }

  return cards;
}

/** A batida de cada tipo na competência — a mais antiga por tipo, como o app. */
const pontoPorTipoNa = (pontos: BatidaRegra[], competenciaDate: Date) => {
  const porTipo = new Map<number, BatidaRegra>();
  pontos
    .filter((p) =>
      mesmoDia(parseDataFlex(p?.data_competencia || p?.data), competenciaDate),
    )
    .slice()
    .sort((a, b) => pontoParaTimestamp(a) - pontoParaTimestamp(b))
    .forEach((p) => {
      const tipo = Number(p?.id_rh_ponto_tipo);
      if (!porTipo.has(tipo)) porTipo.set(tipo, p);
    });
  return porTipo;
};

/** O próximo card: logo depois do mais avançado já registrado. null = jornada completa. */
export function proximoCard(
  pontos: BatidaRegra[],
  jornada: JornadaRegra | null | undefined,
  competenciaDate: Date,
): { cards: CardPonto[]; porTipo: Map<number, BatidaRegra>; proximo: CardPonto | null } {
  const cards = cardsDaJornada(jornada, competenciaDate);
  const porTipo = pontoPorTipoNa(pontos, competenciaDate);
  let maxRegistradoIdx = -1;
  cards.forEach((c, i) => {
    if (porTipo.has(c.ordem)) maxRegistradoIdx = i;
  });
  const prox = maxRegistradoIdx + 1;
  return { cards, porTipo, proximo: prox < cards.length ? cards[prox] : null };
}

// ─── Escala de ciclo: ENTRADA ou SAÍDA tocada pela pessoa (20/10/2026) ────────
//
// Na escala de ciclo (4x4, 7x7) a noite é o espelho do dia, e na hora da batida nada separa
// quem sai de manhã de uma noite de quem entra de manhã para um dia. O coletor pergunta, só a
// quem está nessa escala (`ciclo` = "S" na jornada, vindo do t-credentials), e a resposta vai
// com a batida até o T-Consumer, que decide com ela (CompetenciaPonto.LugarPeloSentido). Aqui
// a mesma decisão, só para a PREVISÃO (o tipo que as travas da batida seguinte enxergam) e para
// as travas desta: quem tocou SAÍDA não passa pela tolerância de entrada.
//
// O INTERVALO (16/11/2026): a pergunta ganhou SAÍDA INTERVALO e RETORNO INTERVALO. Com só
// ENTRADA e SAÍDA, quem ia almoçar não sabia qual tocar. O intervalo não tem a ambiguidade da
// noite espelhada (fica no meio de um turno que a regra já acha), então ele NÃO vai ao
// servidor como sentido: a batida segue pela sequência da regra, que é justamente o card do
// intervalo quando o botão está liberado (ver `botoesDaPergunta`). Mandar "S"/"E" no lugar
// só mudaria algo quando a regra discorda, e aí o LugarPeloSentido da SAÍDA levaria a batida
// para a saída do dia: o pior lugar para quem só foi almoçar.

/**
 * O que a pessoa tocou: "E" = ENTRADA, "S" = SAÍDA, "SI" = SAÍDA INTERVALO,
 * "RI" = RETORNO INTERVALO, "EE"/"SE" = ENTRADA/SAÍDA EXTRA (além da jornada, ver
 * `botoesDaPergunta`).
 */
export type SentidoDeclarado = "E" | "S" | "SI" | "RI" | "EE" | "SE";

/** O sentido que o servidor entende (T-ARC `sentido`, CompetenciaPonto.LerSentido). */
type Direcao = "E" | "S";

/**
 * O que vai ao servidor: só ENTRADA e SAÍDA. O intervalo e os extras vão sem sentido (null), e a
 * regra da sequência decide, como sempre decidiu. O T-ARC descarta qualquer outro valor.
 */
export const sentidoParaServidor = (s: SentidoDeclarado | null | undefined): Direcao | null =>
  s === "E" || s === "S" ? s : null;

/** A jornada é escala de ciclo (4x4, 7x7): o coletor pergunta ENTRADA ou SAÍDA. */
export const jornadaEhCiclo = (jornada: JornadaRegra | null | undefined): boolean =>
  String(jornada?.ciclo ?? "").trim().toUpperCase() === "S";

/** O card é de ENTRADA (1º, 3º... da jornada do dia) ou de SAÍDA (2º, 4º...); null = não é card do dia. */
const sentidoDoCard = (cards: CardPonto[], ordem: number): Direcao | null => {
  const i = cards.findIndex((c) => c.ordem === ordem);
  return i < 0 ? null : i % 2 === 0 ? "E" : "S";
};

/** O dia em que começou o turno que termina em `agora`: uma jornada (a do dia; sem horário, 8h) antes. */
const diaDoTurnoQueTermina = (jornada: JornadaRegra | null | undefined, agora: Date): Date => {
  const inicio = new Date(agora.getTime() - jornadaHorasDe(jornada, agora) * 3600000);
  return new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate());
};

/**
 * Porte de CompetenciaPonto.LugarPeloSentido (T-Consumer): onde a batida fica pela resposta da
 * pessoa quando o card da regra (`proximo` na `competencia`) é do outro sentido. null = a regra
 * já concorda, ou não há lugar livre e coerente (fica o da regra, e o servidor registra).
 * SAÍDA: o turno que termina agora é o da competência, se ela já tem batida; senão o que começou
 * uma jornada antes (com 12h, a saída das 06:20 é da véspera e a das 18:20 é do próprio dia).
 * Vai para o próximo card de saída depois do último batido; no dia vazio, para o último card.
 * ENTRADA: card de entrada livre e esta antes de todas as batidas da competência = a entrada que
 * chegou atrasada; competência num dia anterior e hoje sem batida = abre o turno de hoje.
 */
export function lugarPeloSentido(
  pontos: BatidaRegra[],
  jornada: JornadaRegra | null | undefined,
  competencia: Date,
  proximo: CardPonto | null,
  agora: Date,
  sentido: Direcao,
): { competencia: Date; card: CardPonto } | null {
  if (proximo && sentidoDoCard(cardsDaJornada(jornada, competencia), proximo.ordem) === sentido)
    return null;

  const agoraMs = agora.getTime();
  const doDia = (dia: Date) =>
    pontos.filter(
      (p) =>
        Number(p?.id_rh_ponto_tipo) > 0 &&
        mesmoDia(parseDataFlex(p?.data_competencia || p?.data), dia),
    );

  if (sentido === "S") {
    const dia = doDia(competencia).length > 0 ? competencia : diaDoTurnoQueTermina(jornada, agora);
    const cards = cardsDaJornada(jornada, dia);
    const lista = doDia(dia);
    if (lista.some((p) => pontoParaTimestamp(p) > agoraMs)) return null;
    if (lista.length === 0) return { competencia: dia, card: cards[cards.length - 1] };
    const ultimo = Math.max(
      ...lista.map((p) => cards.findIndex((c) => c.ordem === Number(p.id_rh_ponto_tipo))),
    );
    for (let i = ultimo + 1; i < cards.length; i++)
      if (i % 2 === 1) return { competencia: dia, card: cards[i] };
    return null;
  }

  const cardsComp = cardsDaJornada(jornada, competencia);
  const daComp = doDia(competencia);
  if (
    daComp.length > 0 &&
    daComp.every(
      (p) => pontoParaTimestamp(p) > agoraMs && Number(p.id_rh_ponto_tipo) !== cardsComp[0].ordem,
    )
  )
    return { competencia, card: cardsComp[0] };
  const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  if (hoje.getTime() > competencia.getTime() && doDia(hoje).length === 0)
    return { competencia: hoje, card: cardsDaJornada(jornada, hoje)[0] };
  return null;
}

/**
 * O card de uma batida ALÉM da jornada (todos os cards já batidos): o tipo seguinte ao
 * maior já registrado na competência — jornada de 2 pontos com 4 batidas dá 1, 2, 3, 4.
 */
const cardExtra = (porTipo: Map<number, BatidaRegra>): CardPonto => {
  const maior = Math.max(0, ...[...porTipo.keys()].filter((t) => t > 0));
  const ordem = maior + 1;
  return { ordem, tipo: tipoDoCard(ordem), rotulo: rotuloDoTipo(ordem) };
};

/**
 * Batida de tipo desconhecido nas últimas 24h (fila herdada da 1.1.8, pessoa que ainda não
 * estava nas regras): o coletor não sabe em que card a pessoa está.
 */
const conhecimentoIncerto = (pontos: BatidaRegra[], agoraMs: number): boolean =>
  pontos.some((p) => {
    if (Number(p.id_rh_ponto_tipo) > 0) return false;
    const t = pontoParaTimestamp(p);
    return Number.isFinite(t) && t <= agoraMs && agoraMs - t < JANELA_INCERTEZA_MS;
  });

// ─── Os botões da pergunta (16/11/2026) ───────────────────────────────────────
//
// ENTRADA, SAÍDA INTERVALO, RETORNO INTERVALO e SAÍDA na ordem dos cards da jornada, como a tela
// de registro do app do colaborador (screens/Registro.tsx): o próximo card fica em destaque, o já
// batido trava com a hora, o anterior que ficou para trás é "registro pulado", e pular adiante
// pede confirmação. A SAÍDA é o ÚLTIMO card do dia; as do meio são o intervalo.
//
// O coletor não manda o card ao servidor: manda o sentido (ENTRADA/SAÍDA) ou nada (intervalo).
// Por isso cada botão é liberado pelo lugar onde a batida vai CAIR se ele for tocado (a sequência
// da regra, ou o LugarPeloSentido para ENTRADA/SAÍDA, igual ao T-Consumer) e só quando esse lugar
// é o card do botão. Tocar SAÍDA logo depois da entrada cairia na SAÍDA PAUSA (o servidor procura
// a saída seguinte), então ela fica apagada pedindo a saída do intervalo. A noite espelhada da
// escala de ciclo continua coberta: a SAÍDA de quem não tem a entrada cai no último card do turno
// que termina agora, e a ENTRADA que abre o dia cai no 1º card de hoje.

/** O estado de um botão da pergunta. */
export type BotaoPergunta =
  | {
      liberado: true;
      /** É o próximo card da regra: o botão em destaque. */
      proximo: boolean;
      /** Deixa card(s) do dia para trás: pede confirmação antes ("você está pulando um registro"). */
      pula: boolean;
      /** Competência onde a batida cai ("YYYY-MM-DD"); null = sem regras para saber. */
      competencia: string | null;
    }
  /** Já batido: hora "HH:mm", data "DD/MM/YYYY" e se ainda não saiu do aparelho (o card do app). */
  | { liberado: false; motivo: "registrado"; hora: string; data: string; pendente: boolean }
  | { liberado: false; motivo: "pulado" }
  /** Falta bater antes o card de `antes` (o próximo da regra). */
  | { liberado: false; motivo: "falta"; antes: SentidoDeclarado };

/** Os botões da jornada. */
export type BotaoPrincipal = "E" | "SI" | "RI" | "S";

/** Um card extra (além da jornada): o tipo da batida, entrada ou saída, e de qual par ele é. */
export type BotaoExtra = {
  tipo: number;
  sentido: "EE" | "SE";
  /** 1 = "ENTRADA EXTRA", 2 = "ENTRADA EXTRA 2"... */
  par: number;
  estado: BotaoPergunta;
};

/** Os botões da pergunta. */
export type BotoesPergunta = {
  /** false = a jornada do dia não tem intervalo batido: só ENTRADA e SAÍDA. */
  intervalo: boolean;
  botoes: Record<BotaoPrincipal, BotaoPergunta>;
  /** Os extras já à mostra: os batidos, e o par começado. */
  extras: BotaoExtra[];
  /** O par que "Registrar mais pontos" libera; vazio = a jornada não acabou ou não cabe mais. */
  maisExtras: BotaoExtra[];
  /** Competência da batida pela regra ("YYYY-MM-DD"); null = sem regras para saber. */
  competencia: string | null;
};

// Registros EXTRAS, como utils/pontosExtras.ts do app: depois da jornada, de 2 em 2 (entrada +
// saída), no máximo 4 a mais e nunca além do tipo 8 (os tipos seguintes aos da jornada, que o
// servidor já aceita). No coletor a liberação vale só para a pergunta aberta: quem libera bate na
// hora, e o par começado aparece sozinho da próxima vez, pelas batidas do dia.
const TIPO_MAXIMO = 8;
const EXTRAS_MAXIMO = 4;
const EXTRAS_POR_VEZ = 2;

/** Quantos extras cabem depois da jornada (até 4, sem passar do tipo 8). */
const espacoParaExtras = (baseMaxTipo: number): number =>
  Math.max(0, Math.min(EXTRAS_MAXIMO, TIPO_MAXIMO - baseMaxTipo));

/** Os extras já à mostra: os batidos, arredondados ao par (como `tiposExtras` do app, sem liberação). */
const tiposExtrasMostrados = (baseMaxTipo: number, realizados: Iterable<number>): number[] => {
  let maior = 0;
  for (const t of realizados) if (t > baseMaxTipo && t <= TIPO_MAXIMO && t > maior) maior = t;
  const n = Math.min(
    espacoParaExtras(baseMaxTipo),
    maior > 0 ? Math.ceil((maior - baseMaxTipo) / 2) * 2 : 0,
  );
  return Array.from({ length: n }, (_, i) => baseMaxTipo + 1 + i);
};

/** Dentro do bloco de extras, alterna começando por ENTRADA. */
const extraEhEntrada = (tipo: number, baseMaxTipo: number): boolean =>
  (tipo - baseMaxTipo) % 2 === 1;

/** O card já batido, como o do app: hora, data e se ainda não saiu do aparelho. */
const registradoDe = (p: BatidaRegra): BotaoPergunta => {
  const t = pontoParaTimestamp(p);
  const d = Number.isFinite(t) ? new Date(t) : null;
  return {
    liberado: false,
    motivo: "registrado",
    hora: d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : String(p.hora ?? "").slice(0, 5),
    data: d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : String(p.data ?? ""),
    pendente: p.pendente === true,
  };
};

/**
 * O botão de um card: o 1º é ENTRADA, o último é SAÍDA, os do meio são o intervalo, e os além da
 * jornada são ENTRADA/SAÍDA EXTRA.
 */
const botaoDoCard = (
  jornada: JornadaRegra | null | undefined,
  competencia: Date,
  ordem: number,
): SentidoDeclarado => {
  const cards = cardsDaJornada(jornada, competencia);
  const i = cards.findIndex((c) => c.ordem === ordem);
  if (i < 0) {
    const base = cards.reduce((m, c) => Math.max(m, c.ordem), 0);
    return extraEhEntrada(ordem, base) ? "EE" : "SE";
  }
  if (i === 0) return "E";
  if (i === cards.length - 1) return "S";
  if (cards[i].tipo === "SAIDA_PAUSA") return "SI";
  if (cards[i].tipo === "RETORNO_PAUSA") return "RI";
  return i % 2 === 0 ? "E" : "S"; // jornada de 6+ marcações: a 4ª sai, a 5ª entra
};

/** O índice, nos cards do dia, do card de cada botão; -1 = a jornada não tem esse card. */
const indiceDoBotao = (cards: CardPonto[], s: BotaoPrincipal): number => {
  if (s === "E") return cards.length ? 0 : -1;
  if (s === "S") return cards.length - 1;
  const tipo: TipoCard = s === "SI" ? "SAIDA_PAUSA" : "RETORNO_PAUSA";
  return cards.findIndex((c, i) => c.tipo === tipo && i > 0 && i < cards.length - 1);
};

/** O índice do card mais avançado já batido; -1 = nenhum. */
const ultimoBatidoEm = (cards: CardPonto[], porTipo: Map<number, BatidaRegra>): number => {
  let ultimo = -1;
  cards.forEach((c, i) => {
    if (porTipo.has(c.ordem)) ultimo = i;
  });
  return ultimo;
};

const PRINCIPAIS: BotaoPrincipal[] = ["E", "SI", "RI", "S"];

/**
 * Os botões da pergunta para a batida em `agora` (ver o cabeçalho desta seção).
 *
 * Liberado = o lugar onde a batida cai é o card do botão; `proximo` quando é o próximo da regra,
 * `pula` quando deixa card(s) do dia para trás (a tela confirma antes). Apagado, com o motivo:
 * o card do botão já foi batido (e a hora), ficou para trás ("registro pulado"), ou falta bater
 * antes o próximo da regra.
 *
 * EXTRAS, como no app: com tudo batido (jornada e extras à mostra) e espaço até o tipo 8,
 * `maisExtras` traz o par seguinte, que a tela mostra depois de "Registrar mais pontos". Os
 * extras vão sem sentido para o servidor e caem na sequência (o tipo seguinte ao maior batido).
 *
 * Sem regras da pessoa, ou com batida de tipo desconhecido nas últimas 24h, o coletor não tem
 * como saber: os quatro ficam liberados, sem extras, e o servidor decide (recusar batida válida é
 * o pior erro daqui). A jornada do dia sem intervalo batido (2 marcações, pré-assinalado) não
 * mostra os botões do intervalo.
 */
export function botoesDaPergunta(entrada: {
  pessoa: PessoaRegra | null;
  jornada: JornadaRegra | null;
  pontos: BatidaRegra[];
  agora: Date;
}): BotoesPergunta {
  const { pessoa, jornada, pontos, agora } = entrada;
  const livres = (intervalo: boolean): BotoesPergunta => ({
    intervalo,
    botoes: Object.fromEntries(
      PRINCIPAIS.map((s) => [s, { liberado: true, proximo: false, pula: false, competencia: null }]),
    ) as Record<BotaoPrincipal, BotaoPergunta>,
    extras: [],
    maisExtras: [],
    competencia: null,
  });
  if (!pessoa) return livres(true);

  const competencia = descobrirCompetencia(pontos, jornada, jornada?.interjornada, agora);
  const { cards, porTipo, proximo } = proximoCard(pontos, jornada, competencia);
  const intervalo = indiceDoBotao(cards, "SI") > 0 && indiceDoBotao(cards, "RI") > 0;
  if (conhecimentoIncerto(pontos, agora.getTime())) return livres(intervalo);

  const ultimo = ultimoBatidoEm(cards, porTipo);
  // Sem sentido (intervalo, ou ENTRADA/SAÍDA que a regra já dá), a batida cai no próximo da regra;
  // com a jornada completa, na batida além dela.
  const daRegra = { competencia, card: proximo ?? cardExtra(porTipo) };

  const estado = (s: BotaoPrincipal): BotaoPergunta => {
    const direcao = sentidoParaServidor(s);
    const destino =
      (direcao && lugarPeloSentido(pontos, jornada, competencia, proximo, agora, direcao)) ||
      daRegra;

    if (botaoDoCard(jornada, destino.competencia, destino.card.ordem) === s) {
      const cardsDestino = cardsDaJornada(jornada, destino.competencia);
      const i = cardsDestino.findIndex((c) => c.ordem === destino.card.ordem);
      const batidosDestino = proximoCard(pontos, jornada, destino.competencia).porTipo;
      return {
        liberado: true,
        proximo: destino === daRegra && !!proximo,
        pula: i > ultimoBatidoEm(cardsDestino, batidosDestino) + 1,
        competencia: ymd(destino.competencia),
      };
    }

    const i = indiceDoBotao(cards, s);
    const batida = i >= 0 ? porTipo.get(cards[i].ordem) : undefined;
    if (batida) return registradoDe(batida);
    if (i >= 0 && i < ultimo) return { liberado: false, motivo: "pulado" };
    return {
      liberado: false,
      motivo: "falta",
      antes: botaoDoCard(jornada, daRegra.competencia, daRegra.card.ordem),
    };
  };

  // ── Extras: sem sentido, então caem no próximo da sequência (`daRegra`). ──
  const baseMax = cards.reduce((m, c) => Math.max(m, c.ordem), 0);
  const maiorBatido = Math.max(0, ...[...porTipo.keys()].filter((t) => t > 0));
  const estadoExtra = (tipo: number): BotaoPergunta => {
    const batida = porTipo.get(tipo);
    if (batida) return registradoDe(batida);
    if (daRegra.card.ordem === tipo)
      return { liberado: true, proximo: true, pula: false, competencia: ymd(competencia) };
    if (tipo < maiorBatido) return { liberado: false, motivo: "pulado" };
    return {
      liberado: false,
      motivo: "falta",
      antes: botaoDoCard(jornada, daRegra.competencia, daRegra.card.ordem),
    };
  };
  const extra = (tipo: number): BotaoExtra => ({
    tipo,
    sentido: extraEhEntrada(tipo, baseMax) ? "EE" : "SE",
    par: Math.ceil((tipo - baseMax) / 2),
    estado: estadoExtra(tipo),
  });
  const mostrados = tiposExtrasMostrados(baseMax, porTipo.keys());
  // "Registrar mais pontos" só com tudo batido, como no app (jornada e extras à mostra).
  const tudoBatido =
    cards.every((c) => porTipo.has(c.ordem)) && mostrados.every((t) => porTipo.has(t));
  const cabeMais = mostrados.length + EXTRAS_POR_VEZ <= espacoParaExtras(baseMax);
  const proximoExtra = baseMax + mostrados.length + 1;

  return {
    intervalo,
    botoes: { E: estado("E"), SI: estado("SI"), RI: estado("RI"), S: estado("S") },
    extras: mostrados.map(extra),
    maisExtras: tudoBatido && cabeMais ? [extra(proximoExtra), extra(proximoExtra + 1)] : [],
    competencia: ymd(competencia),
  };
}

// ─── Travas (Registro.tsx) ────────────────────────────────────────────────────

const parseDataHora = (s: string): number => {
  const m = String(s ?? "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return NaN;
  return new Date(
    +m[1],
    +m[2] - 1,
    +m[3],
    +(m[4] ?? 0),
    +(m[5] ?? 0),
    +(m[6] ?? 0),
  ).getTime();
};

const fmtHHmm = (min: number) => {
  const norm = ((Math.round(min) % 1440) + 1440) % 1440; // trata negativo
  return `${pad(Math.floor(norm / 60))}:${pad(norm % 60)}`;
};

/**
 * Desligado com data futura continua batendo até a demissão — a regra do /iniciar:
 * `IF(ativo_inativo = 'I' AND data_demissao < CURDATE(), 'I', 'A')`. Inativo SEM data de
 * demissão cai em 'A' lá (a comparação com NULL não é verdadeira), e aqui também.
 */
const inativoEm = (pessoa: PessoaRegra, agora: Date) =>
  pessoa.ativo_inativo === "I" &&
  !!pessoa.data_demissao &&
  pessoa.data_demissao < ymd(agora);

/** O lançamento operacional vigente no instante — `NOW() BETWEEN inicio AND fim`. */
const lancamentoVigente = (pessoa: PessoaRegra, agora: Date) => {
  const t = agora.getTime();
  return (
    (pessoa.lancamentos || []).find((l) => {
      const ini = parseDataHora(l.inicio);
      const fim = parseDataHora(l.fim);
      return Number.isFinite(ini) && Number.isFinite(fim) && ini <= t && t <= fim;
    }) ?? null
  );
};

/**
 * Tolerância da ENTRADA (validarToleranciaEntrada). Dois bloqueios independentes:
 *  1) JORNADA — só com permite_antes_tolerancia = 'N': hora1 do dia da COMPETÊNCIA menos
 *     tolerancia_ponto (minutos);
 *  2) POSTO — `ponto_hora_entrada_bloqueio` da configuração do posto.
 * Compara só hora do dia, como o app.
 */
const toleranciaEntrada = (
  jornada: JornadaRegra | null | undefined,
  posto: PostoRegra | null | undefined,
  competenciaDate: Date,
  agora: Date,
): { limite: string; origem: "jornada" | "posto" } | null => {
  const agoraMin = agora.getHours() * 60 + agora.getMinutes();

  const permiteAntes = String(jornada?.permite_antes_tolerancia ?? "")
    .trim()
    .toUpperCase();
  if (permiteAntes === "N" && jornada) {
    const diaNome = DIAS_JORNADA[competenciaDate.getDay()];
    const hora1Raw = String(jornada[`hora_${diaNome}1`] ?? "").trim();
    if (hora1Raw && !/^00:00(:00)?$/.test(hora1Raw)) {
      const [hStr, mStr] = hora1Raw.split(":");
      const h = Number(hStr);
      const m = Number(mStr);
      if (!Number.isNaN(h) && !Number.isNaN(m)) {
        const tolerancia = Number(jornada.tolerancia_ponto ?? 0) || 0;
        const limiteMin = h * 60 + m - tolerancia;
        if (agoraMin < limiteMin) return { limite: fmtHHmm(limiteMin), origem: "jornada" };
      }
    }
  }

  const bloqRaw = String(posto?.bloqueio_entrada ?? "").trim();
  if (bloqRaw && !/^00:00(:00)?$/.test(bloqRaw)) {
    const [hStr, mStr] = bloqRaw.split(":");
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      const bloqMin = h * 60 + m;
      if (agoraMin < bloqMin) return { limite: fmtHHmm(bloqMin), origem: "posto" };
    }
  }

  return null;
};

/** "HH:mm" de DURAÇÃO → minutos. Vazio / 00:00 = sem mínimo cadastrado. */
const duracaoMin = (raw: unknown): number => {
  const s = String(raw ?? "").trim();
  if (!s || /^00:00(:00)?$/.test(s)) return 0;
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};

/**
 * Tempo mínimo de intervalo (validarIntervaloMinimo): o RETORNO PAUSA só libera depois da
 * SAÍDA PAUSA + o maior mínimo entre jornada e posto. Compara instantes, então atravessa a
 * meia-noite.
 */
const intervaloMinimo = (
  porTipo: Map<number, BatidaRegra>,
  jornada: JornadaRegra | null | undefined,
  posto: PostoRegra | null | undefined,
  agora: Date,
): { limite: string; origem: "jornada" | "posto" } | null => {
  const saida = porTipo.get(2);
  if (!saida) return null;
  // O app monta o instante a partir de `data` + `hora` do card (precisão de minuto).
  const bruto = pontoParaTimestamp(saida);
  if (!Number.isFinite(bruto)) return null;
  const saidaTs = Math.floor(bruto / 60000) * 60000;

  const minJornada = duracaoMin(jornada?.bloqueio_intervalo);
  const minPosto = duracaoMin(posto?.bloqueio_intervalo);
  if (minJornada <= 0 && minPosto <= 0) return null;

  // Mais restritivo vence; empate → jornada.
  const origem: "jornada" | "posto" = minJornada >= minPosto ? "jornada" : "posto";
  const liberaTs = saidaTs + Math.max(minJornada, minPosto) * 60000;
  if (agora.getTime() >= liberaTs) return null;

  const d = new Date(liberaTs);
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const limite = mesmoDia(d, agora)
    ? hhmm
    : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hhmm}`;
  return { limite, origem };
};

const onde = (origem?: "jornada" | "posto") =>
  origem === "posto" ? T("seu Posto de Serviço") : T("sua Jornada de Trabalho");

/**
 * Decide se a batida pode acontecer AGORA.
 *
 * `pessoa` null = o coletor ainda não tem as regras desta pessoa (vínculo recente, pessoa
 * nova, servidor sem a rota): as travas de jornada não têm base e ficam de fora — a batida
 * segue como antes —, e a de 10 minutos, que só depende das batidas, continua valendo.
 *
 * Ordem das travas: as de cadastro primeiro (nada muda com o tempo), depois a de 10
 * minutos — a batida repetida é o caso mais comum num coletor, e "seu ponto já foi
 * registrado" é a resposta certa para ela —, e por fim as de horário, na ordem do app.
 * Jornada completa não recusa: a batida além da escala segue (ver `cardExtra`).
 */
export function avaliarBatida(entrada: {
  pessoa: PessoaRegra | null;
  jornada: JornadaRegra | null;
  posto: PostoRegra | null;
  pontos: BatidaRegra[];
  agora: Date;
  /** Escala de ciclo: o que a pessoa tocou (null/ausente = não perguntado). Ver `lugarPeloSentido`. */
  sentido?: SentidoDeclarado | null;
}): AvaliacaoBatida {
  const { pessoa, jornada, posto, pontos, agora } = entrada;

  const recusar = (recusa: RecusaPonto): AvaliacaoBatida => ({
    recusa,
    competencia: null,
    proximo: null,
  });

  if (pessoa) {
    if (pessoa.registra_ponto === "N") {
      return recusar({
        motivo: "sem_permissao",
        texto: T("Cadastro marcado para não registrar ponto."),
      });
    }
    if (inativoEm(pessoa, agora)) {
      return recusar({ motivo: "inativo", texto: T("Cadastro inativo.") });
    }
    const lancamento = lancamentoVigente(pessoa, agora);
    if (lancamento) {
      const motivo = lancamento.motivo || T("LANÇAMENTO OPERACIONAL");
      return recusar({
        motivo: "lancamento",
        texto: T("Registro bloqueado por lançamento operacional ({motivo}).", { motivo }),
        lancamento: motivo,
      });
    }
  }

  // 10 minutos desde a ÚLTIMA batida (qualquer tipo/dia) — só o passado conta.
  const agoraMs = agora.getTime();
  let ultima = NaN;
  for (const p of pontos) {
    const t = pontoParaTimestamp(p);
    if (Number.isFinite(t) && t <= agoraMs) {
      ultima = Number.isFinite(ultima) ? Math.max(ultima, t) : t;
    }
  }
  if (Number.isFinite(ultima) && agoraMs - ultima < JANELA_DUPLICIDADE_MS) {
    return recusar({
      motivo: "duplicado",
      texto: T("Batida repetida dentro do intervalo mínimo de 10 minutos."),
    });
  }

  if (!pessoa) return { recusa: null, competencia: null, proximo: null };

  let competencia = descobrirCompetencia(
    pontos,
    jornada,
    jornada?.interjornada,
    agora,
  );
  let { porTipo, proximo } = proximoCard(pontos, jornada, competencia);

  // Escala de ciclo: o card da regra é do outro sentido que a pessoa tocou → o lugar que ela
  // pede (o mesmo que o T-Consumer vai gravar). As travas abaixo olham esse lugar. O intervalo
  // segue a regra, como no servidor (ver `sentidoParaServidor`).
  const declarado = sentidoParaServidor(entrada.sentido);
  if (declarado) {
    const lugar = lugarPeloSentido(pontos, jornada, competencia, proximo, agora, declarado);
    if (lugar) {
      competencia = lugar.competencia;
      porTipo = proximoCard(pontos, jornada, competencia).porTipo;
      proximo = lugar.card;
    }
  }

  /* ── As travas que dependem de SABER qual é a próxima batida ─────────────────────
     Tolerância de entrada e intervalo mínimo decidem pelo "card" da
     batida, e o coletor pode não conhecer todas as batidas da pessoa: a entrada pode ter
     sido feita noutro tablet do local, ou estar aqui sem tipo (fila herdada da 1.1.8,
     pessoa que ainda não estava nas regras). Com isso a saída das 07h de um noturno
     virava "entrada fora do horário (mínimo 18:50)" e era RECUSADA — e o servidor não
     tem como desfazer uma batida que nunca saiu do aparelho.
     Recusar batida válida é o pior erro destas travas: com conhecimento INCERTO (batida
     de tipo desconhecido nas últimas 24h) elas não recusam, e o servidor decide — o
     desfecho volta ao coletor. */
  const incerto = conhecimentoIncerto(pontos, agoraMs);

  /* ── Batida ALÉM da jornada ────────────────────────────────────────────────────
     A jornada é a escala, não um teto: quem tem 2 pontos na jornada e faz 4 precisa
     conseguir bater os 4 (hora extra, intervalo não previsto). O coletor NÃO recusa —
     ela segue com o próximo tipo em sequência como previsão, e as travas de horário
     (tolerância de entrada, intervalo mínimo) não se aplicam: são da escala, que já
     terminou. Só a de 10 minutos, lá em cima, continua valendo. */
  if (!proximo) {
    if (incerto) return { recusa: null, competencia: ymd(competencia), proximo: null };
    return { recusa: null, competencia: ymd(competencia), proximo: cardExtra(porTipo) };
  }

  // Quem tocou SAÍDA (do dia ou do intervalo) não está entrando: a tolerância de entrada não é dela.
  const tocouSaida = entrada.sentido === "S" || entrada.sentido === "SI" || entrada.sentido === "SE";
  if (!porTipo.has(1) && !incerto && !tocouSaida) {
    const bloqueio = toleranciaEntrada(jornada, posto, competencia, agora);
    // Só é "entrada antecipada" se estiver PERTO do horário liberado. Horas antes dele,
    // o que se tem é uma saída (ou retorno) cuja entrada este coletor não conhece.
    if (bloqueio && antecedenciaMin(bloqueio.limite, agora) <= ANTECEDENCIA_MAXIMA_ENTRADA_MIN) {
      return recusar({
        motivo: "bloqueado_entrada",
        texto: bloqueio.origem === "posto"
          ? T("Fora do horário permitido (mínimo {limite}h), conforme o Posto de Serviço.", { limite: bloqueio.limite })
          : T("Fora do horário permitido (mínimo {limite}h), conforme a Jornada de Trabalho.", { limite: bloqueio.limite }),
        ...bloqueio,
      });
    }
  }

  if (proximo.tipo === "RETORNO_PAUSA" && !incerto) {
    const bloqueio = intervaloMinimo(porTipo, jornada, posto, agora);
    if (bloqueio) {
      return recusar({
        motivo: "intervalo_minimo",
        texto: bloqueio.origem === "posto"
          ? T("Intervalo mínimo não cumprido (retorno a partir de {limite}h), conforme o Posto de Serviço.", { limite: bloqueio.limite })
          : T("Intervalo mínimo não cumprido (retorno a partir de {limite}h), conforme a Jornada de Trabalho.", { limite: bloqueio.limite }),
        ...bloqueio,
      });
    }
  }

  return { recusa: null, competencia: ymd(competencia), proximo };
}

/** Título e texto da tela para cada recusa — a pessoa precisa saber o que fazer a seguir. */
export function mensagemDaRecusa(
  recusa: RecusaPonto,
  nome: string,
): { titulo: string; texto: string } {
  switch (recusa.motivo) {
    case "sem_permissao":
      return {
        titulo: T("{nome}, você não registra ponto", { nome }),
        texto:
          T("Seu cadastro está marcado para não registrar ponto neste sistema. Se isso não estiver certo, procure o seu fiscal ou o RH."),
      };
    case "inativo":
      return {
        titulo: T("{nome}, seu cadastro está inativo", { nome }),
        texto: T("Não é possível registrar o ponto. Procure o seu fiscal ou o RH."),
      };
    case "lancamento":
      return {
        titulo: T("{nome}, seu registro está bloqueado", { nome }),
        texto:
          T("Existe um lançamento de {v} que impede o registro de ponto agora. Procure o seu fiscal ou o RH.", { v: recusa.lancamento ?? T("ausência") }),
      };
    case "duplicado":
      return {
        titulo: T("{nome}, seu ponto já foi registrado", { nome }),
        texto: T("Aguarde no mínimo 10 minutos para efetuar um novo registro."),
      };
    case "bloqueado_entrada":
      return {
        titulo: T("Ponto não registrado"),
        texto: T("O horário mínimo para registro é {limite}h, conforme definido em {onde}.", { limite: recusa.limite, onde: onde(
          recusa.origem,
        ) }),
      };
    case "intervalo_minimo":
      return {
        titulo: T("Ponto não registrado"),
        texto:
          T("O retorno do intervalo só pode ser registrado a partir das {limite}h, conforme o tempo mínimo de intervalo definido em {onde}.", { limite: recusa.limite, onde: onde(recusa.origem) }),
      };
  }
}
