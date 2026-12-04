import { AdminAuth } from "@/services/AdminAuth";
import Api from "@/services/Api";
import { FaceGaleria, type PessoaGaleria } from "@/services/FaceGaleria";
import { useQuiosque } from "@/services/Quiosque";
import { SyncService } from "@/services/Sync";
import { Theme } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import CapturaBiometria from "./CapturaBiometria";
import PainelQuiosque from "./PainelQuiosque";
import RelatorioRegistros from "./RelatorioRegistros";
import { T, TC, TJ, TM } from "@/utils/i18n";

/**
 * Offcanvas de **cadastro de biometria** — o painel administrativo do coletor.
 *
 * Fluxo: login do usuário do TirvuAdm → lista de biometrias do posto → incluir /
 * excluir. O layout segue o padrão das telas de lista do sistema (Checklists,
 * Arquivos): cabeçalho escuro com ícone e contagem, busca num card branco
 * sobreposto, pílulas de filtro e cards brancos com chip de ícone.
 *
 * Decisões que valem a pena registrar:
 *
 * - **A sessão administrativa não é persistida** e expira por inatividade
 *   (`services/AdminAuth.ts`). O coletor fica exposto ao público: um painel que
 *   continuasse logado depois que o fiscal foi embora seria pior que não ter painel.
 * - **O painel fecha sozinho** quando a sessão expira, esteja onde estiver.
 * - **Não bloqueia o coletor**: enquanto ele está aberto, a Home continua atrás e a
 *   fila offline continua drenando.
 */

const DURACAO_ANIMACAO = 220;
/** Frequência com que se verifica a expiração da sessão administrativa. */
const CHECAGEM_SESSAO_MS = 5000;
/** Releitura do contador de registros que não subiram, com o painel aberto. */
const CHECAGEM_PENDENTES_MS = 15000;

const FUNDO = "#f2f7f9";
const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

const DIACRITICOS_COMBINANTES = new RegExp("[\\u0300-\\u036f]", "g");
const normalizar = (v: string) =>
  v.toLowerCase().normalize("NFD").replace(DIACRITICOS_COMBINANTES, "");
const soDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");

type Filtro = "todos" | "com" | "sem" | "problema";

const FILTROS: { chave: Filtro; rotulo: string; icone: any }[] = [
  { chave: "todos", rotulo: TC("Todos"), icone: "account-group-outline" },
  // A revisão vem logo depois de "Todos" de propósito: é a única aba com trabalho
  // PENDENTE do fiscal. As outras são consulta; esta é fila.

  { chave: "com", rotulo: TC("Com biometria"), icone: "shield-check-outline" },
  { chave: "sem", rotulo: TC("Sem biometria"), icone: "account-plus-outline" },
  { chave: "problema", rotulo: TC("Com problema"), icone: "alert-outline" },
];

/** Em que situação uma pessoa está — dirige o selo, o filtro e a ordenação. */
type Situacao = "ok" | "sem" | "problema";
const situacaoDe = (p: PessoaGaleria): Situacao => {
  // Descritor primeiro, e não `fotos`: o `CadastraFace` nem sempre devolve o id
  // da linha nova, e nesse caso a foto recém-tirada fica só em memória, com
  // `fotos` vazio. Perguntando por `fotos` antes, quem acabou de ser cadastrado
  // voltava para a lista marcado como "sem biometria" — mesmo já sendo
  // reconhecido. O id se materializa na próxima sincronização.
  if (p.biometrias > 0) return "ok";
  if (p.fotos.length === 0) return "sem";
  return "problema";
};

export default function BiometriaOffcanvas({
  visivel,
  aoFechar,
  hash,
  idCliente,
  idEmpresa,
  idTab,
}: {
  visivel: boolean;
  aoFechar: () => void;
  /** Hash da sessão do coletor — autentica o download das miniaturas. */
  hash: string;
  /** Posto do coletor: onde a batida é gravada e onde a biometria nova nasce. */
  idCliente: number;
  /** Empresa do posto; 0 traz o tenant inteiro no cadastro. */
  idEmpresa: number;
  /** O dispositivo (`id_adm_cliente_tab`) — o escopo da galeria. */
  idTab: number;
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  const [autenticado, setAutenticado] = useState(AdminAuth.ativa());
  const [capturando, setCapturando] = useState(false);
  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [versao, setVersao] = useState(0); // força re-render após cadastrar/excluir
  const [recalculando, setRecalculando] = useState(false);
  // O modo quiosque mora aqui porque é o único lugar já atrás do login do
  // TirvuAdm — e desligá-lo é abrir o tablet para qualquer um.
  const [quiosqueAberto, setQuiosqueAberto] = useState(false);
  const { suportado: quiosqueSuportado } = useQuiosque();
  // O relatório dos registros de ponto do tablet: também atrás do login, porque é nome e
  // horário de todo mundo do posto (o mesmo motivo de a lista da Home poder ser desligada).
  const [registrosAberto, setRegistrosAberto] = useState(false);
  const [pendentes, setPendentes] = useState(0);

  // Quantos registros ainda não saíram do tablet — o selo no botão do relatório e o aviso
  // no topo da lista. Relido com o painel aberto: o dreno segue rodando por trás.
  useEffect(() => {
    if (!visivel || !autenticado) return;
    let vivo = true;
    const ler = () =>
      SyncService.contarPendentes()
        .then((n) => {
          if (vivo) setPendentes(n);
        })
        .catch(() => {});
    ler();
    const iv = setInterval(ler, CHECAGEM_PENDENTES_MS);
    return () => {
      vivo = false;
      clearInterval(iv);
    };
  }, [visivel, autenticado, registrosAberto]);


  // Offcanvas de BAIXO, tela cheia. Como lateral ele nascia com ~580px num tablet
  // e a lista do posto ficava espremida numa coluna estreita, com o cadastro (que
  // abre a câmera) num espaço menor ainda. Subindo de baixo e ocupando tudo, o
  // painel tem a mesma área que qualquer outra tela do app.
  const deslocamento = useSharedValue(height);

  useEffect(() => {
    deslocamento.value = withTiming(visivel ? 0 : height, {
      duration: DURACAO_ANIMACAO,
      easing: Easing.out(Easing.cubic),
    });
  }, [visivel, height, deslocamento]);

  const estiloPainel = useAnimatedStyle(() => ({
    transform: [{ translateY: deslocamento.value }],
  }));

  // Ao abrir, reflete o estado real da sessão (ela pode ter expirado enquanto o
  // painel estava fechado).
  useEffect(() => {
    if (visivel) setAutenticado(AdminAuth.ativa());
  }, [visivel]);


  // Expiração por inatividade: fecha o painel onde quer que ele esteja.
  useEffect(() => {
    if (!visivel || !autenticado) return;
    const iv = setInterval(() => {
      if (!AdminAuth.ativa()) {
        setAutenticado(false);
        setCapturando(false);
        setQuiosqueAberto(false);
        setRegistrosAberto(false);
        aoFechar();
      }
    }, CHECAGEM_SESSAO_MS);
    return () => clearInterval(iv);
  }, [visivel, autenticado, aoFechar]);

  const fechar = useCallback(() => {
    Keyboard.dismiss();
    setCapturando(false);
    setQuiosqueAberto(false);
    setRegistrosAberto(false);
    aoFechar();
  }, [aoFechar]);

  const sair = useCallback(() => {
    AdminAuth.sair();
    setAutenticado(false);
    fechar();
  }, [fechar]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);

  /**
   * O cadastro terminou. Quando a pessoa JÁ tinha face (de outro local, folguista,
   * rodízio), o servidor só criou o vínculo e descartou a foto tirada aqui — a
   * face existente vem pela sincronização que o `FaceGaleria.cadastrar` dispara.
   *
   * Até 27/09/2026 isto só recarregava a lista: a pessoa aparecia "sem biometria"
   * até o tique seguinte (10 a 60 min), o fiscal achava que tinha falhado e
   * repetia (jaExistia de novo), e ela era recusada na câmera nesse meio tempo.
   * Agora o fiscal lê o que aconteceu, e a lista recarrega quando a face chega.
   */
  const aoCadastrar = useCallback(
    (info?: { jaExistia?: boolean; atualizada?: boolean; pendente?: boolean }) => {
      AdminAuth.tocar();
      recarregar();
      if (!info?.jaExistia || info.atualizada || info.pendente) return;
      Alert.alert(
        T("Esta pessoa já tinha foto cadastrada"),
        T("O vínculo com este coletor foi criado e a foto que ela já tinha passa a valer aqui em instantes — a foto tirada agora foi descartada pelo servidor. Não é preciso cadastrar de novo.\n\nSe a foto antiga é que não reconhece, a troca é feita pelo TirvuAdm."),
      );
      FaceGaleria.aguardarSincronizacao()
        .catch(() => {})
        .then(recarregar);
    },
    [recarregar],
  );

  /**
   * Tira a pessoa dos coletores DESTE LOCAL — não só deste aparelho.
   *
   * Desde 27/09/2026 a galeria de cada coletor é derivada do LOCAL: um vínculo da
   * pessoa em qualquer tablet que divida posto com este a põe aqui. Tirar só o
   * vínculo com este aparelho não tiraria ninguém de galeria nenhuma, e o painel
   * diria "removida" com a pessoa ainda sendo reconhecida — por isso o servidor
   * remove do local inteiro, e o texto diz isso na letra.
   *
   * Continua não sendo "excluir a biometria": a face é única e global, e apagá-la
   * tiraria a pessoa de coletores de OUTROS locais por causa de um problema aqui.
   * Quem aperta precisa saber que a foto continua existindo.
   */
  const desvincular = useCallback(
    (pessoa: PessoaGaleria) => {
      AdminAuth.tocar();
      Alert.alert(
        T("Remover dos coletores deste local?"),
        T("{nome} deixa de ser reconhecida em TODOS os coletores deste local (os tablets que atendem os mesmos postos que este) e não conseguirá bater o ponto neles até ser cadastrada de novo.\n\nA face não é apagada: ela segue valendo em coletores de outros locais onde a pessoa esteja vinculada. Para apagar a face de vez, use o TirvuAdm.", { nome: pessoa.nome }),
        [
          { text: T("Cancelar"), style: "cancel" },
          {
            text: T("Remover"),
            style: "destructive",
            onPress: async () => {
              const r = await FaceGaleria.desvincular(
                pessoa.id_adm_colaborador,
                idTab,
                hash,
              );
              if (!r.ok) {
                Alert.alert(T("Não foi possível remover"), r.erro ?? "");
                return;
              }
              recarregar();

              /* `true` = sobrou um vínculo que o recorte do local não alcança
                 (rodízio, compartilhamento entre locais). A pessoa saiu da lista
                 agora, mas VOLTA na próxima sincronização e segue sendo
                 reconhecida aqui. Dizer "removida" e calar isso é o painel
                 mentindo para o fiscal — que foi exatamente o defeito.

                 O campo vem da MESMA chamada da remoção, repassado pelo
                 `FaceGaleria.desvincular`. Antes o painel chamava a rota
                 destrutiva uma segunda vez só para lê-lo, e se essa segunda
                 falhasse o aviso não aparecia. `null` = o servidor não disse. */
              const continua = r.continuaNoLocal ?? null;
              if (continua === true) {
                Alert.alert(
                  T("Ela continua neste coletor"),
                  T("{nome} foi removida dos coletores deste local, mas tem um vínculo feito fora dele (rodízio ou compartilhamento entre locais) que a mantém reconhecida AQUI. Ela volta a aparecer nesta lista na próxima sincronização.\n\nPara tirá-la de vez, remova esse vínculo no TirvuAdm.", { nome: pessoa.nome }),
                );
              } else if (continua === null) {
                console.warn(
                  `[Biometria] Remoção de ${pessoa.id_adm_colaborador} feita, mas não ` +
                    `deu para conferir se ela continua no local.`,
                );
              }
            },
          },
        ],
      );
    },
    [recarregar, idTab, hash],
  );

  const recalcular = useCallback(async () => {
    AdminAuth.tocar();
    setRecalculando(true);
    try {
      await FaceGaleria.sincronizar(idTab, hash, { forcarRecalculo: true });
      recarregar();
    } finally {
      setRecalculando(false);
    }
  }, [idTab, hash, recarregar]);

  const lista = useMemo(() => {
    const termo = normalizar(busca.trim());
    const digitos = soDigitos(busca);

    const peso = (p: PessoaGaleria) =>
      situacaoDe(p) === "problema" ? 0 : situacaoDe(p) === "sem" ? 1 : 2;

    // Quem tem problema sobe: cadastro com foto ilegível primeiro, depois quem não
    // tem biometria, depois o resto em ordem alfabética. Numa lista de centenas, é
    // isso que o fiscal precisa ver sem rolar.
    const todos = [...FaceGaleria.pessoas].sort((a, b) => {
      const d = peso(a) - peso(b);
      return d !== 0 ? d : a.nome.localeCompare(b.nome, "pt-BR");
    });

    return todos.filter((p) => {
      const s = situacaoDe(p);
      if (filtro === "com" && s !== "ok") return false;
      if (filtro === "sem" && s !== "sem") return false;
      if (filtro === "problema" && s !== "problema") return false;
      if (!termo) return true;
      return (
        normalizar(p.nome).includes(termo) ||
        (digitos.length >= 3 && soDigitos(p.cpf).includes(digitos))
      );
    });
  }, [busca, filtro, versao]); // eslint-disable-line react-hooks/exhaustive-deps

  const resumo = useMemo(() => {
    const total = FaceGaleria.pessoas.length;
    const ok = FaceGaleria.pessoas.filter((p) => situacaoDe(p) === "ok").length;
    const problema = FaceGaleria.pessoas.filter(
      (p) => situacaoDe(p) === "problema",
    ).length;
    return { total, ok, problema, sem: total - ok - problema };
  }, [versao]); // eslint-disable-line react-hooks/exhaustive-deps

  const conflitos = FaceGaleria.estado.conflitos;
  const discordantes = FaceGaleria.estado.fotosDiscordantes;

  return (
    <Modal
      visible={visivel}
      transparent
      animationType="none"
      onRequestClose={fechar}
      supportedOrientations={["portrait", "landscape"]}
    >
      <View style={{ flex: 1 }}>
        {/* Painel de tela cheia: não sobra scrim para tocar fora. O fechamento é
            pelo X do cabeçalho e pelo botão voltar do Android (onRequestClose). */}
        <Animated.View
          style={[
            estiloPainel,
            {
              flex: 1,
              backgroundColor: FUNDO,
            },
          ]}
        >
          {capturando ? (
            <CapturaBiometria
              hash={hash}
              idCliente={idCliente}
              idTab={idTab}
              idEmpresa={idEmpresa}
              aoFechar={() => {
                AdminAuth.tocar();
                setCapturando(false);
              }}
              aoCadastrar={aoCadastrar}
            />
          ) : autenticado && quiosqueAberto ? (
            <PainelQuiosque
              aoVoltar={() => {
                AdminAuth.tocar();
                setQuiosqueAberto(false);
              }}
              aoFechar={fechar}
            />
          ) : autenticado && registrosAberto ? (
            <RelatorioRegistros
              aoVoltar={() => {
                AdminAuth.tocar();
                setRegistrosAberto(false);
              }}
              aoFechar={fechar}
            />
          ) : autenticado ? (
            <>
              {/* ── Cabeçalho escuro ──────────────────────────────────────── */}
              <View
                style={{
                  backgroundColor: Theme.Colors.Primary,
                  paddingHorizontal: 18,
                  paddingTop: insets.top + 14,
                  paddingBottom: 46,
                  borderBottomLeftRadius: 26,
                  borderBottomRightRadius: 26,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    gap: 4,
                  }}
                >
                  {/* Relatório dos registros de ponto do tablet, com o selo de quantos
                      ainda não subiram. */}
                  <Pressable
                    onPress={() => {
                      AdminAuth.tocar();
                      setRegistrosAberto(true);
                    }}
                    hitSlop={10}
                    style={{ padding: 6 }}
                    accessibilityLabel={T("Registros de ponto do tablet")}
                  >
                    <Ionicons name="document-text-outline" size={21} color="white" />
                    {pendentes > 0 ? (
                      <View
                        style={{
                          position: "absolute",
                          top: 0,
                          right: -2,
                          minWidth: 17,
                          height: 17,
                          borderRadius: 9,
                          paddingHorizontal: 4,
                          backgroundColor: Theme.Colors.Warning,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Text
                          style={{
                            color: "white",
                            fontSize: 10,
                            fontFamily: Theme.FontFamily.Bold,
                          }}
                        >
                          {pendentes > 99 ? "99+" : pendentes}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                  {quiosqueSuportado ? (
                    <Pressable
                      onPress={() => {
                        AdminAuth.tocar();
                        setQuiosqueAberto(true);
                      }}
                      hitSlop={10}
                      style={{ padding: 6 }}
                    >
                      <Ionicons
                        name="tablet-portrait-outline"
                        size={21}
                        color="white"
                      />
                    </Pressable>
                  ) : null}
                  <Pressable onPress={sair} hitSlop={10} style={{ padding: 6 }}>
                    <Ionicons name="log-out-outline" size={21} color="white" />
                  </Pressable>
                  <Pressable onPress={fechar} hitSlop={10} style={{ padding: 6 }}>
                    <Ionicons name="close" size={24} color="white" />
                  </Pressable>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    marginTop: 2,
                  }}
                >
                  <Ionicons name="finger-print" size={28} color="white" />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        color: "white",
                        fontSize: 23,
                        fontFamily: Theme.FontFamily.Bold,
                      }}
                    >
                      {T("Biometrias")}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: "rgba(255,255,255,0.7)",
                        fontSize: 13,
                        marginTop: 1,
                      }}
                    >
                      {TJ("{0} de {1} cadastradas · {2}", [resumo.ok, resumo.total, AdminAuth.atual()?.nome ?? ""])}
                    </Text>
                  </View>
                </View>
              </View>

              {/* ── Busca sobreposta ao cabeçalho ─────────────────────────── */}
              <View style={{ paddingHorizontal: 18, marginTop: -26 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    backgroundColor: "white",
                    borderRadius: 16,
                    height: 54,
                    paddingHorizontal: 16,
                    shadowColor: "#254550",
                    shadowOpacity: 0.1,
                    shadowRadius: 12,
                    shadowOffset: { width: 0, height: 4 },
                    elevation: 3,
                  }}
                >
                  <Ionicons name="search" size={20} color={TEXTO_SUAVE} />
                  <TextInput
                    value={busca}
                    onChangeText={(t) => {
                      AdminAuth.tocar();
                      setBusca(t);
                    }}
                    placeholder={T("Buscar por nome ou CPF...")}
                    placeholderTextColor="#9db4bf"
                    autoCorrect={false}
                    style={{
                      flex: 1,
                      marginLeft: 10,
                      fontSize: 15,
                      color: TEXTO_ESCURO,
                    }}
                  />
                  {busca ? (
                    <Pressable onPress={() => setBusca("")} hitSlop={10}>
                      <Ionicons name="close-circle" size={19} color="#9db4bf" />
                    </Pressable>
                  ) : null}
                </View>
              </View>

              {/* ── Pílulas de filtro ─────────────────────────────────────── */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ flexGrow: 0, marginTop: 14 }}
                contentContainerStyle={{
                  paddingHorizontal: 18,
                  gap: 10,
                  paddingRight: 24,
                }}
              >
                {FILTROS.map((f) => {
                  const ativo = filtro === f.chave;
                  return (
                    <Pressable
                      key={f.chave}
                      onPress={() => {
                        AdminAuth.tocar();
                        setFiltro(f.chave);
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 7,
                        paddingHorizontal: 15,
                        paddingVertical: 10,
                        borderRadius: 999,
                        backgroundColor: ativo
                          ? Theme.Colors.Primary
                          : "white",
                        borderWidth: 1,
                        borderColor: ativo ? Theme.Colors.Primary : "#e3edf1",
                      }}
                    >
                      <MaterialCommunityIcons
                        name={f.icone}
                        size={16}
                        color={ativo ? "white" : TEXTO_SUAVE}
                      />
                      <Text
                        style={{
                          color: ativo ? "white" : "#3c5b66",
                          fontSize: 13,
                          fontFamily: Theme.FontFamily.SemiBold,
                        }}
                      >
                        {TM(f.rotulo)}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {/* ── Lista ─────────────────────────────────────────────────── */}
              <FlatList
                data={lista}
                keyExtractor={(p) => String(p.id_adm_colaborador)}
                contentContainerStyle={{
                  paddingHorizontal: 18,
                  paddingTop: 14,
                  paddingBottom: insets.bottom + 110,
                }}
                keyboardShouldPersistTaps="handled"
                onScrollBeginDrag={() => AdminAuth.tocar()}
                ListHeaderComponent={
                  <>
                    {pendentes > 0 ? (
                      <Pressable
                        onPress={() => {
                          AdminAuth.tocar();
                          setRegistrosAberto(true);
                        }}
                      >
                        <Banner
                          cor={Theme.Colors.Warning}
                          icone="cloud-upload-outline"
                          titulo={T("{pendentes} registro(s) de ponto ainda não subiram", { pendentes })}
                          texto={T("Estão guardados neste tablet e sobem quando houver conexão com o servidor. Toque para ver o relatório.")}
                        />
                      </Pressable>
                    ) : null}

                    {discordantes.length > 0 ? (
                      <Banner
                        cor={Theme.Colors.Warning}
                        icone="alert"
                        titulo={T("Fotos que não casam entre si")}
                        texto={T("{nomes}{mais}. Duas fotos da MESMA pessoa ficaram distantes demais. Provavelmente uma delas é de outra pessoa.", {
                          nomes: discordantes
                            .slice(0, 3)
                            .map((f) => f.nome)
                            .join("; "),
                          mais:
                            discordantes.length > 3
                              ? T(" e mais {n}", { n: discordantes.length - 3 })
                              : "",
                        })}
                      />
                    ) : null}

                    {resumo.problema > 0 ? (
                      <Banner
                        cor={Theme.Colors.Danger}
                        icone="alert-circle"
                        titulo={T("{problema} com foto inválida", { problema: resumo.problema })}
                        texto={T("A foto está cadastrada mas o rosto não é legível. Essas pessoas NÃO conseguem bater o ponto. Exclua a foto e cadastre de novo.")}
                      />
                    ) : null}

                    {conflitos.length > 0 ? (
                      <Banner
                        cor={Theme.Colors.Warning}
                        icone="account-multiple-outline"
                        titulo={T("Possível cadastro trocado")}
                        texto={T("{lista}. Confira as fotos: se forem pessoas diferentes, apague e recadastre.", { lista: conflitos
                          .slice(0, 3)
                          .map((c) => `${c.a} ↔ ${c.b}`)
                          .join("; ") })}
                      />
                    ) : null}
                  </>
                }
                ListEmptyComponent={
                  <View style={{ alignItems: "center", paddingVertical: 40 }}>
                    <Ionicons name="people-outline" size={32} color="#c3d4db" />
                    <Text
                      style={{
                        color: TEXTO_SUAVE,
                        fontSize: 13,
                        marginTop: 8,
                        textAlign: "center",
                      }}
                    >
                      {busca || filtro !== "todos"
                        ? T("Ninguém encontrado com esse filtro.")
                        : T("Nenhum colaborador carregado para este posto.")}
                    </Text>
                  </View>
                }
                renderItem={({ item }) => (
                  <LinhaPessoa
                    pessoa={item}
                    hash={hash}
                    aoRemover={() => desvincular(item)}
                  />
                )}
                ListFooterComponent={
                  <Pressable
                    onPress={recalcular}
                    disabled={recalculando}
                    style={{
                      marginTop: 14,
                      paddingVertical: 12,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                    }}
                  >
                    {recalculando ? (
                      <ActivityIndicator
                        size="small"
                        color={Theme.Colors.Primary}
                      />
                    ) : (
                      <Ionicons name="refresh" size={16} color={TEXTO_SUAVE} />
                    )}
                    <Text style={{ color: TEXTO_SUAVE, fontSize: 13 }}>
                      {recalculando
                        ? T("Recalculando biometrias...")
                        : T("Recalcular todas as biometrias deste posto")}
                    </Text>
                  </Pressable>
                }
              />

              {/* ── FAB incluir ───────────────────────────────────────────── */}
              <Pressable
                onPress={() => {
                  AdminAuth.tocar();
                  setCapturando(true);
                }}
                style={({ pressed }) => ({
                  position: "absolute",
                  right: 20,
                  bottom: insets.bottom + 22,
                  height: 60,
                  paddingHorizontal: 22,
                  borderRadius: 30,
                  backgroundColor: Theme.Colors.Primary,
                  alignItems: "center",
                  justifyContent: "center",
                  flexDirection: "row",
                  gap: 9,
                  transform: [{ scale: pressed ? 0.97 : 1 }],
                  shadowColor: "#000",
                  shadowOpacity: 0.24,
                  shadowRadius: 12,
                  shadowOffset: { width: 0, height: 5 },
                  elevation: 7,
                })}
              >
                <Ionicons name="add" size={26} color="white" />
                <Text
                  style={{
                    color: "white",
                    fontSize: 16,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {T("Incluir")}
                </Text>
              </Pressable>
            </>
          ) : (
            <LoginAdmin
              hash={hash}
              aoEntrar={() => setAutenticado(true)}
              aoFechar={fechar}
            />
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

// ── Login ───────────────────────────────────────────────────────────────────
function LoginAdmin({
  hash,
  aoEntrar,
  aoFechar,
}: {
  hash: string;
  aoEntrar: () => void;
  aoFechar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [usuario, setUsuario] = useState("");
  const [senha, setSenha] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [espera, setEspera] = useState(0);
  const senhaRef = useRef<TextInput>(null);

  /** A rota do login ainda não existe no backend — ver docs/backend/login-admin.md. */
  const [rotaAusente, setRotaAusente] = useState(false);

  // Conta regressiva da espera por tentativas erradas.
  useEffect(() => {
    const iv = setInterval(
      () => setEspera(Math.ceil(AdminAuth.esperaRestante() / 1000)),
      500,
    );
    return () => clearInterval(iv);
  }, []);

  const entrar = useCallback(async () => {
    if (carregando) return;
    Keyboard.dismiss();
    setCarregando(true);
    setErro(null);
    try {
      const r = await AdminAuth.entrar(usuario, senha, hash);
      if (!r.ok) {
        setErro(r.erro ?? T("Não foi possível entrar."));
        setRotaAusente((r.erro ?? "").includes("Login/ValidarUsuario"));
        setSenha("");
        return;
      }
      setUsuario("");
      setSenha("");
      aoEntrar();
    } finally {
      setCarregando(false);
    }
  }, [carregando, usuario, senha, hash, aoEntrar]);

  return (
    // Mesmo fundo em gradiente da tela de vínculo: é a mesma natureza de tela
    // (um formulário curto que abre o app) e o branco chapado fazia o painel
    // parecer de outro produto.
    <LinearGradient
      colors={["#dbeaf0", "#f3f8fb"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ flex: 1 }}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          // Sem padding lateral aqui: o cabeçalho escuro é filho DIRETO e tem
          // que ir de borda a borda. A margem vive nos filhos que a querem.
          paddingBottom: insets.bottom + 24,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
      {/* Cantos arredondados embaixo, como o cabeçalho da Home. Reto, ele
          cortava a tela numa linha seca e o card branco ficava colado nela. */}
      <View
        style={{
          backgroundColor: Theme.Colors.Primary,
          paddingHorizontal: 18,
          paddingTop: insets.top + 14,
          paddingBottom: 54,
          borderBottomLeftRadius: 26,
          borderBottomRightRadius: 26,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Pressable onPress={aoFechar} hitSlop={10} style={{ padding: 6 }}>
            <Ionicons name="close" size={24} color="white" />
          </Pressable>
        </View>
        <View
          style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
        >
          <Ionicons name="lock-closed" size={26} color="white" />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: "white",
                fontSize: 23,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("Acesso restrito")}
            </Text>
            <Text
              style={{
                color: "rgba(255,255,255,0.7)",
                fontSize: 13,
                marginTop: 1,
              }}
            >
              {T("Cadastro de biometrias do posto")}
            </Text>
          </View>
        </View>
      </View>

        {/* Card branco sobreposto ao cabeçalho. O cabeçalho está DENTRO do
            ScrollView de propósito: com ele fora, a margem negativa era
            recortada pelo limite do ScrollView e o card sumia por baixo. */}
        <View
          style={{
            marginHorizontal: 18,
            marginTop: -30,
            backgroundColor: "white",
            borderRadius: 20,
            padding: 22,
            shadowColor: "#254550",
            shadowOpacity: 0.1,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 3,
          }}
        >
          <Text style={{ fontSize: 14, lineHeight: 20, color: "#5b7683" }}>
            {T("Entre com o seu e-mail e senha do TirvuAdm para cadastrar ou excluir biometrias deste posto.")}
          </Text>

          <Campo
            icone="email-outline"
            valor={usuario}
            aoMudar={setUsuario}
            placeholder="E-mail"
            teclado="email-address"
            aoEnviar={() => senhaRef.current?.focus()}
            proximo
          />
          <Campo
            ref={senhaRef}
            icone="lock-outline"
            valor={senha}
            aoMudar={setSenha}
            placeholder={T("Senha")}
            senha
            aoEnviar={entrar}
          />

          {rotaAusente ? (
            <View
              style={{
                marginTop: 16,
                backgroundColor: "#fff8ec",
                borderRadius: 12,
                borderLeftWidth: 4,
                borderLeftColor: Theme.Colors.Warning,
                padding: 12,
              }}
            >
              <Text
                style={{
                  color: "#92400e",
                  fontSize: 13,
                  fontFamily: Theme.FontFamily.Bold,
                }}
              >
{T("Login indisponível no servidor")}
              </Text>
              <Text
                style={{
                  color: "#92400e",
                  fontSize: 12,
                  lineHeight: 17,
                  marginTop: 3,
                }}
              >
                {TJ("A rota {0} ainda não existe na API. O contrato está especificado em docs/backend/login-admin.md, pronto para implementar. Até lá o cadastro fica indisponível; o resto do coletor funciona normal.", [<Text style={{ fontFamily: Theme.FontFamily.SemiBold }}>
                  {T("Login/ValidarUsuario")}
                </Text>])}</Text>
            </View>
          ) : null}

          {erro ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                marginTop: 14,
                backgroundColor: "#fef2f2",
                borderRadius: 12,
                padding: 12,
              }}
            >
              <Ionicons
                name="alert-circle"
                size={18}
                color={Theme.Colors.Danger}
              />
              <Text
                style={{
                  flex: 1,
                  color: "#b91c1c",
                  fontSize: 13,
                  lineHeight: 18,
                }}
              >
                {TM(erro)}
              </Text>
            </View>
          ) : null}

          <Pressable
            onPress={entrar}
            disabled={carregando || espera > 0}
            style={{
              marginTop: 18,
              height: 54,
              borderRadius: 14,
              backgroundColor: Theme.Colors.Primary,
              alignItems: "center",
              justifyContent: "center",
              flexDirection: "row",
              gap: 8,
              opacity: carregando || espera > 0 ? 0.5 : 1,
            }}
          >
            {carregando ? (
              <ActivityIndicator color="white" />
            ) : (
              <>
                <Text
                  style={{
                    color: "white",
                    fontSize: 16,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {espera > 0 ? T("Aguarde {espera}s", { espera }) : T("Entrar")}
                </Text>
                <Ionicons name="arrow-forward" size={18} color="white" />
              </>
            )}
          </Pressable>

          <Text
            style={{
              marginTop: 14,
              fontSize: 12,
              lineHeight: 17,
              color: TEXTO_SUAVE,
              textAlign: "center",
            }}
          >
            {T("A sessão expira sozinha após alguns minutos sem uso e não fica salva no aparelho.")}
          </Text>
        </View>

        {/* O card tem dois campos e sobra tela embaixo dele. Em vez de deixar o
            vazio, este bloco explica por que o acesso é restrito: quem chega aqui
            sem contexto entende o que o painel faz antes de tentar entrar. */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 26,
            paddingVertical: 30,
            marginHorizontal: 18,
            gap: 10,
          }}
        >
          <MaterialCommunityIcons
            name="face-recognition"
            size={44}
            color="#b6c8d0"
          />
          <Text
            style={{
              color: TEXTO_SUAVE,
              fontSize: 13,
              lineHeight: 19,
              textAlign: "center",
              maxWidth: 340,
            }}
          >
            {T("Aqui você cadastra e remove as biometrias do posto. Uma biometria errada faz o ponto sair no nome de outra pessoa, por isso o acesso é restrito.")}
          </Text>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </LinearGradient>
  );
}

// ── Peças ───────────────────────────────────────────────────────────────────
function LinhaPessoa({
  pessoa,
  hash,
  aoRemover,
}: {
  pessoa: PessoaGaleria;
  hash: string;
  /** Tira a pessoa dos coletores DESTE LOCAL. A face global fica. */
  aoRemover: () => void;
}) {
  const [aberto, setAberto] = useState(false);
  const situacao = situacaoDe(pessoa);

  const selo =
    situacao === "sem"
      ? { cor: TEXTO_SUAVE, fundo: "#eef3f5", texto: T("sem biometria") }
      : situacao === "problema"
        ? {
            cor: Theme.Colors.Danger,
            fundo: "#fef2f2",
            texto: T("sem rosto reconhecível"),
          }
        : {
            cor: "#16a34a",
            fundo: "#f0fdf4",
            texto: T("{biometrias} foto(s) OK", { biometrias: pessoa.biometrias }),
          };

  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 16,
        marginBottom: 10,
        borderWidth: 1,
        borderColor: situacao === "problema" ? "#fecaca" : "#eaf1f4",
        overflow: "hidden",
      }}
    >
      <Pressable
        onPress={() => pessoa.fotos.length > 0 && setAberto((v) => !v)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 13,
          padding: 14,
        }}
      >
        {/* Chip de ícone, como nos cards de lista do sistema */}
        <View
          style={{
            width: 46,
            height: 46,
            borderRadius: 14,
            backgroundColor:
              situacao === "problema"
                ? "#fef2f2"
                : situacao === "sem"
                  ? "#eef3f5"
                  : "#e8f3fb",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <MaterialCommunityIcons
            name={
              situacao === "problema"
                ? "account-alert-outline"
                : situacao === "sem"
                  ? "account-plus-outline"
                  : "account-check-outline"
            }
            size={23}
            color={
              situacao === "problema"
                ? Theme.Colors.Danger
                : situacao === "sem"
                  ? TEXTO_SUAVE
                  : Theme.Colors.Primary
            }
          />
        </View>

        <View style={{ flex: 1 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 15,
              color: TEXTO_ESCURO,
              fontFamily: Theme.FontFamily.SemiBold,
            }}
          >
            {pessoa.nome}
          </Text>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              marginTop: 4,
            }}
          >
            <View
              style={{
                backgroundColor: selo.fundo,
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderRadius: 999,
              }}
            >
              <Text style={{ color: selo.cor, fontSize: 11 }}>{selo.texto}</Text>
            </View>
          </View>
        </View>

        {pessoa.fotos.length > 0 ? (
          <Ionicons
            name={aberto ? "chevron-up" : "chevron-down"}
            size={19}
            color="#b6c8d0"
          />
        ) : null}
      </Pressable>

      {aberto && pessoa.fotos.length > 0 ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 12,
            paddingHorizontal: 14,
            paddingBottom: 14,
            borderTopWidth: 1,
            borderTopColor: "#f0f5f7",
            paddingTop: 14,
          }}
        >
          {pessoa.fotos.map((idFacial) => (
            <View key={idFacial} style={{ width: 68, alignItems: "center" }}>
              <Image
                // O header `Hash` autentica a rota da foto — sem ele o T-ARC
                // devolve 401 e a miniatura viria quebrada.
                source={{
                  uri: Api.facial.urlFoto(idFacial),
                  headers: { Hash: hash },
                }}
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: 28,
                  backgroundColor: "#eef3f5",
                  borderWidth: 2,
                  borderColor:
                    situacao === "problema" ? "#dc3545" : "#198754",
                }}
              />
              <Pressable
                onPress={aoRemover}
                hitSlop={6}
                style={{
                  marginTop: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 8,
                  backgroundColor: "#fef2f2",
                }}
              >
                <Ionicons
                  name="trash-outline"
                  size={11}
                  color={Theme.Colors.Danger}
                />
                <Text style={{ color: Theme.Colors.Danger, fontSize: 10 }}>
                  {T("Remover")}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Banner({
  cor,
  icone,
  titulo,
  texto,
}: {
  cor: string;
  icone: any;
  titulo: string;
  texto: string;
}) {
  return (
    <View
      style={{
        backgroundColor: "white",
        borderLeftWidth: 4,
        borderLeftColor: cor,
        borderRadius: 12,
        padding: 13,
        marginBottom: 10,
        flexDirection: "row",
        gap: 10,
      }}
    >
      <MaterialCommunityIcons name={icone} size={19} color={cor} />
      <View style={{ flex: 1 }}>
        <Text
          style={{ color: cor, fontSize: 13, fontFamily: Theme.FontFamily.Bold }}
        >
          {titulo}
        </Text>
        <Text
          style={{
            color: "#5b7683",
            fontSize: 12,
            lineHeight: 17,
            marginTop: 3,
          }}
        >
          {texto}
        </Text>
      </View>
    </View>
  );
}

const Campo = ({
  ref,
  icone,
  valor,
  aoMudar,
  placeholder,
  senha,
  proximo,
  teclado,
  aoEnviar,
}: {
  ref?: React.Ref<TextInput>;
  icone: any;
  valor: string;
  aoMudar: (v: string) => void;
  placeholder: string;
  senha?: boolean;
  proximo?: boolean;
  teclado?: "email-address" | "default";
  aoEnviar?: () => void;
}) => (
  <View
    style={{
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: "#f7fafb",
      borderRadius: 14,
      borderWidth: 1,
      borderColor: "#e1e9ed",
      height: 52,
      paddingHorizontal: 14,
      marginTop: 14,
    }}
  >
    <MaterialCommunityIcons name={icone} size={20} color={Theme.Colors.Primary} />
    <TextInput
      ref={ref}
      value={valor}
      onChangeText={aoMudar}
      placeholder={placeholder}
      placeholderTextColor="#8aa3ad"
      secureTextEntry={senha}
      keyboardType={teclado ?? "default"}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType={proximo ? "next" : "go"}
      onSubmitEditing={aoEnviar}
      style={{ flex: 1, marginLeft: 10, fontSize: 16, color: "#27424c" }}
    />
  </View>
);
