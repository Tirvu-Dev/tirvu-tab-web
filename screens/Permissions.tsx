import { useTabAuth } from "@/contexts/TabAuthContext";
import { marcarPermissoesConcluidas } from "@/utils/TabStorage";
import { Camera } from "expo-camera";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import { T, TJ } from "@/utils/i18n";

const PRIMARY = "#294956";

/**
 * Permissões do coletor. Só duas importam:
 *
 * - **Câmera**: obrigatória. Sem ela não há identificação e o app não faz nada.
 * - **Localização**: opcional. Carimba a batida com a posição do posto. Negada, o
 *   ponto vai com "0/0" (é o que o tab web faz quando o navegador recusa) — não
 *   pode travar o registro.
 *
 * Mesma forma da tela do app do colaborador: um único botão que pede tudo em
 * sequência, com uma pausa entre os diálogos (sem ela o Android às vezes engole o
 * segundo pedido, que aparece enquanto o primeiro ainda está fechando).
 */
export default function Permissions() {
  const router = useRouter();
  const { refreshLocation } = useTabAuth();
  const [carregando, setCarregando] = useState(false);

  const pedirTudo = async () => {
    if (carregando) return;
    setCarregando(true);

    try {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status === "granted") {
          // Não bloqueia o fluxo esperando o fix do GPS.
          refreshLocation().catch(() => {});
        }
      } catch (e) {
        console.warn("[Permissions] Erro ao pedir localização:", e);
      }

      await new Promise((r) => setTimeout(r, 500));

      try {
        await Camera.requestCameraPermissionsAsync();
      } catch (e) {
        console.warn("[Permissions] Erro ao pedir câmera:", e);
      }
    } catch (e) {
      console.error("[Permissions] Erro global no fluxo:", e);
    } finally {
      // Marca como concluída mesmo se alguma foi negada: a tela de reconhecimento
      // tem o próprio aviso e o caminho para as configurações do aparelho. Barrar
      // aqui deixaria o operador preso numa tela sem saída.
      await marcarPermissoesConcluidas();
      setCarregando(false);
      router.replace("/onboarding");
    }
  };

  return (
    <View
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        backgroundColor: "#f2f7f9",
      }}
    >
      <Image
        source={require("@/assets/images/icon.png")}
        style={{ width: 96, height: 96, marginBottom: 20 }}
      />
      <Text
        style={{
          fontSize: 22,
          fontWeight: "700",
          color: PRIMARY,
          textAlign: "center",
        }}
      >
        {T("Precisamos de algumas permissões")}
      </Text>
      <Text
        style={{
          fontSize: 14,
          color: "#516e7a",
          textAlign: "center",
          marginTop: 8,
          lineHeight: 20,
        }}
      >
        {TJ("A {0} é como o coletor reconhece quem está batendo o ponto. A {1} carimba o registro com a posição do posto.", [<Text style={{ fontWeight: "700" }}>{T("câmera")}</Text>, <Text style={{ fontWeight: "700" }}>{T("localização")}</Text>])}</Text>

      <Pressable
        onPress={pedirTudo}
        disabled={carregando}
        style={{
          marginTop: 32,
          backgroundColor: PRIMARY,
          paddingHorizontal: 40,
          paddingVertical: 14,
          borderRadius: 12,
          flexDirection: "row",
          alignItems: "center",
          opacity: carregando ? 0.6 : 1,
          elevation: 2,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.1,
          shadowRadius: 4,
        }}
      >
        {carregando ? (
          <ActivityIndicator color="white" style={{ marginRight: 10 }} />
        ) : null}
        <Text style={{ color: "white", fontWeight: "700", fontSize: 16 }}>
          {carregando ? T("Processando...") : T("Conceder e Iniciar")}
        </Text>
      </Pressable>
    </View>
  );
}
