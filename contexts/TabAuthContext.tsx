import Api, {
  bumpApiSessionGen,
  clearApiHash,
  setApiHash,
  TAB_SESSION_STORAGE_KEY,
  type PostoPermitido,
  type RecursosTerminal,
  type TabSession,
} from "@/services/Api";
import { FaceGaleria } from "@/services/FaceGaleria";
import { janelaDe } from "@/services/JanelaAtividade";
import { RegrasPonto } from "@/services/RegrasPonto";
import { RosterOffline } from "@/services/RosterOffline";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { T } from "@/utils/i18n";

/**
 * Sessão do COLETOR. Não há usuário logado — o que existe é um dispositivo
 * vinculado a um posto:
 *
 *   1. TirvuID  → `Login/ValidarHash`      → hash do tenant + logos da empresa
 *   2. TirvuTab → `TirvuTab/validarTirvuTab` → posto (id_adm_cliente) + status de uso
 *
 * Espelha o blob `tirvuTabContent` do tab web, que guarda os dois passos no mesmo
 * objeto e decide a tela pela presença de `Hash` (passo 1) e `tab` (passo 2).
 */
type TabAuthContextValue = {
  sessao: TabSession | null;
  /** Passo 1 concluído (TirvuID válido). */
  temTirvuId: boolean;
  /** Passos 1 e 2 concluídos — o coletor está operante. */
  isAuthenticated: boolean;
  /** Hidratação do AsyncStorage terminou (evita piscar a tela de login). */
  isHydrated: boolean;
  location: { latitude: string; longitude: string } | null;
  validarTirvuId: (
    tirvuId: string,
  ) => Promise<{ ok: boolean; erro?: string }>;
  validarTirvuTab: (
    tirvuTab: string,
  ) => Promise<{ ok: boolean; erro?: string; emUsoEm?: string }>;
  /**
   * Rebusca os postos permitidos do TAB já vinculado e regrava a sessão.
   *
   * Existe para o aparelho que foi vinculado ANTES de a lista passar a ser
   * guardada, e para refletir uma mudança feita no TirvuAdm sem desvincular. Não
   * mexe no posto de registro: se a lista voltar vazia ou a rota falhar, a sessão
   * fica como está.
   *
   * Devolve a lista junto com o `ok` porque quem chama antes de sincronizar a
   * galeria precisa dela AGORA — o `sessao.postos` só chega no render seguinte, e
   * esperar por ele faria a sincronização daquele tique usar a lista velha.
   */
  atualizarPostos: () => Promise<{
    ok: boolean;
    erro?: string;
    postos?: PostoPermitido[];
  }>;
  /** Desvincula o dispositivo (volta ao passo 1). */
  sair: () => Promise<void>;
  /** Volta só ao passo 2 (troca o TirvuTab mantendo o TirvuID). */
  trocarTab: () => Promise<void>;
  refreshLocation: () => Promise<void>;
};

const TabAuthContext = createContext<TabAuthContextValue | undefined>(undefined);

/**
 * Os três campos do tempo limite, já normalizados para a sessão.
 *
 * Passa pelo `janelaDe`, a MESMA regra que decide o descanso: o que fica gravado
 * é sempre uma janela válida ou 24 horas, nunca meio termo.
 */
const camposTempoLimite = (
  tempoLimite: unknown,
  inicio: unknown,
  fim: unknown,
): Pick<TabSession, "tempoLimite" | "horaInicioAtividade" | "horaFimAtividade"> => {
  const janela = janelaDe(tempoLimite, inicio, fim);
  return janela.integral
    ? { tempoLimite: "S", horaInicioAtividade: null, horaFimAtividade: null }
    : {
        tempoLimite: "N",
        horaInicioAtividade: janela.inicio,
        horaFimAtividade: janela.fim,
      };
};

/**
 * Recursos de terminal normalizados. Fail-CLOSED: só `true` explícito liga e só um id
 * inteiro positivo vale como checklist — qualquer outra coisa (campo ausente, servidor
 * antigo, sessão gravada antes dele) é o coletor de sempre.
 */
const sanearRecursos = (bruto: any): RecursosTerminal => {
  const id = Math.trunc(Number(bruto?.checklistPosPonto) || 0);
  return {
    botaoPanico: bruto?.botaoPanico === true,
    livroOcorrencia: bruto?.livroOcorrencia === true,
    checklistPosPonto: id > 0 ? id : 0,
  };
};

/**
 * Conserta o que veio do AsyncStorage antes de virar sessão.
 *
 * A sessão é um JSON gravado por uma VERSÃO ANTERIOR do app: o aparelho atualiza,
 * o blob no disco não. Quando `postos` passou a existir, um formato intermediário
 * chegou a ser gravado como objeto em vez de lista, e a Home quebrava no primeiro
 * render com `postos.map is not a function` — sem saída pela interface, porque o
 * erro acontece ANTES de qualquer tela em que dê para desvincular o aparelho.
 *
 * Descartar o campo estranho custa uma consulta (a lista volta na primeira
 * sincronização) e evita transformar um coletor de parede em tijolo.
 */
const sanearSessao = (bruta: any): TabSession | null => {
  if (!bruta || typeof bruta !== "object") return null;

  const postos = Array.isArray(bruta.postos)
    ? bruta.postos.filter(
        (p: any) => p && typeof p === "object" && Number(p.id_adm_cliente) > 0,
      )
    : null;

  if (bruta.postos != null && postos === null) {
    console.warn(
      "[TabAuth] `postos` da sessão gravada não é uma lista. Descartado — a " +
        "próxima sincronização repõe.",
    );
  }

  return {
    ...(bruta as TabSession),
    postos,
    apelido: typeof bruta.apelido === "string" ? bruta.apelido : null,
    // Fail-open pelo mesmo motivo do resto do campo: sessão gravada antes dele
    // existir não tem o valor, e "não sei" nunca pode virar "esconde".
    mostraUltimosRegistros: bruta.mostraUltimosRegistros === "N" ? "N" : "S",
    // Fail-CLOSED: sessão gravada antes deste campo existir não tem o valor, e
    // "não sei" aqui nunca pode virar "pode".
    permiteRegistroCpf: bruta.permiteRegistroCpf === "S" ? "S" : "N",
    // Fail-CLOSED, pelo mesmo motivo: "não sei" não pode pôr uma pergunta em toda batida.
    perguntaSentido: bruta.perguntaSentido === "S" ? "S" : "N",
    // Fail-CLOSED: sessão de antes dos recursos de terminal = coletor de sempre.
    recursos: sanearRecursos(bruta.recursos),
    // Fail-OPEN: sessão sem o campo, ou com horário quebrado, é 24 horas. "Não
    // sei" nunca pode colocar o coletor em descanso.
    ...camposTempoLimite(
      bruta.tempoLimite,
      bruta.horaInicioAtividade,
      bruta.horaFimAtividade,
    ),
  };
};

/**
 * Busca os postos permitidos do TAB (`Tab/listarPostos` no t-credentials).
 *
 * Devolve `null` quando a consulta falha, e é por isso que ela existe separada:
 * `null` significa "não sei", e quem chama tem que preservar a lista que já
 * estava na sessão. Sobrescrever com vazio apagaria uma lista boa por causa de
 * uma queda de rede — e a tela de postos abriria vazia sem nada ter mudado.
 */
const buscarPostos = async (
  hash: string,
  idTab?: number | null,
  tab?: string | null,
): Promise<{
  postos: PostoPermitido[];
  apelido: string | null;
  mostraRegistros: "S" | "N";
  permiteCpf: "S" | "N";
  perguntaSentido: "S" | "N";
  tempoLimite: ReturnType<typeof camposTempoLimite>;
  recursos: RecursosTerminal;
} | null> => {
  const resposta = await Api.tab.listarPostos(hash, idTab ?? 0, tab ?? "");
  if (!resposta.success) return null;

  const lista = resposta.done?.postos ?? [];
  const vistos = new Set<number>();
  const postos: PostoPermitido[] = [];
  for (const item of lista) {
    const id = Number(item?.id_adm_cliente ?? 0);
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    postos.push({
      id_adm_cliente: id,
      id_adm_empresa: item?.id_adm_empresa ?? null,
      nome_razao: item?.nome_razao ?? null,
      nome_apelido: item?.nome_apelido ?? null,
      empresa: item?.empresa ?? null,
    });
  }
  return {
    postos,
    apelido: resposta.done?.apelido?.trim() || null,
    // Só 'N' desliga. Servidor antigo (sem o campo) devolve `undefined`, e isso
    // tem de significar MOSTRAR — do contrário atualizar o app antes do backend
    // apagaria a lista de todo coletor do parque de uma vez.
    mostraRegistros: resposta.done?.mostra_registros === "N" ? "N" : "S",
    // Só 'S' libera — o oposto da linha acima. Ver o campo em TabSession para o
    // porquê da polaridade invertida.
    permiteCpf: resposta.done?.permite_cpf === "S" ? "S" : "N",
    // "Perguntar entrada ou saída" para todos: só 'S' liga, como o CPF. Servidor antigo (sem o
    // campo) mantém o coletor como sempre foi — pergunta só na escala de ciclo.
    perguntaSentido: resposta.done?.pergunta_sentido === "S" ? "S" : "N",
    // Pânico, ocorrência e checklist depois da batida. Servidor sem o campo = desligado.
    recursos: sanearRecursos(resposta.done?.recursos),
    // Servidor antigo não manda os campos: vira 24 horas, como a lista acima.
    tempoLimite: camposTempoLimite(
      resposta.done?.tempo_limite,
      resposta.done?.hora_inicio,
      resposta.done?.hora_fim,
    ),
  };
};

export function TabAuthProvider({ children }: { children: React.ReactNode }) {
  const [sessao, setSessao] = useState<TabSession | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const [location, setLocation] = useState<{
    latitude: string;
    longitude: string;
  } | null>(null);

  const sessaoRef = useRef<TabSession | null>(null);
  const persistir = useCallback(async (proxima: TabSession | null) => {
    /* Sessão IGUAL não vira objeto novo.

       `atualizarPostos` roda no tique da galeria, na volta do background e em
       toque na tela de descanso, e quase sempre traz exatamente o que já estava
       aqui. Mesmo assim cada chamada fazia `setSessao` com um objeto NOVO — e
       todo consumidor que depende da identidade da sessão reagia a nada. O pior
       deles era a tela de reconhecimento: o laço da câmera reiniciava no meio de
       uma batida, e um ciclo em voo sobrescrevia a tela "Ponto registrado em…",
       que então não saía mais. A comparação é por conteúdo (a sessão é pequena)
       e só vale entre duas sessões: gravar `null` sempre passa, para desvincular
       limpar o disco mesmo quando a memória já estava vazia. */
    if (
      proxima &&
      sessaoRef.current &&
      JSON.stringify(proxima) === JSON.stringify(sessaoRef.current)
    ) {
      setApiHash(proxima.Hash ?? null);
      return;
    }
    sessaoRef.current = proxima;
    setSessao(proxima);
    setApiHash(proxima?.Hash ?? null);
    if (proxima) {
      await AsyncStorage.setItem(
        TAB_SESSION_STORAGE_KEY,
        JSON.stringify(proxima),
      );
    } else {
      await AsyncStorage.removeItem(TAB_SESSION_STORAGE_KEY);
    }
  }, []);

  // ── Hidratação ─────────────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(TAB_SESSION_STORAGE_KEY);
        if (raw) {
          const parsed = sanearSessao(JSON.parse(raw));
          if (parsed?.Hash?.trim()) {
            sessaoRef.current = parsed;
            setSessao(parsed);
            setApiHash(parsed.Hash);
          }
        }
      } catch (e) {
        console.warn("[TabAuth] Falha ao hidratar a sessão:", e);
      } finally {
        setIsHydrated(true);
      }
    })();
  }, []);

  // ── Localização ────────────────────────────────────────────────────────────
  // O coletor é FIXO no posto: uma leitura na abertura já resolve o carimbo da
  // batida. Sem permissão, envia '0'/'0' (é o que o tab web faz quando o
  // navegador nega a geolocalização) — a batida não pode travar por causa disso.
  /**
   * ── A coordenada da batida ────────────────────────────────────────────────
   *
   * A versão anterior lia a posição UMA vez, na hidratação, e — pior — **substituía
   * uma leitura boa por `0,0` em qualquer falha**. As duas coisas juntas davam o
   * seguinte: se a primeira tentativa falhasse (GPS ainda frio, o caso normal logo
   * depois de ligar o tablet), o coletor carimbava `0,0` em **todas** as batidas do
   * dia e nada avisava.
   *
   * Agora:
   *  - a última leitura BOA nunca é apagada por uma falha posterior — um tablet de
   *    parede não anda, então a coordenada de meia hora atrás é a mesma de agora e
   *    vale infinitamente mais que `0,0`;
   *  - enquanto não houver leitura nenhuma, tenta de novo com espera crescente;
   *  - com leitura boa, revalida de tempos em tempos (a fixação envelhece e o
   *    aparelho pode ter sido remanejado de sala).
   *
   * `0,0` continua sendo o valor de saída quando não há permissão ou nunca houve
   * fixação — é o que o tab web faz quando o navegador nega a geolocalização, e a
   * batida não pode travar por causa disso.
   */
  const tentativaLocalizacao = useRef(0);

  const refreshLocation = useCallback(async () => {
    try {
      const permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted) {
        // Sem permissão não adianta insistir: só marca o fallback se ainda não há
        // nada, para não apagar uma leitura obtida antes de a permissão ser revogada.
        setLocation((atual) => atual ?? { latitude: "0", longitude: "0" });
        return;
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      tentativaLocalizacao.current = 0;
      const latitude = String(pos.coords.latitude);
      const longitude = String(pos.coords.longitude);
      // Mesma coordenada = mesmo objeto. Ver o `0,0` do catch abaixo.
      setLocation((atual) =>
        atual && atual.latitude === latitude && atual.longitude === longitude
          ? atual
          : { latitude, longitude },
      );
    } catch (e) {
      tentativaLocalizacao.current += 1;
      // NÃO sobrescreve uma leitura boa. Só preenche o fallback quando nunca houve
      // fixação — e mesmo assim avisa, porque `0,0` numa batida é dado perdido.
      setLocation((atual) => {
        if (atual && (atual.latitude !== "0" || atual.longitude !== "0")) {
          return atual;
        }
        console.warn(
          `[Localização] Sem fixação (tentativa ${tentativaLocalizacao.current}). ` +
            "As batidas vão com 0,0 até o GPS responder.",
        );
        // Já estava em `0,0`: devolve o MESMO objeto. Tablet de parede sem GPS
        // (o comum em sala interna) falha aqui a cada minuto, e um `{0,0}` novo
        // por minuto reiniciava o laço da câmera de quem estivesse batendo ponto
        // naquele instante — sem que coordenada nenhuma tivesse mudado.
        return atual ?? { latitude: "0", longitude: "0" };
      });
    }
  }, []);

  useEffect(() => {
    if (!isHydrated) return;
    refreshLocation();
  }, [isHydrated, refreshLocation]);

  /**
   * Revalidação periódica. Rápida enquanto não há fixação (é o caso urgente: toda
   * batida está saindo com `0,0`), lenta depois — o aparelho é de parede.
   *
   * `setInterval` sobre `temFixacao`, e não um `setTimeout` rearmado a cada troca
   * de `location`: o rearme dependia de a falha gravar um objeto NOVO, e isso era
   * justamente o que reiniciava o laço da câmera. Agora a localização só muda de
   * identidade quando a coordenada muda, e o ritmo das tentativas não depende disso.
   */
  const temFixacao =
    !!location && (location.latitude !== "0" || location.longitude !== "0");
  useEffect(() => {
    if (!isHydrated) return;
    const intervalo = temFixacao ? 15 * 60 * 1000 : 60 * 1000;
    const t = setInterval(() => {
      refreshLocation().catch(() => {});
    }, intervalo);
    return () => clearInterval(t);
  }, [isHydrated, temFixacao, refreshLocation]);

  // ── Passo 1: TirvuID ───────────────────────────────────────────────────────
  const validarTirvuId = useCallback(
    async (tirvuId: string) => {
      const id = tirvuId?.trim();
      if (!id) return { ok: false, erro: T("Informe seu Tirvu ID") };

      const resposta = await Api.autenticacao.validarTirvuId(id);
      if (!resposta.success) {
        return {
          ok: false,
          erro: resposta.erros?.[0] ?? T("Erro ao consultar o Tirvu ID"),
        };
      }

      const hashUser = String(resposta.done?.hash_user ?? "").trim();
      // Contrato do backend: hash_user vazio = TirvuID inexistente. O tab web trata
      // exatamente assim ("TirvuID inválido!") — resposta 200 com corpo vazio.
      if (!hashUser) return { ok: false, erro: T("Tirvu ID inválido") };

      bumpApiSessionGen();
      await persistir({
        Hash: hashUser,
        tirvuId: id.toUpperCase(),
        img_logo: resposta.done?.img_logo ?? null,
        img_logo_horizontal: resposta.done?.img_logo_horizontal ?? null,
        img_logo_horizontal_branco:
          resposta.done?.img_logo_horizontal_branco ?? null,
      });

      return { ok: true };
    },
    [persistir],
  );

  // ── Passo 2: TirvuTab ──────────────────────────────────────────────────────
  const validarTirvuTab = useCallback(
    async (tirvuTab: string) => {
      const tab = tirvuTab?.trim();
      if (!tab) return { ok: false, erro: T("Informe seu Tirvu TAB") };

      const atual = sessaoRef.current;
      if (!atual?.Hash) return { ok: false, erro: T("Valide o Tirvu ID primeiro") };

      const resposta = await Api.autenticacao.validarTirvuTab(tab, atual.Hash);
      if (!resposta.success) {
        return {
          ok: false,
          erro: resposta.erros?.[0] ?? T("Erro ao consultar o Tirvu TAB"),
        };
      }

      const lista = Array.isArray(resposta.done) ? resposta.done : [];
      // Lista vazia = o TirvuTab não existe DENTRO deste TirvuID. A validação é
      // sempre relativa ao tenant do header Hash — o mesmo código pode existir em
      // outra empresa e não vale aqui.
      if (lista.length === 0) return { ok: false, erro: T("Tirvu TAB inválido") };

      const dados = lista[0];

      // 'A' = já ativado em algum dispositivo. BLOQUEIA, sem saída pelo app.
      //
      // Deixar o operador "usar aqui mesmo assim" transformava um erro de digitação
      // em roubo silencioso do coletor de outro posto: o aparelho de lá para de
      // registrar e ninguém fica sabendo até alguém reclamar que o ponto sumiu.
      // Liberar um TAB tem que ser uma decisão de quem administra, no TirvuAdm, não
      // um toque a mais na tela de vínculo.
      if (dados.ativado === "A") {
        const posto = String(dados.nome_razao ?? "").toUpperCase();
        return {
          ok: false,
          emUsoEm: posto,
          erro: T("Esse Tirvu TAB já está em uso em um dispositivo no posto de serviço {posto}. Libere o TAB no TirvuAdm ou use outro código.", { posto }),
        };
      }

      // Os postos vêm de uma rota à parte, e a falha dela NÃO pode derrubar o
      // vínculo: sem eles o coletor ainda bate ponto (só a tela de postos e o
      // autocadastro ficam sem base), e mandar o operador digitar o TAB de novo
      // por causa disso seria trocar um problema pequeno por um grande.
      const locais = await buscarPostos(
        atual.Hash,
        dados.id_adm_cliente_tab ?? 0,
        tab,
      ).catch(() => null);

      await persistir({
        ...atual,
        tab,
        id_adm_cliente_tab: dados.id_adm_cliente_tab ?? null,
        id_adm_cliente: dados.id_adm_cliente ?? null,
        id_adm_empresa: dados.id_adm_empresa ?? null,
        nome_razao: dados.nome_razao ?? null,
        postos: locais?.postos ?? null,
        apelido: locais?.apelido ?? null,
        mostraUltimosRegistros: locais?.mostraRegistros ?? "S",
        permiteRegistroCpf: locais?.permiteCpf ?? "N",
        perguntaSentido: locais?.perguntaSentido ?? "N",
        recursos: locais?.recursos ?? sanearRecursos(null),
        ...(locais?.tempoLimite ?? camposTempoLimite(null, null, null)),
      });

      return { ok: true };
    },
    [persistir],
  );

  const atualizarPostos = useCallback(async () => {
    const atual = sessaoRef.current;
    if (!atual?.Hash || !atual?.tab) {
      return { ok: false, erro: T("Coletor não vinculado") };
    }

    const locais = await buscarPostos(
      atual.Hash,
      atual.id_adm_cliente_tab ?? 0,
      atual.tab,
    ).catch(() => null);

    if (locais === null) {
      return { ok: false, erro: T("Não foi possível consultar os postos agora") };
    }
    // Lista vazia NÃO apaga a que está na sessão. Tirar UM posto no TirvuAdm é
    // rotina e a lista nova reflete isso na hora; tirar TODOS deixaria o coletor
    // sem galeria nenhuma, e o TirvuAdm nem permite salvar assim ("Selecione ao
    // menos um posto de serviço!"). Zero aqui é quase sempre TAB fora do ar ou
    // resposta estranha — casos em que a galeria de ontem vale mais que nada.
    if (locais.postos.length === 0) {
      return {
        ok: false,
        erro: T("Nenhum posto vinculado a este Tirvu TAB. Vincule no TirvuAdm."),
      };
    }

    // O apelido só sobrescreve quando VEIO. Resposta sem ele não é "o aparelho
    // perdeu o apelido" — apagar o que está na sessão sumiria com o nome do
    // coletor no cabeçalho sem ninguém ter mexido nele no TirvuAdm.
    await persistir({
      ...sessaoRef.current!,
      postos: locais.postos,
      apelido: locais.apelido ?? sessaoRef.current?.apelido ?? null,
      // Esta É a via pela qual o fiscal desliga a lista de um coletor que já está
      // na parede: mexe no TirvuAdm e o tique seguinte da galeria traz o valor
      // novo. Sobrescreve sempre — ao contrário do apelido, aqui a resposta
      // SEMPRE tem opinião ('S' quando o campo não veio).
      mostraUltimosRegistros: locais.mostraRegistros,
      permiteRegistroCpf: locais.permiteCpf,
      // Idem a pergunta de ENTRADA/SAÍDA: ligar ou desligar no TirvuAdm chega por aqui.
      perguntaSentido: locais.perguntaSentido,
      // Recursos de terminal ligados/desligados no TirvuAdm chegam pela mesma via.
      recursos: locais.recursos,
      // Mesma via da lista: é pelo tique da galeria (ou por um toque na tela de
      // descanso) que o horário mudado no TirvuAdm chega ao coletor na parede.
      ...locais.tempoLimite,
    });
    return { ok: true, postos: locais.postos };
  }, [persistir]);

  const sair = useCallback(async () => {
    bumpApiSessionGen();
    clearApiHash();
    // Nome e CPF de quem é dos postos não ficam num aparelho desvinculado.
    RosterOffline.limpar().catch(() => {});
    // Nem a jornada e as batidas deles (regras da validação offline).
    RegrasPonto.limpar().catch(() => {});
    // Nem a galeria de biometrias. Ela é de UM vínculo: esquecida aqui, o próximo
    // vínculo (outra empresa, até) reconhecia gente da base anterior e mandava a
    // batida com o id de outra pessoa até a primeira lista nova chegar. Sem
    // `await`: a limpeza entra na fila da galeria e invalida a sincronização em voo.
    FaceGaleria.limpar().catch(() => {});
    await persistir(null);
  }, [persistir]);

  const trocarTab = useCallback(async () => {
    const atual = sessaoRef.current;
    if (!atual) return;
    bumpApiSessionGen();
    // O roster era dos postos do TAB que sai; o do próximo vem com o vínculo novo.
    RosterOffline.limpar().catch(() => {});
    // Idem as regras de ponto: são de quem bate no TAB que sai.
    RegrasPonto.limpar().catch(() => {});
    // E a galeria: é a do TAB que sai (ver `sair`).
    FaceGaleria.limpar().catch(() => {});
    await persistir({
      ...atual,
      tab: null,
      id_adm_cliente_tab: null,
      id_adm_cliente: null,
      id_adm_empresa: null,
      nome_razao: null,
      postos: null,
      apelido: null,
      // Os recursos de terminal são do TAB que sai.
      recursos: null,
    });
  }, [persistir]);

  const value = useMemo<TabAuthContextValue>(
    () => ({
      sessao,
      temTirvuId: !!sessao?.Hash,
      isAuthenticated: !!sessao?.Hash && !!sessao?.tab,
      isHydrated,
      location,
      validarTirvuId,
      validarTirvuTab,
      atualizarPostos,
      sair,
      trocarTab,
      refreshLocation,
    }),
    [
      sessao,
      isHydrated,
      location,
      validarTirvuId,
      validarTirvuTab,
      atualizarPostos,
      sair,
      trocarTab,
      refreshLocation,
    ],
  );

  return (
    <TabAuthContext.Provider value={value}>{children}</TabAuthContext.Provider>
  );
}

export function useTabAuth() {
  const ctx = useContext(TabAuthContext);
  if (!ctx) {
    throw new Error("useTabAuth precisa estar dentro de <TabAuthProvider>");
  }
  return ctx;
}
