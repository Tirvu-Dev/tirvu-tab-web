import { useTabAuth } from "@/contexts/TabAuthContext";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  Text,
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
import { T, TJ } from "@/utils/i18n";

const DURACAO_ANIMACAO = 220;
const FUNDO = "#f2f7f9";
const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

/**
 * Postos de serviço que ESTE Tirvu TAB pode atender — só leitura.
 *
 * Quem edita a lista é o TirvuAdm ("Dispositivos → Ações → Editar Locais e
 * Apelido"), que escreve em `tab_adm_clientes_tab_locais`. Aqui ela existe para
 * responder no posto, sem ligar para o suporte, as duas perguntas que aparecem
 * quando alguém não consegue se cadastrar: "este tablet atende o meu posto?" e
 * "quais ele atende?".
 *
 * A tela pinta na hora com a lista que já está na sessão e busca a versão fresca
 * por trás (`Tab/listarPostos`, leitura pura no t-credentials). Assim ela abre
 * cheia mesmo sem rede, e quem acabou de mexer nos locais no TirvuAdm vê a
 * mudança sem precisar apertar nada — o botão de atualizar fica para quem quer
 * ter certeza.
 */
export default function PostosPermitidos({
  visivel,
  aoFechar,
}: {
  visivel: boolean;
  aoFechar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { sessao, atualizarPostos } = useTabAuth();

  const [atualizando, setAtualizando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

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

  // `Array.isArray` e não `?? []`: a sessão vem do disco, gravada por outra versão
  // do app, e `??` não protege de um campo presente com o formato errado.
  const postos = useMemo(
    () => (Array.isArray(sessao?.postos) ? sessao.postos : []),
    [sessao?.postos],
  );
  /** Onde a batida é gravada. Vale destacar: com N postos na lista, não é óbvio. */
  const idPostoDeRegistro = sessao?.id_adm_cliente ?? 0;

  // Busca a cada abertura. É leitura pura e barata, e quem abre esta tela costuma
  // ter acabado de mexer nos locais do tablet no TirvuAdm — abrir com a lista de
  // ontem seria responder a pergunta errada. A lista da sessão continua na tela
  // enquanto isso: nada pisca, só troca se mudou.
  useEffect(() => {
    if (!visivel) return;
    let vivo = true;
    (async () => {
      setAtualizando(true);
      setErro(null);
      const r = await atualizarPostos();
      if (!vivo) return;
      // Erro com lista em mãos é ruído: o que está na tela continua valendo.
      if (!r.ok && postos.length === 0) {
        setErro(r.erro ?? T("Não foi possível carregar os postos."));
      }
      setAtualizando(false);
    })();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visivel]);

  const atualizar = useCallback(async () => {
    if (atualizando) return;
    setAtualizando(true);
    setErro(null);
    const r = await atualizarPostos();
    if (!r.ok) setErro(r.erro ?? T("Não foi possível atualizar os postos."));
    setAtualizando(false);
  }, [atualizando, atualizarPostos]);

  return (
    <Modal
      visible={visivel}
      transparent
      animationType="none"
      onRequestClose={aoFechar}
      supportedOrientations={["portrait", "landscape"]}
    >
      <Animated.View
        style={[estiloPainel, { flex: 1, backgroundColor: FUNDO }]}
      >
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
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Pressable onPress={aoFechar} hitSlop={10} style={{ padding: 6 }}>
              <Ionicons name="close" size={24} color="white" />
            </Pressable>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Ionicons name="location" size={26} color="white" />
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  color: "white",
                  fontSize: 23,
                  fontFamily: Theme.FontFamily.Bold,
                }}
              >
                {T("Postos permitidos")}
              </Text>
              <Text
                style={{
                  color: "rgba(255,255,255,0.7)",
                  fontSize: 13,
                  marginTop: 1,
                }}
              >
                {postos.length === 0
                  ? T("Nenhum posto vinculado a este Tirvu TAB")
                  : postos.length > 1
                    ? T("{n} postos vinculados ao {tab}", { n: postos.length, tab: sessao?.tab ?? T("Tirvu TAB") })
                    : T("{n} posto vinculado ao {tab}", { n: postos.length, tab: sessao?.tab ?? T("Tirvu TAB") })}
              </Text>
            </View>
          </View>
        </View>

        <FlatList
          data={postos}
          keyExtractor={(p) => String(p.id_adm_cliente)}
          style={{ flex: 1, marginTop: -26 }}
          contentContainerStyle={{
            paddingHorizontal: 18,
            paddingBottom: insets.bottom + 24,
          }}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            <View
              style={{
                backgroundColor: "white",
                borderRadius: 20,
                padding: 18,
                marginBottom: 14,
                shadowColor: "#254550",
                shadowOpacity: 0.1,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 4 },
                elevation: 3,
              }}
            >
              <Text style={{ fontSize: 13, lineHeight: 19, color: "#5b7683" }}>
                {T("Só quem está lotado em um destes postos consegue se cadastrar neste coletor. Para incluir ou remover postos, use o TirvuAdm em Dispositivos → Editar Locais e Apelido.")}
              </Text>

              <Pressable
                onPress={atualizar}
                disabled={atualizando}
                style={{
                  marginTop: 14,
                  height: 44,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: "#d5e3e9",
                  alignItems: "center",
                  justifyContent: "center",
                  flexDirection: "row",
                  gap: 8,
                  opacity: atualizando ? 0.6 : 1,
                }}
              >
                {atualizando ? (
                  <ActivityIndicator size="small" color={Theme.Colors.Primary} />
                ) : (
                  <Ionicons
                    name="refresh"
                    size={17}
                    color={Theme.Colors.Primary}
                  />
                )}
                <Text
                  style={{
                    color: Theme.Colors.Primary,
                    fontFamily: Theme.FontFamily.SemiBold,
                    fontSize: 14,
                  }}
                >
                  {atualizando ? T("Atualizando...") : T("Atualizar lista")}
                </Text>
              </Pressable>

              {erro ? (
                <Text
                  style={{ color: Theme.Colors.Danger, fontSize: 12, marginTop: 10 }}
                >
                  {erro}
                </Text>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            atualizando ? null : (
              <View style={{ alignItems: "center", paddingVertical: 40 }}>
                <Ionicons name="location-outline" size={34} color="#c3d4db" />
                <Text
                  style={{
                    color: TEXTO_SUAVE,
                    fontSize: 13,
                    marginTop: 10,
                    textAlign: "center",
                  }}
                >
                  {TJ("Nenhum posto vinculado a este Tirvu TAB.\nVincule os postos no TirvuAdm.", [])}</Text>
              </View>
            )
          }
          renderItem={({ item }) => {
            const daBatida = item.id_adm_cliente === idPostoDeRegistro;
            // Mesma hierarquia do TirvuAdm: apelido em cima (é como o pessoal do
            // posto chama o lugar), razão social embaixo. Só repete a razão social
            // quando ela acrescenta algo ao apelido.
            const apelido = String(item.nome_apelido ?? "").trim().toUpperCase();
            const razao = String(item.nome_razao ?? "").trim().toUpperCase();
            const titulo = apelido || razao || `POSTO ${item.id_adm_cliente}`;
            const detalhe = razao && razao !== titulo ? razao : "";
            return (
              <View
                style={{
                  backgroundColor: "white",
                  borderRadius: 16,
                  padding: 14,
                  marginBottom: 10,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  borderLeftWidth: 4,
                  borderLeftColor: daBatida
                    ? Theme.Colors.Primary
                    : Theme.Colors.Primary,
                }}
              >
                <View
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#eaf1f5",
                  }}
                >
                  <Ionicons
                    name="business-outline"
                    size={19}
                    color={Theme.Colors.Primary}
                  />
                </View>

                <View style={{ flex: 1 }}>
                  <Text
                    numberOfLines={2}
                    style={{
                      color: TEXTO_ESCURO,
                      fontFamily: Theme.FontFamily.SemiBold,
                      fontSize: 14,
                    }}
                  >
                    {titulo}
                  </Text>
                  {detalhe ? (
                    <Text
                      numberOfLines={2}
                      style={{ color: TEXTO_SUAVE, fontSize: 11, marginTop: 2 }}
                    >
                      {detalhe}
                    </Text>
                  ) : null}
                  <Text style={{ color: TEXTO_SUAVE, fontSize: 11, marginTop: 2 }}>
                    {TJ("Código {0}{1}", [item.id_adm_cliente, daBatida ? T(" · posto onde o ponto é registrado") : ""])}
                  </Text>
                </View>
              </View>
            );
          }}
        />
      </Animated.View>
    </Modal>
  );
}
