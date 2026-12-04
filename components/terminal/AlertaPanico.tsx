import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { ActivityIndicator, Modal, Pressable, Text, View } from "react-native";
import { T } from "@/utils/i18n";

/** Quanto tempo a confirmação fica na tela antes de devolver a Home. */
const TEMPO_CONFIRMACAO_MS = 10000;

export type EstadoAlerta = "enviando" | "enviado" | "pendente" | "erro";

/**
 * Tela cheia do botão de pânico, por cima de tudo.
 *
 * Quem apertou o SOS precisa saber, sem ler nada pequeno, se a central foi avisada. Por isso
 * quatro estados bem diferentes: enviando, ENVIADO (vermelho cheio), pendente (sem rede: o
 * alerta ficou no aparelho e sai sozinho quando a rede voltar — dito com todas as letras,
 * porque "enviado" aqui seria mentira) e erro (o servidor recusou).
 */
export default function AlertaPanico({
  estado,
  mensagem,
  aoFechar,
}: {
  /** null = fechado. */
  estado: EstadoAlerta | null;
  mensagem?: string | null;
  aoFechar: () => void;
}) {
  useEffect(() => {
    if (!estado || estado === "enviando") return;
    Haptics.notificationAsync(
      estado === "enviado"
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Warning,
    ).catch(() => {});
    const t = setTimeout(aoFechar, TEMPO_CONFIRMACAO_MS);
    return () => clearTimeout(t);
  }, [estado, aoFechar]);

  const cor =
    estado === "enviado"
      ? "#b91c1c"
      : estado === "pendente"
        ? "#c2410c"
        : estado === "erro"
          ? "#475569"
          : "#7f1d1d";

  const titulo =
    estado === "enviado"
      ? T("Alerta enviado à central")
      : estado === "pendente"
        ? T("Alerta guardado no coletor")
        : estado === "erro"
          ? T("Não foi possível enviar o alerta")
          : T("Enviando alerta...");

  const texto =
    estado === "enviado"
      ? T("A central de monitoramento recebeu o seu pedido de ajuda.")
      : estado === "pendente"
        ? T("O coletor está sem conexão. O alerta ficou PENDENTE e será enviado automaticamente assim que a internet voltar. Se puder, avise a central por outro meio.")
        : estado === "erro"
          ? mensagem || T("Avise a central por outro meio.")
          : T("Aguarde um instante.");

  return (
    <Modal
      visible={!!estado}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => estado !== "enviando" && aoFechar()}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: cor,
          alignItems: "center",
          justifyContent: "center",
          padding: 32,
        }}
      >
        {estado === "enviando" ? (
          <ActivityIndicator size="large" color="white" />
        ) : (
          <Ionicons
            name={
              estado === "enviado"
                ? "checkmark-circle"
                : estado === "pendente"
                  ? "cloud-offline"
                  : "alert-circle"
            }
            size={110}
            color="white"
          />
        )}
        <Text
          style={{
            color: "white",
            fontFamily: Theme.FontFamily.Bold,
            fontSize: 32,
            textAlign: "center",
            marginTop: 20,
          }}
        >
          {titulo}
        </Text>
        <Text
          style={{
            color: "rgba(255,255,255,0.92)",
            fontSize: 19,
            lineHeight: 27,
            textAlign: "center",
            marginTop: 14,
            maxWidth: 620,
          }}
        >
          {texto}
        </Text>
        {estado && estado !== "enviando" ? (
          <Pressable
            onPress={aoFechar}
            style={({ pressed }) => ({
              marginTop: 34,
              paddingHorizontal: 44,
              height: 60,
              borderRadius: 16,
              backgroundColor: "white",
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text
              style={{ color: cor, fontFamily: Theme.FontFamily.Bold, fontSize: 19 }}
            >
              {T("Fechar")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Modal>
  );
}
