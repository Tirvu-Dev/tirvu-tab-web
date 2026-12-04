import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Battery from "expo-battery";
import Api, {
  lerSessaoSalva,
  type RecursosTerminal,
  type TabSession,
  type TipoEventoTerminal,
} from "./Api";
import { FaceGaleria } from "./FaceGaleria";
import {
  apagarMidias,
  comRespostasDasMidias,
  subirMidias,
  type MidiaResposta,
} from "./MidiaChecklist";
import { MODO_SO_RECONHECIMENTO } from "./ModoTeste";
import { RegrasPonto } from "./RegrasPonto";
import { RelogioServidor } from "./RelogioServidor";
import { RosterOffline } from "./RosterOffline";
import { SyncService } from "./Sync";
import { TC } from "@/utils/i18n";

/**
 * ── O coletor como TERMINAL de posto ─────────────────────────────────────────
 *
 * Botão de pânico, livro de ocorrências, checklist depois da batida, sinal de vida, energia
 * (tirou/voltou da tomada) e biometria recusada. Tudo vai para o t-credentials
 * (`Tab/evento`, `Tab/sinal`, `Tab/salvarChecklist`) e o TirvuAdm mostra para a central.
 *
 * ⚠️ TUDO depende dos recursos do coletor (TirvuAdm). Sem nenhum ligado, nada daqui roda —
 * nem o sinal, nem a energia, nem a biometria recusada: o coletor fica exatamente como era
 * antes. Ligar qualquer um deles é o que põe o tablet no monitoramento da central.
 *
 * ⚠️ A batida tem prioridade: o que não sai na hora vai para a MESMA fila offline das
 * batidas, com tipo próprio, e sai pelo dreno do terminal, que só roda depois do das
 * batidas (`SyncService.processarFilaTerminal`).
 */

const SINAL_MS = 60 * 1000;
/** No máximo um BIOMETRIA_RECUSADA por minuto por tablet. */
const BIOMETRIA_RECUSADA_MS = 60 * 1000;
const CHAVE_CACHE_CHECKLIST = "@TirvuTab:checklist_terminal";

export type ResultadoEnvio = {
  /** Chegou ao servidor agora. */
  enviado: boolean;
  /** Ficou na fila do aparelho e sobe quando a rede voltar. */
  pendente: boolean;
  /** Recusado pelo servidor (não vai ser reenviado). */
  erro?: string | null;
};

/** Algum recurso de terminal ligado? É o que põe o tablet no monitoramento. (O checklist da
 *  batida não conta: ele vem do cadastro do checklist, não do coletor.) */
export const terminalAtivo = (recursos?: RecursosTerminal | null): boolean =>
  !!recursos && (recursos.botaoPanico || recursos.livroOcorrencia);

/** "YYYY-MM-DD HH:mm:ss" na hora do aparelho (a mesma que carimba a batida). */
export const dataHoraTerminal = (d: Date = RelogioServidor.agora()): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
};

/** uuid v4 (só para idempotência do reenvio; não precisa de criptografia). */
export const novaChave = (): string =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });

/** Nível da bateria 0..100, ou null quando o aparelho não informa. */
const nivelBateria = async (): Promise<number | null> => {
  try {
    const n = await Battery.getBatteryLevelAsync();
    return n >= 0 ? Math.round(n * 100) : null;
  } catch {
    return null;
  }
};

/** Na tomada ('S'), fora ('N') ou não sei (null). */
const carregandoDe = (estado: Battery.BatteryState): "S" | "N" | null =>
  estado === Battery.BatteryState.CHARGING || estado === Battery.BatteryState.FULL
    ? "S"
    : estado === Battery.BatteryState.UNPLUGGED
      ? "N"
      : null;

const estadoCarga = async (): Promise<"S" | "N" | null> => {
  try {
    return carregandoDe(await Battery.getBatteryStateAsync());
  } catch {
    return null;
  }
};

/** O posto do terminal: o de registro do vínculo, senão o primeiro permitido. 0 = não sei. */
export const postoDaSessao = (sessao?: TabSession | null): number =>
  Number(sessao?.id_adm_cliente) ||
  Number(Array.isArray(sessao?.postos) ? sessao!.postos![0]?.id_adm_cliente : 0) ||
  0;

/** Uma pessoa que bateu ponto no terminal: o que o livro de ocorrências lista. */
export type PessoaDoTerminal = {
  /** 0 = registro sem id (não acontece hoje; a ocorrência vai só com o nome). */
  idColaborador: number;
  nome: string;
  /** Instante (ms) da batida mais recente dela na janela. */
  ultimaEm: number;
};

/** "YYYY-MM-DD HH:mm:ss" (hora local) → ms; inválido → NaN. */
const instanteDe = (dataLog: string | null | undefined): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(dataLog ?? ""));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
};

const DIACRITICOS = new RegExp("[\\u0300-\\u036f]", "g");
/** Minúsculas, sem acento e com espaços simples: a forma de comparar e buscar nomes. */
export const normalizarNome = (v: string): string =>
  String(v ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(DIACRITICOS, "")
    .replace(/\s+/g, " ")
    .trim();

/** O TAB da sessão, pronto para o corpo das rotas. null = coletor não vinculado. */
const tabDaSessao = (sessao?: TabSession | null) => {
  const hash = String(sessao?.Hash ?? "").trim();
  const idTab = Number(sessao?.id_adm_cliente_tab) || 0;
  const tab = String(sessao?.tab ?? "").trim().toUpperCase();
  return hash && (idTab || tab) ? { hash, idTab, tab } : null;
};

export const Terminal = {
  /**
   * Manda um evento: tenta na hora e, sem rede, deixa na fila (sobe quando a rede voltar).
   *
   * `prioritario` (pânico, ocorrência): sai na hora mesmo com o dreno das batidas rodando —
   * é uma requisição pequena, e o alarme não espera fila. Os automáticos (energia, biometria
   * recusada) com batida saindo vão direto para a fila e saem depois dela.
   */
  enviarEvento: async (
    tipo: TipoEventoTerminal,
    dados: {
      idCliente?: number;
      texto?: string | null;
      nome?: string | null;
      idColaborador?: number;
      latitude?: string | null;
      longitude?: string | null;
    } = {},
    opcoes: { prioritario?: boolean; sessao?: TabSession | null } = {},
  ): Promise<ResultadoEnvio> => {
    if (MODO_SO_RECONHECIMENTO) return { enviado: false, pendente: false };
    const sessao = opcoes.sessao ?? (await lerSessaoSalva());
    const tab = tabDaSessao(sessao);
    if (!tab) return { enviado: false, pendente: false, erro: TC("Coletor não vinculado.") };

    const payload = {
      ...tab,
      tipo,
      chave: novaChave(),
      dataEvento: dataHoraTerminal(),
      // Os automáticos (energia, biometria) não sabem o posto: vai o do terminal.
      idCliente: dados.idCliente || postoDaSessao(sessao),
      texto: dados.texto ?? null,
      nome: dados.nome ?? null,
      idColaborador: dados.idColaborador ?? 0,
      latitude: dados.latitude ?? null,
      longitude: dados.longitude ?? null,
      bateria: await nivelBateria(),
    };

    const naFila = async (): Promise<ResultadoEnvio> => {
      const id = await SyncService.enqueueOfflineAction("EVENTO", { hash: tab.hash, payload });
      return { enviado: false, pendente: !!id, erro: id ? null : TC("Falha ao guardar no aparelho.") };
    };

    if (!opcoes.prioritario && SyncService.drenandoBatidas()) return naFila();

    const r = await Api.terminal.evento(payload);
    if (r.success) return { enviado: true, pendente: false };
    if (r.offline) {
      const res = await naFila();
      return res;
    }
    console.warn(`[Terminal] ${tipo} recusado: ${r.erros?.[0] ?? "sem mensagem"}`);
    return { enviado: false, pendente: false, erro: r.erros?.[0] ?? TC("Recusado pelo servidor.") };
  },

  /**
   * Grava a execução do checklist depois da batida: tenta na hora, senão fila.
   * A `chave` é a idempotência: o reenvio da fila não grava duas vezes.
   *
   * Foto e vídeo (`midias`, arquivos locais já carimbados): cada um sobe antes pelo
   * `Tab/uploadChecklist` e a URL vira a resposta da pergunta. Sem rede no meio, vai TUDO
   * para a fila — o texto, os arquivos e as URLs dos que já subiram (não sobem de novo).
   */
  salvarChecklist: async (
    dados: {
      checklistId: number;
      idColaborador: number;
      idCliente: number;
      tempoInicio: string;
      latitude: string | null;
      longitude: string | null;
      respostas: { perguntaId: number; resposta: string }[];
      midias?: MidiaResposta[];
    },
    sessao?: TabSession | null,
    aoProgresso?: (atual: number, total: number) => void,
  ): Promise<ResultadoEnvio> => {
    const tab = tabDaSessao(sessao ?? (await lerSessaoSalva()));
    if (!tab) return { enviado: false, pendente: false, erro: TC("Coletor não vinculado.") };
    const { midias: midiasLocais = [], ...resto } = dados;
    const payload = { ...tab, ...resto, dataEvento: dataHoraTerminal(), chave: novaChave() };

    const naFila = async (midias: MidiaResposta[]): Promise<ResultadoEnvio> => {
      const id = await SyncService.enqueueOfflineAction("CHECKLIST", {
        hash: tab.hash,
        payload,
        ...(midias.length ? { midias } : {}),
      });
      return { enviado: false, pendente: !!id, erro: id ? null : TC("Falha ao guardar no aparelho.") };
    };

    let midias = midiasLocais;
    if (midias.length) {
      const sub = await subirMidias(
        { ...tab, checklistId: dados.checklistId, idColaborador: dados.idColaborador },
        midias,
        aoProgresso,
      );
      midias = sub.midias;
      if (!sub.ok) {
        if (sub.offline) return naFila(midias);
        return { enviado: false, pendente: false, erro: sub.erro };
      }
    }

    const r = await Api.terminal.salvarChecklist(comRespostasDasMidias(payload, midias));
    if (r.success) {
      await apagarMidias(midias.map((m) => m.uri));
      return { enviado: true, pendente: false };
    }
    if (r.offline) return naFila(midias);
    return { enviado: false, pendente: false, erro: r.erros?.[0] ?? TC("Recusado pelo servidor.") };
  },

  // ── Checklist depois da batida: o do REGISTRO DE PONTO da pessoa ─────────────
  /**
   * 08/11/2026: a regra é a do cadastro do checklist, a mesma do app — gatilho "Ponto
   * eletrônico" com o tipo desta batida e a pessoa no público-alvo. O servidor decide; o
   * aparelho guarda a última resposta por pessoa + tipo para abrir também sem rede.
   * Lista vazia = nenhum checklist para esta batida.
   */
  checklistsDaBatida: async (
    sessao: TabSession | null,
    idColaborador: number,
    tipoPonto: number,
  ): Promise<any[]> => {
    const tab = tabDaSessao(sessao);
    // tipo 0 = o aparelho não previu: o servidor usa o da batida que acabou de chegar
    if (!tab || !idColaborador) return [];
    const chave = `${CHAVE_CACHE_CHECKLIST}:${tab.hash.toUpperCase()}:${tab.idTab}:${idColaborador}:${tipoPonto}`;

    const r = await Api.terminal.checklistTerminal(tab.hash, tab.idTab, tab.tab, idColaborador, tipoPonto);
    if (r.success) {
      const lista = Array.isArray(r.done?.checklists)
        ? r.done!.checklists!
        : r.done?.checklist
          ? [r.done.checklist]
          : [];
      try {
        if (lista.length) await AsyncStorage.setItem(chave, JSON.stringify(lista));
        else await AsyncStorage.removeItem(chave);
      } catch {
        /* cache é conveniência */
      }
      return lista;
    }
    try {
      const salvo = await AsyncStorage.getItem(chave);
      const lista = salvo ? JSON.parse(salvo) : [];
      return Array.isArray(lista) ? lista : [];
    } catch {
      return [];
    }
  },

  // ── Quem bateu ponto aqui: a lista de nomes do livro de ocorrências ─────────
  /**
   * 09/11/2026: o livro de ocorrências não pede mais o nome em texto livre. A pessoa escolhe
   * o próprio nome entre quem bateu ponto neste terminal nas últimas `horas`, e a ocorrência
   * vai para a central com o nome E o id do colaborador.
   *
   * Duas fontes, sem repetir pessoa (o id manda; sem id, o nome):
   *  • os registros guardados NESTE tablet (`SyncService.getRegistrosDoAparelho`): é quem
   *    bateu aqui, com o nome que o coletor mostrou. Funciona sem rede.
   *  • as batidas do servidor (`Tab/ultimosPontos`) da gente deste coletor, que o
   *    `RegrasPonto` já guarda em disco. Cobrem o tablet que foi limpo ou reinstalado e quem
   *    bateu em outro aparelho do mesmo local. O servidor manda só o id: o nome vem da
   *    galeria do aparelho e, para quem bateu por CPF, da lista offline de colaboradores.
   *
   * `rede: true` antes pede ao servidor as batidas novas, no piso do `RegrasPonto` (a
   * resposta é a população inteira do coletor: não baixa de novo a cada abertura do livro).
   * Sem rede, fica o que está em disco. Mais recente primeiro: quem acabou de chegar ao posto
   * é quem mais provavelmente está escrevendo.
   */
  pessoasQueBateramPonto: async (
    sessao: TabSession | null,
    opcoes: { horas?: number; rede?: boolean } = {},
  ): Promise<PessoaDoTerminal[]> => {
    const horas = opcoes.horas ?? 24;
    const hash = String(sessao?.Hash ?? "").trim().toUpperCase();
    const idTab = Number(sessao?.id_adm_cliente_tab) || 0;
    const agora = RelogioServidor.agora().getTime();
    const desde = agora - horas * 60 * 60 * 1000;
    // Uma folga para relógio adiantado: batida "do futuro" por alguns minutos ainda conta.
    const ate = agora + 10 * 60 * 1000;
    const naJanela = (ms: number) => Number.isFinite(ms) && ms >= desde && ms <= ate;

    const porChave = new Map<string, PessoaDoTerminal>();
    const somar = (idColaborador: number, nome: string, ms: number) => {
      const limpo = String(nome ?? "").replace(/\s+/g, " ").trim();
      if (!limpo) return;
      const chave = idColaborador > 0 ? `id:${idColaborador}` : `nome:${normalizarNome(limpo)}`;
      const ja = porChave.get(chave);
      if (!ja) porChave.set(chave, { idColaborador, nome: limpo, ultimaEm: ms });
      else if (ms > ja.ultimaEm) ja.ultimaEm = ms;
    };

    // 1) Os registros deste tablet: do mesmo Tirvu ID e do mesmo TAB (o aparelho revinculado
    //    guarda batidas do vínculo anterior, e os ids colidem entre bancos).
    const nomesLocais = new Map<number, string>();
    try {
      const { registros } = await SyncService.getRegistrosDoAparelho();
      for (const r of registros) {
        const dono = String(r.hash ?? "").trim().toUpperCase();
        if (dono && hash && dono !== hash) continue;
        const tabDoRegistro = Number(r.id_adm_cliente_tab) || 0;
        if (tabDoRegistro && idTab && tabDoRegistro !== idTab) continue;
        const ms = Number.isFinite(instanteDe(r.data_log)) ? instanteDe(r.data_log) : r.timestamp;
        const id = Number(r.id_adm_colaborador) || 0;
        if (id > 0 && r.nome && !nomesLocais.has(id)) nomesLocais.set(id, String(r.nome).trim());
        if (naJanela(ms)) somar(id, r.nome, ms);
      }
    } catch (e) {
      console.warn("[Terminal] Registros do tablet indisponíveis para o livro:", e);
    }

    // 2) As batidas do servidor da gente deste coletor (cache do RegrasPonto).
    if (hash && idTab) {
      try {
        if (opcoes.rede) await RegrasPonto.sincronizarPontos(hash, idTab);
        else await RegrasPonto.carregar();
        const batidas = RegrasPonto.pontosDoVinculo(hash, idTab).filter(
          (p) => !p.editado && naJanela(instanteDe(p.data_log)),
        );
        if (batidas.length) {
          const doRoster = await RosterOffline.nomesPorId(idTab).catch(
            () => new Map<number, string>(),
          );
          for (const p of batidas) {
            const id = Number(p.id_adm_colaborador) || 0;
            if (!id) continue;
            const nome =
              nomesLocais.get(id) || FaceGaleria.porId(id)?.nome || doRoster.get(id) || "";
            somar(id, nome, instanteDe(p.data_log));
          }
        }
      } catch (e) {
        console.warn("[Terminal] Batidas do servidor indisponíveis para o livro:", e);
      }
    }

    return [...porChave.values()].sort(
      (a, b) => b.ultimaEm - a.ultimaEm || a.nome.localeCompare(b.nome, "pt-BR"),
    );
  },

  // ── Biometria recusada ──────────────────────────────────────────────────────
  _ultimaBiometriaRecusada: 0,

  /** Rosto visto e não reconhecido. No máximo um por minuto por tablet; nunca bloqueia. */
  biometriaRecusada: (motivo: string, sessao: TabSession | null): void => {
    if (!terminalAtivo(sessao?.recursos)) return;
    const agora = Date.now();
    if (agora - Terminal._ultimaBiometriaRecusada < BIOMETRIA_RECUSADA_MS) return;
    Terminal._ultimaBiometriaRecusada = agora;
    Terminal.enviarEvento(
      "BIOMETRIA_RECUSADA",
      { texto: String(motivo || "Rosto não reconhecido").slice(0, 300) },
      { sessao },
    ).catch(() => {});
  },

  // ── Sinal de vida + energia ─────────────────────────────────────────────────
  _sinalEmVoo: false,

  /** Um sinal agora. Sem rede, simplesmente não vai: o próximo minuto substitui. */
  sinal: async (sessao: TabSession | null, carregando?: "S" | "N" | null): Promise<boolean> => {
    const tab = tabDaSessao(sessao);
    if (!tab || Terminal._sinalEmVoo || MODO_SO_RECONHECIMENTO) return false;
    // Não disputa a rede com batida saindo: perde este minuto, o próximo vai.
    if (SyncService.drenandoBatidas()) return false;
    Terminal._sinalEmVoo = true;
    try {
      const r = await Api.terminal.sinal({
        ...tab,
        bateria: await nivelBateria(),
        carregando: carregando === undefined ? await estadoCarga() : carregando,
        dataEvento: dataHoraTerminal(),
      });
      return r.success;
    } finally {
      Terminal._sinalEmVoo = false;
    }
  },

  /**
   * Liga o sinal de 60 em 60 s e o vigia da tomada. Devolve a função que desliga.
   *
   * Energia: só TRANSIÇÃO gera evento (estava na tomada e saiu → ENERGIA_DESCONECTADA;
   * voltou → ENERGIA_CONECTADA), com um sinal na hora levando o estado novo. O estado de
   * partida não gera nada: abrir o app fora da tomada não é queda de energia.
   */
  monitorar: (lerSessao: () => TabSession | null): (() => void) => {
    let ultimoCarregando: "S" | "N" | null = null;
    estadoCarga()
      .then((c) => {
        ultimoCarregando = c;
      })
      .catch(() => {});

    // 09/11/2026: o sinal que CHEGOU é a prova de que o t-credentials responde. Com evento ou
    // checklist esperando na fila, é a hora de mandar. A sonda de rede do app (_layout) não
    // cobre dois casos: queda curta (a histerese pede duas leituras seguidas de 15 s, e uma
    // ocorrência feita numa queda de 20 s ficava parada até alguém mexer no tablet) e T-ARC
    // fora com o t-credentials no ar (a sonda olha a saúde do T-ARC). Com batida pendente,
    // o dreno do terminal entrega a vez ao das batidas, que o chama no fim.
    const tique = () => {
      Terminal.sinal(lerSessao())
        .then(async (chegou) => {
          if (!chegou || SyncService.drenandoBatidas()) return;
          if ((await SyncService.contarPendentesTerminal()) > 0) {
            await SyncService.processarFilaTerminal();
          }
        })
        .catch(() => {});
    };
    tique();
    const intervalo = setInterval(tique, SINAL_MS);

    let assinatura: { remove: () => void } | null = null;
    try {
      assinatura = Battery.addBatteryStateListener(({ batteryState }) => {
        const agora = carregandoDe(batteryState);
        if (agora === null || agora === ultimoCarregando) return;
        const antes = ultimoCarregando;
        ultimoCarregando = agora;
        if (antes === null) return;
        const sessao = lerSessao();
        console.warn(`[Terminal] Energia: ${agora === "S" ? "voltou para a tomada" : "fora da tomada"}.`);
        Terminal.enviarEvento(
          agora === "S" ? "ENERGIA_CONECTADA" : "ENERGIA_DESCONECTADA",
          {},
          { sessao, prioritario: agora === "N" },
        ).catch(() => {});
        Terminal.sinal(sessao, agora).catch(() => false);
      });
    } catch (e) {
      console.warn("[Terminal] Sem leitura de bateria neste aparelho:", e);
    }

    return () => {
      clearInterval(intervalo);
      assinatura?.remove();
    };
  },
};
