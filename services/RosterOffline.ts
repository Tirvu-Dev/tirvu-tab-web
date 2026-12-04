import Api from "./Api";
import { FaceGaleria, type ColaboradorCadastro } from "./FaceGaleria";
import { readJSONFile, writeJSONFile } from "./FileStorage";
import { ymd } from "./PontoRegras";
import { RegrasPonto } from "./RegrasPonto";
import { RelogioServidor } from "./RelogioServidor";
import { SyncService } from "./Sync";

/**
 * A lista de colaboradores dos postos que ESTE coletor atende, guardada em disco
 * para o autocadastro funcionar sem internet.
 *
 * ── Por que existe ──────────────────────────────────────────────────────────
 * O autocadastro confere três coisas antes de abrir a câmera: o CPF existe na
 * empresa, a lotação está entre os postos do coletor e o cadastro está ativo.
 * Todas vinham de uma consulta ao servidor na hora — e sem rede não havia o que
 * consultar. Quem chegava num posto sem internet não conseguia se cadastrar e,
 * por consequência, não conseguia bater ponto, que é justamente o cenário em que
 * o coletor offline-first mais precisa funcionar.
 *
 * Com a lista baixada na última conexão, as mesmas três conferências acontecem
 * contra o disco.
 *
 * ── O que ela NÃO é ─────────────────────────────────────────────────────────
 * Fonte de verdade. Online, o autocadastro continua perguntando ao servidor e só
 * cai para cá quando a rede não responde. A lista pode estar até TTL_MS velha: um
 * desligado nas últimas horas ainda aparece ativo aqui. É o preço de cadastrar
 * sem rede, e ele é pequeno — a batida em si é validada de novo pelo servidor
 * quando a fila drenar.
 *
 * ── Recorte por posto, e não pelo tenant ────────────────────────────────────
 * Guardar só os postos permitidos reduz o que fica exposto num aparelho de
 * parede (nome e CPF de quem não trabalha ali não têm por que estar nele) e
 * garante que a lista não seja cortada pelo teto de 3000 pessoas por tenant do
 * `listarColaboradores`, que numa empresa grande esconderia metade do posto.
 */

const ARQUIVO = "roster_offline.json";

/** Formato do arquivo. Mudou o formato, a lista antiga é descartada e rebaixada. */
const VERSAO = 1;

/**
 * De quanto em quanto tempo a lista é rebaixada mesmo sem mudança de postos.
 *
 * Seis horas equilibram duas coisas que puxam para lados opostos: frescor (quem
 * foi admitido de manhã precisa conseguir se cadastrar offline à tarde) e peso
 * (um posto grande tem milhares de linhas, e o tique da galeria roda a cada 10 a
 * 60 minutos — rebaixar em todo tique seria o mesmo erro da galeria antes do
 * delta).
 */
const TTL_MS = 6 * 60 * 60 * 1000;

type Estado = {
  versao: number;
  idTab: number;
  /** Ids dos postos, ordenados — muda quando o TirvuAdm troca a seleção. */
  chavePostos: string;
  baixadoEm: number;
  /** O servidor cortou a resposta pelo teto: a lista está incompleta. */
  truncado: boolean;
  linhas: ColaboradorCadastro[];
};

/** Uma linha como vem do `Tab/listarColaboradores` recortado por posto. */
type LinhaDoServidor = {
  id_adm_colaborador: number;
  id_adm_cliente: number;
  id_adm_empresa: number;
  nome: string;
  cpf: string;
  ativo_inativo: string;
  registra_ponto?: string;
  posto: string;
};

let estado: Estado | null = null;
let carregado = false;
let atualizando: Promise<boolean> | null = null;

const soDigitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");

const chaveDe = (ids: number[]) =>
  [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .sort((a, b) => a - b)
    .join(",");

export const RosterOffline = {
  /** Sobe a lista do disco. Idempotente — chamar de novo não relê. */
  carregar: async (): Promise<void> => {
    if (carregado) return;
    carregado = true;
    try {
      const salvo = (await readJSONFile(ARQUIVO)) as Estado | null;
      if (
        salvo &&
        salvo.versao === VERSAO &&
        Array.isArray(salvo.linhas) &&
        Number(salvo.idTab) > 0
      ) {
        estado = salvo;
      }
    } catch {
      // Arquivo ilegível: fica sem lista até o próximo tique online rebaixar.
    }
  },

  /**
   * A lista em disco serve para ESTE aparelho com ESTES postos?
   *
   * As duas condições importam. Revincular o tablet a outro TAB, ou o TirvuAdm
   * trocar os postos dele, deixaria uma lista que confere lotação contra postos
   * que o coletor não atende mais — o autocadastro offline aceitaria gente do
   * lugar errado.
   */
  disponivelPara: (idTab: number, idsPostos: number[]): boolean =>
    !!estado &&
    estado.idTab === idTab &&
    estado.chavePostos === chaveDe(idsPostos) &&
    estado.linhas.length > 0,

  /**
   * As linhas de cadastro de um CPF — uma por lotação —, OU nada se a lista não
   * for deste aparelho e destes postos. Devolver linhas de uma lista alheia seria
   * pior do que devolver vazio: a conferência de lotação passaria a mentir.
   */
  buscarPorCpf: (
    digitos: string,
    idTab: number,
    idsPostos: number[],
  ): ColaboradorCadastro[] => {
    if (!RosterOffline.disponivelPara(idTab, idsPostos)) return [];
    const alvo = soDigitos(digitos);
    return estado!.linhas.filter((l) => soDigitos(l.cpf) === alvo);
  },

  /**
   * Id → nome de quem está na lista deste aparelho. Vazio se a lista é de outro TAB (os ids
   * colidem entre bancos: nome de lista alheia seria o nome de outra pessoa).
   *
   * Usado pelo livro de ocorrências para dar nome às batidas do servidor de quem não está na
   * galeria (bateu por CPF).
   */
  nomesPorId: async (idTab: number): Promise<Map<number, string>> => {
    await RosterOffline.carregar();
    const nomes = new Map<number, string>();
    if (!estado || estado.idTab !== idTab) return nomes;
    for (const l of estado.linhas) {
      const id = Number(l.id_adm_colaborador) || 0;
      const nome = String(l.nome ?? "").trim();
      if (id > 0 && nome && !nomes.has(id)) nomes.set(id, nome);
    }
    return nomes;
  },

  info: () => ({
    total: estado?.linhas.length ?? 0,
    baixadoEm: estado?.baixadoEm ?? 0,
    truncado: estado?.truncado ?? false,
    idTab: estado?.idTab ?? 0,
  }),

  /**
   * Rebaixa a lista se ela estiver velha ou for de outro aparelho/postos.
   *
   * Chamada no tique da galeria, SEM await por quem chama: é trabalho de fundo, e
   * a sincronização das biometrias não pode ficar esperando uma lista que só é
   * usada quando alguém se cadastra sem rede.
   *
   * Falha de rede mantém a lista anterior intacta. Sobrescrever com vazio por
   * causa de uma queda apagaria justamente o que o modo offline precisa.
   */
  atualizar: async (
    hash: string,
    idTab: number,
    idsPostos: number[],
    opcoes?: { forcar?: boolean },
  ): Promise<boolean> => {
    const chave = chaveDe(idsPostos);
    if (!hash || !(idTab > 0) || !chave) return false;

    await RosterOffline.carregar();

    const fresca =
      !!estado &&
      estado.idTab === idTab &&
      estado.chavePostos === chave &&
      Date.now() - estado.baixadoEm < TTL_MS;
    if (fresca && !opcoes?.forcar) return true;

    // Dois tiques cruzados (foco do app + intervalo) baixariam a lista duas vezes.
    if (atualizando) return atualizando;

    atualizando = (async () => {
      try {
        const ids = chave.split(",").map(Number);
        const resposta = await Api.tab.listarColaboradores(hash, 0, "", "", {
          idsClientes: ids,
          timeoutMs: 60000,
        });

        const brutos: LinhaDoServidor[] | undefined = resposta.success
          ? resposta.done?.colaboradores
          : undefined;
        if (!Array.isArray(brutos)) {
          return RosterOffline.disponivelPara(idTab, ids);
        }

        /* Filtra de novo AQUI, mesmo com o servidor já filtrando.
           Um t-credentials anterior a esta mudança ignora `idsClientes` e devolve o
           tenant inteiro. Sem este filtro, a lista guardada teria gente de postos
           que o coletor não atende, e a conferência de lotação offline deixaria de
           conferir. Com ele, servidor novo e antigo produzem a mesma lista — o antigo
           só pode vir incompleta, e o `truncado` diz quando. */
        const permitidos = new Set(ids);
        const linhas: ColaboradorCadastro[] = brutos
          .filter((c) => permitidos.has(Number(c.id_adm_cliente)))
          .map((c) => ({
            id_adm_colaborador: Number(c.id_adm_colaborador) || 0,
            id_adm_cliente: Number(c.id_adm_cliente) || 0,
            id_adm_empresa: Number(c.id_adm_empresa) || 0,
            nome: String(c.nome ?? ""),
            cpf: String(c.cpf ?? ""),
            // Matrícula e cargo não entram: o autocadastro não usa, e é dado de
            // terceiro a menos parado num aparelho de parede.
            matricula: "",
            cargo: "",
            ativo_inativo: String(c.ativo_inativo ?? "A"),
            registra_ponto: c.registra_ponto === "N" ? "N" : "S",
            posto: String(c.posto ?? ""),
          }))
          .filter((c) => c.id_adm_colaborador > 0);

        estado = {
          versao: VERSAO,
          idTab,
          chavePostos: chave,
          baixadoEm: Date.now(),
          truncado: !!resposta.done?.truncado,
          linhas,
        };
        await writeJSONFile(ARQUIVO, estado);

        if (estado.truncado) {
          console.warn(
            `[RosterOffline] Lista cortada pelo teto do servidor (${linhas.length} ` +
              `linhas nos postos permitidos). O cadastro offline pode não achar todo mundo.`,
          );
        }
        return true;
      } catch (e) {
        console.warn("[RosterOffline] Falha ao atualizar a lista:", e);
        return RosterOffline.disponivelPara(idTab, idsPostos);
      } finally {
        atualizando = null;
      }
    })();

    return atualizando;
  },

  limpar: async (): Promise<void> => {
    estado = null;
    await writeJSONFile(ARQUIVO, {}).catch(() => {});
  },
};

// ── Identificação por CPF (autocadastro e ponto por CPF) ─────────────────────
//
// As duas telas que partem de um CPF digitado faziam a mesma busca de jeitos
// diferentes, e cada diferença virou defeito de campo (27/09/2026):
//
//  - o PontoPorCpf perguntava SÓ ao servidor (e à lista `FaceGaleria.cadastro`,
//    que só existe depois que o fiscal abre o painel e some a cada reinício):
//    sem internet ninguém batia ponto por CPF, justamente o cenário em que o
//    coletor offline-first mais precisa funcionar;
//  - o AutoCadastro usava `linhas[0]` — o 1º contrato do CPF em QUALQUER posto —
//    na sondagem e na contagem de biometrias, e o contrato do posto deste coletor
//    só na câmera. A sondagem vinculava ao aparelho o contrato errado, e o ponto
//    passava a cair em outro cadastro ou outro posto;
//  - as duas recusavam `ativo_inativo = 'I'` mesmo com demissão futura, que a
//    galeria e o /iniciar aceitam (quem foi desligado com data continua batendo
//    até a demissão).
//
// Por isso a busca, a escolha do contrato e a regra de situação moram aqui, uma
// vez, e as duas telas só decidem o que MOSTRAR.

/** De onde vieram as linhas de um CPF. */
export type OrigemCpf = "galeria" | "servidor" | "roster";

export type BuscaCpf = {
  linhas: ColaboradorCadastro[];
  origem: OrigemCpf;
  /**
   * Sem servidor e sem lista deste aparelho: não havia contra o que conferir. É
   * diferente de "não achei" — dizer "CPF não cadastrado" aqui seria mentir.
   */
  semLista: boolean;
};

/**
 * Timeout da consulta ao servidor. Curto de propósito: a consulta por CPF
 * responde em menos de meio segundo, e se ela pendurar existe para onde cair (a
 * lista em disco). É POR RÉPLICA: com a contingência do t-credentials o pior
 * caso é o dobro, com a pessoa parada na frente do coletor.
 */
const TIMEOUT_CPF_MS = 6000;

export const CadastroPorCpf = {
  /**
   * As linhas de cadastro de um CPF — uma por contrato/lotação.
   *
   * Ordem das fontes:
   *
   *  1. **a galeria deste coletor** (`galeriaPrimeiro`): é local, funciona sem
   *     rede e é exatamente a população que o reconhecimento facial aceita aqui
   *     (o servidor já aplicou a regra de situação ao montá-la). Quem o coletor
   *     reconheceria pelo rosto também bate pelo CPF, inclusive quem está aqui
   *     por vínculo sem ser lotado num dos postos;
   *  2. **o servidor**, só se o teste de conexão disser que há rede, com timeout
   *     curto. Recusa DO SERVIDOR (hash inválido, tenant) é resposta, não falta de
   *     rede: vira exceção, porque cair para o disco esconderia erro de
   *     configuração;
   *  3. **a lista em disco dos postos** (`RosterOffline`), que só responde se for
   *     DESTE aparelho com ESTES postos.
   *
   * Nunca `FaceGaleria.cadastro`: aquela lista só é carregada pelo painel do
   * fiscal, pode ter horas de idade e vem cortada no teto do servidor — um CPF
   * com dois contratos podia aparecer com um só.
   */
  buscar: async (opcoes: {
    digitos: string;
    hash: string;
    idTab: number;
    idsPostos: number[];
    galeriaPrimeiro: boolean;
  }): Promise<BuscaCpf> => {
    const alvo = soDigitos(opcoes.digitos);
    const bate = (cpf: unknown) => soDigitos(cpf) === alvo;

    if (opcoes.galeriaPrimeiro) {
      const naGaleria = FaceGaleria.pessoas.filter((p) => bate(p.cpf));
      if (naGaleria.length > 0) {
        return {
          origem: "galeria",
          semLista: false,
          linhas: naGaleria.map((p) => ({
            id_adm_colaborador: Number(p.id_adm_colaborador) || 0,
            id_adm_cliente: Number(p.id_adm_cliente) || 0,
            id_adm_empresa: Number(p.id_adm_empresa) || 0,
            nome: String(p.nome ?? ""),
            cpf: String(p.cpf ?? ""),
            matricula: "",
            cargo: "",
            // Estar na galeria JÁ é a regra de situação cumprida: o servidor só
            // põe nela quem está ativo ou tem demissão de ontem em diante.
            ativo_inativo: "A",
            registra_ponto: p.registra_ponto ?? "S",
            // A galeria não traz o nome do posto; a tela resolve pelo id.
            posto: "",
          })),
        };
      }
    }

    const online = await SyncService.checkInternet().catch(() => false);
    if (online) {
      const resposta = await Api.tab.listarColaboradores(
        opcoes.hash,
        0,
        "",
        alvo,
        { timeoutMs: TIMEOUT_CPF_MS },
      );
      if (resposta.success) {
        const linhas: ColaboradorCadastro[] = resposta.done?.colaboradores ?? [];
        return {
          origem: "servidor",
          semLista: false,
          linhas: linhas.filter((p) => bate(p.cpf)),
        };
      }
      if (!resposta.offline) throw new Error(resposta.erros?.[0] ?? "falha");
      // A rede caiu entre o teste de conexão e a consulta: segue para o disco.
    }

    await RosterOffline.carregar();
    return {
      origem: "roster",
      semLista: !RosterOffline.disponivelPara(opcoes.idTab, opcoes.idsPostos),
      linhas: RosterOffline.buscarPorCpf(alvo, opcoes.idTab, opcoes.idsPostos),
    };
  },

  /**
   * Os contratos do CPF que ESTE coletor atende, do preferido para o último.
   *
   * Permitido = lotação entre os postos do coletor. Da galeria, todos: quem está
   * nela é reconhecido aqui pelo rosto, lotado ou não (vínculo, rodízio).
   *
   * Preferência, nesta ordem:
   *  1. o contrato que está na galeria deste coletor — é o que o reconhecimento
   *     conhece e o que tem a face vinculada aqui;
   *  2. lotação num dos postos (só desempata dentro da galeria);
   *  3. ativo antes de inativo;
   *  4. o mais recente: maior `id_adm_colaborador` (o contrato novo nasce com id
   *     maior; a lista do servidor não traz data de admissão).
   *
   * Mais de um na lista é caso de CONFIRMAR com a pessoa (nome + posto), não de
   * escolher calado: é o contrato em que o ponto e a face vão cair.
   */
  permitidos: (
    linhas: ColaboradorCadastro[],
    idsPostos: Set<number>,
    origem: OrigemCpf,
  ): ColaboradorCadastro[] => {
    const lotado = (p: ColaboradorCadastro) => idsPostos.has(Number(p.id_adm_cliente));
    const naGaleria = (p: ColaboradorCadastro) =>
      FaceGaleria.porId(Number(p.id_adm_colaborador)) != null;
    const ativo = (p: ColaboradorCadastro) =>
      !p.ativo_inativo || p.ativo_inativo === "A";

    const candidatos = origem === "galeria" ? [...linhas] : linhas.filter(lotado);
    // Um contrato por id: a mesma pessoa não pode aparecer duas vezes na escolha.
    const unicos = [
      ...new Map(candidatos.map((p) => [Number(p.id_adm_colaborador), p])).values(),
    ].filter((p) => Number(p.id_adm_colaborador) > 0);

    const peso = (v: boolean) => (v ? 0 : 1);
    return unicos.sort(
      (a, b) =>
        peso(naGaleria(a)) - peso(naGaleria(b)) ||
        peso(lotado(a)) - peso(lotado(b)) ||
        peso(ativo(a)) - peso(ativo(b)) ||
        Number(b.id_adm_colaborador) - Number(a.id_adm_colaborador),
    );
  },

  /**
   * A situação do cadastro deixa bater ponto? A MESMA regra da galeria no
   * servidor: ativo, OU inativo com demissão de ontem em diante (quem foi
   * desligado com data continua batendo até a demissão — regra do /iniciar).
   *
   * - Está na galeria deste coletor: sim — o servidor já aplicou a regra.
   * - Ativo (ou sem o campo, cadastro antigo): sim.
   * - Inativo: a lista de colaboradores não traz a data de demissão; ela vem nas
   *   REGRAS de ponto deste coletor (`RegrasPonto`, em disco, funciona offline),
   *   cuja população inclui os lotados dos postos. Sem a data, é recusa — o
   *   comportamento de antes.
   */
  situacaoPermite: async (
    linha: ColaboradorCadastro,
    hash: string,
    idTab: number,
  ): Promise<boolean> => {
    const id = Number(linha.id_adm_colaborador) || 0;
    if (FaceGaleria.porId(id)) return true;
    if (!linha.ativo_inativo || linha.ativo_inativo === "A") return true;

    await RegrasPonto.carregar().catch(() => {});
    const demissao = RegrasPonto.contexto(id, hash, idTab)?.pessoa.data_demissao ?? "";
    if (!/^\d{4}-\d{2}-\d{2}/.test(demissao)) return false;
    // "ontem" pelo mesmo relógio que carimba a batida (o do aparelho).
    const ontem = RelogioServidor.agora();
    ontem.setDate(ontem.getDate() - 1);
    return demissao.slice(0, 10) >= ymd(ontem);
  },
};
