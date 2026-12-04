import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as FileSystemLegacy from "expo-file-system/legacy";
import { Environment } from "../utils/Environment";
import {
  criarSeletorReplica,
  mesmaOrigem,
  trocarOrigem,
} from "./ReplicaTCredentials";
import { RelogioServidor } from "./RelogioServidor";
import { TC } from "@/utils/i18n";

type ApiDone = any;
type ApiErros = string[] | null;
type QueryValue = string | number | boolean | null | undefined;
type GenericPayload = Record<string, any>;
type RequestBody =
  | GenericPayload
  | GenericPayload[]
  | FormData
  | string
  | number
  | boolean
  | null;

/**
 * Um posto de serviço que ESTE TirvuTab pode atender.
 *
 * O tablet deixou de atender UM posto e passou a atender N — a lista real vive em
 * `tab_adm_clientes_tab_locais`, editada em "Editar Locais e Apelido" no TirvuAdm
 * e lida por `Api.tab.listarPostos`.
 */
export interface PostoPermitido {
  id_adm_cliente: number;
  id_adm_empresa?: number | null;
  nome_razao?: string | null;
  nome_apelido?: string | null;
  empresa?: string | null;
}

/** Sessão do coletor (TirvuID validado + TirvuTab vinculado). Espelha o blob
 *  `tirvuTabContent` que o tab web guarda no localStorage. */
export interface TabSession {
  /** hash_user devolvido pelo Login/ValidarHash — é o que vai no header `Hash`. */
  Hash: string;
  /** TirvuID digitado (só para exibir/reusar; a autenticação é o Hash). */
  tirvuId?: string;
  img_logo?: string | null;
  img_logo_horizontal?: string | null;
  img_logo_horizontal_branco?: string | null;
  /** Preenchidos no 2º passo (validarTirvuTab). */
  tab?: string | null;
  id_adm_cliente_tab?: number | null;
  id_adm_cliente?: number | null;
  id_adm_empresa?: number | null;
  /** Razão social do posto de serviço vinculado ao TirvuTab. */
  nome_razao?: string | null;
  /**
   * Apelido do aparelho ("PORTARIA 2"), do "Editar Locais e Apelido" do TirvuAdm.
   *
   * Aparece ao lado do código no cabeçalho: `T-539` identifica a licença e não
   * diz nada a quem está no posto — o apelido é o nome pelo qual o pessoal
   * reconhece ESTE tablet, e é o que faz a diferença quando o posto tem mais de
   * um coletor e alguém precisa dizer em qual deles deu problema.
   */
  apelido?: string | null;
  /**
   * TODOS os postos que este TAB pode atender (`Api.tab.listarPostos`).
   *
   * Guardado na sessão de propósito: o coletor tem que mostrar a lista e conferir
   * a lotação de quem se autocadastra mesmo sem rede. Os campos `id_adm_cliente`/
   * `nome_razao` acima continuam sendo o posto ONDE o ponto é registrado — o que
   * o `validarTirvuTab` devolveu no vínculo.
   */
  postos?: PostoPermitido[] | null;
  /**
   * Se a Home mostra a lista de últimos registros ('S' | 'N').
   *
   * Vem do TirvuAdm (`tab_adm_clientes_tab.mostra_ultimos_registros`) e existe
   * por PRIVACIDADE: o coletor fica na parede, e num posto de circulação a lista
   * com o nome de quem bateu e a que horas é dado de terceiro à vista de todo
   * mundo que passa. Onde isso importa, o fiscal desliga lá.
   *
   * Ausente ou qualquer coisa diferente de 'N' = MOSTRA. O default do sistema é
   * mostrar, e sessão antiga no disco (gravada antes deste campo existir) não
   * pode fazer a lista sumir sem ninguém ter mexido em nada.
   */
  mostraUltimosRegistros?: "S" | "N" | null;
  /**
   * Se este coletor aceita bater ponto digitando o CPF ('S' | 'N').
   *
   * A saída de emergência do reconhecimento facial: quando a face falha, quem
   * não foi identificado digita o CPF, o coletor confere cadastro e lotação,
   * tira uma foto do rosto SEM reconhecer e registra. Liga-se por aparelho no
   * TirvuAdm (`tab_adm_clientes_tab.permite_registro_cpf`).
   *
   * ⚠️ Fail-CLOSED, ao contrário de `mostraUltimosRegistros`. Só um 'S'
   * explícito libera: campo ausente, sessão gravada antes dele existir ou
   * backend sem a coluna caem todos em NÃO. Aquela flag esconde algo e na
   * dúvida mostra; esta dispensa a biometria, e na dúvida nega — um app
   * atualizado antes do servidor não pode destravar isso no parque inteiro.
   */
  permiteRegistroCpf?: "S" | "N" | null;
  /**
   * Tempo limite do coletor ('S' | 'N'), do TirvuAdm (`tab_adm_clientes_tab.tempo_limite`).
   *
   * 'S' = ativo 24 horas. 'N' = ativo só entre `horaInicioAtividade` e
   * `horaFimAtividade`; fora disso a Home dá lugar à tela de descanso e ninguém
   * registra ponto (services/JanelaAtividade.ts).
   *
   * ⚠️ Fail-OPEN, como `mostraUltimosRegistros`: esta flag TIRA o coletor do ar, e
   * sessão antiga, servidor sem o campo ou horário quebrado caem em 24 horas.
   */
  tempoLimite?: "S" | "N" | null;
  /** "HH:mm". Só vale com `tempoLimite` = 'N'. */
  horaInicioAtividade?: string | null;
  /** "HH:mm". Menor que o início = a atividade atravessa a meia-noite. */
  horaFimAtividade?: string | null;
  /**
   * Se este coletor pergunta ENTRADA ou SAÍDA a TODO MUNDO ('S' | 'N'), do TirvuAdm
   * (`tab_adm_clientes_tab.pergunta_entrada_saida`, chave "Perguntar entrada ou saída" do
   * coletor).
   *
   * Sem ela a pergunta só aparece para quem está em escala de ciclo (4x4, 7x7: a jornada
   * vem com `ciclo` nas regras). Ligada, aparece para qualquer cargo e qualquer jornada, e a
   * resposta vai com a batida até o T-Consumer, que põe a batida no card que ela pede.
   *
   * ⚠️ Fail-CLOSED, como `permiteRegistroCpf`: só um 'S' explícito liga. A pergunta acrescenta
   * um passo a TODA batida do posto, então campo ausente, sessão gravada antes dele existir
   * ou t-credentials sem a coluna caem em NÃO — o coletor segue como sempre foi.
   */
  perguntaSentido?: "S" | "N" | null;
  /**
   * Recursos de TERMINAL deste coletor (TirvuAdm, `tab_adm_clientes_tab`): botão de pânico,
   * livro de ocorrências e o checklist aberto depois da batida.
   *
   * ⚠️ Fail-CLOSED: sessão gravada antes do campo existir, t-credentials sem ele ou banco sem
   * as colunas caem em tudo desligado — e desligado é o coletor exatamente como era antes.
   */
  recursos?: RecursosTerminal | null;
}

/** Ver `TabSession.recursos`. */
export interface RecursosTerminal {
  botaoPanico: boolean;
  livroOcorrencia: boolean;
  /** `id_inspecao_cadastro` do checklist depois da batida; 0 = nenhum. */
  checklistPosPonto: number;
}

/** Tipos de evento que o terminal manda por `Tab/evento` (CHECKLIST nasce no salvarChecklist). */
export type TipoEventoTerminal =
  | "PANICO"
  | "OCORRENCIA"
  | "ENERGIA_DESCONECTADA"
  | "ENERGIA_CONECTADA"
  | "BIOMETRIA_RECUSADA";

export const TAB_SESSION_STORAGE_KEY = "@tirvutab:session";

// ── HASH da sessão ───────────────────────────────────────────────────────────
// Equivalente ao token do app do colaborador, com uma diferença importante: aqui o
// Hash É o tenant. Toda escrita desta sessão é roteada pelo T-ARC para o banco desse
// hash, então trocar de TirvuID = trocar de banco. O Sync compara o hash carimbado
// na ação com o hash da sessão antes de despachar (mesma proteção cross-tenant do
// app do colaborador).
let apiHash: string | null = null;

export const setApiHash = (hash: string | null) => {
  apiHash = hash?.trim() ? hash.trim() : null;
};

export const clearApiHash = () => {
  apiHash = null;
};

// GERAÇÃO DE SESSÃO (contador do processo): o TabAuthContext incrementa SINCRONAMENTE
// na entrada de entrar/sair. Todo fluxo assíncrono que persiste dados da sessão captura
// o valor no início e ABORTA a gravação se ele mudou no meio — impede que um fetch em
// voo "ressuscite" dados de uma sessão encerrada ou vaze dados do tenant anterior.
// Vive AQUI (e não num ref do contexto) para o Sync usar o MESMO contador — comparar o
// hash não bastaria: getApiHash re-hidrata o hash morto do AsyncStorage se uma request
// rodar durante o teardown do logout.
let apiSessionGen = 0;
export const bumpApiSessionGen = () => {
  apiSessionGen += 1;
};
export const peekApiSessionGen = () => apiSessionGen;

const getApiHash = async (): Promise<string> => {
  if (apiHash?.trim()) return apiHash.trim();
  try {
    const raw = await AsyncStorage.getItem(TAB_SESSION_STORAGE_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as TabSession;
    apiHash = parsed?.Hash?.trim() ? parsed.Hash.trim() : null;
  } catch {
    apiHash = null;
  }
  return apiHash ?? "";
};

/** Hash do TENANT da sessão ATUAL — o Sync carimba a ação com ele no enqueue e só
 *  despacha quando bate com o hash vigente (proteção cross-tenant). */
export const tenantHashDaSessao = async (): Promise<string> =>
  (await getApiHash()).toUpperCase();

const normalizeBaseUrl = () =>
  Environment.API.endsWith("/") ? Environment.API : `${Environment.API}/`;

const buildUrl = (
  path: string,
  query?: Record<string, QueryValue>,
  baseUrl?: string,
) => {
  const url = new URL(path.replace(/^\//, ""), baseUrl || normalizeBaseUrl());

  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      const normalizedValue = String(value).trim();
      if (!normalizedValue) return;
      url.searchParams.append(key, normalizedValue);
    });
  }

  return url.toString();
};

const tryParseJson = (value: string) => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const parseResponseBody = async (response: Response) => {
  const contentType = response.headers.get("content-type") || "";

  if (
    contentType.includes("application/json") ||
    contentType.includes("text/json")
  ) {
    return response.json();
  }

  const text = await response.text();
  if (!text) return null;
  return tryParseJson(text);
};

const extractErrors = (payload: any, fallbackMessage: string) => {
  if (!payload) return [fallbackMessage];
  if (Array.isArray(payload)) return payload.map((item) => String(item));
  if (typeof payload === "string") return [payload];

  const possibleErrors = [
    payload?.mensagem,
    payload?.detail,
    payload?.title,
    payload?.message,
    payload?.error,
  ].filter(Boolean);

  if (possibleErrors.length > 0) return possibleErrors.map((i) => String(i));
  return [fallbackMessage];
};

// `offline` = a NOSSA API está inalcançável (rede caiu, timeout, ou gateway fora
// 502/503/504). Diferente de uma rejeição legítima da API (4xx de negócio).
// O Sync usa isso pra ENFILEIRAR e tentar de novo depois, em vez de tratar como erro.
const ApiReturn = (
  success: boolean,
  erros: ApiErros,
  done: ApiDone = null,
  offline = false,
) => ({ success, erros, done, offline });

// Timeout padrão. Sem isso, uma API "no ar mas travada" deixaria o fetch pendurado
// por muito tempo antes de cair no offline — num coletor de parede isso é a tela
// congelada na frente de uma fila de gente.
const DEFAULT_TIMEOUT_MS = 10000;

/**
 * Seletor de réplica do t-credentials.
 *
 * Vive fora do `apiRequest` de propósito: a memória de qual host está
 * respondendo é do PROCESSO, não da requisição. Fosse por chamada, cada
 * requisição durante uma queda pagaria de novo o timeout do host morto — e num
 * coletor de parede isso é a fila inteira parada olhando a ampulheta.
 */
const seletorTCredentials = criarSeletorReplica(
  Environment.T_CREDENTIALS_REPLICAS,
);

/**
 * As bases a tentar para esta requisição, na ordem.
 *
 * Só o t-credentials tem réplica; o host do Tab (`Environment.API`) devolve uma
 * lista de um item e se comporta exatamente como antes.
 */
/** O host é um dos t-credentials? (a checagem de contrato só vale para eles) */
const ehTCredentials = (baseUrl?: string): boolean =>
  Environment.T_CREDENTIALS_REPLICAS.some((h) => mesmaOrigem(baseUrl, h));

const basesParaTentar = (baseUrl?: string): (string | undefined)[] => {
  if (!mesmaOrigem(baseUrl, Environment.T_CREDENTIALS)) return [baseUrl];
  return seletorTCredentials
    .ordem()
    .map((host) => trocarOrigem(baseUrl as string, host));
};

/** Uma tentativa contra UMA base. O laço de réplicas está no `apiRequest`. */
const tentarRequisicao = async <T = any,>({
  path,
  method = "GET",
  query,
  body,
  headers,
  timeoutMs,
  baseUrl,
  hashOverride,
}: {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Record<string, QueryValue>;
  body?: RequestBody;
  headers?: Record<string, string>;
  timeoutMs?: number;
  baseUrl?: string;
  /** Usado no PRÉ-LOGIN (ValidarHash), quando o hash ainda não está persistido. */
  hashOverride?: string | null;
}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  try {
    const isFormData =
      typeof FormData !== "undefined" && body instanceof FormData;
    const hash = hashOverride?.trim() ? hashOverride.trim() : await getApiHash();

    const requestHeaders: Record<string, string> = {
      Accept: "application/json, text/json, text/plain",
      // A versão instalada vai em TODA requisição. O t-credentials usa para decidir o que
      // aceitar de cada versão do coletor — ex.: a TROCA de foto só vale a partir da 1.1.9,
      // a primeira que confere o rosto 1:1 antes de trocar.
      ...(Application.nativeApplicationVersion
        ? { "X-TirvuTab-Versao": Application.nativeApplicationVersion }
        : {}),
      ...(headers || {}),
    };

    if (!isFormData) requestHeaders["Content-Type"] = "application/json";
    if (hash && !requestHeaders.Hash) requestHeaders.Hash = hash;

    const url = buildUrl(path, query, baseUrl);

    const response = await fetch(url, {
      method,
      headers: requestHeaders,
      signal: controller.signal,
      body:
        body !== undefined
          ? isFormData
            ? body
            : JSON.stringify(body)
          : undefined,
    });

    // Toda resposta traz o header `Date`. Medir o desvio do relógio do tablet contra
    // ele não custa uma requisição a mais, e é o que permite a batida OFFLINE sair
    // com a hora certa num aparelho desacertado. Ver services/RelogioServidor.ts.
    RelogioServidor.observarResposta(response.headers?.get?.("date"));

    const payload = await parseResponseBody(response);

    if (!response.ok) {
      /* O ERRO NÃO VEIO DA NOSSA API.
       *
       * Um serviço parado no orquestrador não devolve 5xx: o proxy continua
       * atendendo o domínio e responde 404 com uma página HTML. Medido no
       * Easypanel: `status=404 content-type=text/html`. Sem esta checagem, aquilo
       * passava por rejeição de NEGÓCIO — a réplica de contingência nunca era
       * tentada e a tela mostrava erro com um host saudável ao lado.
       *
       * O discriminador é o tipo do conteúdo, e ele é confiável: a nossa API
       * responde JSON SEMPRE, inclusive nos erros (`{"mensagem":"..."}`). Corpo
       * que não é JSON num status de erro significa que quem respondeu não é ela —
       * proxy, balanceador, página de manutenção, portal de wi-fi cativo. Nesses
       * casos a requisição não chegou ao serviço, então tratar como
       * indisponibilidade é o certo: quem chama enfileira e tenta de novo, e o
       * seletor de réplica troca de host.
       *
       */
      const tipoConteudo = String(response.headers?.get?.("content-type") ?? "");
      const ehJson = tipoConteudo.toLowerCase().includes("json");

      /* O t-credentials tem um contrato mais forte, e dá para exigi-lo.
       *
       * TODA resposta de erro dele carrega `mensagem` — do 404 de rota ao 503 de
       * sobrecarga. O 404 do proxy, quando o serviço está parado, vem como
       * `{"error":"Not found"}`: é JSON, passa pelo teste acima, e sem esta
       * segunda checagem seria confundido com rejeição de negócio.
       *
       * Restrito a esse host de propósito. O T-ARC responde erro em ProblemDetails
       * (`title`/`detail`), sem `mensagem` — exigir o campo lá transformaria toda
       * recusa legítima dele em "servidor fora", que é o defeito oposto e pior. */
      const respostaDaNossaApi =
        ehJson &&
        (!ehTCredentials(baseUrl) ||
          (!!payload && typeof payload === "object" && "mensagem" in payload));

      // TRANSITÓRIO (trata como API offline → enfileira/retry), não rejeição de
      // negócio: 502/503/504 (gateway/serviço fora), 408 (timeout do servidor),
      // 429 (throttle) e 500 (erro interno costuma ser indisponibilidade
      // momentânea; payload realmente inválido volta 400/422 pelo [ApiController]).
      const offline =
        !respostaDaNossaApi ||
        response.status === 408 ||
        response.status === 429 ||
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;

      return ApiReturn(
        false,
        extractErrors(payload, `Falha na requisição (${response.status})`),
        payload,
        offline,
      );
    }

    return ApiReturn(true, null, payload as T);
  } catch (error: any) {
    // O fetch lançou: a rede caiu OU a NOSSA API está inalcançável OU estourou o
    // timeout. Em todos os casos a API está OFFLINE → marca p/ o Sync enfileirar.
    const isTimeout = error?.name === "AbortError";
    return ApiReturn(
      false,
      [
        isTimeout
          ? TC("Tempo de conexão esgotado")
          : error?.message || TC("Falha ao conectar com a API"),
      ],
      null,
      true,
    );
  } finally {
    clearTimeout(timeoutId);
  }
};

/**
 * Faz a requisição, caindo para a próxima réplica quando a atual não responde.
 *
 * O gatilho é o `offline` que o `tentarRequisicao` já devolve, e ele é a
 * distinção certa: `offline: true` significa API INALCANÇÁVEL (o fetch lançou,
 * estourou o timeout, ou o gateway devolveu 502/503/504) — nesses casos a
 * requisição não foi processada e repetir noutro host é seguro.
 *
 * Um 4xx de negócio (hash inválido, CPF não cadastrado) vem com `offline: false`
 * e NÃO troca de host: é resposta legítima, e insistir noutra réplica daria a
 * mesma resposta mais devagar.
 */
const apiRequest = async <T = any,>(opcoes: {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Record<string, QueryValue>;
  body?: RequestBody;
  headers?: Record<string, string>;
  timeoutMs?: number;
  baseUrl?: string;
  hashOverride?: string | null;
}) => {
  const bases = basesParaTentar(opcoes.baseUrl);
  let ultima = null as Awaited<ReturnType<typeof tentarRequisicao<T>>> | null;

  for (const base of bases) {
    const resposta = await tentarRequisicao<T>({ ...opcoes, baseUrl: base });
    ultima = resposta;

    if (!resposta.offline) {
      if (base) seletorTCredentials.registrarSucesso(new URL(base).origin + "/");
      return resposta;
    }

    if (base) seletorTCredentials.registrarFalha(new URL(base).origin + "/");
  }

  // Todas as réplicas fora: devolve a última resposta, que já vem com
  // `offline: true` — quem chama trata como sempre tratou (fila, cache local).
  return ultima!;
};

const Api = {
  autenticacao: {
    /**
     * PASSO 1 do login — valida o TirvuID.
     *
     * O TirvuID digitado vai no header `Hash` e o backend responde com o
     * `hash_user` REAL do tenant (que pode diferir do digitado) + as logos da
     * empresa. `hash_user` vazio/ausente = TirvuID inválido.
     *
     * Espelha `API.ValidarHash` do tab web (assets/script/pages/index-tab.js).
     */
    validarTirvuId: async (tirvuId: string) => {
      const id = tirvuId?.trim();
      if (!id) return ApiReturn(false, [TC("Informe seu Tirvu ID")]);

      return apiRequest<{
        hash_user?: string | null;
        img_logo?: string | null;
        img_logo_horizontal?: string | null;
        img_logo_horizontal_branco?: string | null;
      }>({
        path: "Login/ValidarHash",
        method: "GET",
        hashOverride: id,
      });
    },

    /**
     * PASSO 2 do login — valida o TirvuTab DENTRO do tenant do TirvuID.
     *
     * Responde uma LISTA: vazia = TirvuTab inexistente naquele TirvuID. O primeiro
     * item traz `ativado` ('A' = já em uso por outro dispositivo), `nome_razao` do
     * posto, `id_adm_cliente_tab` e `id_adm_cliente`.
     *
     * ⚠️ A lista tem UMA LINHA POR POSTO PERMITIDO — o TAB atende N postos
     * (`tab_adm_clientes_tab_locais`). O vínculo usa o primeiro item como posto de
     * registro e guarda o resto em `TabSession.postos`, que é o que alimenta a tela
     * "Postos permitidos" e a checagem do autocadastro.
     *
     * Espelha `API.ValidarTab` do tab web.
     */
    validarTirvuTab: async (tirvuTab: string, hashOverride?: string | null) => {
      const tab = tirvuTab?.trim();
      if (!tab) return ApiReturn(false, [TC("Informe seu Tirvu TAB")]);

      return apiRequest<
        {
          id_adm_cliente_tab?: number;
          id_adm_cliente?: number;
          id_adm_empresa?: number;
          nome_razao?: string;
          /** 'A' = ativado/em uso em algum dispositivo. */
          ativado?: string;
        }[]
      >({
        path: "TirvuTab/validarTirvuTab",
        method: "GET",
        query: { tirvuTab: tab },
        hashOverride,
      });
    },
  },

  admin: {
    /**
     * Login do usuário do TirvuAdm — o gate do painel de cadastro de biometria.
     * Confere e-mail + senha contra `tab_adm_usuario` do tenant do header `Hash`.
     *
     * Vai para o **t-credentials**, não para o host do Tab: aquele não tem rota de
     * usuário do painel, e o t-credentials é quem já resolve tenant por hash e
     * fala com as ~1080 bases. É a única chamada do app que sai do `Environment.API`.
     *
     * O `hash` vai no header (padrão do Tab) E no corpo (convenção das rotas do
     * t-credentials, que leem `body.hash`); a rota aceita os dois.
     */
    login: async (email: string, senha: string, hash?: string | null) =>
      apiRequest<{
        id_adm_usuario?: number | string;
        id_adm_usuario_tipo?: number | string;
        id_adm_empresa?: number | string;
        nome?: string | null;
        email?: string | null;
        descricao_tipo?: string | null;
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Login/ValidarUsuario",
        method: "POST",
        body: { email, senha, hash: hash ?? undefined },
        hashOverride: hash,
        timeoutMs: 15000,
      }),
  },

  tab: {
    /**
     * Todo mundo da EMPRESA, para o painel escolher quem cadastrar.
     *
     * O `Facial/listaBiometrias` abaixo devolve o recorte de UM POSTO, que serve
     * para o reconhecimento mas não para o cadastro: quem vai ser cadastrado
     * normalmente ainda não tem vínculo de biometria com aquele posto e por isso
     * não aparece lá. Esta rota é o equivalente do `ListaSimples` do portal.
     *
     * Vive no t-credentials (é ele quem resolve tenant por hash e fala com as
     * ~1080 bases), junto do login administrativo.
     */
    listarColaboradores: async (
      hash: string,
      idEmpresa?: number | null,
      nome?: string | null,
      /**
       * Filtro por CPF — igualdade exata, com e sem máscara, no banco.
       *
       * Não é a mesma coisa que mandar o CPF em `nome`: lá é `LIKE '%…%'`, que
       * varre a tabela. Aqui o índice resolve, e a resposta vem com UMA pessoa em
       * vez do cadastro inteiro da empresa.
       */
      cpf?: string | null,
      opcoes?: {
        /**
         * Recorta pelos postos (`id_adm_cliente`) — é o roster que o coletor
         * guarda para o autocadastro funcionar sem internet. Com ele o servidor
         * troca o teto de 3000 por tenant por um teto do tamanho dos postos.
         */
        idsClientes?: number[];
        /** Sobrescreve o timeout padrão (30 s). */
        timeoutMs?: number;
      },
    ) =>
      apiRequest<{
        colaboradores: {
          id_adm_colaborador: number;
          id_adm_cliente: number;
          id_adm_empresa: number;
          nome: string;
          cpf: string;
          matricula: string;
          cargo: string;
          ativo_inativo: string;
          /** 'N' = não registra ponto. */
          registra_ponto?: string;
          posto: string;
          empresa: string;
        }[];
        truncado: boolean;
        limite: number;
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/listarColaboradores",
        method: "POST",
        body: {
          hash,
          idEmpresa: idEmpresa ?? 0,
          nome: nome ?? "",
          cpf: cpf ?? "",
          ...(opcoes?.idsClientes?.length
            ? { idsClientes: opcoes.idsClientes }
            : {}),
        },
        hashOverride: hash,
        timeoutMs: opcoes?.timeoutMs ?? 30000,
      }),

    /**
     * Os postos de serviço que ESTE tablet atende.
     *
     * Desde 2026-09-01 o Tirvu Tab atende N postos: o TirvuAdm grava
     * `tab_adm_clientes_tab.id_adm_cliente = 0` e a seleção real vive em
     * `tab_adm_clientes_tab_locais`. O host do Tab não tem rota de leitura para
     * isso — o `validarTirvuTab` devolve o vínculo e ATIVA a licença de quebra,
     * então não serve para consultar — e a do TirvuAdm está atrás do login do
     * painel. Por isso a consulta vive no t-credentials, junto das outras do
     * coletor.
     *
     * Identifica o tablet pelo id OU pelo código ("T-373"): sessão antiga pode não
     * ter o id, e o código está sempre lá.
     */
    listarPostos: async (
      hash: string,
      idTab?: number | null,
      tab?: string | null,
    ) =>
      apiRequest<{
        id_adm_cliente_tab: number;
        tab: string;
        apelido: string;
        mostra_registros: "S" | "N";
        permite_cpf: "S" | "N";
        // Opcionais: t-credentials anterior ao tempo limite não manda.
        tempo_limite?: "S" | "N";
        hora_inicio?: string;
        hora_fim?: string;
        // Opcional: t-credentials anterior à opção "Perguntar entrada ou saída" não manda.
        pergunta_sentido?: "S" | "N";
        // Opcional: t-credentials anterior aos recursos de terminal não manda.
        recursos?: Partial<RecursosTerminal> | null;
        postos: {
          id_adm_cliente: number;
          id_adm_empresa: number;
          nome_razao: string;
          nome_apelido: string;
          empresa: string;
        }[];
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/listarPostos",
        method: "POST",
        body: { hash, idTab: idTab ?? 0, tab: (tab ?? "").trim().toUpperCase() },
        hashOverride: hash,
        timeoutMs: 15000,
      }),

    /**
     * A galeria facial DESTE dispositivo.
     *
     * Substitui o `Facial/listaBiometrias?CodigoCliente=`, que recortava por
     * POSTO. A face passou a ser única por colaborador
     * (`tab_adm_colaboradores_facial`) e o que varia é onde ela vale
     * (`tab_adm_colaboradores_facial_locais`, por `id_adm_cliente_tab`): a
     * pergunta certa deixou de ser "quem é do meu posto?" e virou "quem está
     * ligado a este aparelho?".
     *
     * Sem a `foto` — ela é base64 e a galeria inteira não caberia numa resposta.
     * O índice sai do `descritor`; a foto só é baixada no reprocessamento, uma de
     * cada vez, pelo `Facial/foto` (que continua valendo: é por id da linha).
     */
    /**
     * @param versao Impressão digital da galeria que o coletor JÁ tem.
     *
     * Passar uma string (mesmo vazia) muda o formato da resposta para o objeto
     * `{ versao, semMudanca, biometrias }`; `undefined` pede o array puro do
     * contrato antigo. Quem chama daqui sempre passa — o parâmetro só é
     * opcional porque o servidor precisa continuar atendendo os tablets que
     * ainda não atualizaram.
     *
     * Com a versão batendo o servidor responde algumas dezenas de bytes em vez
     * de megabytes: numa galeria de 1.200 pessoas a resposta cheia tem 5,9 MB,
     * e a cada 30 minutos isso dava 8,3 GB por mês de chip 4G reentregando
     * exatamente os mesmos descritores.
     */
    listarBiometrias: async (
      hash: string,
      idTab: number,
      versao?: string,
      /**
       * Pede o MANIFESTO: a mesma lista, com um hash curto no lugar de cada
       * descritor. O coletor compara com o que já tem e busca em
       * `descritoresFaciais` só as faces diferentes — cadastrar uma biometria
       * passa a custar KB em vez de rebaixar a galeria inteira.
       */
      semDescritores?: boolean,
    ) =>
      apiRequest<
        {
          id_adm_colaborador: number;
          nome?: string;
          cpf?: string;
          matricula?: string;
          id_adm_cliente?: number;
          id_adm_empresa?: number;
          ativo_inativo?: string;
          /** 'S' | 'N' — 'N' é quem não registra ponto. */
          registra_ponto?: string | null;
          registra_almoco?: string | null;
          fotos?: {
            id_adm_colaborador_facial: number;
            descritor?: string;
            situacao?: string;
            modo_cadastro?: string;
          }[];
        }[] | {
          versao: string;
          semMudanca: boolean;
          biometrias?: {
            id_adm_colaborador: number;
            nome?: string;
            cpf?: string;
            matricula?: string;
            id_adm_cliente?: number;
            id_adm_empresa?: number;
            ativo_inativo?: string;
            registra_ponto?: string | null;
            registra_almoco?: string | null;
            fotos?: {
              id_adm_colaborador_facial: number;
              /** Só na resposta cheia. */
              descritor?: string;
              /** Só no manifesto — 8 hex do descritor. */
              hash?: string;
              situacao?: string;
              modo_cadastro?: string;
            }[];
          }[];
        }
      >({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/listarBiometrias",
        method: "POST",
        body:
          versao === undefined
            ? { hash, idTab }
            : { hash, idTab, versao, semDescritores: !!semDescritores },
        hashOverride: hash,
        timeoutMs: 60000,
      }),

    /**
     * Os descritores de faces específicas — o segundo passo do delta.
     *
     * O coletor comparou o manifesto com o que já tem e chegou à lista curta do
     * que mudou. O servidor recorta por `id_adm_cliente_tab`, então só devolve
     * face de quem está vinculado a ESTE aparelho.
     *
     * Teto de 250 ids por chamada (o servidor recusa acima disso) — quem chama
     * fatia.
     */
    descritoresFaciais: async (hash: string, idTab: number, ids: number[]) =>
      apiRequest<{ descritores: Record<string, string> }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/descritoresFaciais",
        method: "POST",
        body: { hash, idTab, ids },
        hashOverride: hash,
        timeoutMs: 60000,
      }),

    /**
     * Grava a face (só se a pessoa ainda não tiver uma) e vincula ao dispositivo.
     *
     * `jaExistia: true` na resposta significa que a pessoa já tinha face de outro
     * coletor e só o VÍNCULO foi criado — nenhuma foto nova foi gravada. A tela
     * precisa dizer isso, senão fica parecendo que a foto que a pessoa acabou de
     * tirar virou o cadastro dela.
     *
     * **Chamar SEM foto é a sondagem**: `precisaFoto: true` responde "essa pessoa
     * ainda não tem face, abra a câmera". É o que evita submeter a 15 segundos de
     * captura quem já está cadastrado e só precisava do vínculo.
     */
    cadastrarFace: async (payload: {
      hash: string;
      idTab: number;
      idColaborador: number;
      cpf?: string | null;
      /** Base64 puro ou com o prefixo `data:` — o servidor normaliza. */
      foto?: string | null;
      descritor?: string | null;
      /**
       * REESCREVE a face de quem já tem uma, em vez de reaproveitá-la.
       *
       * É a saída para quem está cadastrado e não é reconhecido: a foto do
       * cadastro é ruim e o que resolve é trocá-la. A linha do banco é a mesma
       * (`id_adm_colaborador_facial` preservado), então os outros coletores
       * pegam a foto nova na sincronização seguinte em vez de tratar a pessoa
       * como uma segunda biometria.
       */
      substituir?: boolean;
    }, opcoes?: { timeoutMs?: number }) =>
      apiRequest<{
        id_adm_colaborador_facial: number;
        jaExistia: boolean;
        /** A face existente foi reescrita com a foto enviada agora. */
        atualizada: boolean;
        vinculado: boolean;
        precisaFoto: boolean;
        /** Vínculos criados agora nos OUTROS coletores do posto da pessoa. */
        propagados?: number;
        /**
         * Em quantos coletores a pessoa vale depois desta chamada, este incluído.
         * Ausente num t-credentials anterior à propagação.
         */
        coletores?: number;
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/cadastrarFace",
        method: "POST",
        body: payload,
        hashOverride: payload.hash,
        timeoutMs: opcoes?.timeoutMs ?? 30000,
      }),

    /**
     * A versão publicada do app do coletor, por plataforma
     * (`VERSAO_TIRVUTAB_ANDROID` / `VERSAO_TIRVUTAB_IOS` na base central), e as
     * versões de atualização obrigatória (`TIRVU_TAB_VERSAO_OBRIGATORIA`).
     *
     * Não depende do tenant: a versão é a mesma para todo mundo, e o aviso de
     * atualização vale também para o tablet ainda não vinculado.
     */
    versaoApp: async () =>
      apiRequest<{
        android: string;
        ios: string;
        /** Ausente num t-credentials anterior à atualização obrigatória. */
        obrigatorias?: string[];
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/versaoApp",
        method: "GET",
        timeoutMs: 10000,
      }),

    /**
     * Tira a pessoa da galeria DESTE aparelho. A face global fica intacta.
     *
     * É de propósito mais branda que a exclusão antiga: apagar a face tiraria a
     * pessoa de TODOS os coletores da empresa por causa de um problema num só.
     * Apagar a face de verdade é decisão do TirvuAdm, que enxerga onde ela está
     * sendo usada.
     */
    /**
     * As REGRAS de ponto de quem bate neste coletor — jornada, configuração dos postos,
     * lançamentos operacionais e demissão —, com resposta CONDICIONAL por versão.
     *
     * É o que deixa as travas da batida (services/PontoRegras.ts) valerem offline: a
     * batida sai pelo T-ARC, que não devolve veredito, então o coletor valida antes.
     */
    regrasPonto: async (hash: string, idTab: number, versao: string) =>
      apiRequest<{
        versao: string;
        semMudanca: boolean;
        pessoas?: import("./PontoRegras").PessoaRegra[];
        jornadas?: Record<string, import("./PontoRegras").JornadaRegra>;
        postos?: Record<string, import("./PontoRegras").PostoRegra>;
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/regrasPonto",
        method: "POST",
        body: { hash, idTab, versao },
        hashOverride: hash,
        timeoutMs: 60000,
      }),

    /**
     * As batidas das últimas horas de quem bate neste coletor, feitas em QUALQUER lugar
     * (este coletor, outro, o app) — reais e edições do gestor. Validam a batida seguinte
     * e confirmam que a batida enviada chegou ao banco.
     */
    ultimosPontos: async (hash: string, idTab: number, horas: number) =>
      apiRequest<{
        horas: number;
        pontos: {
          id_adm_colaborador: number;
          id_rh_ponto: number;
          id_rh_ponto_tipo: number;
          data_log: string;
          data_competencia: string;
          editado: boolean;
        }[];
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/ultimosPontos",
        method: "POST",
        body: { hash, idTab, horas },
        hashOverride: hash,
        timeoutMs: 45000,
      }),

    /**
     * O DESFECHO das batidas deste coletor, decidido pelo T-Consumer depois do "ok" do T-ARC:
     * gravado, duplicado, jornada_completa, conflito ou nao_gravado, com o motivo.
     *
     * É o que permite ao coletor RECUSAR, e não só confirmar: antes, a batida que o servidor
     * descartava ficava "enviada" para sempre e era podada em 72h, com a foto.
     */
    desfechoPontos: async (hash: string, idTab: number, horas = 72) =>
      apiRequest<{
        horas: number;
        semTabela?: boolean;
        desfechos: {
          id_adm_colaborador: number;
          data_log: string;
          chave: string;
          status: string;
          motivo: string;
          id_rh_ponto: number;
          via_cpf: boolean;
          processado_em: string;
        }[];
      }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/desfechoPontos",
        method: "POST",
        body: { hash, idTab, horas },
        hashOverride: hash,
        timeoutMs: 20000,
      }),

    desvincularFace: async (hash: string, idTab: number, idColaborador: number) =>
      apiRequest<{ removidos: number }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/desvincularFace",
        method: "POST",
        body: { hash, idTab, idColaborador },
        hashOverride: hash,
        timeoutMs: 15000,
      }),
  },

  /**
   * O coletor como TERMINAL de posto: eventos para a central (pânico, ocorrência, energia,
   * biometria recusada), o sinal de vida e o checklist depois da batida.
   *
   * Tudo no t-credentials, escopado pelo `hash` + TAB (o servidor confere que o TAB existe
   * no tenant). Toda chamada leva o hash DA AÇÃO (`hashOverride`), não o da sessão: um
   * evento que esperou na fila pertence ao Tirvu ID de quando aconteceu.
   */
  terminal: {
    evento: (payload: {
      hash: string;
      idTab: number;
      tab: string;
      tipo: TipoEventoTerminal;
      /** uuid gerado no aparelho — idempotência do reenvio. */
      chave: string;
      /** "YYYY-MM-DD HH:mm:ss", hora do aparelho. */
      dataEvento: string;
      idCliente?: number;
      texto?: string | null;
      nome?: string | null;
      idColaborador?: number;
      latitude?: string | null;
      longitude?: string | null;
      bateria?: number | null;
    }) =>
      apiRequest<{ ok: boolean; id: number; duplicado?: boolean }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/evento",
        method: "POST",
        body: payload,
        hashOverride: payload.hash,
        timeoutMs: 15000,
      }),

    sinal: (payload: {
      hash: string;
      idTab: number;
      tab: string;
      bateria: number | null;
      carregando: "S" | "N" | null;
      dataEvento: string;
    }) =>
      apiRequest<{ ok: boolean }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/sinal",
        method: "POST",
        body: payload,
        hashOverride: payload.hash,
        // Curto: é um sinal a cada minuto, e o próximo substitui este.
        timeoutMs: 8000,
      }),

    // Os checklists do REGISTRO DE PONTO de quem bateu (gatilho "Ponto eletrônico" + público-alvo,
    // a mesma regra do app), pelo tipo da batida (id_rh_ponto_tipo 1..4).
    checklistTerminal: (hash: string, idTab: number, tab: string, idColaborador: number, tipoPonto: number) =>
      apiRequest<{ checklist: any | null; checklists?: any[] }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/checklistTerminal",
        method: "POST",
        body: { hash, idTab, tab, idColaborador, tipoPonto },
        hashOverride: hash,
        timeoutMs: 15000,
      }),

    salvarChecklist: (payload: {
      hash: string;
      idTab: number;
      tab: string;
      checklistId: number;
      idColaborador: number;
      idCliente: number;
      tempoInicio: string;
      dataEvento: string;
      latitude: string | null;
      longitude: string | null;
      chave: string;
      respostas: { perguntaId: number; resposta: string }[];
    }) =>
      apiRequest<{ ok: boolean; idInspecao: number; duplicado?: boolean }>({
        baseUrl: Environment.T_CREDENTIALS,
        path: "Tab/salvarChecklist",
        method: "POST",
        body: payload,
        hashOverride: payload.hash,
        timeoutMs: 20000,
      }),

    /**
     * Foto/vídeo (já carimbado) de uma pergunta do checklist → storage do tenant. O corpo é o
     * ARQUIVO cru, lido do disco pelo nativo (nada de base64 no JS: o vídeo de 30 s tem ~6 MB).
     * Devolve `{ url }`, que vai como a resposta da pergunta no `salvarChecklist`.
     * Mesma régua do `apiRequest`: rede/5xx/proxy = offline (fila); 4xx com `mensagem` = recusa.
     */
    uploadChecklist: async (p: {
      hash: string;
      idTab: number;
      tab: string;
      checklistId: number;
      idColaborador: number;
      perguntaId: number;
      uri: string;
      tipo: "foto" | "video" | "audio" | "assinatura";
    }) => {
      const query = {
        idTab: p.idTab || undefined,
        tab: p.tab || undefined,
        checklistId: p.checklistId,
        idColaborador: p.idColaborador,
        perguntaId: p.perguntaId,
      };
      const contentType =
        p.tipo === "foto"
          ? "image/jpeg"
          : p.tipo === "assinatura"
            ? "image/png"
            : p.tipo === "audio"
            ? "audio/mp4"
            : /\.webm$/i.test(p.uri)
              ? "video/webm"
              : "video/mp4";
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": contentType,
        Hash: String(p.hash ?? "").trim(),
        ...(Application.nativeApplicationVersion
          ? { "X-TirvuTab-Versao": Application.nativeApplicationVersion }
          : {}),
      };
      const timeoutMs = p.tipo === "foto" || p.tipo === "assinatura" ? 45000 : 180000;
      let ultima = ApiReturn(false, [TC("Falha ao conectar com a API")], null, true);

      for (const base of basesParaTentar(Environment.T_CREDENTIALS)) {
        const url = buildUrl("Tab/uploadChecklist", query, base);
        const tarefa = FileSystemLegacy.createUploadTask(url, p.uri, {
          httpMethod: "POST",
          uploadType: FileSystemLegacy.FileSystemUploadType.BINARY_CONTENT,
          headers,
        });
        const relogio = setTimeout(() => {
          tarefa.cancelAsync().catch(() => {});
        }, timeoutMs);
        let resposta: Awaited<ReturnType<typeof tarefa.uploadAsync>> | null = null;
        let falha: string | null = null;
        try {
          resposta = await tarefa.uploadAsync();
        } catch (e: any) {
          falha = e?.message || TC("Falha ao enviar o arquivo");
        } finally {
          clearTimeout(relogio);
        }
        if (!resposta) {
          ultima = ApiReturn(false, [falha ?? TC("Tempo de envio esgotado")], null, true);
          if (base) seletorTCredentials.registrarFalha(new URL(base).origin + "/");
          continue;
        }
        RelogioServidor.observarResposta(
          (resposta.headers as any)?.Date ?? (resposta.headers as any)?.date ?? null,
        );
        const corpo = tryParseJson(String(resposta.body ?? ""));
        const status = resposta.status;
        if (status >= 200 && status < 300 && corpo && typeof corpo === "object") {
          if (base) seletorTCredentials.registrarSucesso(new URL(base).origin + "/");
          return ApiReturn(true, null, corpo as { ok: boolean; url: string; tipo: string; bytes: number });
        }
        // Erro que é da NOSSA API (JSON com `mensagem`) e não é transitório = recusa.
        const daApi = !!corpo && typeof corpo === "object" && "mensagem" in (corpo as any);
        const transitorio = [408, 429, 500, 502, 503, 504].includes(status);
        ultima = ApiReturn(
          false,
          extractErrors(corpo, `Falha no envio do arquivo (${status})`),
          corpo,
          !daApi || transitorio,
        );
        if (daApi && !transitorio) {
          if (base) seletorTCredentials.registrarSucesso(new URL(base).origin + "/");
          return ultima;
        }
        if (base) seletorTCredentials.registrarFalha(new URL(base).origin + "/");
      }
      return ultima;
    },
  },

  /**
   * O que sobrou das rotas `Facial/*` do host do Tab.
   *
   * `listaBiometrias` (recorte por POSTO), `CadastraFace` e `ExcluirFace` saíram
   * daqui: com a face única e global, elas fariam a coisa errada — a primeira
   * devolveria a galeria do posto e não a do aparelho, e as outras duas criariam
   * ou apagariam face sem tocar no vínculo. Os substitutos estão em `Api.tab`.
   *
   * As duas que ficam são de LINHA, não de posto: endereçam uma biometria pelo
   * `id_adm_colaborador_facial` e seguem valendo no modelo novo.
   */
  facial: {
    /** URL da foto de uma biometria — baixada com o header `Hash` (ver FaceGaleria). */
    urlFoto: (codigoFacial: number | string) =>
      buildUrl("Facial/foto", { CodigoFacial: codigoFacial }),

    /**
     * Regrava o descritor de uma biometria SEM reenviar a foto.
     *
     * É a rota que o tab web já usa (`_resolverDescritor` em `deteccao-facial-tab.js`)
     * quando encontra uma biometria cujo descritor é de um motor antigo: recalcula
     * localmente e devolve o resultado.
     *
     * Para o coletor ela é o que torna a galeria de milhares viável. Cada biometria
     * legada é reprocessada **uma vez pela frota inteira** em vez de uma vez por
     * tablet — o primeiro aparelho que encontrar a pendência paga o custo, e todos os
     * outros já recebem o descritor pronto na próxima `listaBiometrias`.
     */
    atualizarDescritor: async (
      idAdmColaboradorFacial: number,
      descritor: string,
    ) =>
      apiRequest({
        path: "Facial/atualizarDescritor",
        method: "POST",
        body: {
          id_adm_colaborador_facial: idAdmColaboradorFacial,
          descritor,
        },
        timeoutMs: 20000,
      }),
  },

  /**
   * A BATIDA do coletor — sempre pelo T-ARC, nunca pelo host do Tab.
   *
   * `TabPonto/registrar` sobe a foto, publica numa fila do coletor e responde
   * `{ enfileirado: true }`: não há veredito aqui. Tipo e competência são decididos no
   * T-Consumer; as travas de horário já rodaram no coletor (services/PontoRegras.ts)
   * antes de a batida existir. A resposta só separa três destinos:
   *  - 200 → aceita, saiu do aparelho;
   *  - `offline` (rede, timeout, 5xx) → continua na fila e tenta de novo;
   *  - 4xx → recusada pelo servidor (Tirvu ID ou TAB inválido, horário absurdo), exceto
   *    409: batida de outro Tirvu ID, que fica RETIDA até a sessão dele voltar.
   */
  tabPonto: {
    registrar: async (payload: {
      id_adm_colaborador: number;
      id_adm_cliente: number;
      id_adm_empresa: number;
      id_adm_cliente_tab: number;
      tab: string;
      /** Instante do evento, "YYYY-MM-DD HH:mm:ss" — é também a chave de idempotência. */
      data_log: string;
      latitude: string;
      longitude: string;
      /** `data:image/jpeg;base64,...` ou "" — o T-ARC sobe e publica só o link. */
      foto: string;
      expressao: string;
      registra_almoco: string;
      /** Tenant dono da batida, carimbado quando ela aconteceu. */
      hash: string;
      /** Id local da batida — rastreio nos logs do servidor. */
      chave: string;
      hora_confiavel: string;
      fonte_hora: string;
      divergencia_seg: string;
      utc_offset_min: string;
      /**
       * "S" = a pessoa foi identificada pelo CPF digitado, não pelo rosto. O T-ARC exige foto
       * nessa batida e o T-Consumer grava a marca no desfecho, para o RH auditar.
       */
      via_cpf?: string;
      /**
       * Escala de ciclo: "E" = a pessoa tocou ENTRADA, "S" = SAÍDA. Ausente = não perguntado. O
       * T-Consumer decide a competência com a resposta (a noite é o espelho do dia no 4x4/7x7).
       */
      sentido?: string;
    }) =>
      apiRequest<{ enfileirado?: boolean; fila?: string; chave?: string }>({
        baseUrl: Environment.T_ARC,
        path: "TabPonto/registrar",
        method: "POST",
        body: payload,
        // A foto vai junto e o T-ARC só responde depois de subi-la para o storage.
        timeoutMs: 45000,
      }),
  },
};

/**
 * A sessão gravada no aparelho, lida direto do storage. Para quem roda fora da árvore
 * React — o dreno da fila precisa do TAB vinculado para autenticar batidas antigas, que
 * foram enfileiradas antes de a batida carregar o próprio TAB. Em tela, a fonte é o
 * `TabAuthContext`.
 */
export const lerSessaoSalva = async (): Promise<TabSession | null> => {
  try {
    const raw = await AsyncStorage.getItem(TAB_SESSION_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as TabSession) : null;
  } catch {
    return null;
  }
};

export default Api;
