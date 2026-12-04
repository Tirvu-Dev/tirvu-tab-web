import Button from "@/components/button/Button";
import LeitorQrVinculo, {
  type DadosVinculo,
} from "@/components/onboarding/LeitorQrVinculo";
import { useTabAuth } from "@/contexts/TabAuthContext";
import { Environment } from "@/utils/Environment";
import { AlertTypes, Theme, Utils } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Application from "expo-application";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TC, TJ, TM } from "@/utils/i18n";

const INPUT_HEIGHT = 50;

const PASSOS = [
  {
    chave: "id",
    nome: "Tirvu ID",
    icone: "domain" as const,
    rotulo: TC("Informe o Tirvu ID"),
    ajuda: TC("Identifica a EMPRESA. É o mesmo código usado no portal."),
    placeholder: TC("SEU TIRVU ID"),
  },
  {
    chave: "tab",
    nome: "Tirvu TAB",
    icone: "tablet-dashboard" as const,
    rotulo: TC("Informe o Tirvu TAB"),
    ajuda: TC("Identifica ESTE dispositivo e o posto onde o ponto será registrado."),
    placeholder: "T-0000",
  },
];

/**
 * Vínculo do COLETOR — dois passos, exatamente como o tab web:
 *
 *   1. **Tirvu ID**  identifica a EMPRESA (tenant). O backend devolve o hash real
 *      + as logos; ID inexistente é recusado aqui mesmo.
 *   2. **Tirvu TAB** identifica o DISPOSITIVO/posto dentro daquela empresa. É
 *      validado contra o tenant do passo 1. TAB já ativado em outro aparelho é
 *      BLOQUEIO: liberar é decisão de quem administra, no TirvuAdm.
 *
 * Não há senha: quem opera o coletor é o posto, não uma pessoa. A identificação de
 * PESSOA acontece só na hora da batida, pelo rosto.
 *
 * O visual é o mesmo do login do app do colaborador (cabeçalho escuro + card branco
 * sobreposto, pílulas de passo, barra de progresso) — é o mesmo produto e a mesma
 * gente instalando os dois.
 */
export default function Onboarding() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const {
    sessao,
    temTirvuId,
    isAuthenticated,
    isHydrated,
    validarTirvuId,
    validarTirvuTab,
    sair,
  } = useTabAuth();

  const [tirvuId, setTirvuId] = useState("");
  const [tirvuTab, setTirvuTab] = useState("T-");
  const [carregando, setCarregando] = useState(false);
  const [focado, setFocado] = useState(false);
  /** Posto onde o TAB digitado já está em uso. Bloqueia o avanço. */
  const [tabEmUso, setTabEmUso] = useState<string | null>(null);
  const [alturaTeclado, setAlturaTeclado] = useState(0);
  const [larguraProgresso, setLarguraProgresso] = useState(0);

  const passo = temTirvuId ? 1 : 0;
  const inputRef = useRef<TextInput>(null);
  const progresso = useRef(new Animated.Value(0)).current;

  const compacto = width < 600;

  useEffect(() => {
    Animated.timing(progresso, {
      toValue: (passo + 1) / PASSOS.length,
      duration: 260,
      useNativeDriver: false,
    }).start();
  }, [passo, progresso]);

  // Altura do teclado, medida na mão. No Android usamos `didShow/didHide` (os
  // `will*` só existem no iOS) — é o que sobra depois que o edge-to-edge tirou o
  // resize automático da janela no Android 15+.
  useEffect(() => {
    const mostrar = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      (e) => setAlturaTeclado(e.endCoordinates?.height ?? 0),
    );
    const esconder = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
      () => setAlturaTeclado(0),
    );
    return () => {
      mostrar.remove();
      esconder.remove();
    };
  }, []);

  useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace("/home");
  }, [isHydrated, isAuthenticated, router]);

  useEffect(() => {
    // Ao mudar de passo o foco vai para o campo novo — num tablet de parede o
    // teclado já aberto no campo certo economiza um toque por operação.
    const t = setTimeout(() => inputRef.current?.focus(), 350);
    return () => clearTimeout(t);
  }, [passo]);

  const enviarTirvuId = useCallback(async () => {
    if (carregando) return;
    const valor = tirvuId.trim();
    if (!valor) {
      Utils.Alert(AlertTypes.danger, T("Informe seu Tirvu ID"));
      return;
    }

    Keyboard.dismiss();
    setCarregando(true);
    try {
      const r = await validarTirvuId(valor);
      if (!r.ok) {
        Utils.Alert(AlertTypes.danger, r.erro ?? T("Tirvu ID inválido"));
        return;
      }
      Utils.Alert(
        AlertTypes.success,
        T("Agora informe o Tirvu TAB deste dispositivo."),
        T("Tirvu ID validado"),
      );
    } finally {
      setCarregando(false);
    }
  }, [carregando, tirvuId, validarTirvuId]);

  const enviarTirvuTab = useCallback(async () => {
    if (carregando) return;
    const valor = tirvuTab.trim();
    if (!valor || valor === "T-") {
      Utils.Alert(AlertTypes.danger, T("Informe seu Tirvu TAB"));
      return;
    }

    Keyboard.dismiss();
    setCarregando(true);
    try {
      const r = await validarTirvuTab(valor);

      if (!r.ok) {
        // TAB em uso é BLOQUEIO, não pergunta. Liberar o coletor de outro posto
        // é decisão de quem administra, no TirvuAdm.
        if (r.emUsoEm) {
          setTabEmUso(r.emUsoEm);
          return;
        }
        setTabEmUso(null);
        Utils.Alert(AlertTypes.danger, r.erro ?? T("Tirvu TAB inválido"));
        return;
      }

      setTabEmUso(null);
      router.replace("/home");
    } finally {
      setCarregando(false);
    }
  }, [carregando, tirvuTab, validarTirvuTab, router]);

  const avancar = () => (passo === 0 ? enviarTirvuId() : enviarTirvuTab());

  const [lendoQr, setLendoQr] = useState(false);

  /**
   * Vínculo pelo QR do card do dispositivo (TirvuAdm).
   *
   * Preenche os dois campos e roda as MESMAS validações do fluxo digitado, na
   * mesma ordem: o `ValidarHash` primeiro, porque o TAB só existe DENTRO de um
   * tenant e validá-lo antes daria "TAB inválido" para um código correto lido com
   * o ID errado. O QR poupa digitação, não checagem: um TAB já em uso em outro
   * aparelho continua sendo bloqueio, venha de onde vier.
   */
  const vincularPorQr = useCallback(
    async (dados: DadosVinculo) => {
      setLendoQr(false);
      if (carregando) return;

      Keyboard.dismiss();
      setTirvuId(dados.tirvuId);
      setTirvuTab(dados.tirvuTab);
      setTabEmUso(null);
      setCarregando(true);

      try {
        // Só revalida o ID se ainda não houver sessão, ou se o QR aponta para
        // OUTRO tenant — revalidar o mesmo à toa é uma ida ao servidor a mais na
        // frente de quem está instalando o coletor.
        if (!temTirvuId || sessao?.Hash?.toUpperCase() !== dados.tirvuId) {
          const rId = await validarTirvuId(dados.tirvuId);
          if (!rId.ok) {
            Utils.Alert(AlertTypes.danger, rId.erro ?? T("Tirvu ID do QR inválido"));
            return;
          }
        }

        const rTab = await validarTirvuTab(dados.tirvuTab);
        if (!rTab.ok) {
          if (rTab.emUsoEm) {
            setTabEmUso(rTab.emUsoEm);
            return;
          }
          Utils.Alert(AlertTypes.danger, rTab.erro ?? T("Tirvu TAB do QR inválido"));
          return;
        }

        router.replace("/home");
      } finally {
        setCarregando(false);
      }
    },
    [
      carregando,
      temTirvuId,
      sessao?.Hash,
      validarTirvuId,
      validarTirvuTab,
      router,
    ],
  );

  const logoEmpresa = useMemo(() => {
    const arquivo = sessao?.img_logo_horizontal ?? sessao?.img_logo;
    return arquivo ? `${Environment.IMAGES_BASE}${arquivo}` : null;
  }, [sessao]);

  const atual = PASSOS[passo];
  const valor = passo === 0 ? tirvuId : tirvuTab;

  const aoDigitar = (t: string) => {
    if (passo === 0) {
      setTirvuId(t.toUpperCase());
      return;
    }
    // Editou o código: o bloqueio era daquele TAB, não deste novo.
    if (tabEmUso) setTabEmUso(null);
    // Prefixo "T-" é fixo (o tab web também o injeta no foco): apagar o prefixo
    // inteiro só geraria consulta inválida.
    const cru = t.toUpperCase();
    setTirvuTab(cru.startsWith("T-") ? cru : `T-${cru.replace(/^T-?/, "")}`);
  };

  return (
    <LinearGradient
      colors={["#dbeaf0", "#f3f8fb"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ flex: 1 }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            // `android.softwareKeyboardLayoutMode: "resize"` deixou de encolher a
            // janela sozinho no Android 15+ com edge-to-edge: o teclado virou uma
            // inset que o app precisa consumir. Sem este padding o botão "Avançar"
            // fica embaixo do teclado e não há como concluir o vínculo.
            paddingBottom: alturaTeclado,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Cabeçalho escuro */}
          <View
            style={{
              backgroundColor: Theme.Colors.Primary,
              height: 268,
              paddingTop: insets.top + 22,
              alignItems: "center",
            }}
          >
            <Image
              source={require("@/assets/images/logo_tirvu_horizontal_branco.png")}
              style={{ width: 180, height: 80, resizeMode: "contain" }}
            />
            {Application.nativeApplicationVersion ? (
              <Pressable
                onPress={() =>
                  Utils.Alert(
                    AlertTypes.info,
                    Application.nativeBuildVersion
                      ? T("Versão {nativeApplicationVersion} · build {nativeBuildVersion}", { nativeApplicationVersion: Application.nativeApplicationVersion, nativeBuildVersion: Application.nativeBuildVersion })
                      : T("Versão {nativeApplicationVersion}", { nativeApplicationVersion: Application.nativeApplicationVersion }),
                    T("Versão do app"),
                  )
                }
                hitSlop={{ top: 6, bottom: 10, left: 14, right: 14 }}
                style={{ marginTop: -28, marginLeft: 138, opacity: 0.7 }}
              >
                <Text
                  style={{
                    color: "rgba(255,255,255,0.6)",
                    fontSize: 9,
                    fontWeight: "600",
                    letterSpacing: 0.5,
                  }}
                >
                  v{Application.nativeApplicationVersion}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {/* Card branco sobreposto */}
          <View
            style={{
              flex: 1,
              marginTop: -79,
              paddingHorizontal: 18,
              alignItems: "center",
            }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: 560,
                backgroundColor: "white",
                borderRadius: 22,
                paddingHorizontal: 20,
                paddingTop: 26,
                paddingBottom: 26,
                shadowColor: "#000",
                shadowOpacity: 0.08,
                shadowRadius: 12,
                elevation: 5,
              }}
            >
              <View style={{ alignItems: "center" }}>
                {/* Depois do passo 1 a logo da EMPRESA substitui o ícone genérico —
                    é a confirmação visual de que o Tirvu ID certo foi digitado. */}
                {logoEmpresa ? (
                  <Image
                    source={{ uri: logoEmpresa }}
                    style={{ width: 150, height: 44, resizeMode: "contain" }}
                  />
                ) : (
                  <Image
                    source={require("@/assets/images/portal-colaborador.png")}
                    style={{ width: 40, height: 40 }}
                  />
                )}
                <Text
                  style={{
                    color: "#3c5b66",
                    fontSize: 14,
                    marginTop: 10,
                    fontFamily: Theme.FontFamily.Default,
                  }}
                >
                  {T("VÍNCULO DO COLETOR")}
                </Text>
              </View>

              {/* Pílulas dos passos + progresso */}
              <View style={{ marginTop: 14 }}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "center",
                    gap: 8,
                  }}
                >
                  {PASSOS.map((p, i) => (
                    <View
                      key={p.chave}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 999,
                        backgroundColor: i === passo ? "#eef4f7" : "#f7fafb",
                        borderWidth: 1,
                        borderColor:
                          i === passo ? Theme.Colors.Primary : "#e1e9ed",
                      }}
                    >
                      <MaterialCommunityIcons
                        name={p.icone}
                        size={14}
                        color={i === passo ? Theme.Colors.Primary : "#526f7b"}
                      />
                      <Text
                        style={{
                          color: i === passo ? Theme.Colors.Primary : "#526f7b",
                          fontSize: 12,
                          fontFamily: Theme.FontFamily.SemiBold,
                        }}
                      >
                        {p.nome}
                      </Text>
                    </View>
                  ))}
                </View>

                <View style={{ marginTop: 12 }}>
                  <View
                    onLayout={(e) =>
                      setLarguraProgresso(e.nativeEvent.layout.width)
                    }
                    style={{
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: "#e9f2f5",
                    }}
                  >
                    <Animated.View
                      style={{
                        height: 6,
                        borderRadius: 3,
                        width: progresso.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0, larguraProgresso],
                        }),
                        backgroundColor: Theme.Colors.Primary,
                      }}
                    />
                  </View>
                </View>
              </View>

              {/* Campo */}
              <View style={{ marginTop: 16 }}>
                <Text
                  style={{
                    color: "#526f7b",
                    fontSize: 12,
                    marginBottom: 8,
                    fontFamily: Theme.FontFamily.Default,
                  }}
                >
                  {TJ("{0} - {1} de {2}", [atual.rotulo, passo + 1, PASSOS.length])}
                </Text>

                <TextInput
                  ref={inputRef}
                  value={valor}
                  onChangeText={aoDigitar}
                  onSubmitEditing={avancar}
                  onFocus={() => setFocado(true)}
                  onBlur={() => setFocado(false)}
                  placeholder={TM(atual.placeholder)}
                  placeholderTextColor="#8aa3ad"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  returnKeyType="go"
                  editable={!carregando}
                  selectionColor={Theme.Colors.Primary}
                  style={{
                    height: INPUT_HEIGHT,
                    backgroundColor: "#f7fafb",
                    borderColor: focado ? Theme.Colors.Primary : "#e1e9ed",
                    borderWidth: 1,
                    color: "#27424c",
                    paddingHorizontal: 12,
                    borderRadius: 14,
                    fontSize: 16,
                    fontFamily: Theme.FontFamily.Default,
                  }}
                />

                {tabEmUso ? (
                  // Bloqueio, não pergunta: o TAB pertence a outro posto e liberar
                  // é decisão de quem administra. Fica no card, junto do campo, em
                  // vez de num alerta que some antes de a pessoa entender.
                  <View
                    style={{
                      flexDirection: "row",
                      gap: 9,
                      marginTop: 10,
                      backgroundColor: "#fef2f2",
                      borderRadius: 12,
                      padding: 12,
                    }}
                  >
                    <MaterialCommunityIcons
                      name="lock-alert-outline"
                      size={19}
                      color={Theme.Colors.Danger}
                    />
                    <View style={{ flex: 1 }}>
                      <Text
                        style={{
                          color: "#b91c1c",
                          fontSize: 13,
                          fontFamily: Theme.FontFamily.Bold,
                        }}
                      >
                        {T("Tirvu TAB já está em uso")}
                      </Text>
                      <Text
                        style={{
                          color: "#b91c1c",
                          fontSize: 12,
                          lineHeight: 17,
                          marginTop: 3,
                        }}
                      >
                        {TJ("Está vinculado a um dispositivo no posto {0}. Libere o TAB no TirvuAdm ou informe outro código.", [<Text style={{ fontFamily: Theme.FontFamily.SemiBold }}>
                          {tabEmUso}
                        </Text>])}</Text>
                    </View>
                  </View>
                ) : (
                  <Text
                    style={{
                      color: "#8aa3ad",
                      fontSize: 12,
                      marginTop: 8,
                      lineHeight: 17,
                    }}
                  >
                    {TM(atual.ajuda)}
                  </Text>
                )}
              </View>

              <Button
                onPress={avancar}
                text={
                  carregando
                    ? T("Validando...")
                    : passo === 0
                      ? T("Avançar")
                      : T("Validar")
                }
                icon={passo === 0 ? "arrow-forward" : "log-in-outline"}
                disabled={carregando}
              />

              {/* Atalho do QR. Fica ABAIXO do avançar e com peso menor: o caminho
                  digitado continua sendo o principal — o QR depende de alguém ter
                  o TirvuAdm aberto na frente do tablet. */}
              <Pressable
                onPress={() => setLendoQr(true)}
                disabled={carregando}
                style={{
                  marginTop: 12,
                  height: 52,
                  borderRadius: 14,
                  borderWidth: 1.5,
                  borderColor: Theme.Colors.Primary,
                  alignItems: "center",
                  justifyContent: "center",
                  flexDirection: "row",
                  gap: 8,
                  opacity: carregando ? 0.5 : 1,
                }}
              >
                <Ionicons
                  name="qr-code-outline"
                  size={18}
                  color={Theme.Colors.Primary}
                />
                <Text
                  style={{
                    color: Theme.Colors.Primary,
                    fontFamily: Theme.FontFamily.Bold,
                    fontSize: 15,
                  }}
                >
                  {T("Vincular via QR Code")}
                </Text>
              </Pressable>

              {passo > 0 ? (
                <Pressable
                  onPress={sair}
                  disabled={carregando}
                  style={{
                    marginTop: 12,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      color: "#526f7b",
                      fontSize: 13,
                      fontFamily: Theme.FontFamily.Default,
                    }}
                  >
                    {T("Voltar")}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            <View style={{ height: compacto ? 24 : 40 }} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <LeitorQrVinculo
        visivel={lendoQr}
        aoFechar={() => setLendoQr(false)}
        aoLer={vincularPorQr}
      />
    </LinearGradient>
  );
}
