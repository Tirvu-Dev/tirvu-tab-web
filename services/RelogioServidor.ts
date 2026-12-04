import AsyncStorage from "@react-native-async-storage/async-storage";
import { T } from "@/utils/i18n";

/**
 * ── O relógio do coletor: o do APARELHO, cru ────────────────────────────────
 *
 * DECISÃO DO PRODUTO (08/10/2026): o Tab carimba a batida com o relógio do aparelho,
 * sem correção nenhuma — igual ao app do colaborador (`nowLocalSqlDateTime`, "o
 * default é o RELÓGIO DO APARELHO, de propósito"). Não há diferença entre os dois.
 *
 * Por que a correção saiu: a 1.1.9 somava ao relógio do aparelho um desvio medido
 * contra o header `Date` e GUARDADO. Quando alguém mexia na hora do tablet depois da
 * medição, o desvio velho continuava sendo somado ao relógio novo (nada detecta o
 * salto do relógio de parede). Na Farber Chemie (08/10) um desvio de +23h somado a um
 * relógio já mexido carimbou 09/10 03:36 às 16h de 08/10; o T-ARC recusou por "horário
 * adiantado" e a batida se perdeu. O app do colaborador passou pelo mesmo (06/09,
 * batidas das 06:58 saindo 04:16) e também voltou ao relógio cru.
 *
 * O que ficou é só MEDIÇÃO, para auditoria e para o aviso na Home: toda resposta HTTP
 * traz o header `Date`, e o desvio contra ele vai junto da batida
 * (`divergencia_seg`/`hora_confiavel` em `tab_rh_pontos_relogio`). Nunca muda o ponto.
 * As travas da medição continuam valendo para não poluir a auditoria:
 *
 *  1. **Zona morta.** Abaixo de `DESVIO_MINIMO_MS` o aparelho é considerado certo.
 *     Latência de rede e arredondamento de segundo geram 1-2 s aparentes o tempo todo.
 *  2. **Duas medições concordantes.** Uma leitura isolada pode ser lixo (proxy com
 *     relógio errado, resposta de cache).
 *  3. **Teto de sanidade.** Desvio absurdo (mais de um ano) é header estranho — ignora.
 */

const CHAVE = "@TirvuTab:desvio_relogio";

/** Abaixo disso o relógio do aparelho é considerado certo (desvio 0). */
const DESVIO_MINIMO_MS = 90_000;
/** Acima disso a medição é implausível — header estranho, não tablet errado. */
const DESVIO_MAXIMO_MS = 365 * 24 * 60 * 60 * 1000;
/** Duas medições precisam concordar dentro desta folga para virar correção. */
const CONCORDANCIA_MS = 30_000;
/** Acima disso o painel avisa que o relógio do aparelho está errado. */
export const DESVIO_PARA_ALERTAR_MS = 120_000;

type DesvioSalvo = { desvioMs: number; medidoEm: number };

/** Desvio medido (ms que faltam ao relógio do aparelho). Não é aplicado a nada. */
let desvioAtual = 0;
/** Última medição ainda não confirmada por uma segunda. */
let candidato: number | null = null;
let medidoEm = 0;
let carregado = false;

const carregar = async (): Promise<void> => {
  if (carregado) return;
  carregado = true;
  try {
    const bruto = await AsyncStorage.getItem(CHAVE);
    if (!bruto) return;
    const salvo = JSON.parse(bruto) as DesvioSalvo;
    if (
      Number.isFinite(salvo?.desvioMs) &&
      Math.abs(salvo.desvioMs) < DESVIO_MAXIMO_MS
    ) {
      desvioAtual = salvo.desvioMs;
      medidoEm = salvo.medidoEm ?? 0;
      console.info(
        `[Relógio] Desvio conhecido do aparelho: ${(desvioAtual / 1000).toFixed(0)}s.`,
      );
    }
  } catch {
    /* sem desvio guardado: opera com o relógio do aparelho */
  }
};

const gravar = async () => {
  try {
    await AsyncStorage.setItem(
      CHAVE,
      JSON.stringify({ desvioMs: desvioAtual, medidoEm } as DesvioSalvo),
    );
  } catch {
    /* persistir é otimização; o desvio em memória já vale para esta sessão */
  }
};

export const RelogioServidor = {
  /** Lê o desvio guardado. Chamar uma vez na abertura do app. */
  iniciar: carregar,

  /**
   * Registra o header `Date` de uma resposta. Barato e sem I/O na maioria das
   * chamadas — só grava quando o desvio efetivamente muda.
   */
  observarResposta: (headerDate: string | null | undefined): void => {
    if (!headerDate) return;
    const servidor = Date.parse(headerDate);
    if (!Number.isFinite(servidor)) return;

    const medido = servidor - Date.now();
    if (Math.abs(medido) > DESVIO_MAXIMO_MS) return;

    // Dentro da zona morta: o aparelho está bom. Zera qualquer correção anterior —
    // alguém pode ter acertado a hora do tablet no meio do caminho.
    if (Math.abs(medido) < DESVIO_MINIMO_MS) {
      candidato = null;
      if (desvioAtual !== 0) {
        console.info("[Relógio] Aparelho voltou a bater com o servidor.");
        desvioAtual = 0;
        medidoEm = Date.now();
        gravar();
      }
      return;
    }

    // Fora da zona morta: exige uma segunda medição concordante antes de aplicar.
    if (candidato === null || Math.abs(candidato - medido) > CONCORDANCIA_MS) {
      candidato = medido;
      return;
    }

    const novo = Math.round((candidato + medido) / 2);
    candidato = null;
    if (Math.abs(novo - desvioAtual) < CONCORDANCIA_MS) return;

    desvioAtual = novo;
    medidoEm = Date.now();
    console.warn(
      `[Relógio] O relógio deste aparelho está ${(Math.abs(novo) / 60000).toFixed(1)} min ` +
        `${novo > 0 ? "ATRASADO" : "ADIANTADO"} em relação ao servidor. As batidas ` +
        "seguem com a hora do aparelho; o desvio vai só na auditoria. Acerte a hora do tablet.",
    );
    gravar();
  },

  /**
   * A hora que carimba a batida: o relógio do APARELHO, cru (ver o cabeçalho). O
   * desvio medido NÃO entra aqui.
   */
  agora: (): Date => new Date(),

  /**
   * Desvio medido (ms que faltam ao relógio do aparelho para bater com o servidor).
   * Só auditoria e aviso; 0 = dentro da zona morta, ou nunca medido.
   */
  desvioMs: (): number => desvioAtual,

  /** O relógio do aparelho merece um aviso na tela? */
  precisaAtencao: (): boolean =>
    Math.abs(desvioAtual) >= DESVIO_PARA_ALERTAR_MS,

  /** Texto pronto para o painel. `null` quando não há o que avisar. */
  aviso: (): string | null => {
    if (!RelogioServidor.precisaAtencao()) return null;
    const min = Math.abs(desvioAtual) / 60000;
    const quanto =
      min >= 120
        ? `${(min / 60).toFixed(0)} h`
        : `${min.toFixed(min < 10 ? 1 : 0)} min`;
    return desvioAtual > 0
      ? T("O relógio deste tablet está {quanto} atrasado. As batidas saem com a hora do aparelho: acerte a data e a hora do tablet.", { quanto })
      : T("O relógio deste tablet está {quanto} adiantado. As batidas saem com a hora do aparelho: acerte a data e a hora do tablet.", { quanto });
  },

  /** Quando o desvio foi medido pela última vez (ms). 0 = nunca. */
  medidoEm: (): number => medidoEm,
};
