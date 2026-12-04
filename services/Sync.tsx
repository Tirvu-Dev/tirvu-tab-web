import { Environment } from "@/utils/Environment";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import Api, {
  lerSessaoSalva,
  peekApiSessionGen,
  tenantHashDaSessao,
} from "./Api";
import {
  apagarMidias,
  comRespostasDasMidias,
  subirMidias,
  type MidiaResposta,
} from "./MidiaChecklist";
import { MODO_SO_RECONHECIMENTO } from "./ModoTeste";
import {
  avaliarBatida,
  botoesDaPergunta,
  jornadaEhCiclo,
  rotuloDoTipo,
  sentidoParaServidor,
  type BatidaRegra,
  type BotoesPergunta,
  type CardPonto,
  type RecusaPonto,
  type SentidoDeclarado,
} from "./PontoRegras";
import { RegrasPonto, type PontoServidor } from "./RegrasPonto";
import { dataFilePath, writeFileAtomic } from "./FileStorage";
import { RelogioServidor } from "./RelogioServidor";
import { TC } from "@/utils/i18n";

export { JANELA_DUPLICIDADE_MS } from "./PontoRegras";

const PONTO_PHOTOS_DIR = `${(FileSystem as any).documentDirectory}ponto_fotos/`;
const OFFLINE_ACTIONS_KEY = "@TirvuTab:offline_actions";
// Cópia forense de uma fila que não parseou (JSON corrompido) — ver lerFilaComQuarentena.
const OFFLINE_ACTIONS_CORRUPT_KEY = "@TirvuTab:offline_actions_corrupt";
const LOCAL_PONTOS_KEY = "@TirvuTab:local_pontos";

// ── Onde a fila e o espelho moram ────────────────────────────────────────────
// Em ARQUIVO, não no AsyncStorage. No Android o AsyncStorage é uma linha de SQLite, e
// ler um valor acima de ~2 MB estoura ("Row too big to fit into CursorWindow"). O
// espelho guarda 72h de TODAS as batidas do coletor — num posto de ~250 pessoas ele
// passa disso —, e a leitura que falhava caía num `catch` que ZERAVA o mapa: histórico,
// janela de duplicidade e status das batidas sumiam, e o JSON gigante ainda era refeito
// a cada batida. Arquivo não tem esse teto, e a gravação é atômica (temporário + rename):
// quem lê vê a versão antiga inteira ou a nova inteira, nunca metade.
const ARQUIVO_PONTOS = dataFilePath("local_pontos.json");
const ARQUIVO_FILA = dataFilePath("offline_actions.json");

// Migração única por processo: o que estava no AsyncStorage vai para o arquivo antes da
// primeira leitura ou gravação. Todo acesso passa por aqui, então ninguém grava o arquivo
// antes de a cópia antiga ter sido levada para ele.
let migracaoArmazenamento: Promise<void> | null = null;
const garantirArmazenamentoEmArquivo = (): Promise<void> => {
  if (!migracaoArmazenamento) {
    migracaoArmazenamento = (async () => {
      const pares: [string, string][] = [
        [LOCAL_PONTOS_KEY, ARQUIVO_PONTOS],
        [OFFLINE_ACTIONS_KEY, ARQUIVO_FILA],
      ];
      for (const [chave, arquivo] of pares) {
        try {
          const info = await FileSystem.getInfoAsync(arquivo);
          if (!info.exists) {
            const antigo = await AsyncStorage.getItem(chave);
            if (antigo) await writeFileAtomic(arquivo, antigo);
          }
          await AsyncStorage.removeItem(chave);
        } catch (e) {
          // Valor grande demais para o próprio AsyncStorage devolver: ele já era ilegível
          // antes desta versão. Fica onde está e a migração tenta de novo no próximo início.
          console.error(`[Sync] Migração de ${chave} para arquivo falhou:`, e);
        }
      }
    })();
  }
  return migracaoArmazenamento;
};

/** Conteúdo de um arquivo de dados, ou null se ele ainda não existe. Erro de E/S LANÇA. */
const lerArquivoDeDados = async (arquivo: string): Promise<string | null> => {
  await garantirArmazenamentoEmArquivo();
  const info = await FileSystem.getInfoAsync(arquivo);
  if (!info.exists) return null;
  return FileSystem.readAsStringAsync(arquivo);
};

const gravarArquivoDeDados = async (arquivo: string, conteudo: string): Promise<void> => {
  await garantirArmazenamentoEmArquivo();
  await writeFileAtomic(arquivo, conteudo);
};

/** Espera entre uma batida aceita pelo T-ARC e a conferência de que ela chegou ao banco. */
const ESPERA_CONFIRMACAO_MS = 45 * 1000;

let isProcessingQueue = false;

/** Dreno do terminal (eventos/checklists) em andamento. */
let isProcessingTerminal = false;

/**
 * Pedido de dreno que chegou com outro em andamento. O dreno percorre a fila lida no
 * início, então uma batida enfileirada no meio só sairia no próximo gatilho (foco da Home,
 * reconexão) — marca aqui e o dreno atual faz mais uma passada ao terminar.
 */
let redrenar = false;

/**
 * O último veredito da sonda de conectividade (null = ainda não sondou).
 *
 * A batida não espera o servidor: ela é aceita pelas travas locais, entra na fila e o
 * dreno envia por trás. A tela só precisa saber se avisa "salvo no aparelho, será
 * enviado" — e quem responde isso é a última sonda, que roda a cada 15 s.
 */
let ultimaConexao: boolean | null = null;
let confirmacaoAgendada: ReturnType<typeof setTimeout> | null = null;

// ── Serialização da FILA offline ────────────────────────────────────────────
// TODO read-modify-write de OFFLINE_ACTIONS_KEY passa por este lock de promessa.
// Sem ele, o enqueue de uma batida nova podia rodar getItem→parse→push→setItem
// ENTRELAÇADO com o dequeue/reescrita do dreno — o último setItem vence
// (last-write-wins) e apaga a escrita do outro. Era assim que pontos "orfanavam"
// da fila (no mapa, mas nunca enviados) no app do colaborador.
// Regra: NUNCA chamar de dentro de comFilaLock uma função que também pega o lock.
let filaLock: Promise<unknown> = Promise.resolve();
const comFilaLock = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = filaLock.then(fn, fn);
  filaLock = run.catch(() => {});
  return run;
};

// ── Serialização do MAPA de pontos ──────────────────────────────────────────
// Mesmo racional do filaLock. ORDEM DE LOCKS: fila → mapa é permitida; mapa → fila
// é PROIBIDA (deadlock) — nenhuma seção de comMapaLock pode chamar enqueue/dequeue.
let mapaLock: Promise<unknown> = Promise.resolve();
const comMapaLock = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = mapaLock.then(fn, fn);
  mapaLock = run.catch(() => {});
  return run;
};

/**
 * Lê e parseia a fila com AUTO-REPARO: um valor corrompido/ilegível não pode travar
 * o dreno para sempre. Em falha: quarentena do valor bruto (forense, truncado p/ não
 * re-estourar o storage) + reset para []. Os PONTOS órfãos são recuperados pelo
 * _reconciliarPontosPendentes (o mapa LOCAL_PONTOS_KEY é a fonte da verdade).
 */
const lerFilaComQuarentena = async (): Promise<OfflineAction[]> => {
  // Erro de LEITURA (E/S) propaga, sem mexer na fila: quem lê aqui vai regravá-la, e
  // partir de um [] falso apagaria todas as batidas pendentes. Antes, qualquer falha de
  // leitura caía no mesmo reset do JSON corrompido.
  const raw = await lerArquivoDeDados(ARQUIVO_FILA);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error(
      "[Sync] FILA OFFLINE ILEGÍVEL, quarentenando e resetando para []:",
      e,
    );
    try {
      await AsyncStorage.setItem(
        OFFLINE_ACTIONS_CORRUPT_KEY,
        raw.slice(0, 512 * 1024),
      );
    } catch {}
    try {
      await gravarArquivoDeDados(ARQUIVO_FILA, "[]");
    } catch {}
    return [];
  }
};

/** Ponto persistido localmente — usado pra otimismo + offline. */
export interface LocalPonto {
  id: string; // id local (Date.now + random)
  id_adm_colaborador: number;
  id_adm_cliente: number;
  id_adm_empresa: number;
  /**
   * Sempre 0: o coletor NÃO escolhe o tipo. Quem decide é o T-Consumer, pela jornada e
   * pelo histórico da pessoa. A previsão local fica em `tipoPrevisto`.
   */
  id_rh_ponto_tipo: number;
  /** Nome do colaborador reconhecido — o coletor mostra isso nos cards. */
  nome: string;
  data: string; // DD/MM/YYYY
  hora: string; // HH:mm
  /** Instante do evento, YYYY-MM-DD HH:mm:ss — e a chave de idempotência no servidor. */
  data_log: string;
  /** 'T' = coletor Tab (o app do colaborador usa 'M', o T-Client usa 'D'). */
  origem: "T";
  fotoUri?: string | null; // arquivo local persistido
  fotoUrl?: string | null; // legado: URL devolvida pelo host antigo
  /** Legado: o passo da foto do host antigo terminou. Mantido para batidas já gravadas. */
  fotoEnviada?: boolean;
  latitude?: string | null;
  longitude?: string | null;
  /** Hash do TENANT da sessão que registrou a batida — os ids numéricos colidem
   *  entre bancos; sem hash igual ao atual, a ação nunca pode ser despachada. */
  hash?: string;
  /**
   * O COLETOR que registrou (id e código do TAB). O T-ARC confere o dispositivo no banco
   * do tenant antes de aceitar a batida. Ausente em batida enfileirada por versão anterior
   * do app — o dreno completa com o TAB da sessão.
   */
  id_adm_cliente_tab?: number | null;
  tab?: string | null;
  offline: boolean; // true = ainda não saiu do aparelho
  /** Date.now() de quando o T-ARC aceitou a batida. */
  syncedEm?: number;
  /** Date.now() de quando a batida apareceu nas batidas do servidor (gravada no banco). */
  confirmadoEm?: number;
  timestamp: number;
  expressao: string | null; // 'com medo' | 'com nojo' | 'feliz' | 'nervoso' | 'padrão' | 'surpreso' | 'triste'
  registra_almoco: string | null; // 'S' | 'N'
  /** O `id_rh_ponto` do banco — conhecido quando a batida é confirmada. */
  id_rh_ponto?: string | null;
  /**
   * Tipo e competência PREVISTOS pelas regras do coletor no instante da batida.
   *
   * Existem para as travas das batidas seguintes da mesma pessoa enquanto esta ainda não
   * foi confirmada — a 2ª batida precisa saber que a 1ª foi uma entrada. Quem grava o valor
   * definitivo é o servidor, com a mesma regra; confirmada, a versão do servidor prevalece.
   */
  tipoPrevisto?: number | null;
  competenciaPrevista?: string | null; // YYYY-MM-DD
  /** Desvio medido do relógio do aparelho no momento da batida (NÃO aplicado) — auditoria. */
  desvioRelogioMs?: number;
  /** Fuso do aparelho em minutos a oeste de UTC — auditoria. */
  utcOffsetMin?: number;
  /**
   * O SERVIDOR recusou esta batida — e ela ficou aqui mesmo assim.
   *
   * As travas de negócio rodam antes de a batida existir (services/PontoRegras.ts), então
   * isto só acontece com recusa do T-ARC no dreno: Tirvu ID ou TAB inválido, horário
   * absurdo. A pessoa já foi embora achando que registrou — descartar em silêncio seria o
   * pior desfecho num coletor de ponto. Guardar a recusa custa uma linha no espelho e
   * transforma um sumiço silencioso em algo que o fiscal enxerga no mesmo dia.
   */
  rejeitado?: {
    /** 'duplicado' | 'bloqueado' (legado) | 'erro' — decide a mensagem do card. */
    motivo: "duplicado" | "bloqueado" | "erro";
    texto: string;
    em: number;
  };
  /** "Entrada", "Saída"... do tipo que o SERVIDOR gravou — preenchido na confirmação. */
  tipoDescricao?: string | null;
  /**
   * A batida veio do registro por CPF: NINGUÉM foi reconhecido, a pessoa só digitou
   * o documento e a foto é a única prova de quem estava ali. Sem esta marca ela é
   * indistinguível de uma batida facial — no aparelho e no banco — e o RH não tem
   * como separar as que merecem conferência. Ausente = batida biométrica.
   */
  via_cpf?: boolean;
  /**
   * O que a pessoa tocou na pergunta ("E" = entrada, "S" = saída, "SI"/"RI" = saída e retorno
   * do intervalo). ENTRADA e SAÍDA vão com a batida até o T-Consumer, que decide a competência
   * com eles; o intervalo fica só aqui (relatório) e a batida segue a sequência da regra (ver
   * `sentidoParaServidor`). Ausente = não perguntado (fora do ciclo, ou o tempo da pergunta
   * acabou sem resposta).
   */
  sentido?: SentidoDeclarado;
}

type LocalPontosMap = Record<string, LocalPonto>;

/**
 * O dia do coletor em agregado — a matéria-prima do painel que substitui a
 * lista quando ela está desligada. Nada aqui identifica ninguém: é de propósito,
 * porque a lista foi escondida justamente para não expor quem bateu e quando.
 */
export interface ResumoDoDia {
  /** Batidas de HOJE neste coletor, recusadas fora. */
  total: number;
  /** 24 posições, uma por hora cheia (0..23) — o histograma da tela. */
  porHora: number[];
  /** Hora de maior movimento, ou null enquanto o dia está zerado. */
  pico: { hora: number; total: number } | null;
  /**
   * "HH:mm" da batida mais recente de hoje.
   *
   * Hora, e não "minutos atrás": o painel precisa do "há 3 min" ANDANDO no
   * relógio, e um número calculado aqui congelaria no instante da leitura do
   * disco — que acontece a cada foco de tela, não a cada minuto.
   */
  ultimaHora: string | null;
  /**
   * Batidas de ONTEM até esta mesma hora.
   *
   * Comparar com o total fechado de ontem seria enganoso a manhã inteira — às
   * 9h todo dia pareceria fraco. Recortado no mesmo horário, o número responde
   * a pergunta real: hoje está no ritmo de sempre?
   */
  ontemAteAgora: number;
  /** Total fechado de ontem. */
  ontemTotal: number;
}

/** Estágio de entrega da batida — vira as setinhas nos cards da Home. */
export type StatusPonto = "local" | "enviado" | "sincronizado" | "rejeitado";

/**
 * Em que ponto do caminho a batida está. Os três estágios são marcos REAIS do
 * envio, não enfeite:
 *
 * | estágio | o que já aconteceu | seta |
 * |---|---|---|
 * | `local` | aceita pelas travas, gravada no aparelho, na fila | 1 |
 * | `enviado` | o T-ARC aceitou (está na fila do servidor) | 2 cinzas |
 * | `sincronizado` | apareceu nas batidas do servidor — gravada no banco | 2 azuis |
 *
 * `enviado` NÃO é "gravado": o T-ARC responde assim que publica. É a distinção que o app
 * do colaborador aprendeu com os "2 checks fantasma", e por isso o azul só acende quando a
 * batida volta do banco (`Tab/ultimosPontos`). `fotoEnviada` é o azul das batidas antigas,
 * gravadas pelo host anterior.
 */
export const statusPonto = (ponto: LocalPonto): StatusPonto => {
  if (ponto.rejeitado) return "rejeitado";
  if (ponto.offline) return "local";
  return ponto.confirmadoEm || ponto.fotoEnviada ? "sincronizado" : "enviado";
};

/**
 * Onde a batida está, na pergunta que o relatório do painel administrativo responde: "tem
 * registro que não subiu?". É o `statusPonto` com um caso a mais, o que mais confunde:
 *
 * | situação | o que é |
 * |---|---|
 * | `pendente` | ainda no tablet: o dreno vai mandar quando houver conexão com o servidor |
 * | `retido` | ainda no tablet, mas de OUTRO Tirvu ID: só sobe quando o tablet voltar a ele |
 * | `aguardando` | o T-ARC aceitou, e o servidor ainda não disse se gravou |
 * | `gravado` | voltou do servidor como gravada |
 * | `recusado` | o servidor não gravou (o motivo está em `rejeitado.texto`) |
 */
export type SituacaoRegistro =
  | "pendente"
  | "retido"
  | "aguardando"
  | "gravado"
  | "recusado";

export const situacaoDoRegistro = (
  ponto: LocalPonto,
  hashAtual: string,
): SituacaoRegistro => {
  if (ponto.rejeitado) return "recusado";
  if (ponto.offline) {
    // Mesma guarda do dreno: ação de outro tenant fica retida, nunca é despachada aqui.
    const dono = String(ponto.hash ?? "").trim().toUpperCase();
    const atual = String(hashAtual ?? "").trim().toUpperCase();
    return dono && atual && dono !== atual ? "retido" : "pendente";
  }
  return ponto.confirmadoEm || ponto.fotoEnviada ? "gravado" : "aguardando";
};

/**
 * Como terminou a última tentativa de envio da fila — para o relatório dizer POR QUE uma
 * batida não subiu, e não só que ela não subiu. "Sem conexão" e "servidor recusou o coletor"
 * pedem ações diferentes (olhar a rede do posto x liberar o TAB no TirvuAdm).
 *
 * Em memória, de propósito: é diagnóstico do agora. O app reiniciado começa sem saber, e o
 * próximo dreno (segundos depois da abertura) preenche.
 */
export interface EstadoDoEnvio {
  /** Date.now() da última passada do dreno que chegou a sondar a conexão. */
  tentativaEm: number | null;
  /**
   * - `ok`: a passada foi até o fim (o que estava na fila e era deste Tirvu ID foi aceito);
   * - `sem_conexao`: o T-ARC não respondeu à sonda (sem internet ou servidor fora);
   * - `servidor_fora`: a sonda passou, mas o envio caiu (rede, tempo esgotado, 5xx);
   * - `bloqueado`: o servidor recusou o COLETOR (Tirvu ID, TAB, autorização): a fila inteira para;
   * - `erro`: falha do próprio aparelho na passada (leitura da fila, armazenamento).
   */
  resultado: "ok" | "sem_conexao" | "servidor_fora" | "bloqueado" | "erro" | null;
  /** O que o servidor (ou o erro) disse, quando disse. */
  mensagem: string | null;
  /** Date.now() da última batida aceita pelo T-ARC. */
  ultimoEnvioEm: number | null;
}

const estadoDoEnvio: EstadoDoEnvio = {
  tentativaEm: null,
  resultado: null,
  mensagem: null,
  ultimoEnvioEm: null,
};

const anotarEnvio = (
  resultado: NonNullable<EstadoDoEnvio["resultado"]>,
  mensagem: string | null = null,
) => {
  estadoDoEnvio.tentativaEm = Date.now();
  estadoDoEnvio.resultado = resultado;
  estadoDoEnvio.mensagem = mensagem;
};

export interface OfflineAction {
  id: string;
  /** Hash do TENANT dono da ação (carimbado no enqueue). O dreno SÓ despacha a ação
   *  quando a sessão atual é do mesmo tenant — divergiu (troca de TirvuID no meio),
   *  a ação fica RETIDA até a sessão certa voltar. Ausente = fail-open (legado). */
  tenantHash?: string;
  /**
   * PONTO = batida (dreno principal, T-ARC). EVENTO e CHECKLIST = o coletor como terminal
   * (t-credentials): saem por um dreno à parte que só roda DEPOIS do das batidas — ver
   * `processarFilaTerminal`. Os consumidores de batida filtram por `type === "PONTO"`.
   */
  type: "PONTO" | "EVENTO" | "CHECKLIST";
  data: any;
  timestamp: number;
}

const garantirDir = async (dir: string) => {
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
  } catch (e) {
    console.warn("[Sync] Falha ao garantir diretório", dir, e);
  }
};

const normalizeFileUri = (u: string) => {
  const trimmed = String(u || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("file://") || trimmed.startsWith("content://")) {
    return trimmed;
  }
  return `file://${trimmed}`;
};

/**
 * O espelho para quem vai REGRAVÁ-LO (sempre dentro do comMapaLock). Erro de E/S LANÇA:
 * partir de um {} falso e gravar por cima apagaria o histórico e as batidas pendentes.
 * JSON corrompido — raríssimo com a gravação atômica — recomeça vazio.
 */
const lerMapaParaEscrita = async (): Promise<LocalPontosMap> => {
  const raw = await lerArquivoDeDados(ARQUIVO_PONTOS);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    console.error("[Sync] Espelho de pontos corrompido, recomeçando vazio:", e);
    return {};
  }
};

export const SyncService = {
  // ── Conectividade ─────────────────────────────────────────────────────────
  /**
   * "Online" para fins de sync = conseguir falar com o T-ARC, que é para onde a batida
   * vai. O posto pode ter internet (Google responde) com o T-ARC FORA — nesse caso
   * operamos OFFLINE: a batida fica na fila e o dreno tenta de novo depois.
   *
   * A sonda bate no liveness do T-ARC (`/health/live`), que não depende de banco nem de
   * broker: responde se o serviço está de pé e alcançável.
   */
  checkInternet: async (): Promise<boolean> => {
    const tryFetch = async (url: string): Promise<boolean> => {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(url, {
          method: "GET",
          signal: controller.signal,
        });
        return response.status >= 200 && response.status < 600;
      } catch {
        return false;
      } finally {
        clearTimeout(id);
      }
    };

    const alvo = (Environment.T_ARC_SAUDE || "").trim();
    const online = alvo
      ? await tryFetch(alvo)
      : await tryFetch("https://clients3.google.com/generate_204");
    ultimaConexao = online;
    return online;
  },

  /** A última sonda disse que há conexão? Sem sonda ainda, presume que sim. */
  estaOnline: (): boolean => ultimaConexao !== false,

  // ── Fila offline ──────────────────────────────────────────────────────────
  getOfflineQueue: async (): Promise<OfflineAction[]> =>
    comFilaLock(() => lerFilaComQuarentena()),

  enqueueOfflineAction: async (
    type: OfflineAction["type"],
    data: any,
    customId?: string,
    tenantHashOverride?: string,
  ): Promise<string | null> => {
    try {
      // Carimbo de TENANT do envelope (guarda cross-tenant do dreno): prioridade
      // para o hash já carimbado no PAYLOAD (o dono é o tenant da BATIDA, não o da
      // sessão que está re-enfileirando), depois o override do chamador, senão o
      // tenant da sessão atual. Calculado FORA do lock (não segurar a fila por uma
      // leitura de storage).
      const tenantHash =
        String(data?.ponto?.hash ?? "")
          .trim()
          .toUpperCase() ||
        String(data?.hash ?? "")
          .trim()
          .toUpperCase() ||
        String(tenantHashOverride ?? "")
          .trim()
          .toUpperCase() ||
        (await tenantHashDaSessao().catch(() => ""));

      return await comFilaLock(async () => {
        const actions = await lerFilaComQuarentena();

        const novaAcao: OfflineAction = {
          id: customId || Math.random().toString(36).substr(2, 9),
          ...(tenantHash ? { tenantHash } : {}),
          type,
          data,
          timestamp: Date.now(),
        };

        // 🔁 customId = SUBSTITUIÇÃO (não acúmulo). Sem isso, um re-enqueue da mesma
        // ação criava uma CÓPIA a cada ciclo do dreno — no app do colaborador esse
        // bug dobrava as ações de OS a cada passada.
        if (customId) {
          for (let i = actions.length - 1; i >= 0; i--) {
            if (actions[i].id === customId) actions.splice(i, 1);
          }
        }

        // Dedup por LOCAL ID do ponto: a mesma batida nunca pode ter duas entradas na
        // fila. O servidor converge a reentrega pelo instante do evento, mas mandar duas
        // vezes é trabalho jogado fora — e foto subida duas vezes.
        const localId = String(data?.localId ?? "").trim();
        if (localId) {
          for (let i = actions.length - 1; i >= 0; i--) {
            if (
              actions[i].type === "PONTO" &&
              String(actions[i].data?.localId ?? "").trim() === localId &&
              actions[i].id !== novaAcao.id
            ) {
              actions.splice(i, 1);
            }
          }
        }

        actions.push(novaAcao);
        await gravarArquivoDeDados(ARQUIVO_FILA, JSON.stringify(actions));
        return novaAcao.id;
      });
    } catch (e) {
      console.error("[Sync] Falha ao enfileirar ação offline:", e);
      return null;
    }
  },

  dequeueOfflineAction: async (actionId: string): Promise<void> => {
    await comFilaLock(async () => {
      const actions = await lerFilaComQuarentena();
      const restantes = actions.filter((a) => a.id !== actionId);
      await gravarArquivoDeDados(ARQUIVO_FILA, JSON.stringify(restantes));
    });
  },

  // ── Espelho local dos pontos ──────────────────────────────────────────────
  getLocalPontosMap: async (): Promise<LocalPontosMap> => {
    try {
      return await lerMapaParaEscrita();
    } catch (e) {
      // Leitura para EXIBIR: arquivo indisponível agora = tela vazia nesta volta, sem
      // apagar nada. (Antes, qualquer falha aqui gravava "{}" por cima do espelho.)
      console.error("[Sync] Espelho de pontos indisponível nesta leitura:", e);
      return {};
    }
  },

  /** Últimas batidas deste coletor, mais recentes primeiro (alimenta os cards). */
  getUltimosPontos: async (limite = 20): Promise<LocalPonto[]> => {
    const mapa = await SyncService.getLocalPontosMap();
    return Object.values(mapa)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limite);
  },

  /**
   * O movimento do dia em NÚMEROS — sem nome, sem foto, sem horário individual.
   *
   * É o que a Home mostra no lugar da lista quando o coletor está configurado
   * para não exibi-la (`mostra_ultimos_registros = 'N'` no TirvuAdm). A lista é
   * escondida por privacidade: o aparelho fica na parede de um posto de
   * circulação e "fulano, 07:12" é dado de terceiro à vista de quem passa. Um
   * agregado não tem esse problema — ninguém identifica uma pessoa em "84
   * registros hoje" — e ainda responde o que o fiscal realmente olha ali: o
   * coletor está sendo usado? o pico foi na troca de turno? parou de bater?
   *
   * Lê `data`/`hora`, a hora que foi registrada de fato (o relógio do aparelho
   * no momento da batida), para o histograma concordar com o que o servidor
   * recebeu.
   */
  getResumoDoDia: async (): Promise<ResumoDoDia> => {
    const mapa = await SyncService.getLocalPontosMap();
    const agora = RelogioServidor.agora();

    const ddmmyyyy = (d: Date) =>
      `${String(d.getDate()).padStart(2, "0")}/${String(
        d.getMonth() + 1,
      ).padStart(2, "0")}/${d.getFullYear()}`;

    const hoje = ddmmyyyy(agora);
    const ontem = ddmmyyyy(new Date(agora.getTime() - 24 * 60 * 60 * 1000));
    const horaAtual = agora.getHours();

    const porHora = new Array(24).fill(0) as number[];
    let total = 0;
    let ontemTotal = 0;
    let ontemAteAgora = 0;
    let ultimoMinutos = -1;

    for (const ponto of Object.values(mapa)) {
      // Batida recusada pelo servidor não é movimento: ela não existe na folha,
      // e contá-la aqui infla o número que o fiscal usa para conferir o posto.
      if (!ponto || ponto.rejeitado) continue;

      const dia = String(ponto.data || "");
      if (dia !== hoje && dia !== ontem) continue;

      const hora = Number(String(ponto.hora || "").slice(0, 2));
      if (!Number.isInteger(hora) || hora < 0 || hora > 23) continue;

      if (dia === ontem) {
        ontemTotal++;
        if (hora <= horaAtual) ontemAteAgora++;
        continue;
      }

      total++;
      porHora[hora]++;

      const minutos = hora * 60 + Number(String(ponto.hora).slice(3, 5) || 0);
      if (minutos > ultimoMinutos) ultimoMinutos = minutos;
    }

    let pico: { hora: number; total: number } | null = null;
    for (let h = 0; h < 24; h++) {
      if (porHora[h] > 0 && (pico === null || porHora[h] > pico.total)) {
        pico = { hora: h, total: porHora[h] };
      }
    }

    return {
      total,
      porHora,
      pico,
      ultimaHora:
        ultimoMinutos < 0
          ? null
          : `${String(Math.floor(ultimoMinutos / 60)).padStart(2, "0")}:${String(
              ultimoMinutos % 60,
            ).padStart(2, "0")}`,
      ontemAteAgora,
      ontemTotal,
    };
  },

  setLocalPonto: async (ponto: LocalPonto): Promise<void> => {
    await comMapaLock(async () => {
      const mapa = await lerMapaParaEscrita();
      mapa[ponto.id] = ponto;
      await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(mapa));
    });
  },

  /**
   * Carimba a batida como RECUSADA pelo servidor, mantendo-a no espelho.
   *
   * Só o dreno usa isto: as recusas de negócio acontecem antes de a batida existir, com a
   * pessoa olhando. Aqui a pessoa já foi embora, e o card recusado é a única forma de o
   * fiscal (e ela, no dia seguinte) descobrir que aquela batida não entrou.
   */
  markLocalPontoRejeitado: async (
    localId: string,
    rejeicao: NonNullable<LocalPonto["rejeitado"]>,
  ): Promise<void> => {
    await comMapaLock(async () => {
      const mapa = await lerMapaParaEscrita();
      const atual = mapa[localId];
      if (!atual) return;
      mapa[localId] = {
        ...atual,
        // `offline: false` porque não há mais nada a enviar: sem isso a
        // reconciliação recolocaria a batida na fila para sempre.
        offline: false,
        rejeitado: rejeicao,
      };
      await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(mapa));
    });
  },

  /** O T-ARC aceitou a batida: saiu do aparelho (duas setas cinzas). */
  markLocalPontoSynced: async (
    localId: string,
    dados?: {
      fotoUrl?: string | null;
      id_rh_ponto?: string | null;
      fotoEnviada?: boolean;
    },
  ): Promise<void> => {
    await comMapaLock(async () => {
      const mapa = await lerMapaParaEscrita();
      const atual = mapa[localId];
      if (!atual) return;
      mapa[localId] = {
        ...atual,
        offline: false,
        syncedEm: atual.syncedEm ?? Date.now(),
        fotoUrl: dados?.fotoUrl ?? atual.fotoUrl ?? null,
        fotoEnviada: dados?.fotoEnviada ?? atual.fotoEnviada ?? false,
        id_rh_ponto: dados?.id_rh_ponto ?? atual.id_rh_ponto ?? null,
      };
      await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(mapa));
    });
  },

  /**
   * Poda o espelho: mantém as batidas PENDENTES (offline:true) para sempre e só
   * descarta as já enviadas mais antigas que `manterHoras`. Num coletor o
   * volume é alto (posto inteiro bate no mesmo aparelho) — sem poda o AsyncStorage
   * cresce indefinidamente. Pendente NUNCA é podado: perdê-lo é perder a batida.
   */
  podarPontosAntigos: async (manterHoras = 72): Promise<void> => {
    await comMapaLock(async () => {
      const mapa = await lerMapaParaEscrita();
      /* Quanto cada batida fica no aparelho, pelo que se SABE dela:
         - confirmada no banco → `manterHoras` (72h), como sempre;
         - recusada → 7 dias: é o tempo de o fiscal ver o card e agir;
         - enviada e ainda SEM desfecho do servidor → 8 dias. Antes ela era podada em 72h
           como se estivesse confirmada, com a foto: a batida que o servidor descartou em
           silêncio sumia também do único lugar onde alguém ainda podia vê-la.
         Pendente (ainda não enviada) nunca é podada. */
      const agoraMs = Date.now();
      const HORA = 60 * 60 * 1000;
      let mudou = false;
      for (const [id, p] of Object.entries(mapa)) {
        const idade = agoraMs - p.timestamp;
        const confirmada = !!(p.confirmadoEm || p.fotoEnviada);
        const limite = confirmada
          ? manterHoras * HORA
          : p.rejeitado
            ? 7 * 24 * HORA
            : 8 * 24 * HORA;
        if (!p.offline && idade > limite) {
          if (p.fotoUri) {
            FileSystem.deleteAsync(p.fotoUri, { idempotent: true }).catch(
              () => {},
            );
          }
          delete mapa[id];
          mudou = true;
        }
      }
      if (mudou) {
        await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(mapa));
      }
    });
  },

  // ── Foto da batida ────────────────────────────────────────────────────────
  /** Move a foto da câmera (cache volátil) para o documentDirectory — o cache pode
   *  ser limpo pelo SO antes do dreno, e aí a batida offline perderia a foto. */
  persistirFotoPonto: async (
    uriOrigem: string,
    idColaborador: number,
  ): Promise<string | null> => {
    try {
      await garantirDir(PONTO_PHOTOS_DIR);
      const destino = `${PONTO_PHOTOS_DIR}ponto_${idColaborador}_${Date.now()}.jpg`;
      await FileSystem.copyAsync({
        from: normalizeFileUri(uriOrigem),
        to: destino,
      });
      return destino;
    } catch (e) {
      console.warn("[Sync] Falha ao persistir a foto da batida:", e);
      return null;
    }
  },

  // ── Registro de ponto ─────────────────────────────────────────────────────
  /**
   * As batidas que as regras da pessoa enxergam: as do SERVIDOR (qualquer coletor, o app)
   * mais as DESTE coletor que ainda não voltaram de lá, com o tipo previsto.
   *
   * Uma batida local já confirmada sai da parte local — a versão do servidor, com o tipo
   * que ele gravou de fato, é a que vale. As recusadas não entram: não existem na folha.
   */
  _batidasParaRegras: (
    idColaborador: number,
    hash: string,
    idTab: number,
    mapa: LocalPontosMap,
  ): BatidaRegra[] => {
    const doServidor = RegrasPonto.pontosDe(idColaborador, hash, idTab);
    const noServidor = new Set(doServidor.map((p) => p.data_log));
    const hashAtual = String(hash || "").trim().toUpperCase();

    const locais: BatidaRegra[] = Object.values(mapa)
      .filter(
        (p) =>
          p.id_adm_colaborador === idColaborador &&
          !p.rejeitado &&
          // Os ids colidem entre bancos: batida de outro Tirvu ID é de OUTRA pessoa.
          (!p.hash || !hashAtual || p.hash.toUpperCase() === hashAtual) &&
          !noServidor.has(p.data_log),
      )
      .map((p) => ({
        data_log: p.data_log,
        data_competencia: p.competenciaPrevista ?? null,
        data: p.data,
        hora: p.hora,
        id_rh_ponto_tipo: Number(p.tipoPrevisto) || 0,
        // Ainda no aparelho: o card da pergunta mostra "Aguardando envio", como o app.
        pendente: p.offline === true,
      }));

    return [...doServidor, ...locais];
  },

  /**
   * Registra a batida. OFFLINE-FIRST e sem esperar o servidor:
   *
   *  1. as TRAVAS da batida rodam aqui, com as regras e as batidas guardadas no aparelho
   *     (ver services/PontoRegras.ts) — recusa é imediata, com a pessoa na frente;
   *  2. aceita, a batida vai para o espelho e para a fila, JUNTAS, antes de qualquer envio;
   *  3. o dreno envia ao T-ARC por trás, sem segurar a tela.
   *
   * Não esperar o servidor não é só velocidade: o T-ARC não devolve veredito (ele
   * enfileira), então esperar não traria informação nenhuma — e com a batida na fila
   * desde o início só existe UM caminho de envio, o dreno.
   */
  submitPonto: async (payload: {
    id_adm_colaborador: number;
    id_adm_cliente: number;
    id_adm_empresa: number;
    nome: string;
    latitude?: string | null;
    longitude?: string | null;
    fotoUri?: string | null;
    expressao?: string | null;
    registra_almoco?: string | null;
    /** O coletor que registra — vai com a batida para o T-ARC conferir o dispositivo. */
    id_adm_cliente_tab?: number | null;
    tab?: string | null;
    /** Batida pelo registro por CPF, sem reconhecimento. Ver `LocalPonto.via_cpf`. */
    viaCpf?: boolean;
    /** Escala de ciclo: o que a pessoa tocou. Ver `LocalPonto.sentido`. */
    sentido?: SentidoDeclarado | null;
    /**
     * O instante da batida, quando ele foi tomado ANTES desta chamada: na escala de ciclo a
     * tela pergunta ENTRADA ou SAÍDA depois do reconhecimento, e a batida é a hora em que o
     * rosto foi reconhecido, não a do toque. Ausente = agora.
     */
    instante?: Date | null;
  }): Promise<{
    success: boolean;
    offline: boolean;
    localPonto: LocalPonto;
    /** A trava que recusou a batida — só quando `success` é false. */
    recusa?: RecusaPonto | null;
    /** O card previsto (Entrada, Saída...) — null sem regras da pessoa. */
    previsto?: CardPonto | null;
    erros?: string[] | null;
  }> => {
    // ── Trava do build de teste ───────────────────────────────────────────
    // Última instância: as telas já desviam antes de chegar aqui, então este
    // ponto é inalcançável hoje. Ele existe para o caminho que alguém escrever
    // amanhã. FALHA ALTO de propósito — devolver um sucesso falso faria a tela
    // dizer "ponto registrado" sobre uma batida que não existe, que é pior que
    // qualquer erro visível.
    if (MODO_SO_RECONHECIMENTO) {
      throw new Error(
        "MODO_SO_RECONHECIMENTO: submitPonto foi chamada num build de teste. Nenhum ponto pode ser registrado — desvie este caminho ou desligue a chave em services/ModoTeste.ts.",
      );
    }

    // A hora que vai para a FOLHA: o relógio do APARELHO, cru, igual ao app do
    // colaborador. O desvio medido contra o servidor vai só na auditoria
    // (`desvioRelogioMs`). Ver services/RelogioServidor.ts.
    const agora = payload.instante ?? RelogioServidor.agora();
    const dd = String(agora.getDate()).padStart(2, "0");
    const mm = String(agora.getMonth() + 1).padStart(2, "0");
    const yyyy = String(agora.getFullYear());
    const hh = String(agora.getHours()).padStart(2, "0");
    const mi = String(agora.getMinutes()).padStart(2, "0");
    const ss = String(agora.getSeconds()).padStart(2, "0");

    const hash = await tenantHashDaSessao().catch(() => "");
    const idTab = Number(payload.id_adm_cliente_tab) || 0;

    // ── As travas, antes de a batida existir ────────────────────────────────
    //
    // As mesmas do app do colaborador, com as regras e batidas da última conexão. Sem
    // regras desta pessoa no aparelho (vínculo recente, pessoa nova), as de jornada ficam
    // de fora e a de 10 minutos continua — a batida segue como sempre seguiu.
    await RegrasPonto.carregar();
    const mapa = await SyncService.getLocalPontosMap();
    const contexto = RegrasPonto.contexto(payload.id_adm_colaborador, hash, idTab);
    const avaliacao = avaliarBatida({
      pessoa: contexto?.pessoa ?? null,
      jornada: contexto?.jornada ?? null,
      posto: contexto?.posto ?? null,
      pontos: SyncService._batidasParaRegras(
        payload.id_adm_colaborador,
        hash,
        idTab,
        mapa,
      ),
      agora,
      sentido: payload.sentido ?? null,
    });

    const base: LocalPonto = {
      id: `${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      id_adm_colaborador: payload.id_adm_colaborador,
      id_adm_cliente: payload.id_adm_cliente,
      id_adm_empresa: payload.id_adm_empresa,
      id_rh_ponto_tipo: 0,
      nome: payload.nome,
      data: `${dd}/${mm}/${yyyy}`,
      hora: `${hh}:${mi}`,
      data_log: `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`,
      origem: "T",
      fotoUri: null,
      fotoUrl: null,
      latitude: payload.latitude ?? "0",
      longitude: payload.longitude ?? "0",
      hash,
      id_adm_cliente_tab: idTab || null,
      tab: String(payload.tab ?? "").trim().toUpperCase() || null,
      offline: true,
      timestamp: Date.now(),
      expressao: payload.expressao ?? "",
      registra_almoco: payload.registra_almoco ?? "S",
      tipoPrevisto: avaliacao.proximo?.ordem ?? null,
      competenciaPrevista: avaliacao.competencia,
      desvioRelogioMs: RelogioServidor.desvioMs(),
      utcOffsetMin: agora.getTimezoneOffset(),
      // Só a batida por CPF leva o campo; a biométrica segue sem ele.
      ...(payload.viaCpf ? { via_cpf: true } : {}),
      // Só quem respondeu a pergunta leva a resposta.
      ...(payload.sentido ? { sentido: payload.sentido } : {}),
    };

    if (avaliacao.recusa) {
      // Nada é gravado e nada entra na fila: a batida recusada não existe.
      return {
        success: false,
        offline: false,
        localPonto: { ...base, offline: false },
        recusa: avaliacao.recusa,
        erros: [avaliacao.recusa.texto],
      };
    }

    const fotoPersistida = payload.fotoUri
      ? await SyncService.persistirFotoPonto(
          payload.fotoUri,
          payload.id_adm_colaborador,
        )
      : null;

    const localPonto: LocalPonto = { ...base, fotoUri: fotoPersistida };

    // Espelho e fila JUNTOS, antes de qualquer envio. Se o enqueue falhar (storage cheio),
    // a reconciliação do dreno recoloca a batida na fila a partir do espelho.
    await SyncService.setLocalPonto(localPonto);
    await SyncService.enqueueOfflineAction("PONTO", {
      localId: localPonto.id,
      ponto: localPonto,
      hash,
    });

    // Envio por trás — SEM await. A pessoa já viu "ponto registrado".
    SyncService.processOfflineQueue().catch(() => {});

    return {
      success: true,
      offline: !SyncService.estaOnline(),
      localPonto,
      previsto: avaliacao.proximo,
    };
  },

  /**
   * Escala de ciclo (4x4, 7x7): a tela pergunta ENTRADA, SAÍDA ou o intervalo a esta pessoa
   * antes de registrar? null = não pergunta; senão, o estado dos quatro botões (próximo, já
   * batido, pulado, falta o anterior — ver `botoesDaPergunta`).
   *
   * Só quando as regras dela no aparelho dizem ciclo (`ciclo` = "S" na jornada) e a batida não
   * seria recusada por uma trava que não depende da resposta (cadastro, desligado, lançamento,
   * 10 minutos): perguntar e depois recusar só seguraria a fila. Sem regras da pessoa (vínculo
   * recente) não pergunta: a batida segue pela regra do servidor, como sempre.
   */
  perguntaSentido: async (
    id_adm_colaborador: number,
    id_adm_cliente_tab: number,
    agora: Date,
    opcoes?: {
      /**
       * O coletor foi configurado no TirvuAdm para perguntar a TODO MUNDO
       * (`TabSession.perguntaSentido` = 'S'): qualquer cargo, qualquer jornada, e também quem
       * ainda não tem regras no aparelho. As travas que não dependem da resposta continuam
       * valendo — perguntar a quem vai ser recusado de qualquer jeito só seguraria a fila.
       */
      todos?: boolean;
    },
  ): Promise<BotoesPergunta | null> => {
    if (MODO_SO_RECONHECIMENTO) return null;
    try {
      const hash = await tenantHashDaSessao().catch(() => "");
      const idTab = Number(id_adm_cliente_tab) || 0;
      await RegrasPonto.carregar();
      const contexto = RegrasPonto.contexto(id_adm_colaborador, hash, idTab);
      const todos = opcoes?.todos === true;
      if (!todos && (!contexto?.pessoa || !jornadaEhCiclo(contexto.jornada))) {
        return null;
      }
      const mapa = await SyncService.getLocalPontosMap();
      const regras = {
        pessoa: contexto?.pessoa ?? null,
        jornada: contexto?.jornada ?? null,
        pontos: SyncService._batidasParaRegras(id_adm_colaborador, hash, idTab, mapa),
        agora,
      };
      const previa = avaliarBatida({ ...regras, posto: contexto?.posto ?? null });
      const independeDaResposta = ["sem_permissao", "inativo", "lancamento", "duplicado"];
      if (previa.recusa && independeDaResposta.includes(previa.recusa.motivo)) return null;
      return botoesDaPergunta(regras);
    } catch (e) {
      // Na dúvida, não pergunta: a batida segue pela regra do servidor.
      console.warn("[Sync] Falha ao decidir a pergunta de entrada/saída:", e);
      return null;
    }
  },

  /**
   * Envia UMA batida ao T-ARC (`TabPonto/registrar`), com a foto em base64.
   *
   * Três desfechos, e o dreno trata cada um de um jeito:
   *  - `ok` → o T-ARC publicou;
   *  - `offline` → rede, timeout ou 5xx: nada foi publicado, tenta de novo depois;
   *  - `reter` (409) → batida de outro Tirvu ID: fica na fila até a sessão dele voltar;
   *  - `recusada` (400) → recusa definitiva: o servidor leu a batida e disse que ela não vale;
   *  - `parar` (401, 403, 404 e o resto) → problema de AUTORIZAÇÃO ou de configuração, não
   *    da batida: retém a fila inteira e para o dreno.
   */
  _enviarPontoOnline: async (
    ponto: LocalPonto,
  ): Promise<{
    ok: boolean;
    offline?: boolean;
    reter?: boolean;
    recusada?: boolean;
    parar?: boolean;
    erros?: string[] | null;
  }> => {
    let idTab = Number(ponto.id_adm_cliente_tab) || 0;
    let tab = String(ponto.tab ?? "").trim();
    if (!idTab && !tab) {
      // Batida enfileirada antes de carregar o próprio TAB (versão anterior do app).
      const sessao = await lerSessaoSalva();
      idTab = Number(sessao?.id_adm_cliente_tab) || 0;
      tab = String(sessao?.tab ?? "").trim();
    }

    let foto = "";
    if (ponto.fotoUri) {
      try {
        const uri = normalizeFileUri(ponto.fotoUri);
        const info = await FileSystem.getInfoAsync(uri);
        // Arquivo sumido (cache limpo pelo SO): a batida vai sem foto — o ponto vale mais.
        if (info.exists) {
          const base64 = await FileSystem.readAsStringAsync(uri, {
            encoding: "base64" as any,
          });
          // Data URI, como o tab web manda (`canvas.toDataURL`); o T-ARC aceita os dois.
          foto = `data:image/jpeg;base64,${base64}`;
        }
      } catch (e) {
        console.warn("[Sync] Foto da batida ilegível, enviando sem:", e);
      }
    }

    // Auditoria do relógio, mesma semântica do app do colaborador: o data_log é o relógio
    // do aparelho; `hora_confiavel` é a hora real estimada pelo servidor e
    // `divergencia_seg` = aparelho − real. Nada disto muda o ponto.
    const desvioMs = Number(ponto.desvioRelogioMs) || 0;
    const horaConfiavel = (() => {
      if (desvioMs === 0) return ponto.data_log;
      const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(ponto.data_log);
      if (!m) return ponto.data_log;
      const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      d.setTime(d.getTime() + desvioMs);
      const p = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    })();

    const sentidoAoServidor = sentidoParaServidor(ponto.sentido);

    // Ids SEMPRE numéricos: um `null` aqui não chega à rota — o [ApiController] recusa o
    // JSON antes, com um corpo sem `statusCode`, e a batida ficaria segurando a fila.
    const resposta = await Api.tabPonto.registrar({
      id_adm_colaborador: Number(ponto.id_adm_colaborador) || 0,
      id_adm_cliente: Number(ponto.id_adm_cliente) || 0,
      id_adm_empresa: Number(ponto.id_adm_empresa) || 0,
      id_adm_cliente_tab: idTab,
      tab: tab.toUpperCase(),
      data_log: ponto.data_log,
      latitude: ponto.latitude ?? "0",
      longitude: ponto.longitude ?? "0",
      foto,
      expressao: ponto.expressao ?? "",
      registra_almoco: ponto.registra_almoco ?? "",
      hash: String(ponto.hash ?? "")
        .trim()
        .toUpperCase(),
      chave: ponto.id,
      hora_confiavel: horaConfiavel,
      fonte_hora: desvioMs !== 0 ? "S" : "D",
      divergencia_seg: String(Math.round(-desvioMs / 1000)),
      utc_offset_min:
        ponto.utcOffsetMin == null ? "" : String(ponto.utcOffsetMin),
      // Batida por CPF: a marca vai até o banco (desfecho da batida) para o RH auditar, e
      // o T-ARC recusa a que chegar sem foto.
      ...(ponto.via_cpf ? { via_cpf: "S" } : {}),
      // Escala de ciclo: a ENTRADA/SAÍDA que a pessoa tocou decide a competência no T-Consumer.
      // O intervalo não vai: a batida segue a sequência da regra (ver `sentidoParaServidor`).
      ...(sentidoAoServidor ? { sentido: sentidoAoServidor } : {}),
    });

    if (resposta.success) return { ok: true };
    if ((resposta as any).offline === true) {
      return { ok: false, offline: true, erros: resposta.erros };
    }
    // `statusCode` é o corpo de erro do T-ARC; `status` é o ProblemDetails que o ASP.NET
    // devolve quando recusa o JSON antes da rota. Sem ler os dois, esse 400 virava "parar"
    // e a fila inteira do coletor ficava presa atrás de uma batida que nunca vai entrar.
    const corpoErro = resposta.done as any;
    const status = Number(corpoErro?.statusCode ?? corpoErro?.status) || 0;
    if (status === 409) return { ok: false, reter: true, erros: resposta.erros };
    // Só o 400 é recusa DA BATIDA (horário inválido do tablet, CPF sem foto, dados
    // faltando): reenviar não muda o veredito. Antes, qualquer não-2xx virava recusa
    // definitiva — e um 401 de um soluço do banco central transformava a fila inteira
    // do posto em "não registrada", apagada do aparelho em seguida.
    if (status === 400) return { ok: false, recusada: true, erros: resposta.erros };
    return { ok: false, parar: true, erros: resposta.erros };
  },

  // ── Dreno ─────────────────────────────────────────────────────────────────
  /**
   * Recoloca na fila as batidas que estão PENDENTES no mapa mas sumiram da fila
   * (quarentena, crash entre o setLocalPonto e o enqueue, storage corrompido).
   * O mapa é a fonte da verdade da recuperação — a fila é só o transporte.
   */
  _reconciliarPontosPendentes: async (): Promise<number> => {
    try {
      const [mapa, fila] = await Promise.all([
        SyncService.getLocalPontosMap(),
        SyncService.getOfflineQueue(),
      ]);

      const naFila = new Set(
        fila
          .filter((a) => a.type === "PONTO")
          .map((a) => String(a.data?.localId ?? "")),
      );

      let recuperados = 0;
      for (const ponto of Object.values(mapa)) {
        if (!ponto.offline) continue;
        if (naFila.has(ponto.id)) continue;
        await SyncService.enqueueOfflineAction("PONTO", {
          localId: ponto.id,
          ponto,
          hash: ponto.hash,
        });
        recuperados += 1;
      }

      if (recuperados > 0) {
        console.warn(
          `[Sync] ${recuperados} batida(s) órfã(s) recolocada(s) na fila.`,
        );
      }
      return recuperados;
    } catch (e) {
      console.warn("[Sync] _reconciliarPontosPendentes: erro:", e);
      return 0;
    }
  },

  processOfflineQueue: async (): Promise<void> => {
    // Build de teste: nada é enfileirado aqui, mas instalar por cima de um app
    // que já rodava herda a fila DELE — e o dreno mandaria essas batidas para o
    // backend. Em teste isso é justamente o que não pode acontecer.
    if (MODO_SO_RECONHECIMENTO) return;
    if (isProcessingQueue) {
      redrenar = true;
      return;
    }
    isProcessingQueue = true;
    redrenar = false;

    let enviadas = 0;
    try {
      await SyncService._reconciliarPontosPendentes();

      const online = await SyncService.checkInternet();
      if (!online) {
        anotarEnvio("sem_conexao");
        return;
      }

      const hashSessao = await tenantHashDaSessao().catch(() => "");
      const geracao = peekApiSessionGen();
      // Em ORDEM CRONOLÓGICA do evento, não na de chegada à fila: o servidor decide o tipo
      // de cada batida pelo que a pessoa já bateu, e uma batida recolocada na fila pela
      // reconciliação (ou enfileirada fora de ordem) iria depois de uma mais nova e
      // viraria conflito. `data_log` é "YYYY-MM-DD HH:mm:ss": ordem de texto = de tempo.
      const fila = (await SyncService.getOfflineQueue())
        .slice()
        .sort((a, b) =>
          String(a.data?.ponto?.data_log ?? "").localeCompare(
            String(b.data?.ponto?.data_log ?? ""),
          ),
        );
      // O espelho é lido UMA vez: a versão dele vale mais que a cópia do envelope (a
      // batida pode ter sido confirmada no servidor enquanto esperava na fila).
      const mapa = await SyncService.getLocalPontosMap();

      for (const acao of fila) {
        // A sessão trocou no meio do dreno → aborta. Continuar despacharia a ação
        // com o header Hash da sessão NOVA, gravando a batida no banco errado.
        if (peekApiSessionGen() !== geracao) {
          console.warn("[Sync] Sessão trocou durante o dreno, abortando.");
          return;
        }

        // Guarda cross-tenant: ação de OUTRO TirvuID fica RETIDA (não é descartada)
        // até a sessão daquele tenant voltar. Ação legada sem carimbo: fail-open.
        const tenantAcao = String(acao.tenantHash ?? "")
          .trim()
          .toUpperCase();
        if (tenantAcao && hashSessao && tenantAcao !== hashSessao) continue;

        if (acao.type !== "PONTO") continue;

        const envelope: LocalPonto | undefined = acao.data?.ponto;
        if (!envelope) {
          await SyncService.dequeueOfflineAction(acao.id);
          continue;
        }

        const ponto = mapa[envelope.id] ?? envelope;
        if (!ponto.offline) {
          // Já saiu (confirmada no servidor) ou foi recusada: nada a enviar.
          await SyncService.dequeueOfflineAction(acao.id);
          continue;
        }

        const resultado = await SyncService._enviarPontoOnline(ponto);

        if (resultado.ok) {
          await SyncService.markLocalPontoSynced(ponto.id);
          await SyncService.dequeueOfflineAction(acao.id);
          enviadas += 1;
          continue;
        }

        if (resultado.offline) {
          // Transporte fora: PARA o dreno (as próximas também falhariam) e mantém
          // a ordem cronológica da fila para a próxima passada. A ordem importa: o
          // servidor decide o tipo de cada batida pelo que a pessoa já bateu.
          console.warn("[Sync] T-ARC indisponível, dreno adiado.");
          anotarEnvio("servidor_fora", resultado.erros?.[0] ?? null);
          return;
        }

        if (resultado.reter) {
          console.warn(
            `[Sync] Batida ${ponto.id} retida: pertence a outro Tirvu ID.`,
          );
          continue;
        }

        if (resultado.parar) {
          // O servidor não aceitou o COLETOR (Tirvu ID, TAB, rota) — todas as batidas da
          // fila receberiam a mesma resposta. Nada é recusado nem apagado: a fila fica
          // inteira e o badge de pendentes mostra que não está saindo.
          console.warn(
            `[Sync] Envio recusado por autorização/configuração (${resultado.erros?.[0] ?? "sem mensagem"}). ` +
              "Fila retida; nova tentativa no próximo dreno.",
          );
          anotarEnvio("bloqueado", resultado.erros?.[0] ?? null);
          return;
        }

        // Recusa definitiva do servidor (Tirvu ID ou TAB inválido, horário absurdo):
        // reenviar não muda o veredito, então sai da FILA — mas NÃO some do espelho.
        // Fica marcada como RECUSADA, com o motivo: não conta como ponto e não volta
        // para a fila, mas aparece para o fiscal.
        const texto =
          resultado.erros?.[0] ?? "O servidor recusou esta batida.";
        console.warn(
          `[Sync] Batida de ${ponto.nome} (${ponto.data} ${ponto.hora}) recusada: ${texto}`,
        );
        await SyncService.markLocalPontoRejeitado(ponto.id, {
          motivo: "erro",
          texto,
          em: Date.now(),
        });
        await SyncService.dequeueOfflineAction(acao.id);
      }
      // A passada foi até o fim. O que ficou na fila (se ficou) é de outro Tirvu ID.
      anotarEnvio("ok");
    } catch (e: any) {
      console.error("[Sync] Erro no dreno da fila:", e);
      anotarEnvio("erro", e?.message ? String(e.message) : String(e));
    } finally {
      isProcessingQueue = false;
      if (enviadas > 0) {
        estadoDoEnvio.ultimoEnvioEm = Date.now();
        SyncService._agendarConfirmacao();
      }
      if (redrenar) {
        // Chegou batida no meio desta passada: mais uma, já com este dreno encerrado.
        redrenar = false;
        setTimeout(() => {
          SyncService.processOfflineQueue().catch(() => {});
        }, 0);
      } else {
        // As batidas tiveram a vez; agora os eventos e checklists do terminal. Sem await: o
        // dreno das batidas termina aqui, e quem esperava por ele não espera pelo terminal.
        SyncService.processarFilaTerminal({ aposPonto: true }).catch(() => {});
      }
    }
  },

  /**
   * Dreno da fila do TERMINAL — eventos (pânico, ocorrência, energia, biometria recusada) e
   * checklists — para o t-credentials.
   *
   * A BATIDA TEM PRIORIDADE. Este dreno nunca roda junto com o das batidas e, chamado com
   * batida pendente na fila, entrega a vez: dispara o dreno das batidas, que chama este no
   * fim (`aposPonto`). Com `aposPonto` a checagem de batida pendente é pulada — a batida que
   * ficou (T-ARC fora, coletor recusado) não pode prender o alarme de pânico atrás dela, nem
   * os dois drenos podem ficar se chamando em laço.
   *
   * Transporte fora → para e espera o próximo gatilho. Recusa do servidor (400/403/404) →
   * descarta com aviso no log: reenviar não muda o veredito.
   */
  processarFilaTerminal: async (opcoes?: { aposPonto?: boolean }): Promise<void> => {
    if (MODO_SO_RECONHECIMENTO) return;
    if (isProcessingQueue || isProcessingTerminal) return;
    isProcessingTerminal = true;
    try {
      const hashSessao = await tenantHashDaSessao().catch(() => "");
      const geracao = peekApiSessionGen();
      const doTenant = (a: OfflineAction) => {
        const t = String(a.tenantHash ?? "").trim().toUpperCase();
        return !t || !hashSessao || t === hashSessao;
      };

      const fila = await SyncService.getOfflineQueue();
      if (!opcoes?.aposPonto && fila.some((a) => a.type === "PONTO" && doTenant(a))) {
        isProcessingTerminal = false;
        SyncService.processOfflineQueue().catch(() => {});
        return;
      }

      const acoes = fila
        .filter((a) => (a.type === "EVENTO" || a.type === "CHECKLIST") && doTenant(a))
        .sort((a, b) => a.timestamp - b.timestamp);

      for (const acao of acoes) {
        if (peekApiSessionGen() !== geracao) return;
        // Uma batida chegou no meio: ela vai antes do resto do terminal.
        if (isProcessingQueue) return;

        const payload = acao.data?.payload;
        if (!payload) {
          await SyncService.dequeueOfflineAction(acao.id);
          continue;
        }

        // Checklist com foto/vídeo: os arquivos sobem antes (os que já subiram têm URL e
        // não sobem de novo). Sem rede no meio, guarda o progresso e espera o próximo dreno;
        // arquivo recusado (ou que sumiu do aparelho) sai da execução e o resto segue.
        let midias: MidiaResposta[] = Array.isArray(acao.data?.midias) ? acao.data.midias : [];
        if (acao.type === "CHECKLIST" && midias.some((m) => !m.url)) {
          const ctx = {
            hash: String(payload.hash ?? ""),
            idTab: Number(payload.idTab) || 0,
            tab: String(payload.tab ?? ""),
            checklistId: Number(payload.checklistId) || 0,
            idColaborador: Number(payload.idColaborador) || 0,
          };
          for (const m of midias.filter((x) => !x.url)) {
            const sub = await subirMidias(ctx, [m]);
            const feita = sub.midias[0];
            if (sub.ok) {
              m.url = feita?.url ?? null;
              continue;
            }
            if (sub.offline) {
              await SyncService.enqueueOfflineAction("CHECKLIST", { ...acao.data, midias }, acao.id);
              console.warn("[Sync] t-credentials indisponível, mídia do checklist adiada.");
              return;
            }
            console.warn(`[Sync] mídia do checklist recusada e descartada: ${sub.erro}`);
            await apagarMidias([m.uri]);
            midias = midias.filter((x) => x !== m);
          }
        }

        const r =
          acao.type === "CHECKLIST"
            ? await Api.terminal.salvarChecklist(comRespostasDasMidias(payload, midias))
            : await Api.terminal.evento(payload);

        if (r.success) {
          await SyncService.dequeueOfflineAction(acao.id);
          if (midias.length) await apagarMidias(midias.map((m) => m.uri));
          continue;
        }
        if (r.offline && acao.type === "CHECKLIST" && midias.length) {
          // As URLs já obtidas ficam guardadas: o próximo dreno não sobe os arquivos de novo.
          await SyncService.enqueueOfflineAction("CHECKLIST", { ...acao.data, midias }, acao.id);
        }
        if (r.offline) {
          console.warn("[Sync] t-credentials indisponível, fila do terminal adiada.");
          return;
        }
        console.warn(
          `[Sync] ${acao.type} ${payload?.tipo ?? ""} recusado pelo servidor e descartado: ${
            r.erros?.[0] ?? "sem mensagem"
          }`,
        );
        await SyncService.dequeueOfflineAction(acao.id);
      }
    } catch (e) {
      console.error("[Sync] Erro no dreno do terminal:", e);
    } finally {
      isProcessingTerminal = false;
    }
  },

  /** O dreno das batidas está rodando agora? (o terminal não disputa a rede com ele) */
  drenandoBatidas: (): boolean => isProcessingQueue,

  /** Eventos e checklists do terminal que ainda não saíram do aparelho. */
  contarPendentesTerminal: async (): Promise<number> => {
    try {
      const fila = await SyncService.getOfflineQueue();
      return fila.filter((a) => a.type === "EVENTO" || a.type === "CHECKLIST").length;
    } catch {
      return 0;
    }
  },

  /**
   * Confere, um pouco depois do envio, se as batidas chegaram ao banco — é o que acende
   * as setas azuis. O T-Consumer grava em segundos; a espera cobre a fila num pico.
   */
  _agendarConfirmacao: (): void => {
    if (confirmacaoAgendada) return;
    confirmacaoAgendada = setTimeout(() => {
      confirmacaoAgendada = null;
      SyncService.atualizarConfirmacoes({ forcar: true }).catch(() => 0);
    }, ESPERA_CONFIRMACAO_MS);
  },

  /**
   * Rebaixa as batidas recentes do servidor (validação offline e confirmação) e confirma
   * as batidas deste coletor que já estão lá. Devolve quantas confirmou.
   */
  atualizarConfirmacoes: async (opcoes?: { forcar?: boolean }): Promise<number> => {
    const sessao = await lerSessaoSalva();
    const hash = String(sessao?.Hash ?? "").trim();
    const idTab = Number(sessao?.id_adm_cliente_tab) || 0;
    if (!hash || !idTab) return 0;
    // O desfecho (abaixo) é leve e confirma tudo o que foi enviado; o download das batidas
    // do posto é pesado e fica no piso do RegrasPonto — `forcar` não o dispara mais.
    void opcoes;
    await RegrasPonto.sincronizarPontos(hash, idTab);
    const confirmadas = await SyncService.confirmarPontosNoServidor(hash, idTab);
    const decididas = await SyncService.aplicarDesfechos(hash, idTab).catch((e) => {
      console.warn("[Sync] Desfecho das batidas indisponível agora:", e);
      return 0;
    });
    return confirmadas + decididas;
  },

  /**
   * Aplica ao espelho o DESFECHO que o T-Consumer deu a cada batida enviada.
   *
   * O T-ARC responde "ok" assim que publica; quem decide é o consumidor, depois. Sem isto
   * o coletor só sabia CONFIRMAR (a batida aparecer entre as do servidor) e nunca RECUSAR:
   * a batida duplicada, a de jornada completa, a que chegou depois de batidas mais novas de
   * outro aparelho e a que deu erro ficavam "enviadas" para sempre — e a poda de 72h as
   * apagava com a foto. Agora a gravada é confirmada e as outras viram card de RECUSADA com
   * o motivo que o servidor deu, que é o que o fiscal precisa para agir.
   */
  aplicarDesfechos: async (hash: string, idTab: number): Promise<number> => {
    const resposta = await Api.tab.desfechoPontos(hash, idTab, 72);
    const desfechos = resposta.success ? resposta.done?.desfechos ?? [] : [];
    if (desfechos.length === 0) return 0;

    type Desfecho = (typeof desfechos)[number];
    const porChave = new Map<string, Desfecho>();
    const porEvento = new Map<string, Desfecho>();
    for (const d of desfechos) {
      if (d.chave) porChave.set(d.chave, d);
      porEvento.set(`${d.id_adm_colaborador}|${d.data_log}`, d);
    }

    const hashAtual = String(hash || "").trim().toUpperCase();
    let aplicados = 0;
    await comMapaLock(async () => {
      const mapa = await lerMapaParaEscrita();
      const agoraMs = Date.now();
      for (const [id, p] of Object.entries(mapa)) {
        // Só as ENVIADAS esperando veredito. A pendente ainda vai ser enviada (e o
        // servidor converge a reentrega); a já decidida não muda.
        if (p.offline || p.rejeitado || p.confirmadoEm) continue;
        if (p.hash && hashAtual && p.hash.toUpperCase() !== hashAtual) continue;
        const d =
          porChave.get(p.id) ??
          porEvento.get(`${p.id_adm_colaborador}|${p.data_log}`);
        if (!d) continue;

        if (d.status === "gravado") {
          mapa[id] = {
            ...p,
            confirmadoEm: agoraMs,
            id_rh_ponto: d.id_rh_ponto ? String(d.id_rh_ponto) : (p.id_rh_ponto ?? null),
          };
        } else {
          const texto = d.motivo || TC("O servidor não gravou esta batida.");
          console.warn(
            `[Sync] Batida de ${p.nome} (${p.data} ${p.hora}) NÃO gravada: ${d.status} — ${texto}`,
          );
          mapa[id] = {
            ...p,
            rejeitado: {
              motivo: d.status === "duplicado" ? "duplicado" : "erro",
              texto,
              em: agoraMs,
            },
          };
        }
        aplicados += 1;
      }
      if (aplicados > 0) {
        await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(mapa));
      }
    });
    return aplicados;
  },

  /**
   * Casa as batidas deste coletor com as do servidor pelo INSTANTE DO EVENTO (o mesmo
   * `data_log` que o coletor carimbou e o T-Consumer gravou) e marca as encontradas como
   * confirmadas, com o tipo que o servidor decidiu.
   *
   * Uma batida ainda PENDENTE que já está no banco foi enviada e a resposta se perdeu no
   * caminho: sai da fila aqui, senão seria reenviada à toa (o servidor convergiria, mas
   * subiria a foto de novo).
   */
  confirmarPontosNoServidor: async (hash: string, idTab: number): Promise<number> => {
    const doServidor = RegrasPonto.pontosDoVinculo(hash, idTab);
    if (doServidor.length === 0) return 0;

    const porChave = new Map<string, PontoServidor>();
    for (const p of doServidor) {
      if (!p.editado) porChave.set(`${p.id_adm_colaborador}|${p.data_log}`, p);
    }

    const hashAtual = String(hash || "").trim().toUpperCase();
    const mapa = await SyncService.getLocalPontosMap();
    const achados: { id: string; servidor: PontoServidor; pendente: boolean }[] = [];
    for (const p of Object.values(mapa)) {
      if (p.rejeitado || p.confirmadoEm) continue;
      if (p.hash && hashAtual && p.hash.toUpperCase() !== hashAtual) continue;
      const servidor = porChave.get(`${p.id_adm_colaborador}|${p.data_log}`);
      if (servidor) achados.push({ id: p.id, servidor, pendente: p.offline });
    }
    if (achados.length === 0) return 0;

    // Fila antes do mapa — a ordem de locks permitida.
    const pendentes = new Set(achados.filter((a) => a.pendente).map((a) => a.id));
    if (pendentes.size > 0) {
      await comFilaLock(async () => {
        const acoes = await lerFilaComQuarentena();
        const restantes = acoes.filter(
          (a) =>
            !(a.type === "PONTO" && pendentes.has(String(a.data?.localId ?? ""))),
        );
        if (restantes.length !== acoes.length) {
          await gravarArquivoDeDados(ARQUIVO_FILA, JSON.stringify(restantes));
        }
      });
    }

    await comMapaLock(async () => {
      const atual = await lerMapaParaEscrita();
      const agoraMs = Date.now();
      for (const a of achados) {
        const p = atual[a.id];
        if (!p || p.rejeitado) continue;
        atual[a.id] = {
          ...p,
          offline: false,
          syncedEm: p.syncedEm ?? agoraMs,
          confirmadoEm: agoraMs,
          id_rh_ponto: a.servidor.id_rh_ponto
            ? String(a.servidor.id_rh_ponto)
            : (p.id_rh_ponto ?? null),
          tipoDescricao:
            rotuloDoTipo(a.servidor.id_rh_ponto_tipo) || p.tipoDescricao || null,
        };
      }
      await gravarArquivoDeDados(ARQUIVO_PONTOS, JSON.stringify(atual));
    });

    return achados.length;
  },

  syncAll: async (): Promise<void> => {
    await SyncService.processOfflineQueue();
    await SyncService.atualizarConfirmacoes().catch(() => 0);
    await SyncService.podarPontosAntigos();
  },

  /**
   * Batidas que o T-ARC aceitou há mais de `minutos` e que ainda não têm desfecho do
   * servidor. O normal é segundos; acumular aqui é sinal de consumidor parado ou de base
   * sem a tabela de desfecho — e é o que a Home mostra para ninguém confiar em "enviada".
   */
  contarSemConfirmacao: async (minutos = 15): Promise<number> => {
    const mapa = await SyncService.getLocalPontosMap();
    const corte = Date.now() - minutos * 60 * 1000;
    return Object.values(mapa).filter(
      (p) =>
        !p.offline &&
        !p.rejeitado &&
        !p.confirmadoEm &&
        !p.fotoEnviada &&
        (p.syncedEm ?? p.timestamp) < corte,
    ).length;
  },

  /** Quantas batidas ainda não saíram do aparelho (badge da Home). */
  contarPendentes: async (): Promise<number> => {
    const mapa = await SyncService.getLocalPontosMap();
    return Object.values(mapa).filter((p) => p.offline).length;
  },

  /** Como terminou a última tentativa de envio da fila. Ver `EstadoDoEnvio`. */
  estadoDoEnvio: (): EstadoDoEnvio => ({ ...estadoDoEnvio }),

  /**
   * TODAS as batidas guardadas no tablet, mais recentes primeiro, com a situação de cada uma
   * — o relatório do painel administrativo.
   *
   * O espelho é o que o tablet sabe: as pendentes ficam até subir, as gravadas por 72 h, as
   * recusadas por 7 dias e as enviadas sem desfecho por 8 (ver `podarPontosAntigos`). Mais
   * antigo que isso, só no TirvuAdm.
   */
  getRegistrosDoAparelho: async (): Promise<{
    registros: (LocalPonto & { situacao: SituacaoRegistro })[];
    hashAtual: string;
  }> => {
    const [mapa, hashAtual] = await Promise.all([
      SyncService.getLocalPontosMap(),
      tenantHashDaSessao().catch(() => ""),
    ]);
    const registros = Object.values(mapa)
      .filter((p) => p && typeof p === "object")
      .map((p) => ({ ...p, situacao: situacaoDoRegistro(p, hashAtual) }))
      .sort((a, b) =>
        // Pela hora da BATIDA (data_log), não pela de gravação: a batida por CPF ou a da
        // pergunta de entrada/saída é gravada segundos depois do instante que vale.
        String(b.data_log || "").localeCompare(String(a.data_log || "")) ||
        b.timestamp - a.timestamp,
      );
    return { registros, hashAtual };
  },
};
