/**
 * ── Janela de atividade do coletor ("tempo limite", no TirvuAdm) ─────────────
 *
 * 'S' = ativo 24 horas. 'N' = ativo só entre a hora de início e a final; fora
 * disso a Home dá lugar à tela de descanso e ninguém registra ponto.
 *
 * Fim MENOR que o início atravessa a meia-noite (22:00 às 06:00): posto noturno
 * existe, e esta é a única conta do app que precisa saber disso.
 *
 * Arquivo sem import nenhum de propósito: é conta pura sobre horário, e assim
 * dá para testar direto no Node.
 */

export type JanelaAtividade =
  | { integral: true }
  | { integral: false; inicio: string; fim: string };

export type SituacaoJanela = {
  /** Dentro do horário de atividade (sempre `true` no integral). */
  ativo: boolean;
  /** Fora do horário: quando o coletor volta (o próximo início). */
  voltaEm: Date | null;
  /** Fora do horário: desde quando descansa (o último fim). */
  descansaDesde: Date | null;
};

const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutosDe = (hhmm: string): number => {
  const m = HORA.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

const texto = (v: unknown): string =>
  typeof v === "string" ? v.trim().slice(0, 5) : "";

/**
 * Monta a janela a partir do que veio da sessão ou do servidor.
 *
 * Na dúvida, INTEGRAL. Esta flag tira o coletor do ar, então só 'N' com os dois
 * horários válidos e diferentes vira janela: sessão gravada antes do campo
 * existir, servidor sem ele ou horário quebrado caem todos em 24 horas.
 */
export function janelaDe(
  tempoLimite: unknown,
  inicio: unknown,
  fim: unknown,
): JanelaAtividade {
  const ini = texto(inicio);
  const fi = texto(fim);
  if (tempoLimite !== "N" || !HORA.test(ini) || !HORA.test(fi) || ini === fi) {
    return { integral: true };
  }
  return { integral: false, inicio: ini, fim: fi };
}

/** `agora` com o relógio em `minutos` do dia, deslocado em `dias`. */
const naHora = (agora: Date, minutos: number, dias: number): Date => {
  const d = new Date(agora.getTime());
  d.setDate(d.getDate() + dias);
  d.setHours(Math.floor(minutos / 60), minutos % 60, 0, 0);
  return d;
};

export function situacaoDaJanela(
  janela: JanelaAtividade,
  agora: Date,
): SituacaoJanela {
  if (janela.integral) return { ativo: true, voltaEm: null, descansaDesde: null };

  const ini = minutosDe(janela.inicio);
  const fim = minutosDe(janela.fim);
  // Com os segundos: às 07:59:30 ainda falta meio minuto para as 08:00.
  const m = agora.getHours() * 60 + agora.getMinutes() + agora.getSeconds() / 60;

  const ativo = ini < fim ? m >= ini && m < fim : m >= ini || m < fim;
  if (ativo) return { ativo: true, voltaEm: null, descansaDesde: null };

  return {
    ativo: false,
    voltaEm: naHora(agora, ini, m < ini ? 0 : 1),
    descansaDesde: naHora(agora, fim, m >= fim ? 0 : -1),
  };
}

/** "em 7h 05min", "em 42min", "em instantes". */
export function faltaAte(alvo: Date, agora: Date): string {
  const minutos = Math.ceil((alvo.getTime() - agora.getTime()) / 60000);
  if (minutos <= 1) return "em instantes";
  const h = Math.floor(minutos / 60);
  const min = minutos % 60;
  if (h === 0) return `em ${min}min`;
  return min === 0 ? `em ${h}h` : `em ${h}h ${String(min).padStart(2, "0")}min`;
}

/** Quanto do descanso já passou, de 0 a 1. */
export function progressoDoDescanso(
  situacao: SituacaoJanela,
  agora: Date,
): number {
  if (!situacao.voltaEm || !situacao.descansaDesde) return 0;
  const total = situacao.voltaEm.getTime() - situacao.descansaDesde.getTime();
  if (total <= 0) return 0;
  const p = (agora.getTime() - situacao.descansaDesde.getTime()) / total;
  return Math.min(1, Math.max(0, p));
}
