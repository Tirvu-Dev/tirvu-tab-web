import { descreverTempo, tempoDeDescanso } from "@/components/home/Descanso";
import { AdminAuth } from "@/services/AdminAuth";
import { Quiosque, useQuiosque } from "@/services/Quiosque";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import * as Application from "expo-application";
import { useCallback, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import SeletorIdioma from "@/components/idioma/SeletorIdioma";
import { T, TJ, TM } from "@/utils/i18n";

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";
const TEXTO_CORPO = "#5b7683";

const RECEIVER = "expo.modules.tirvuquiosque.TirvuQuiosqueAdminReceiver";

/**
 * Modo quiosque deste tablet — dentro do Acesso restrito.
 *
 * Fica atrás do login do TirvuAdm pelo mesmo motivo do cadastro: desligar o
 * quiosque é abrir o tablet para qualquer um que passar no corredor.
 *
 * O painel mostra o que está valendo DE FATO (lido do Android, não do que foi
 * pedido): "ativei e o bloqueio total não entrou" é exatamente a dúvida que o
 * técnico precisa responder sem ligar para o suporte.
 */
export default function PainelQuiosque({
  aoVoltar,
  aoFechar,
}: {
  aoVoltar: () => void;
  aoFechar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const estado = useQuiosque();
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const executar = useCallback(async (acao: () => Promise<unknown>) => {
    AdminAuth.tocar();
    setOcupado(true);
    setErro(null);
    try {
      await acao();
    } catch (e: any) {
      setErro(e?.message ?? String(e));
    } finally {
      setOcupado(false);
    }
  }, []);

  const ativar = useCallback(
    () =>
      executar(async () => {
        const novo = await Quiosque.ativar();
        // Sem device owner o app não pode se impor como tela inicial: o Android
        // pergunta. Já emenda a pergunta, para ninguém ativar e achar que acabou.
        if (!novo.proprietario && !novo.telaInicial) {
          await Quiosque.pedirTelaInicial();
        }
      }),
    [executar],
  );

  const desativar = useCallback(() => {
    AdminAuth.tocar();
    Alert.alert(
      T("Desativar o modo quiosque?"),
      T("O tablet volta a ter a tela inicial do Android, a tela deixa de apagar sozinha e, com bloqueio total, qualquer pessoa passa a conseguir sair do TirvuTab."),
      [
        { text: T("Cancelar"), style: "cancel" },
        {
          text: T("Desativar"),
          style: "destructive",
          onPress: () => executar(Quiosque.desativar),
        },
      ],
    );
  }, [executar]);

  const liberar = useCallback(() => {
    AdminAuth.tocar();
    Alert.alert(
      T("Liberar este aparelho?"),
      T("O TirvuTab deixa de ser o proprietário do tablet. O bloqueio total só volta preparando o aparelho de novo pelo cabo USB. Use para trocar o tablet de função ou desinstalar o app."),
      [
        { text: T("Cancelar"), style: "cancel" },
        {
          text: T("Liberar"),
          style: "destructive",
          onPress: () => executar(Quiosque.liberarAparelho),
        },
      ],
    );
  }, [executar]);

  const telaPrincipal = estado.telaInicial;
  const apagarApos = tempoDeDescanso(estado.tempoTelaMs);
  const resumo = !estado.ativo
    ? T("Desativado neste tablet")
    : estado.travado
      ? T("Ativo, com bloqueio total")
      : "Ativo";

  return (
    <View style={{ flex: 1 }}>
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
            justifyContent: "space-between",
          }}
        >
          <Pressable onPress={aoVoltar} hitSlop={10} style={{ padding: 6 }}>
            <Ionicons name="arrow-back" size={23} color="white" />
          </Pressable>
          <Pressable onPress={aoFechar} hitSlop={10} style={{ padding: 6 }}>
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
          <Ionicons name="tablet-portrait" size={27} color="white" />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: "white",
                fontSize: 23,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("Modo quiosque")}
            </Text>
            <Text
              style={{
                color: "rgba(255,255,255,0.7)",
                fontSize: 13,
                marginTop: 1,
              }}
            >
              {resumo}
            </Text>
          </View>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1, marginTop: -26 }}
        contentContainerStyle={{
          paddingHorizontal: 18,
          paddingBottom: insets.bottom + 24,
          gap: 14,
        }}
        showsVerticalScrollIndicator={false}
        onScrollBeginDrag={() => AdminAuth.tocar()}
      >
        <Cartao>
          <Text style={{ fontSize: 14, lineHeight: 20, color: TEXTO_CORPO }}>
            {T("O TirvuTab vira a tela principal deste tablet: abre sozinho ao ligar, volta pelo botão início e, com o tablet preparado, ninguém sai dele.")}
          </Text>

          <Pressable
            onPress={estado.ativo ? desativar : ativar}
            disabled={ocupado}
            style={{
              marginTop: 18,
              height: 54,
              borderRadius: 14,
              backgroundColor: estado.ativo ? "white" : Theme.Colors.Primary,
              borderWidth: estado.ativo ? 1 : 0,
              borderColor: "#d5e3e9",
              alignItems: "center",
              justifyContent: "center",
              flexDirection: "row",
              gap: 8,
              opacity: ocupado ? 0.6 : 1,
            }}
          >
            {ocupado ? (
              <ActivityIndicator
                color={estado.ativo ? Theme.Colors.Primary : "white"}
              />
            ) : (
              <>
                <Ionicons
                  name={estado.ativo ? "lock-open-outline" : "lock-closed"}
                  size={18}
                  color={estado.ativo ? Theme.Colors.Danger : "white"}
                />
                <Text
                  style={{
                    color: estado.ativo ? Theme.Colors.Danger : "white",
                    fontSize: 16,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {estado.ativo ? T("Desativar modo quiosque") : T("Ativar modo quiosque")}
                </Text>
              </>
            )}
          </Pressable>

          {erro ? (
            <Text
              style={{
                color: Theme.Colors.Danger,
                fontSize: 12,
                lineHeight: 17,
                marginTop: 10,
              }}
            >
              {TM(erro)}
            </Text>
          ) : null}
        </Cartao>

        <Cartao>
          <Text
            style={{
              color: TEXTO_ESCURO,
              fontSize: 15,
              fontFamily: Theme.FontFamily.Bold,
              marginBottom: 4,
            }}
          >
            {T("O que está valendo agora")}
          </Text>

          {/* Não depende do modo quiosque: apagar a tela é bateria, e vale para
              todo coletor. Fica aqui porque é onde o técnico procura o que o
              tablet está fazendo com a tela. */}
          <Item
            ok={apagarApos !== null}
            titulo={T("Tela apaga sem uso e acende com um toque")}
            detalhe={
              apagarApos === null
                ? T("O tempo limite da tela do Android está em \"nunca\": a tela fica sempre acesa. Ajuste em Configurações → Tela.")
                : T("Depois de {descreverTempo} parado na tela inicial do coletor, com ou sem modo quiosque. O tempo é o limite da tela do Android (Configurações → Tela).", { descreverTempo: descreverTempo(apagarApos) })
            }
          />

          <Item
            ok={estado.ativo && telaPrincipal}
            titulo={T("Tela principal do tablet")}
            detalhe={
              !estado.ativo
                ? T("Abre ao ligar e no botão início.")
                : telaPrincipal
                  ? T("Abre ao ligar, no botão início e volta sozinho se fechar.")
                  : T("Falta escolher o TirvuTab como tela inicial do Android.")
            }
          >
            {estado.ativo && !telaPrincipal ? (
              <>
                <BotaoSecundario
                  rotulo={T("Escolher como tela inicial")}
                  icone="home-outline"
                  desabilitado={ocupado}
                  aoTocar={() => executar(() => Quiosque.pedirTelaInicial())}
                />
                {/* Depois de duas recusas o Android para de mostrar o diálogo
                    sem avisar nada. Este é o caminho que sempre funciona. */}
                <Pressable
                  onPress={() => executar(() => Quiosque.pedirTelaInicial(true))}
                  disabled={ocupado}
                  hitSlop={8}
                  style={{ marginTop: 10, alignSelf: "center" }}
                >
                  <Text
                    style={{
                      color: TEXTO_SUAVE,
                      fontSize: 12,
                      textDecorationLine: "underline",
                    }}
                  >
                    {T("Não apareceu nada? Abrir nas configurações do Android")}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </Item>

          <Item
            ok={estado.travado}
            titulo={T("Bloqueio total")}
            detalhe={
              !estado.proprietario
                ? T("Sem barra de notificações, recentes nem saída do app. Exige preparar o tablet uma vez (veja abaixo).")
                : estado.travado
                  ? T("Ninguém sai do TirvuTab sem desativar aqui.")
                  : estado.ativo
                    ? T("Entra assim que o tablet estiver desbloqueado na tela do coletor.")
                    : T("Tablet preparado. Entra junto com o modo quiosque.")
            }
          />
        </Cartao>

        {estado.proprietario ? (
          <Cartao>
            <Text style={{ fontSize: 13, lineHeight: 19, color: TEXTO_CORPO }}>
              {T("Este tablet está preparado para o bloqueio total: o TirvuTab é o proprietário do aparelho. Para trocar o tablet de função ou desinstalar o app, libere o aparelho antes.")}
            </Text>
            <BotaoSecundario
              rotulo={T("Liberar aparelho")}
              icone="exit-outline"
              perigo
              desabilitado={ocupado}
              aoTocar={liberar}
            />
          </Cartao>
        ) : (
          <Cartao>
            <Text
              style={{
                color: TEXTO_ESCURO,
                fontSize: 15,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("Preparar para o bloqueio total")}
            </Text>
            <Text
              style={{
                fontSize: 13,
                lineHeight: 19,
                color: TEXTO_CORPO,
                marginTop: 6,
              }}
            >
              {T("Uma vez por tablet, com um computador: remova as contas do Android (Configurações → Contas), ative a depuração USB e rode o comando abaixo. Depois as contas podem voltar. Passo a passo em docs/modo-quiosque.md.")}
            </Text>
            <Text
              selectable
              style={{
                marginTop: 12,
                backgroundColor: "#eef4f7",
                borderRadius: 10,
                padding: 12,
                color: TEXTO_ESCURO,
                fontSize: 12,
                lineHeight: 17,
                fontFamily: "monospace",
              }}
            >
              {TJ("adb shell dpm set-device-owner {0}/{1}", [Application.applicationId ?? T("com.dntecnologia.tirvutab"), RECEIVER])}
            </Text>
          </Cartao>
        )}

        {/* Idioma do coletor (utils/i18n.ts): vale só para este tablet. */}
        <SeletorIdioma />
      </ScrollView>
    </View>
  );
}

// ── Peças ───────────────────────────────────────────────────────────────────
function Cartao({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 20,
        padding: 18,
        shadowColor: "#254550",
        shadowOpacity: 0.1,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
        elevation: 3,
      }}
    >
      {children}
    </View>
  );
}

function Item({
  ok,
  titulo,
  detalhe,
  children,
}: {
  ok: boolean;
  titulo: string;
  detalhe: string;
  children?: ReactNode;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 12, paddingVertical: 10 }}>
      <Ionicons
        name={ok ? "checkmark-circle" : "ellipse-outline"}
        size={22}
        color={ok ? Theme.Colors.Success : "#b6c8d0"}
        style={{ marginTop: 1 }}
      />
      <View style={{ flex: 1 }}>
        <Text
          style={{
            color: TEXTO_ESCURO,
            fontSize: 14,
            fontFamily: Theme.FontFamily.SemiBold,
          }}
        >
          {titulo}
        </Text>
        <Text
          style={{ color: TEXTO_SUAVE, fontSize: 12, lineHeight: 17, marginTop: 2 }}
        >
          {detalhe}
        </Text>
        {children}
      </View>
    </View>
  );
}

function BotaoSecundario({
  rotulo,
  icone,
  perigo,
  desabilitado,
  aoTocar,
}: {
  rotulo: string;
  icone: keyof typeof Ionicons.glyphMap;
  perigo?: boolean;
  desabilitado?: boolean;
  aoTocar: () => void;
}) {
  const cor = perigo ? Theme.Colors.Danger : Theme.Colors.Primary;
  return (
    <Pressable
      onPress={aoTocar}
      disabled={desabilitado}
      style={{
        marginTop: 12,
        height: 44,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: "#d5e3e9",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "row",
        gap: 8,
        opacity: desabilitado ? 0.6 : 1,
      }}
    >
      <Ionicons name={icone} size={17} color={cor} />
      <Text
        style={{ color: cor, fontFamily: Theme.FontFamily.SemiBold, fontSize: 14 }}
      >
        {rotulo}
      </Text>
    </Pressable>
  );
}
