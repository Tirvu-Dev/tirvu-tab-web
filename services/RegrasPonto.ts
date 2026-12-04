import Api from "./Api";
import { readJSONFile, writeJSONFile } from "./FileStorage";
import type {
  BatidaRegra,
  JornadaRegra,
  PessoaRegra,
  PostoRegra,
} from "./PontoRegras";

/**
 * As REGRAS de ponto de quem bate neste coletor e as BATIDAS recentes dessas pessoas,
 * guardadas em disco para a batida ser validada sem internet (services/PontoRegras.ts).
 *
 * ── Por que existe ──────────────────────────────────────────────────────────
 * A batida sai pelo T-ARC, que não devolve veredito: as travas de horário do app
 * (tolerância de entrada, intervalo mínimo, 10 minutos, lançamento operacional) têm
 * de rodar no coletor, antes de a batida existir. Para isso ele precisa
 * de duas coisas que nunca recebeu: a jornada de cada pessoa e o que ela já bateu — em
 * qualquer lugar, não só neste aparelho (a entrada pode ter sido no app, a saída para o
 * almoço em outro coletor).
 *
 * ── As duas partes, e por que têm cadências diferentes ─────────────────────
 *  • REGRAS (`Tab/regrasPonto`): jornada, config dos postos, lançamentos, demissão. Muda
 *    em dias → resposta condicional por versão, no tique da galeria.
 *  • BATIDAS (`Tab/ultimosPontos`): muda a cada batida → sem versão, com um piso de
 *    1 minuto entre downloads, no `syncAll`. Também é o que confirma que a batida
 *    enviada chegou ao banco (setas azuis na Home).
 *
 * ── O que ela NÃO é ─────────────────────────────────────────────────────────
 * Fonte de verdade. Quem grava é o T-Consumer, com a mesma regra e o histórico completo.
 * Offline a cópia pode estar velha: é o preço de validar sem rede, e ele é o mesmo do app
 * do colaborador, que valida com o `/iniciar` da última conexão.
 *
 * Falha de rede NUNCA apaga o que está em disco: sobrescrever com vazio por causa de uma
 * queda tiraria as travas justamente quando o coletor está offline.
 */

const ARQUIVO_REGRAS = "regras_ponto.json";
const ARQUIVO_PONTOS = "pontos_servidor.json";

/** Formato dos arquivos. Mudou, o conteúdo antigo é descartado e rebaixado. */
const FORMATO = 1;

/** Janela de batidas pedida ao servidor: cobre jornada + interjornada contada da saída. */
const HORAS_DE_PONTOS = 48;

/**
 * Piso entre dois downloads de batidas — o `syncAll` roda a cada foco e reconexão.
 *
 * Era 1 minuto, com mais um download FORÇADO 45 s depois de cada envio: a resposta traz as
 * 48h de batidas da população inteira do coletor (centenas de KB a ~1 MB), então num posto
 * movimentado eram centenas de MB por dia no 4G e um JSON pesado na thread da câmera. A
 * CONFIRMAÇÃO de cada batida passou a vir do desfecho do servidor (`Tab/desfechoPontos`,
 * leve e só deste coletor); isto aqui serve só para as travas enxergarem batidas feitas em
 * outros aparelhos, e 5 minutos bastam — o servidor é quem decide a duplicidade no fim.
 */
const MIN_ENTRE_PONTOS_MS = 5 * 60 * 1000;

/** Uma batida do servidor. `editado` = linha de edição do gestor (hora1..4). */
export type PontoServidor = BatidaRegra & {
  id_adm_colaborador: number;
  id_rh_ponto: number;
  editado: boolean;
};

type EstadoRegras = {
  formato: number;
  hash: string;
  idTab: number;
  versao: string;
  baixadoEm: number;
  pessoas: PessoaRegra[];
  jornadas: Record<string, JornadaRegra>;
  postos: Record<string, PostoRegra>;
};

type EstadoPontos = {
  formato: number;
  hash: string;
  idTab: number;
  baixadoEm: number;
  pontos: PontoServidor[];
};

let regras: EstadoRegras | null = null;
let pontos: EstadoPontos | null = null;
let pessoasPorId = new Map<number, PessoaRegra>();
let pontosPorPessoa = new Map<number, PontoServidor[]>();
// A carga do disco como PROMESSA única: chamadas concorrentes esperam a mesma leitura.
// Com um booleano marcado ANTES dos awaits, a batida que chegava logo depois de abrir o app
// (enquanto a Home ainda lia o disco) via "já carregado" e era avaliada SEM regras.
let carregando: Promise<void> | null = null;
let baixandoRegras: Promise<boolean> | null = null;
let baixandoPontos: Promise<boolean> | null = null;

const normalizarHash = (hash: string | null | undefined) =>
  String(hash ?? "").trim().toUpperCase();

/**
 * O estado em disco é DESTE vínculo? Os ids numéricos colidem entre tenants, e regra de
 * outro Tirvu ID ou de outro TAB validaria a pessoa errada.
 */
const doVinculo = (
  estado: { hash: string; idTab: number } | null,
  hash: string | null | undefined,
  idTab: number | null | undefined,
) =>
  !!estado &&
  estado.hash === normalizarHash(hash) &&
  estado.idTab === (Number(idTab) || 0);

const indexarRegras = () => {
  pessoasPorId = new Map(
    (regras?.pessoas ?? []).map((p) => [Number(p.id_adm_colaborador), p]),
  );
};

const indexarPontos = () => {
  pontosPorPessoa = new Map();
  for (const p of pontos?.pontos ?? []) {
    const id = Number(p.id_adm_colaborador);
    const lista = pontosPorPessoa.get(id);
    if (lista) lista.push(p);
    else pontosPorPessoa.set(id, [p]);
  }
};

export const RegrasPonto = {
  /** Sobe regras e batidas do disco. Idempotente — chamar de novo não relê. */
  carregar: (): Promise<void> =>
    (carregando ??= (async () => {
    try {
      const salvo = (await readJSONFile(ARQUIVO_REGRAS)) as EstadoRegras | null;
      if (salvo && salvo.formato === FORMATO && Array.isArray(salvo.pessoas)) {
        regras = salvo;
        indexarRegras();
      }
    } catch {
      /* ilegível: fica sem regras até o próximo tique online */
    }
    try {
      const salvo = (await readJSONFile(ARQUIVO_PONTOS)) as EstadoPontos | null;
      if (salvo && salvo.formato === FORMATO && Array.isArray(salvo.pontos)) {
        pontos = salvo;
        indexarPontos();
      }
    } catch {
      /* ilegível: o próximo syncAll rebaixa */
    }
  })()),

  /**
   * Rebaixa as regras quando a versão do servidor mudou. Sem await de quem chama no tique
   * da galeria: são dados de fundo, e a galeria não pode esperar por eles.
   */
  sincronizarRegras: async (hash: string, idTab: number): Promise<boolean> => {
    if (!hash || !(idTab > 0)) return false;
    await RegrasPonto.carregar();
    if (baixandoRegras) return baixandoRegras;

    baixandoRegras = (async () => {
      try {
        const versaoAtual = doVinculo(regras, hash, idTab) ? regras!.versao : "";
        const resposta = await Api.tab.regrasPonto(hash, idTab, versaoAtual);
        const corpo = resposta.success ? resposta.done : null;
        if (!corpo || typeof corpo.versao !== "string") return false;

        if (corpo.semMudanca && doVinculo(regras, hash, idTab)) {
          regras = { ...regras!, baixadoEm: Date.now() };
          await writeJSONFile(ARQUIVO_REGRAS, regras).catch(() => {});
          return true;
        }
        if (!Array.isArray(corpo.pessoas)) return false;

        regras = {
          formato: FORMATO,
          hash: normalizarHash(hash),
          idTab,
          versao: corpo.versao,
          baixadoEm: Date.now(),
          pessoas: corpo.pessoas,
          jornadas: corpo.jornadas ?? {},
          postos: corpo.postos ?? {},
        };
        indexarRegras();
        await writeJSONFile(ARQUIVO_REGRAS, regras).catch(() => {});
        return true;
      } catch (e) {
        console.warn("[RegrasPonto] Falha ao atualizar as regras:", e);
        return false;
      } finally {
        baixandoRegras = null;
      }
    })();

    return baixandoRegras;
  },

  /** Rebaixa as batidas recentes (piso de 1 minuto, salvo `forcar`). */
  sincronizarPontos: async (
    hash: string,
    idTab: number,
    opcoes?: { forcar?: boolean },
  ): Promise<boolean> => {
    if (!hash || !(idTab > 0)) return false;
    await RegrasPonto.carregar();

    const recente =
      doVinculo(pontos, hash, idTab) &&
      Date.now() - pontos!.baixadoEm < MIN_ENTRE_PONTOS_MS;
    if (recente && !opcoes?.forcar) return true;
    if (baixandoPontos) return baixandoPontos;

    baixandoPontos = (async () => {
      try {
        const resposta = await Api.tab.ultimosPontos(hash, idTab, HORAS_DE_PONTOS);
        const lista = resposta.success ? resposta.done?.pontos : undefined;
        if (!Array.isArray(lista)) return false;

        pontos = {
          formato: FORMATO,
          hash: normalizarHash(hash),
          idTab,
          baixadoEm: Date.now(),
          pontos: lista
            .map((p) => ({
              id_adm_colaborador: Number(p.id_adm_colaborador) || 0,
              id_rh_ponto: Number(p.id_rh_ponto) || 0,
              id_rh_ponto_tipo: Number(p.id_rh_ponto_tipo) || 0,
              data_log: String(p.data_log ?? ""),
              data_competencia: String(p.data_competencia ?? ""),
              editado: !!p.editado,
            }))
            .filter((p) => p.id_adm_colaborador > 0 && !!p.data_log),
        };
        indexarPontos();
        await writeJSONFile(ARQUIVO_PONTOS, pontos).catch(() => {});
        return true;
      } catch (e) {
        console.warn("[RegrasPonto] Falha ao atualizar as batidas:", e);
        return false;
      } finally {
        baixandoPontos = null;
      }
    })();

    return baixandoPontos;
  },

  /** Regras da pessoa neste vínculo — ou null (sem regras baixadas para ela). */
  contexto: (
    idColaborador: number,
    hash: string | null | undefined,
    idTab: number | null | undefined,
  ): { pessoa: PessoaRegra; jornada: JornadaRegra | null; posto: PostoRegra | null } | null => {
    if (!doVinculo(regras, hash, idTab)) return null;
    const pessoa = pessoasPorId.get(Number(idColaborador));
    if (!pessoa) return null;
    return {
      pessoa,
      jornada: regras!.jornadas[String(pessoa.id_jornada)] ?? null,
      posto: regras!.postos[String(pessoa.id_adm_cliente)] ?? null,
    };
  },

  /** Batidas do servidor de uma pessoa neste vínculo. */
  pontosDe: (
    idColaborador: number,
    hash: string | null | undefined,
    idTab: number | null | undefined,
  ): PontoServidor[] =>
    doVinculo(pontos, hash, idTab)
      ? (pontosPorPessoa.get(Number(idColaborador)) ?? [])
      : [],

  /** Todas as batidas do servidor deste vínculo (confirmação das batidas enviadas). */
  pontosDoVinculo: (
    hash: string | null | undefined,
    idTab: number | null | undefined,
  ): PontoServidor[] => (doVinculo(pontos, hash, idTab) ? pontos!.pontos : []),

  info: () => ({
    pessoas: regras?.pessoas.length ?? 0,
    regrasEm: regras?.baixadoEm ?? 0,
    pontosEm: pontos?.baixadoEm ?? 0,
  }),

  limpar: async (): Promise<void> => {
    // O disco é esvaziado abaixo; a próxima carga relê (vazio) em vez de usar a promessa velha.
    carregando = null;
    regras = null;
    pontos = null;
    pessoasPorId = new Map();
    pontosPorPessoa = new Map();
    await writeJSONFile(ARQUIVO_REGRAS, {}).catch(() => {});
    await writeJSONFile(ARQUIVO_PONTOS, {}).catch(() => {});
  },
};
