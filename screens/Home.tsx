import AutoCadastro from "@/components/autocadastro/AutoCadastro";
import BiometriaOffcanvas from "@/components/biometria/BiometriaOffcanvas";
import {
  CortinaDescanso,
  tempoDeDescanso,
  useDescanso,
} from "@/components/home/Descanso";
import MenuHome, { type OpcaoMenu } from "@/components/home/MenuHome";
import MovimentoDoPosto from "@/components/home/MovimentoDoPosto";
import TelaDescansoAtividade from "@/components/home/TelaDescansoAtividade";
import PostosPermitidos from "@/components/home/PostosPermitidos";
import AlertaPanico, { type EstadoAlerta } from "@/components/terminal/AlertaPanico";
import BotoesTerminal from "@/components/terminal/BotoesTerminal";
import ChecklistTerminal from "@/components/terminal/ChecklistTerminal";
import LivroOcorrencia from "@/components/terminal/LivroOcorrencia";
import { useTabAuth } from "@/contexts/TabAuthContext";
import { Terminal, terminalAtivo } from "@/services/Terminal";
import { FaceEngine } from "@/services/FaceEngine";
import { FaceGaleria, type EstadoGaleria } from "@/services/FaceGaleria";
import { janelaDe, situacaoDaJanela } from "@/services/JanelaAtividade";
import { MODO_SO_RECONHECIMENTO } from "@/services/ModoTeste";
import { useQuiosque } from "@/services/Quiosque";
import { RelogioServidor } from "@/services/RelogioServidor";
import { RegrasPonto } from "@/services/RegrasPonto";
import { RosterOffline } from "@/services/RosterOffline";
import {
  statusPonto,
  SyncService,
  type LocalPonto,
  type ResumoDoDia,
  type StatusPonto,
} from "@/services/Sync";
import { Environment } from "@/utils/Environment";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { BottomSheetModal } from "@gorhom/bottom-sheet";
import * as Application from "expo-application";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TJ, TC, TM } from "@/utils/i18n";

const FUNDO = "#f2f7f9";
const CARTAO_ESCURO = "#2b4a57";
const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

const DIAS = [
  TC("domingo"),
  TC("segunda-feira"),
  TC("terça-feira"),
  TC("quarta-feira"),
  TC("quinta-feira"),
  TC("sexta-feira"),
  TC("sábado"),
];
const MESES = [
  TC("janeiro"),
  TC("fevereiro"),
  TC("março"),
  TC("abril"),
  TC("maio"),
  TC("junho"),
  TC("julho"),
  TC("agosto"),
  TC("setembro"),
  TC("outubro"),
  TC("novembro"),
  TC("dezembro"),
];

/**
 * Tique da sincronização automática da galeria de biometrias.
 *
 * ⚠️ O intervalo ESCALA com o tamanho da GALERIA — a soma de todos os postos que
 * o tablet atende, não de um só —, e a razão é memória, não rede.
 * A resposta de `listaBiometrias` traz o descritor de todo mundo em texto: ~4,8 KB
 * por biometria, o que dá 29 MB para 6 mil pessoas. Medido, o pico durante a carga
 * é de ~87 MB — para um índice final de 2,9 MB. Num tablet de 2016, dividindo o
 * heap com a sessão ONNX e o Hermes, repetir esse pico a cada 10 minutos é pedir
 * para o sistema matar o app no meio do expediente.
 *
 * Galerias pequenas continuam com o tique curto (é ele que faz quem acabou de ser
 * cadastrado passar a bater ponto em minutos). Galerias grandes espaçam — lá o
 * cadastro em massa é evento raro, e quem chega novo cadastra pelo app do
 * depender de sincronização.
 *
 * Com o multi-posto, um tablet de 6 postos pequenos pode passar a faixa de um
 * posto grande. É por isso que a conta é sobre `FaceGaleria.pessoas`, o que
 * realmente está carregado, e não sobre o tamanho do posto de registro.
 */
const intervaloSyncGaleria = (pessoas: number) =>
  pessoas > 3000 ? 60 * 60 * 1000 : pessoas > 800 ? 30 * 60 * 1000 : 10 * 60 * 1000;
/**
 * Piso entre duas sincronizações. Existe para o retorno do background não
 * repetir um tique que acabou de rodar, e não para espaçar o tique em si.
 */
const MIN_ENTRE_SYNCS_MS = 60 * 1000;

/**
 * Quando a galeria sincronizou pela última vez — no PROCESSO, não na tela.
 *
 * Era um `useRef` da Home, e cada batida montava uma Home nova (a captura voltava
 * com `router.replace`): o ref nascia em zero e o piso não valia para ninguém.
 * Resultado, a cada batida uma sincronização completa começava no instante em que
 * a próxima pessoa da fila tocava "Registrar". Aqui o piso é um só, qualquer que
 * seja a instância que chamar. Vai junto o dispositivo: trocar o TAB é outra
 * galeria, e a primeira sincronização dela não pode esperar o piso da anterior.
 */
const ultimaSyncGaleria = { dispositivo: 0, em: 0 };

/**
 * Relógio, modelo e galeria do DISCO — uma vez por processo.
 *
 * O `carregarDoDisco` rodava em toda montagem da Home, ou seja, em toda batida:
 * relia o JSON, decodificava o índice inteiro em JS e TROCAVA a galeria em
 * memória, com uma sincronização podendo estar no meio do caminho. O disco só
 * tem novidade na abertura do app; depois disso quem mantém a memória é a
 * sincronização. Memoizado como PROMESSA para duas chamadas simultâneas (boot e
 * foco da mesma montagem) esperarem a mesma carga em vez de dispararem duas.
 *
 * O vínculo (dispositivo + hash do tenant) vai junto porque o cache em disco é
 * de UM vínculo: a galeria confere e recusa um cache de outro TAB ou de outra
 * empresa (ver `FaceGaleria.carregarDoDisco`).
 */
let preparoDoColetor: Promise<ReturnType<typeof FaceEngine.suporteNativo>> | null =
  null;
const prepararColetor = (vinculo: { idTab: number; hash: string }) =>
  (preparoDoColetor ??= (async () => {
    // Antes de tudo: recupera o desvio de relógio já medido, para o aviso da Home
    // e a auditoria da primeira batida (a hora da batida é sempre a do aparelho).
    await RelogioServidor.iniciar().catch(() => {});
    // Aquece o modelo e sobe a galeria do DISCO primeiro: o coletor tem que
    // estar apto a reconhecer antes de qualquer rede — se o posto está sem
    // internet, a batida continua acontecendo.
    const suporte = await FaceEngine.aquecer().catch(() =>
      FaceEngine.suporteNativo(),
    );
    await FaceGaleria.carregarDoDisco(vinculo).catch(() => {});
    return suporte;
  })());

/**
 * Com a galeria ainda sem carga do servidor (vazia, cache descartado, cache antigo
 * migrado à espera da cura), a sincronização é tentada de novo neste intervalo —
 * e não no tique normal, que numa galeria vazia é de 10 minutos. A carga é
 * retomável (lotes), então cada tentativa num link fraco avança um pouco.
 */
const RETENTAR_CARGA_MS = 2 * 60 * 1000;

/** Faixa do intervalo entre duas varreduras do brilho do botão de registrar. */
const BRILHO_MIN_MS = 3000;
const BRILHO_MAX_MS = 10000;
/** Distância mínima entre dois intervalos seguidos. */
const BRILHO_SEPARACAO_MS = 1200;

/**
 * Sorteia o intervalo até a próxima varredura, sempre longe do intervalo
 * anterior.
 *
 * O coletor fica na parede o dia inteiro, e cadência fixa vira ruído de fundo:
 * a pessoa para de enxergar o brilho. Random puro também não resolve, porque
 * sai valor vizinho do anterior com frequência e dois intervalos parecidos
 * seguidos lêem como metrônomo de novo. Então o sorteio acontece no que sobra
 * da faixa depois de excluir a vizinhança do último valor — a diferença sempre
 * aparece, e nunca repete o mesmo intervalo duas vezes seguidas.
 */
function proximoIntervaloBrilho(anterior: number | null): number {
  const faixa = BRILHO_MAX_MS - BRILHO_MIN_MS;
  if (anterior === null) return BRILHO_MIN_MS + Math.random() * faixa;

  const vetadoIni = Math.max(BRILHO_MIN_MS, anterior - BRILHO_SEPARACAO_MS);
  const vetadoFim = Math.min(BRILHO_MAX_MS, anterior + BRILHO_SEPARACAO_MS);
  const util = faixa - (vetadoFim - vetadoIni);
  if (util <= 0) return BRILHO_MIN_MS + Math.random() * faixa;

  // Sorteia no espaço útil e depois "pula" a janela vetada, o que equivale a
  // sortear uniformemente nos dois pedaços que sobraram, sem laço de rejeição.
  const v = BRILHO_MIN_MS + Math.random() * util;
  return v >= vetadoIni ? v + (vetadoFim - vetadoIni) : v;
}

export default function Home() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const {
    sessao,
    isAuthenticated,
    isHydrated,
    trocarTab,
    location,
    atualizarPostos,
  } = useTabAuth();

  const [agora, setAgora] = useState(() => new Date());
  const [ultimos, setUltimos] = useState<LocalPonto[]>([]);
  const [resumo, setResumo] = useState<ResumoDoDia | null>(null);
  const [pendentes, setPendentes] = useState(0);
  // Enviadas ao T-ARC há mais de 15 min sem desfecho do servidor (ver
  // SyncService.contarSemConfirmacao): o normal é segundos.
  const [semConfirmacao, setSemConfirmacao] = useState(0);
  const [galeria, setGaleria] = useState<EstadoGaleria>(FaceGaleria.estado);
  const [suporte, setSuporte] = useState(FaceEngine.suporteNativo());
  const [painelBiometria, setPainelBiometria] = useState(false);
  const [painelPostos, setPainelPostos] = useState(false);
  const [painelCadastro, setPainelCadastro] = useState(false);
  const [menuAberto, setMenuAberto] = useState(false);
  const menuRef = useRef<BottomSheetModal>(null);
  const quiosque = useQuiosque();

  // ── Recursos de TERMINAL (pânico, ocorrência, checklist depois da batida) ──────
  // Fail-closed: sem recurso ligado no TirvuAdm nada disto aparece nem roda.
  const recursos = sessao?.recursos ?? null;
  const [ocorrenciaAberta, setOcorrenciaAberta] = useState(false);
  const [alertaPanico, setAlertaPanico] = useState<EstadoAlerta | null>(null);
  const [alertaMensagem, setAlertaMensagem] = useState<string | null>(null);
  const [checklistAberto, setChecklistAberto] = useState<{
    definicao: any;
    pessoa: { id: number; nome: string };
    idCliente: number;
    /** Os outros checklists da mesma batida, na ordem (raro: mais de um com o mesmo gatilho). */
    resto: any[];
  } | null>(null);

  // ── Janela de atividade ("tempo limite" no TirvuAdm) ───────────────────────
  // Fora do horário a Home dá lugar à tela de descanso e ninguém registra ponto.
  // Recalculado a cada tique do relógio desta tela (1 s), com a hora do
  // APARELHO: é a que carimba a batida (ver services/RelogioServidor.ts).
  const janelaAtividade = useMemo(
    () =>
      janelaDe(
        sessao?.tempoLimite,
        sessao?.horaInicioAtividade,
        sessao?.horaFimAtividade,
      ),
    [sessao?.tempoLimite, sessao?.horaInicioAtividade, sessao?.horaFimAtividade],
  );
  const emDescansoAtividade = !situacaoDaJanela(janelaAtividade, agora).ativo;

  // ── Descanso da tela ───────────────────────────────────────────────────────
  // Em QUALQUER tablet, no horário de funcionamento: com a Home parada a tela
  // apaga para poupar bateria, e um toque acende. Não depende do modo quiosque —
  // ele é sobre tela principal e bloqueio; apagar é sobre bateria, e vale para
  // todo coletor.
  //
  // Sair para a batida, abrir um painel ou o menu desarma — e os painéis são
  // Modals, janelas à parte cujos toques nem chegam ao `onTouchStart` desta tela
  // para reiniciar a contagem.
  //
  // O tempo é o "tempo limite da tela" do Android: com o app aberto o Android não
  // o aplica sozinho (a tela é mantida ligada), então quem aplica é o descanso.
  const [focada, setFocada] = useState(true);
  // O tique da galeria lê o foco por ref: ele mora num `setInterval` que não
  // deve ser recriado a cada troca de tela.
  const focadaRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      setFocada(true);
      focadaRef.current = true;
      return () => {
        setFocada(false);
        focadaRef.current = false;
      };
    }, []),
  );
  const descanso = useDescanso(
    focada &&
      !painelBiometria &&
      !painelCadastro &&
      !painelPostos &&
      !menuAberto &&
      // Telas do terminal são Modals (toques não chegam aqui): não apagam por baixo.
      !ocorrenciaAberta &&
      !checklistAberto &&
      !alertaPanico &&
      // Fora do horário quem cuida da tela é a de descanso de atividade, que tem
      // a própria penumbra.
      !emDescansoAtividade,
    tempoDeDescanso(quiosque.tempoTelaMs),
  );

  const abrirMenu = useCallback(() => menuRef.current?.present(), []);

  const opcoesMenu = useMemo<OpcaoMenu[]>(
    () => [
      {
        chave: "acesso",
        rotulo: T("Acesso restrito"),
        descricao: quiosque.suportado
          ? T("Biometrias do posto e modo quiosque (login do TirvuAdm)")
          : T("Cadastro de biometrias do posto (login do TirvuAdm)"),
        icone: "finger-print",
        // A bolinha de pendentes seguiu a opção: era o alerta do ícone que saiu do
        // cabeçalho, e ele avisa sobre batidas que ainda não subiram.
        alerta: pendentes > 0,
      },
      {
        chave: "cadastro",
        rotulo: T("Cadastro"),
        descricao: T("Cadastre a sua biometria pelo CPF"),
        icone: "person-add",
      },
      {
        chave: "postos",
        rotulo: T("Postos permitidos"),
        descricao: T("Postos de serviço que este coletor atende"),
        icone: "location",
      },
      // Só com o livro ligado no TirvuAdm — sem ele, o menu é o de sempre.
      ...(recursos?.livroOcorrencia
        ? [
            {
              chave: "ocorrencia",
              rotulo: T("Registrar ocorrência"),
              descricao: T("Livro de ocorrências do posto: a central recebe na hora"),
              icone: "book" as const,
            },
          ]
        : []),
    ],
    [pendentes, quiosque.suportado, recursos?.livroOcorrencia],
  );

  /**
   * O DISPOSITIVO — é ele que define a galeria agora.
   *
   * A face virou única por colaborador e o vínculo passou a ser com o aparelho
   * (`tab_adm_colaboradores_facial_locais`), então a galeria deixou de ser "quem
   * é dos meus postos" e virou "quem está ligado a este coletor". Os postos
   * permitidos continuam valendo, mas para outra coisa: são a trava do
   * autocadastro (só se cadastra aqui quem está lotado num deles).
   */
  const idDispositivo = sessao?.id_adm_cliente_tab ?? 0;

  // `Array.isArray` e não `?? []`: a sessão vem do disco, gravada por outra versão
  // do app, e `??` não protege de um campo presente com o formato errado.
  const permitidos = Array.isArray(sessao?.postos) ? sessao.postos : [];

  /**
   * A lista de últimos registros aparece? (TirvuAdm, por coletor.)
   *
   * Só um 'N' EXPLÍCITO esconde. Sessão gravada antes deste campo existir,
   * backend ainda sem a coluna, resposta estranha — tudo isso cai em mostrar,
   * que é o comportamento que os coletores já têm hoje. O contrário faria uma
   * atualização de app apagar a lista do parque inteiro de uma vez.
   */
  const mostraRegistros = sessao?.mostraUltimosRegistros !== "N";

  const chavePostos = permitidos
    .map((p) => p.id_adm_cliente)
    .filter((id) => id > 0)
    .sort((a, b) => a - b)
    .join(",");

  // A sincronização da galeria lê os postos por aqui para rebaixar o roster
  // offline. Ref, e não dependência dela: `sincronizarGaleria` alimenta os efeitos
  // de boot e do tique, e recriá-la a cada troca de postos recarregaria a galeria
  // inteira do disco.
  const chavePostosRef = useRef(chavePostos);
  useEffect(() => {
    chavePostosRef.current = chavePostos;
  }, [chavePostos]);

  /** "COMERCIAL" com um posto; "6 POSTOS" com vários; nada sem vínculo. */
  const rotuloPosto = useMemo(() => {
    const quantos = permitidos.length;
    if (quantos > 1) return `${quantos} POSTOS`;
    const unico = permitidos[0];
    // Apelido primeiro, como no TirvuAdm: é o nome curto que o pessoal do posto
    // usa, e aqui o espaço é uma linha de 11px embaixo do relógio.
    const nome =
      unico?.nome_apelido?.trim() ||
      unico?.nome_razao?.trim() ||
      sessao?.nome_razao?.trim();
    return nome ? nome.toUpperCase() : null;
    // `chavePostos` (string) no lugar de `permitidos`: a lista é um array novo a
    // cada render e recalcularia isto sempre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chavePostos, permitidos, sessao?.nome_razao]);

  const escolherOpcao = useCallback((chave: string) => {
    menuRef.current?.dismiss();
    if (chave === "acesso") setPainelBiometria(true);
    else if (chave === "cadastro") setPainelCadastro(true);
    else if (chave === "postos") setPainelPostos(true);
    else if (chave === "ocorrencia") setOcorrenciaAberta(true);
  }, []);

  // O "Cadastrar" da tela de reconhecimento chega aqui como parâmetro: quem não
  // foi identificado volta para a Home já com o CPF na tela, sem ter que achar o
  // menu. O parâmetro é LIMPO na hora — sem isso ele fica na rota e o painel
  // reabriria sozinho toda vez que a Home voltasse a ganhar foco.
  //
  // Chega por `router.dismissTo`, que volta a ESTA Home (não monta outra) e troca
  // os parâmetros dela pelos da volta. Por isso a limpeza para "" funciona de
  // uma batida para a outra: a volta seguinte traz de novo "cadastro", o valor
  // muda e este efeito roda outra vez.
  const { abrir, checklistColab, checklistNome, checklistPosto, checklistTipo } = useLocalSearchParams<{
    abrir?: string;
    /** Batida aceita: quem bateu e o tipo da batida, para o checklist do ponto (ver Reconhecimento). */
    checklistColab?: string;
    checklistNome?: string;
    checklistPosto?: string;
    checklistTipo?: string;
  }>();
  useEffect(() => {
    if (abrir !== "cadastro") return;
    // Fora do horário de atividade o autocadastro não abre: ele termina
    // registrando o ponto. Só chega aqui quem entrou na câmera antes de a janela
    // fechar.
    //
    // A hora é a de AGORA, e não o `agora` do relógio da tela: com a câmera por
    // cima o relógio da Home fica parado, e o parâmetro chega no mesmo instante
    // em que ela volta ao foco — antes do primeiro tique trazer a hora certa.
    const foraDoHorario = !situacaoDaJanela(janelaAtividade, new Date()).ativo;
    if (!foraDoHorario) setPainelCadastro(true);
    // String vazia, não `undefined`: a limpeza precisa deixar um valor que o
    // guarda acima rejeite, e `undefined` já apareceu serializado como a string
    // "undefined" dependendo da versão do router.
    router.setParams({ abrir: "" });
  }, [abrir, router, janelaAtividade]);

  // ── Terminal: sinal de vida e energia ──────────────────────────────────────
  // Só com algum recurso de terminal ligado (é o que põe o tablet no monitoramento da
  // central) e com o coletor vinculado. A sessão é lida por ref: o sinal não pode reiniciar
  // a cada regravação da sessão (ela é regravada a cada sincronização de postos).
  const sessaoTerminalRef = useRef(sessao);
  useEffect(() => {
    sessaoTerminalRef.current = sessao;
  }, [sessao]);
  const monitorarTerminal = isAuthenticated && terminalAtivo(recursos);
  useEffect(() => {
    if (!monitorarTerminal) return;
    return Terminal.monitorar(() => sessaoTerminalRef.current);
  }, [monitorarTerminal, sessao?.Hash, sessao?.id_adm_cliente_tab]);


  /** O posto do terminal (pânico, ocorrência): o de registro, senão o primeiro permitido. */
  const postoDoTerminal =
    Number(sessao?.id_adm_cliente) || Number(permitidos[0]?.id_adm_cliente) || 0;

  // Batida aceita → checklist de quem bateu. Chega por `router.dismissTo` com os params
  // (mesma via do "Cadastrar"), que são LIMPOS na hora para não reabrir no próximo foco.
  //
  // ⚠️ Sem cleanup que cancele a carga: limpar os params re-renderiza com `checklistColab`
  // vazio e roda o cleanup deste MESMO efeito — um `vivo = false` ali descartava a definição
  // que acabou de chegar e o checklist nunca abria. O que protege é a montagem da tela.
  const homeMontadaRef = useRef(true);
  useEffect(() => {
    homeMontadaRef.current = true;
    return () => {
      homeMontadaRef.current = false;
    };
  }, []);
  useEffect(() => {
    const idColab = Number(checklistColab) || 0;
    if (!idColab) return;
    const nome = String(checklistNome ?? "");
    const posto = Number(checklistPosto) || postoDoTerminal;
    const tipo = Number(checklistTipo) || 0;
    router.setParams({ checklistColab: "", checklistNome: "", checklistPosto: "", checklistTipo: "" });
    (async () => {
      // O checklist do registro de ponto desta pessoa para esta batida (cadastro do checklist:
      // gatilho "Ponto eletrônico" + público-alvo). Nenhum = nada abre.
      let lista = await Terminal.checklistsDaBatida(sessaoTerminalRef.current, idColab, tipo).catch(
        () => [] as any[],
      );
      // A batida ainda subindo: o servidor decide pelo tipo que ELE deu a ela. Uma segunda pergunta,
      // alguns segundos depois, pega a batida já gravada.
      if (!lista.length) {
        await new Promise((r) => setTimeout(r, 6000));
        if (!homeMontadaRef.current) return;
        lista = await Terminal.checklistsDaBatida(sessaoTerminalRef.current, idColab, tipo).catch(
          () => [] as any[],
        );
      }
      if (!homeMontadaRef.current || !lista.length) return;
      const [definicao, ...resto] = lista;
      setChecklistAberto({ definicao, pessoa: { id: idColab, nome }, idCliente: posto, resto });
    })();
    // Só a chegada do parâmetro dispara; o resto é lido no instante.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checklistColab]);

  const acionarPanico = useCallback(async () => {
    setAlertaMensagem(null);
    setAlertaPanico("enviando");
    const nomePosto =
      (Array.isArray(sessao?.postos) ? sessao.postos : []).find(
        (p) => p.id_adm_cliente === postoDoTerminal,
      )?.nome_razao ??
      sessao?.nome_razao ??
      "";
    const coletor = [sessao?.apelido, sessao?.tab].filter(Boolean).join(" / ");
    const r = await Terminal.enviarEvento(
      "PANICO",
      {
        idCliente: postoDoTerminal,
        texto: `Botão de pânico acionado no coletor ${coletor}${nomePosto ? ` (${nomePosto})` : ""}.`,
        latitude: location?.latitude && location.latitude !== "0" ? location.latitude : null,
        longitude: location?.longitude && location.longitude !== "0" ? location.longitude : null,
      },
      { prioritario: true, sessao },
    );
    setAlertaMensagem(r.erro ?? null);
    setAlertaPanico(r.enviado ? "enviado" : r.pendente ? "pendente" : "erro");
  }, [postoDoTerminal, sessao, location]);

  // Estáveis de propósito: as telas do terminal armam timers (confirmação, inatividade)
  // com o `aoFechar` nas dependências, e a Home redesenha a cada segundo (relógio).
  const fecharOcorrencia = useCallback(() => setOcorrenciaAberta(false), []);
  // Fechou um checklist: abre o próximo da mesma batida, se houver
  const fecharChecklist = useCallback(
    () =>
      setChecklistAberto((atual) => {
        if (!atual?.resto?.length) return null;
        const [definicao, ...resto] = atual.resto;
        return { ...atual, definicao, resto };
      }),
    [],
  );
  const fecharAlerta = useCallback(() => setAlertaPanico(null), []);
  const abrirOcorrencia = useCallback(() => setOcorrenciaAberta(true), []);

  const paisagem = width > height;

  // ── Relógio ────────────────────────────────────────────────────────────────
  // Cada tique cai na virada do segundo e reagenda a partir da hora de AGORA:
  // com um setInterval(1000) cru o relógio "pula" segundos ao longo do dia (o
  // timer do JS atrasa alguns ms por ciclo e o erro acumula). Num coletor a hora
  // na tela é a hora do ponto.
  //
  // O ritmo acompanha o que está na tela, por causa da bateria — cada tique
  // redesenha a Home inteira:
  //   • apagada: PARADO. Ninguém vê a hora debaixo da cortina, e ao acender o
  //     primeiro tique já traz a hora certa;
  //   • fora do horário: um por MINUTO. A tela de descanso cobre a Home e tem o
  //     próprio relógio; aqui o tique só serve para perceber a janela abrindo, e
  //     janela sempre vira em minuto cheio (HH:mm);
  //   • no resto: um por segundo.
  //
  // E PARADO também sem foco: com a câmera aberta por cima, a Home continua
  // montada (a pilha guarda a tela de baixo), e um tique por segundo redesenhava
  // a Home inteira atrás da câmera, disputando o JS com o reconhecimento. Quando
  // a Home volta ao foco o efeito roda de novo e o primeiro tique já traz a hora
  // certa.
  const ritmoRelogio =
    !focada || descanso.dormindo
      ? "parado"
      : emDescansoAtividade
        ? "minuto"
        : "segundo";

  useEffect(() => {
    if (ritmoRelogio === "parado") return;
    const passo = ritmoRelogio === "minuto" ? 60 * 1000 : 1000;
    let timer: ReturnType<typeof setTimeout>;
    const tique = () => {
      const agoraMs = Date.now();
      setAgora(new Date(agoraMs));
      timer = setTimeout(tique, passo - (agoraMs % passo));
    };
    tique();
    return () => clearTimeout(timer);
  }, [ritmoRelogio]);

  useEffect(() => {
    if (isHydrated && !isAuthenticated) router.replace("/onboarding");
  }, [isHydrated, isAuthenticated, router]);

  // ── Galeria de biometrias ──────────────────────────────────────────────────
  useEffect(() => {
    FaceGaleria.aoProgredir = setGaleria;
    return () => {
      FaceGaleria.aoProgredir = null;
    };
  }, []);

  const sincronizarGaleria = useCallback(
    /**
     * `agora` pula o piso de 1 minuto entre sincronizações; `recalcular` descarta
     * os descritores do banco e refaz tudo a partir das fotos.
     *
     * São coisas separadas de propósito. Eram um sinalizador só, e nesse formato o
     * "puxar para atualizar" — que é um gesto barato, feito por impulso — teria que
     * escolher entre esperar o piso ou disparar o recálculo da galeria inteira,
     * que baixa uma foto por pessoa e leva minutos.
     */
    async (opcoes?: { agora?: boolean; recalcular?: boolean }) => {
      if (!sessao?.Hash) return;
      const agoraMs = Date.now();
      const pular = opcoes?.agora || opcoes?.recalcular;
      if (
        !pular &&
        ultimaSyncGaleria.dispositivo === idDispositivo &&
        agoraMs - ultimaSyncGaleria.em < MIN_ENTRE_SYNCS_MS
      ) {
        return;
      }
      ultimaSyncGaleria.dispositivo = idDispositivo;
      ultimaSyncGaleria.em = agoraMs;
      if (idDispositivo <= 0) return;

      // Nunca antes da carga do disco, venha a chamada de onde vier (boot, foco,
      // tique, puxar para atualizar): sincronizar sobre uma galeria que o disco
      // ainda vai substituir é o descasamento pessoas × índice que a sincronização
      // não tem como desfazer. Depois da primeira vez a espera é gratuita.
      await prepararColetor({ idTab: idDispositivo, hash: sessao.Hash });

      // A lista de postos é atualizada no MESMO tique, embora não seja mais ela
      // que define a galeria: é a trava do autocadastro, e um posto desvinculado
      // no TirvuAdm precisa parar de aceitar gente aqui sem esperar o app ser
      // reaberto. Falha aqui não impede a galeria de sincronizar.
      //
      // A mesma resposta traz `mostraUltimosRegistros`, então é por aqui que
      // desligar a lista no TirvuAdm chega ao coletor — no tique (10 a 60 min,
      // conforme a galeria) ou na hora, se alguém puxar a tela para atualizar.
      //
      // Com os postos em mãos vai também o roster do autocadastro offline — quem é
      // desses postos, guardado para conferir CPF sem internet. Sem `await`: ele
      // tem validade própria (horas) e não pode segurar a galeria.
      const hash = sessao.Hash;
      const dispositivo = idDispositivo;
      atualizarPostos()
        .then((r) => {
          const ids =
            r.ok && r.postos?.length
              ? r.postos.map((p) => Number(p.id_adm_cliente))
              : chavePostosRef.current.split(",").map(Number);
          return RosterOffline.atualizar(hash, dispositivo, ids);
        })
        .catch(() => {});

      // As regras de ponto de quem bate aqui (jornada, postos, lançamentos) — é com elas
      // que as travas da batida valem offline (services/RegrasPonto.ts). Mesmo tique e sem
      // await: a resposta é condicional e quase sempre "sem mudança".
      RegrasPonto.sincronizarRegras(hash, dispositivo).catch(() => {});

      await FaceGaleria.sincronizar(idDispositivo, sessao.Hash, {
        forcarRecalculo: opcoes?.recalcular,
      });
    },
    [sessao?.Hash, idDispositivo, atualizarPostos],
  );

  useEffect(() => {
    if (!isAuthenticated) return;
    (async () => {
      // A preparação (relógio, modelo, disco) é do PROCESSO — ver
      // `prepararColetor`. Aqui só se espera por ela e se colhe o suporte nativo.
      setSuporte(
        await prepararColetor({ idTab: idDispositivo, hash: sessao?.Hash ?? "" }),
      );
      await sincronizarGaleria().catch(() => {});
    })();
    // O vínculo é lido do render em que a sessão autenticou; a carga do disco é
    // uma por processo, e depois dela quem manda é a sincronização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, sincronizarGaleria]);

  // Quem é cadastrado no portal (ou em outro coletor do mesmo posto) só passa a
  // ser reconhecido aqui depois de uma sincronização. O backend não tem canal de
  // push, então o mais perto de tempo real que dá é o tique curto somado ao
  // retorno do background e à volta da câmera (o foco, mais abaixo): quem acabou
  // de cadastrar costuma pegar o coletor na mão logo em seguida, e aí a lista já
  // vem certa.
  //
  // Só com a Home À VISTA. Com a câmera aberta por cima, uma sincronização que
  // cai no caminho pesado (remontar, gravar e calibrar a galeria) roda no mesmo
  // JS do reconhecimento e congela a tela de quem está batendo ponto. O tique
  // perdido não se perde: a volta para a Home sincroniza, respeitado o piso.
  useEffect(() => {
    if (!isAuthenticated) return;

    const tique = setInterval(
      () => {
        if (focadaRef.current) sincronizarGaleria().catch(() => {});
      },
      intervaloSyncGaleria(FaceGaleria.pessoas.length),
    );

    const sub = AppState.addEventListener("change", (estado) => {
      if (estado === "active" && focadaRef.current) {
        sincronizarGaleria().catch(() => {});
      }
    });

    // Galeria à espera da carga do servidor: tenta de novo em intervalo curto.
    // Sem isto, um tablet que abriu sem rede no dia da atualização (cache
    // descartado ou migrado) só voltava a tentar no tique de 10 minutos — ou
    // nunca, se ninguém tocasse na tela.
    const retentar = setInterval(() => {
      if (
        focadaRef.current &&
        sessao?.Hash &&
        FaceGaleria.aguardandoCarga(idDispositivo, sessao.Hash)
      ) {
        sincronizarGaleria().catch(() => {});
      }
    }, RETENTAR_CARGA_MS);

    return () => {
      clearInterval(tique);
      clearInterval(retentar);
      sub.remove();
    };
  }, [isAuthenticated, sincronizarGaleria, idDispositivo, sessao?.Hash]);

  // ── Últimos registros ──────────────────────────────────────────────────────
  const recarregarPontos = useCallback(async () => {
    // O resumo é carregado SEMPRE, mesmo com a lista à mostra: ele custa uma
    // passada no mesmo mapa que já está sendo lido, e desligar a lista no
    // TirvuAdm passa a valer no tique seguinte sem a tela nascer vazia.
    const [lista, qtd, dia, semDesfecho] = await Promise.all([
      SyncService.getUltimosPontos(12),
      SyncService.contarPendentes(),
      SyncService.getResumoDoDia(),
      SyncService.contarSemConfirmacao(15),
    ]);
    setUltimos(lista);
    setPendentes(qtd);
    setResumo(dia);
    setSemConfirmacao(semDesfecho);
  }, []);

  useFocusEffect(
    useCallback(() => {
      recarregarPontos();
      SyncService.syncAll().then(recarregarPontos).catch(() => {});
      // A volta da câmera também sincroniza a galeria, com o piso de 1 minuto do
      // processo. Antes quem fazia isso era a Home NOVA que cada batida montava —
      // sem piso nenhum. A captura agora volta para esta mesma Home, e sem esta
      // linha a propagação entre coletores do mesmo local ("cadastrou no tab 1,
      // bate no tab 3") cairia para o tique de 10 a 60 minutos.
      sincronizarGaleria().catch(() => {});
    }, [recarregarPontos, sincronizarGaleria]),
  );

  /**
   * Puxar para atualizar, na lista de registros.
   *
   * É o gesto que o fiscal já tenta por reflexo quando alguém cadastrado no
   * portal não aparece, ou quando uma batida ficou pendente e ele quer saber se
   * subiu. Sem ele a única saída era esperar o tique — que vai de 10 a 60 minutos
   * conforme o tamanho da galeria — ou fechar e abrir o app.
   *
   * Faz o pacote inteiro: drena a fila offline, recarrega os últimos registros e
   * sincroniza a galeria pulando o piso de 1 minuto (`agora`). NÃO recalcula os
   * descritores: isso é o botão do card, custa uma foto por pessoa e leva
   * minutos — não pode sair de um gesto feito por impulso.
   */
  const [atualizando, setAtualizando] = useState(false);

  const puxarParaAtualizar = useCallback(async () => {
    if (atualizando) return;
    setAtualizando(true);
    try {
      await SyncService.syncAll().catch(() => {});
      await recarregarPontos().catch(() => {});
      await sincronizarGaleria({ agora: true }).catch(() => {});
    } finally {
      setAtualizando(false);
    }
  }, [atualizando, recarregarPontos, sincronizarGaleria]);

  const logoEmpresa = useMemo(() => {
    const arquivo = sessao?.img_logo_horizontal ?? sessao?.img_logo;
    return arquivo ? `${Environment.IMAGES_BASE}${arquivo}` : null;
  }, [sessao]);

  // Um toque na tela de descanso confere se o horário mudou no TirvuAdm: quem
  // corrigiu a janela não pode depender do tique da galeria (10 a 60 min) para o
  // coletor voltar. Teto de uma consulta por minuto — toque em tablet de parede
  // vem em rajada.
  const ultimaConferenciaRef = useRef(0);
  const conferirHorario = useCallback(() => {
    const agoraMs = Date.now();
    if (agoraMs - ultimaConferenciaRef.current < 60 * 1000) return;
    ultimaConferenciaRef.current = agoraMs;
    atualizarPostos().catch(() => {});
  }, [atualizarPostos]);

  const confirmarTrocaDeTab = useCallback(async () => {
    const pendentesAgora = await SyncService.contarPendentes();
    Alert.alert(
      T("Desvincular este dispositivo?"),
      pendentesAgora > 0
        ? T("Existem {pendentesAgora} batida(s) ainda não enviadas. Elas continuam salvas no aparelho, mas só serão enviadas quando o mesmo Tirvu ID voltar a ser usado aqui.", { pendentesAgora })
        : T("O coletor voltará para a tela de vínculo e este posto ficará sem registro de ponto até um novo Tirvu TAB ser informado."),
      [
        { text: T("Cancelar"), style: "cancel" },
        {
          text: T("Desvincular"),
          style: "destructive",
          onPress: () => trocarTab(),
        },
      ],
    );
  }, [trocarTab]);

  const hora = `${String(agora.getHours()).padStart(2, "0")}:${String(
    agora.getMinutes(),
  ).padStart(2, "0")}`;
  const segundos = String(agora.getSeconds()).padStart(2, "0");
  // Capitaliza só a inicial. `textTransform: "capitalize"` no estilo subia TODA
  // palavra e virava "Sábado, 22 De Agosto De 2026".
  const dataExtenso = (() => {
    const texto = T("{dia}, {n} de {mes} de {ano}", {
      dia: TM(DIAS[agora.getDay()]),
      n: agora.getDate(),
      mes: TM(MESES[agora.getMonth()]),
      ano: agora.getFullYear(),
    });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  })();

  // Em DEV sem os módulos nativos (Expo Go) a galeria nunca fica "pronta" — não há
  // como gerar descritor. O botão continua liberado porque a tela de destino tem a
  // ponte de depuração; travá-lo aqui tornaria o app inteiro inalcançável no Expo Go.
  //
  // E onde o fiscal liberou o registro por CPF, o botão vale MESMO SEM GALERIA. O
  // CPF só é oferecido dentro da câmera, e a câmera só abre por este botão: com a
  // galeria vazia (cache descartado na atualização, sem rede para a carga) o
  // posto ficava sem registrar ponto de jeito nenhum — nem pelo CPF, que funciona
  // offline. A câmera, sem biometrias, já abre direto no CPF.
  const permiteCpf = sessao?.permiteRegistroCpf === "S";
  const reconhecimentoPronto = galeria.pronta || (__DEV__ && !suporte.reconhecimento);
  const podeRegistrar = reconhecimentoPronto || permiteCpf;

  // Avisos do aparelho. Recalculados a cada render da lista de registros (que já
  // roda a cada foco e a cada sincronização) — não vale um efeito próprio.
  const avisoRelogio = RelogioServidor.aviso();
  const semLocalizacao =
    !location || (location.latitude === "0" && location.longitude === "0");
  const progresso =
    galeria.total > 0
      ? Math.round((galeria.processados / galeria.total) * 100)
      : 0;

  return (
    // A tela NÃO rola. Relógio e botão de registrar são o conteúdo fixo do
    // coletor: se a página inteira rolasse, um toque desastrado deixaria o botão
    // fora de vista para a próxima pessoa da fila. Só a lista de registros rola.
    <View
      style={{ flex: 1, backgroundColor: FUNDO }}
      onTouchStart={descanso.registrarToque}
    >
        {/* ── Cabeçalho escuro: logos + relógio ─────────────────────────── */}
        <View
          style={{
            backgroundColor: Theme.Colors.Primary,
            paddingTop: insets.top + 12,
            paddingHorizontal: 20,
            paddingBottom: 26,
            borderBottomLeftRadius: 26,
            borderBottomRightRadius: 26,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            {/* Logo da EMPRESA num chip branco, à esquerda — mesma posição do
                seletor de empresa do app do colaborador. */}
            <View
              style={{
                backgroundColor: "white",
                borderRadius: 12,
                paddingHorizontal: 10,
                paddingVertical: 8,
                maxWidth: width * 0.34,
                minWidth: 74,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {logoEmpresa ? (
                <Image
                  source={{ uri: logoEmpresa }}
                  style={{ width: 74, height: 26, resizeMode: "contain" }}
                />
              ) : (
                <Text
                  numberOfLines={1}
                  style={{
                    color: Theme.Colors.Primary,
                    fontSize: 11,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {sessao?.nome_razao ?? T("TIRVUTAB")}
                </Text>
              )}
            </View>

            {/* Logo com a versão embaixo. Discreta de propósito — quem olha o
                coletor quer a hora, não o número da build —, mas presente: é a
                primeira coisa que o suporte pergunta e não dá para pedir a quem
                está no posto que vá procurar em ajustes do Android. */}
            <View style={{ alignItems: "center" }}>
              <Image
                source={require("@/assets/images/logo_tirvu_horizontal_branco.png")}
                style={{ width: 116, height: 34, resizeMode: "contain" }}
              />
              {Application.nativeApplicationVersion ? (
                <Text
                  style={{
                    color: "rgba(255,255,255,0.38)",
                    fontSize: 7,
                    letterSpacing: 0.6,
                    marginTop: -12,
                    marginLeft: 50
                  }}
                >
                  v{Application.nativeApplicationVersion}
                  {Application.nativeBuildVersion
                    ? ` (${Application.nativeBuildVersion})`
                    : ""}
                </Text>
              ) : null}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {/* Pressão longa desvincula o aparelho — escondido de propósito
                  (o coletor fica exposto ao público) e com confirmação. */}
              <Pressable
                onLongPress={confirmarTrocaDeTab}
                delayLongPress={1500}
                hitSlop={10}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 14,
                  // Teto para o apelido longo TRUNCAR em vez de empurrar a logo
                  // e o menu para fora do cabeçalho.
                  maxWidth: width * 0.26,
                  backgroundColor: "rgba(255,255,255,0.12)",
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{ color: "rgba(255,255,255,0.75)", fontSize: 11 }}
                >
                  {sessao?.tab}
                </Text>
                {/* O apelido embaixo do código, não no lugar dele: `T-539`
                    identifica a licença para o suporte, o apelido diz QUAL
                    aparelho é este para quem está no posto. Num posto com dois
                    coletores, é o apelido que resolve "deu erro em qual?". */}
                {sessao?.apelido ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: "rgba(255,255,255,0.45)",
                      fontSize: 9,
                      letterSpacing: 0.3,
                      marginTop: -1,
                    }}
                  >
                    {sessao.apelido.toUpperCase()}
                  </Text>
                ) : null}
              </Pressable>

              {/* Três pontinhos: um alvo só no cabeçalho para TODAS as ações que
                  não são bater ponto. As opções (e os ícones que cada uma tinha
                  quando era um atalho solto aqui) vivem no menu — ver
                  components/home/MenuHome.tsx. */}
              <Pressable
                onPress={abrirMenu}
                hitSlop={10}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 19,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: "rgba(255,255,255,0.12)",
                }}
              >
                <Ionicons name="ellipsis-vertical" size={19} color="white" />
                {pendentes > 0 ? (
                  <View
                    style={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      width: 9,
                      height: 9,
                      borderRadius: 5,
                      backgroundColor: Theme.Colors.Warning,
                    }}
                  />
                ) : null}
              </Pressable>
            </View>
          </View>

          {/* Relógio — o herói da tela num coletor */}
          <View style={{ alignItems: "center", marginTop: 18 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-end" }}>
              <Text
                style={{
                  color: "white",
                  fontFamily: Theme.FontFamily.Bold,
                  fontSize: paisagem ? 76 : 66,
                  lineHeight: paisagem ? 84 : 74,
                  letterSpacing: -2,
                }}
              >
                {hora}
              </Text>
              <Text
                style={{
                  color: "rgba(255,255,255,0.5)",
                  fontFamily: Theme.FontFamily.SemiBold,
                  fontSize: 24,
                  marginBottom: 12,
                  marginLeft: 6,
                }}
              >
                {segundos}
              </Text>
            </View>
            <Text
              style={{
                color: "rgba(255,255,255,0.72)",
                fontSize: 13,
                marginTop: -2,

              }}
            >
              {dataExtenso}
            </Text>
            {/* Posto sob a data. Com um posto é o nome dele; com vários o nome de
                um só seria MENTIRA (o coletor atende todos), então vira a
                contagem. Nos dois casos leva para a lista — é o caminho natural
                de quem bate o olho aqui e pergunta "que postos são?". */}
            {rotuloPosto ? (
              <Pressable
                onPress={() => setPainelPostos(true)}
                hitSlop={12}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  marginTop: 6,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: "rgba(255,255,255,0.45)",
                    fontSize: 11,
                    letterSpacing: 0.4,
                  }}
                >
                  {rotuloPosto}
                </Text>
                <Ionicons
                  name="chevron-forward"
                  size={11}
                  color="rgba(255,255,255,0.45)"
                />
              </Pressable>
            ) : null}
          </View>
        </View>

        <View style={{ paddingHorizontal: 18, paddingTop: 20 }}>
          {/* ── Card de registro ──────────────────────────────────────────── */}
          <View
            style={{
              backgroundColor: CARTAO_ESCURO,
              borderRadius: 26,
              padding: 24,
              paddingBottom: 26,
              overflow: "hidden",
            }}
          >
            {/* Círculo decorativo, como no card de próximo registro do app */}
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                right: -56,
                top: -46,
                width: 220,
                height: 220,
                borderRadius: 110,
                backgroundColor: "rgba(43,110,150,0.35)",
              }}
            />

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 999,
                  backgroundColor: "rgba(255,255,255,0.10)",
                }}
              >
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    // Verde só com o RECONHECIMENTO pronto: registrando só pelo
                    // CPF (galeria ainda sem carga) o coletor funciona, mas
                    // degradado — e o fiscal precisa ver isso de longe.
                    backgroundColor: reconhecimentoPronto
                      ? "#4ade80"
                      : Theme.Colors.Warning,
                  }}
                />
                <Text
                  style={{
                    color: "white",
                    fontSize: 11,
                    letterSpacing: 0.6,
                    fontFamily: Theme.FontFamily.SemiBold,
                  }}
                >
                  {T("REGISTRO DE PONTO")}
                </Text>
              </View>
              <Text
                style={{
                  color: "rgba(255,255,255,0.85)",
                  fontSize: 15,
                  fontFamily: Theme.FontFamily.SemiBold,
                }}
              >
                {hora}
              </Text>
            </View>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 16,
                marginTop: 18,
              }}
            >
              <View
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: 42,
                  backgroundColor: "rgba(255,255,255,0.12)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Ionicons name="scan-outline" size={40} color="white" />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  style={{
                    color: "white",
                    fontSize: 26,
                    lineHeight: 31,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {T("Olhe para a câmera")}
                </Text>
                <Text
                  style={{
                    color: "rgba(255,255,255,0.7)",
                    fontSize: 13.5,
                    marginTop: 4,
                    lineHeight: 19,
                  }}
                >
                  {T("O coletor reconhece você e registra o ponto. Não precisa digitar nada.")}
                </Text>
              </View>
            </View>

            {/* Estado da galeria */}
            <View style={{ marginTop: 16, minHeight: 18 }}>
              {galeria.carregando ? (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <ActivityIndicator
                    size="small"
                    color="rgba(255,255,255,0.8)"
                  />
                  <Text
                    style={{ color: "rgba(255,255,255,0.8)", fontSize: 12 }}
                  >
                    {TJ("Preparando biometrias deste coletor ({0}%)", [progresso])}</Text>
                </View>
              ) : !suporte.reconhecimento ? (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <Ionicons
                    name="construct-outline"
                    size={13}
                    color="#ffd7ae"
                  />
                  <Text style={{ color: "#ffd7ae", fontSize: 12 }}>
                    {__DEV__
                      ? T("Sem módulos nativos · modo depuração ({n} no cadastro)", { n: FaceGaleria.pessoas.length })
                      : T("Reconhecimento indisponível neste app")}
                  </Text>
                </View>
              ) : galeria.pronta ? (
                <Pressable onPress={() => sincronizarGaleria({ recalcular: true })}>
                  <Text
                    style={{ color: "rgba(255,255,255,0.55)", fontSize: 12 }}
                  >
                    {T("{n} biometrias prontas", { n: FaceGaleria.comBiometria().length })}
                    {galeria.somenteLocal ? T(" (local)") : ""}
                    {/* Enquanto o reprocessamento das biometrias legadas roda, uma
                        parte do posto AINDA não é reconhecida. Sem dizer isso, o
                        fiscal atende "fulano não bate ponto" como se fosse defeito,
                        quando é só a fila de segundo plano que não chegou lá. */}
                    {galeria.pendentesDeDescritor > 0
                      ? galeria.pendentesDeDescritor > 1
                        ? T(" · {n} sendo preparadas", { n: galeria.pendentesDeDescritor })
                        : T(" · {n} sendo preparada", { n: galeria.pendentesDeDescritor })
                      : ""}
                    {/* Cadastros feitos sem internet que ainda não subiram: já
                        reconhecem aqui, e o fiscal vê que falta rede para eles
                        valerem nos outros coletores. */}
                    {galeria.cadastrosPendentes > 0
                      ? galeria.cadastrosPendentes > 1
                        ? T(" · {n} cadastros aguardando envio", { n: galeria.cadastrosPendentes })
                        : T(" · {n} cadastro aguardando envio", { n: galeria.cadastrosPendentes })
                      : ""}
                    {T(" · tocar para recalcular")}
                  </Text>
                </Pressable>
              ) : FaceGaleria.pessoas.length === 0 ? (
                <Text style={{ color: "#ffd7ae", fontSize: 12 }}>
                  {T("Nenhuma biometria vinculada a este coletor")}
                </Text>
              ) : galeria.reprocessando || galeria.pendentesDeDescritor > 0 ? (
                /* Tem gente vinculada, e os descritores estão sendo refeitos a
                   partir das fotos.

                   Este é o estado logo depois de "tocar para recalcular": o
                   `forcarRecalculo` DESCARTA os descritores do banco de propósito,
                   então `pronta` fica falso até o reprocessamento em segundo plano
                   baixar as fotos e refazer tudo. Antes caía no "nenhuma biometria
                   vinculada", que diz outra coisa — e assusta: quem acabou de tocar
                   no rótulo lia que tinha acabado de apagar a galeria do posto. */
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <ActivityIndicator size="small" color="rgba(255,255,255,0.8)" />
                  <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 12 }}>
                    {TJ("Preparando {0} de {1} biometrias...", [galeria.pendentesDeDescritor, FaceGaleria.pessoas.length])}</Text>
                </View>
              ) : (
                /* Vinculadas, sem pendência e ainda assim nenhuma utilizável: aí é
                   defeito de verdade — foto que não vira biometria. Vale nomear,
                   porque a saída é trocar a foto no administrativo, não esperar. */
                <Text style={{ color: "#ffd7ae", fontSize: 12 }}>
                  {FaceGaleria.pessoas.length > 1
                    ? T("{n} pessoas vinculadas, nenhuma biometria utilizável — verifique em Acesso restrito", { n: FaceGaleria.pessoas.length })
                    : T("{n} pessoa vinculada, nenhuma biometria utilizável — verifique em Acesso restrito", { n: FaceGaleria.pessoas.length })}</Text>
              )}

              {/* ── Avisos do APARELHO ────────────────────────────────────────
                  Relógio e localização não impedem a batida, mas estragam o dado
                  DELA — e em silêncio. São exatamente os defeitos que ninguém
                  descobre olhando a tela funcionar: o ponto entra, com a hora
                  errada ou sem coordenada, e só aparece no fechamento da folha.
                  Por isso ficam aqui, na tela que fica ligada o dia inteiro. */}
              {avisoRelogio ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 999,
                    backgroundColor: "rgba(249,115,22,0.22)",
                    maxWidth: 520,
                  }}
                >
                  <Ionicons name="time-outline" size={13} color="#ffd7ae" />
                  <Text
                    style={{ color: "#ffd7ae", fontSize: 11.5, flexShrink: 1 }}
                  >
                    {avisoRelogio}
                  </Text>
                </View>
              ) : null}

              {semLocalizacao ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 999,
                    backgroundColor: "rgba(249,115,22,0.22)",
                    maxWidth: 520,
                  }}
                >
                  <Ionicons name="location-outline" size={13} color="#ffd7ae" />
                  <Text
                    style={{ color: "#ffd7ae", fontSize: 11.5, flexShrink: 1 }}
                  >
                    {T("Sem localização: as batidas estão saindo sem coordenada. Verifique a permissão e o GPS do tablet.")}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Tarja do build de teste. Vem ANTES do botão porque é a informação
                que muda o significado do botão: aqui ele não bate ponto. */}
            {MODO_SO_RECONHECIMENTO ? (
              <View
                style={{
                  marginTop: 14,
                  alignSelf: "center",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 999,
                  backgroundColor: "rgba(249,115,22,0.92)",
                }}
              >
                <Ionicons name="flask-outline" size={14} color="#20130a" />
                <Text
                  style={{
                    color: "#20130a",
                    fontSize: 12,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {T("BUILD DE TESTE · identifica, mas NÃO registra ponto")}
                </Text>
              </View>
            ) : null}

            <BotaoRegistrar
              habilitado={podeRegistrar}
              // Coberto (tela apagada, fora do horário ou com a câmera por cima),
              // o brilho e o respiro param: animação que ninguém vê é bateria à
              // toa — e, atrás da câmera, JS disputado com o reconhecimento.
              pausado={!focada || descanso.dormindo || emDescansoAtividade}
              onPress={() => router.push("/reconhecimento")}
            />
          </View>

          {/* Recursos de terminal (TirvuAdm). Sem nenhum ligado, não renderiza nada. */}
          <BotoesTerminal
            mostrarPanico={!!recursos?.botaoPanico}
            mostrarOcorrencia={!!recursos?.livroOcorrencia}
            aoPanico={acionarPanico}
            aoOcorrencia={abrirOcorrencia}
          />
        </View>

        {/* ── Últimos registros (a ÚNICA parte rolável) ────────────────── */}
        <View style={{ flex: 1, paddingHorizontal: 18 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 26,
              marginBottom: 12,
            }}
          >
            <Text
              style={{
                color: TEXTO_ESCURO,
                fontSize: 18,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {mostraRegistros ? T("Últimos registros") : T("Movimento de hoje")}
            </Text>
            {/* Com a lista escondida a fila vira um dos três indicadores do
                painel — repetir aqui seria dizer o mesmo número duas vezes na
                mesma tela. */}
            {mostraRegistros && pendentes > 0 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: "#fff3e6",
                }}
              >
                <Ionicons
                  name="cloud-upload-outline"
                  size={13}
                  color="#b45309"
                />
                <Text style={{ color: "#b45309", fontSize: 11 }}>
                  {pendentes > 1 ? T("{n} pendentes", { n: pendentes }) : T("{n} pendente", { n: pendentes })}
                </Text>
              </View>
            ) : null}
            {/* Aparece com ou sem a lista: não identifica ninguém, e é o único sinal
                de que batidas saíram do aparelho e o servidor ainda não disse se as
                gravou — "enviada" não é "gravada". */}
            {semConfirmacao > 0 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: "#fdecec",
                }}
              >
                <Ionicons name="alert-circle-outline" size={13} color="#b42318" />
                <Text style={{ color: "#b42318", fontSize: 11 }}>
                  {TJ("{0} sem confirmação do servidor", [semConfirmacao])}</Text>
              </View>
            ) : null}
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              // `flexGrow` para a lista VAZIA continuar puxável: sem ele o
              // conteúdo não chega à altura do ScrollView e o Android não
              // reconhece o gesto — justamente no coletor recém-vinculado, que é
              // onde mais se quer forçar a primeira carga.
              flexGrow: 1,
              paddingBottom: insets.bottom + 20,
            }}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={atualizando}
                onRefresh={puxarParaAtualizar}
                colors={[Theme.Colors.Primary]}
                tintColor={Theme.Colors.Primary}
                progressBackgroundColor="#ffffff"
              />
            }
          >
            {!mostraRegistros ? (
              /* Coletor configurado para NÃO expor quem bateu e quando. O painel
                 responde as mesmas perguntas em agregado — ver o próprio
                 componente para o porquê de cada pedaço. */
              <MovimentoDoPosto
                resumo={resumo}
                pendentes={pendentes}
                agora={agora}
              />
            ) : ultimos.length === 0 ? (
              <View
                style={{
                  backgroundColor: "white",
                  borderRadius: 16,
                  paddingVertical: 34,
                  alignItems: "center",
                }}
              >
                <Ionicons name="time-outline" size={30} color="#c3d4db" />
                <Text
                  style={{ color: TEXTO_SUAVE, fontSize: 13, marginTop: 8 }}
                >
                  {T("Nenhum ponto registrado ainda")}
                </Text>
              </View>
            ) : (
              // `getUltimosPontos` já devolve do mais recente para o mais antigo.
              <View>
                {ultimos.map((p) => (
                  <LinhaRegistro key={p.id} ponto={p} />
                ))}
              </View>
            )}
          </ScrollView>
        </View>

      <BiometriaOffcanvas
        visivel={painelBiometria}
        aoFechar={() => {
          setPainelBiometria(false);
          // A galeria pode ter mudado (cadastro/exclusão): reflete o contador e o
          // estado do botão de registrar sem esperar a próxima sincronização.
          setGaleria({ ...FaceGaleria.estado });
        }}
        hash={sessao?.Hash ?? ""}
        idCliente={sessao?.id_adm_cliente ?? 0}
        idEmpresa={sessao?.id_adm_empresa ?? 0}
        idTab={idDispositivo}
      />

      <AutoCadastro
        visivel={painelCadastro}
        aoFechar={() => {
          setPainelCadastro(false);
          setGaleria({ ...FaceGaleria.estado });
        }}
        aoCadastrar={() => setGaleria({ ...FaceGaleria.estado })}
        // A sincronização NORMAL, pulando o piso de 1 minuto. O "recalcular" de
        // verdade descarta os descritores do banco e refaz tudo a partir das
        // fotos — logo depois de um cadastro isso deixaria o posto sem reconhecer
        // ninguém por minutos, que é o oposto do que se quer ali.
        aoRecalcular={() => sincronizarGaleria({ agora: true })}
        hash={sessao?.Hash ?? ""}
        idCliente={sessao?.id_adm_cliente ?? 0}
        idTab={idDispositivo}
        idEmpresa={sessao?.id_adm_empresa ?? 0}
        postos={permitidos}
      />

      <PostosPermitidos
        visivel={painelPostos}
        aoFechar={() => setPainelPostos(false)}
      />

      <MenuHome
        ref={menuRef}
        opcoes={opcoesMenu}
        aoEscolher={escolherOpcao}
        aoMudar={setMenuAberto}
        rodape={sessao?.nome_razao ?? null}
      />

      <LivroOcorrencia
        visivel={ocorrenciaAberta}
        sessao={sessao}
        idCliente={postoDoTerminal}
        aoFechar={fecharOcorrencia}
      />

      <ChecklistTerminal
        checklist={checklistAberto?.definicao ?? null}
        pessoa={checklistAberto?.pessoa ?? null}
        idCliente={checklistAberto?.idCliente ?? postoDoTerminal}
        sessao={sessao}
        location={location}
        aoFechar={fecharChecklist}
      />

      <AlertaPanico
        estado={alertaPanico}
        mensagem={alertaMensagem}
        aoFechar={fecharAlerta}
      />

      {/* Por último: cobre a Home inteira, inclusive o cabeçalho. */}
      <CortinaDescanso
        dormindo={descanso.dormindo}
        aoAcordar={descanso.acordar}
      />

      {/* Fora do horário de atividade: acima de tudo. Os painéis (Modals)
          continuam abrindo por cima dela — é assim que o acesso restrito
          funciona fora do horário. */}
      <TelaDescansoAtividade
        visivel={emDescansoAtividade}
        janela={janelaAtividade}
        logoEmpresa={logoEmpresa}
        identificacao={
          [sessao?.apelido, sessao?.tab].filter(Boolean).join(" · ") || null
        }
        penumbraPermitida={!painelBiometria}
        aoTocar={conferirHorario}
        aoAcessoRestrito={() => setPainelBiometria(true)}
      />
    </View>
  );
}

/**
 * O botão principal do coletor. Ele é a única coisa que a pessoa da fila precisa
 * enxergar do outro lado do corredor, então tem tratamento próprio:
 *
 * - **halo pulsante** por trás, em loop lento — dá vida à tela parada e sinaliza
 *   "pode vir" sem nenhum texto;
 * - **afunda ao toque** (escala), com resposta imediata antes da navegação;
 * - **desligado é visualmente desligado**: sem halo, sem contraste, para não
 *   convidar ao toque enquanto as biometrias não carregaram.
 */
function BotaoRegistrar({
  habilitado,
  pausado = false,
  onPress,
}: {
  habilitado: boolean;
  /** Coberto por uma cortina: para as animações sem mudar o visual. */
  pausado?: boolean;
  onPress: () => void;
}) {
  const brilho = useSharedValue(0);
  const respiro = useSharedValue(0);
  const pressao = useSharedValue(0);
  const [largura, setLargura] = useState(0);

  useEffect(() => {
    if (!habilitado || pausado) {
      brilho.value = 0;
      respiro.value = withTiming(0, { duration: 200 });
      return;
    }

    // BRILHO que atravessa o botão. Trocou o anel pulsante: uma linha que
    // engorda e afina lê como borda, não como destaque. Uma faixa de luz
    // varrendo a superfície é o vocabulário que as pessoas já associam a
    // "isto aqui está ativo, pode tocar".
    //
    // O intervalo é sorteado a cada volta (ver `proximoIntervaloBrilho`), então
    // não dá para usar `withRepeat`: quem agenda a próxima varredura é o timer.
    const varredura = 900;
    let timer: any = null;
    let anterior: number | null = null;

    const varrer = () => {
      // Reposiciona no início antes de varrer. Nos extremos (0 e 1) a faixa fica
      // fora do botão e com opacidade 0, então o salto é invisível.
      brilho.value = 0;
      brilho.value = withTiming(1, {
        duration: varredura,
        easing: Easing.inOut(Easing.quad),
      });
      anterior = proximoIntervaloBrilho(anterior);
      timer = setTimeout(varrer, anterior);
    };

    timer = setTimeout(varrer, proximoIntervaloBrilho(null));

    // O respiro é o que mantém o botão vivo ENTRE as varreduras — sem ele, os
    // segundos de imobilidade total fariam o botão parecer desligado.
    respiro.value = withRepeat(
      withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [habilitado, pausado, brilho, respiro]);

  const estiloBrilho = useAnimatedStyle(() => {
    const percurso = largura + 220;
    return {
      opacity: brilho.value > 0 && brilho.value < 1 ? 1 : 0,
      transform: [
        { translateX: -170 + brilho.value * percurso },
        { rotate: "18deg" },
      ],
    };
  });

  const estiloBotao = useAnimatedStyle(() => ({
    transform: [
      { scale: 1 + respiro.value * 0.008 - pressao.value * 0.03 },
    ],
  }));

  return (
    <Animated.View style={[estiloBotao, { marginTop: 18 }]}>
      <Pressable
        onPress={onPress}
        onPressIn={() => (pressao.value = withTiming(1, { duration: 90 }))}
        onPressOut={() => (pressao.value = withTiming(0, { duration: 160 }))}
        onLayout={(e) => setLargura(e.nativeEvent.layout.width)}
        style={{
          borderRadius: 18,
          overflow: "hidden",
          // A sombra aqui é intencional e clara (não a sombra tingida que
          // estragava os cards): o botão precisa flutuar sobre o card escuro.
          shadowColor: "#000",
          shadowOpacity: habilitado ? 0.28 : 0,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 6 },
          elevation: habilitado ? 8 : 0,
        }}
      >
        <LinearGradient
          colors={
            habilitado
              ? ["#ffffff", "#e6f1f6"]
              : ["#ffffff", "#e6f1f6"]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={{
            height: 74,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: 12,
          }}
        >
          {/* Faixa de luz. Fica ABAIXO do conteúdo e recortada pelo overflow do
              Pressable, então nunca vaza para fora do botão. */}
          
          <Animated.View
            pointerEvents="none"
            style={[
              estiloBrilho,
              {
                position: "absolute",
                top: -40,
                bottom: -40,
                width: 90,
                backgroundColor: "rgba(41,73,86,0.10)",
              },
            ]}
          />

          <Ionicons
            name="finger-print"
            size={28}
            color={habilitado ? Theme.Colors.Primary : Theme.Colors.Primary}
          />
          <Text
            style={{
              color: habilitado ? Theme.Colors.Primary : Theme.Colors.Primary,
              fontSize: 20,
              fontFamily: Theme.FontFamily.Bold,
            }}
          >
            {T("Registrar ponto")}
          </Text>
        </LinearGradient>
      </Pressable>
    </Animated.View>
  );
}

/**
 * Setinhas de entrega, na convenção que todo mundo já conhece de aplicativo de
 * mensagem: 1 cinza = saiu daqui, 2 cinzas = chegou, 2 azuis = confirmado.
 *
 * Discreto de propósito — quem bate o ponto não precisa disso; quem precisa é o
 * fiscal, que bate o olho na fileira e vê se alguma ficou para trás.
 */
/**
 * Estado da entrega, só as setas: 1 = no aparelho, 2 cinzas = enviado, 2 azuis =
 * sincronizado. Sem rótulo de propósito, é a mesma convenção de aplicativo de
 * mensagem que todo mundo já lê sem legenda.
 *
 * Azul FORTE (#0284c7). Na primeira versão era #38bdf8 a 15px e, encostado no
 * cinza, ninguém distinguia: a informação existia e não chegava a ninguém.
 */
function SetasStatus({ status }: { status: StatusPonto }) {
  // RECUSADA não é um estágio do caminho, é a interrupção dele — e por isso não
  // usa seta nenhuma. A batida offline que o servidor recusou some do banco mas
  // continua aqui de propósito (ver `LocalPonto.rejeitado`): sem um sinal que
  // destoe dos check-marks, ela seria lida como registrada.
  if (status === "rejeitado") {
    return <Ionicons name="close-circle" size={19} color={Theme.Colors.Danger} />;
  }

  const cor =
    status === "sincronizado"
      ? "#0284c7"
      : status === "enviado"
        ? "#94a3b8"
        : "#cbd5e1";

  return (
    <Ionicons
      name={status === "local" ? "checkmark" : "checkmark-done"}
      size={19}
      color={cor}
    />
  );
}

/**
 * Uma batida por LINHA, ocupando a largura toda. A versão anterior era um carrossel
 * horizontal de cards estreitos (168px): o nome completo não cabia, virava
 * reticências, e a lista escondia todo mundo além do segundo.
 *
 * Leitura da esquerda para a direita: quem é (foto + nome) · o que foi (tipo, data,
 * hora) · o que aconteceu com a batida (setas). É a ordem em que a pergunta
 * costuma ser feita.
 */
function LinhaRegistro({ ponto }: { ponto: LocalPonto }) {
  const status = statusPonto(ponto);

  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 16,
        paddingVertical: 12,
        paddingHorizontal: 14,
        marginBottom: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 13,
        // `relative` para as setas ancorarem no canto do card, não no fluxo.
        position: "relative",
        // Contorno em vez de sombra. No Android o `shadowColor` TINGE a elevation,
        // e um azul escuro com deslocamento em Y virava uma borda dura no canto —
        // parecia recorte mal feito, não profundidade. Uma linha de 1px resolve o
        // mesmo problema (separar do fundo) e é idêntica em todo aparelho.
        borderWidth: 1,
        borderColor: "#e6eef2",
      }}
    >
      <View
        style={{
          width: 54,
          height: 54,
          borderRadius: 27,
          overflow: "hidden",
          backgroundColor: "#eef4f7",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {ponto.fotoUri ? (
          <Image
            source={{ uri: ponto.fotoUri }}
            style={{ width: 54, height: 54 }}
          />
        ) : (
          <Ionicons name="person" size={25} color="#9db4bf" />
        )}
      </View>

      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            color: TEXTO_ESCURO,
            fontSize: 15,
            fontFamily: Theme.FontFamily.SemiBold,
          }}
        >
          {ponto.nome || T("Colaborador")}
        </Text>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginTop: 4,
          }}
        >
          {/* O tipo vem do servidor e pode não ter chegado ainda — some sem
              deixar buraco em vez de mostrar um rótulo inventado. */}
          {ponto.tipoDescricao ? (
            <View
              style={{
                backgroundColor: "#eef4f7",
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderRadius: 999,
              }}
            >
              <Text
                style={{
                  color: Theme.Colors.Primary,
                  fontSize: 11,
                  fontFamily: Theme.FontFamily.SemiBold,
                }}
              >
                {TM(ponto.tipoDescricao)}
              </Text>
            </View>
          ) : null}

          <Text
            style={{
              color: TEXTO_ESCURO,
              fontSize: 19,
              fontFamily: Theme.FontFamily.Bold,
            }}
          >
            {ponto.hora}
          </Text>
          <Text style={{ color: TEXTO_SUAVE, fontSize: 12 }}>{ponto.data}</Text>
        </View>

        {/* O motivo da recusa, por extenso. O ícone vermelho diz que algo deu
            errado; sem o motivo, ninguém sabe se foi batida repetida, horário ou
            falha — e são três ações diferentes. */}
        {ponto.rejeitado ? (
          <Text
            style={{
              color: Theme.Colors.Danger,
              fontSize: 11.5,
              marginTop: 5,
              lineHeight: 16,
            }}
          >
            {TJ("Não registrada — {0}", [ponto.rejeitado.texto])}
          </Text>
        ) : null}
      </View>

      {/* Canto superior direito, fora do fluxo: é um selo do card, não uma
          coluna de conteúdo disputando espaço com o nome. */}
      <View style={{ position: "absolute", top: 10, right: 12 }}>
        <SetasStatus status={status} />
      </View>
    </View>
  );
}
