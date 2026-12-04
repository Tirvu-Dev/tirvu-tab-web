import { type SuporteNativo } from "@/services/FaceEngine";
import { FaceGaleria, type PessoaGaleria } from "@/services/FaceGaleria";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TJ } from "@/utils/i18n";

export type ResultadoBatida =
  | { tipo: "ok"; nome: string; data: string; hora: string; pendente: boolean }
  | { tipo: "aviso" | "erro"; titulo: string; texto: string };

/**
 * Tela usada quando os módulos nativos do reconhecimento **não existem** neste
 * ambiente — na prática, o **Expo Go**, que não embarca `react-native-fast-tflite`
 * nem `expo-face-detector`.
 *
 * Em produção isso é um defeito e a tela só explica o problema. Em desenvolvimento
 * (`__DEV__`) ela vira uma **ponte de depuração**: escolhe-se a pessoa na lista e o
 * ponto é registrado DE VERDADE — mesma `submitPonto`, mesma fila offline, mesmo
 * payload. Dá para exercitar o app inteiro (vínculo, batida, fila, cards, rejeições
 * do backend) sem um dev build; só a identificação pelo rosto fica de fora.
 *
 * ⚠️ A ponte NÃO existe em release: `__DEV__` é `false` lá e o bloco sai no
 * dead-code elimination. Um coletor de produção sem os modelos não pode ter um
 * seletor de nomes na tela — seria bater o ponto de quem se quisesse.
 */
export default function SemReconhecimento({
  suporte,
  aoVoltar,
  aoEscolher,
  ocupado,
  resultado,
}: {
  suporte: SuporteNativo;
  aoVoltar: () => void;
  aoEscolher: (pessoa: PessoaGaleria) => void;
  ocupado: boolean;
  resultado: ResultadoBatida | null;
}) {
  const insets = useSafeAreaInsets();
  const pessoas = FaceGaleria.pessoas;

  // Esta tela só aparece quando NENHUM motor subiu junto com o detector. Se apenas
  // o ONNX faltar, o app segue funcionando no motor de reserva (MobileFaceNet) e
  // não passa por aqui — o aviso desse caso vai para o log do `FaceEngine.aquecer`,
  // porque nesse modo os descritores do banco deixam de servir e a galeria volta a
  // ser reconstruída a partir das fotos.
  const faltando = [
    !suporte.arcface ? "onnxruntime-react-native" : null,
    !suporte.tflite ? "react-native-fast-tflite" : null,
    !suporte.detector ? "expo-face-detector" : null,
  ].filter(Boolean) as string[];

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: Theme.Colors.Primary,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
        }}
      >
        <Pressable
          onPress={aoVoltar}
          hitSlop={12}
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "rgba(255,255,255,0.12)",
          }}
        >
          <Ionicons name="arrow-back" size={20} color="white" />
        </Pressable>
        <Text
          style={{
            flex: 1,
            color: "white",
            fontSize: 16,
            fontFamily: Theme.FontFamily.Bold,
          }}
        >
          {T("Reconhecimento indisponível")}
        </Text>
      </View>

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8 }}
        style={{ flexGrow: 0 }}
      >
        <View
          style={{
            backgroundColor: "rgba(249,115,22,0.15)",
            borderRadius: 16,
            padding: 16,
            borderWidth: 1,
            borderColor: "rgba(249,115,22,0.35)",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Ionicons name="construct-outline" size={18} color="#ffd7ae" />
            <Text
              style={{
                color: "#ffd7ae",
                fontSize: 14,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("Faltam módulos nativos")}
            </Text>
          </View>
          <Text
            style={{
              color: "rgba(255,255,255,0.85)",
              fontSize: 13,
              lineHeight: 19,
              marginTop: 6,
            }}
          >
            {TJ("{0} {1} neste app. O Expo Go não embarca módulos nativos de terceiros. O reconhecimento facial só roda em um dev build (expo run:android).", [faltando.join(" e "), faltando.length > 1 ? T("não estão disponíveis") : T("não está disponível")])}</Text>
        </View>

        {__DEV__ ? (
          <>
            <Text
              style={{
                color: "white",
                fontSize: 15,
                fontFamily: Theme.FontFamily.Bold,
                marginTop: 22,
              }}
            >
              {T("Modo depuração")}
            </Text>
            <Text
              style={{
                color: "rgba(255,255,255,0.7)",
                fontSize: 13,
                lineHeight: 19,
                marginTop: 4,
                marginBottom: 8,
              }}
            >
              {T("Escolha a pessoa para registrar o ponto. A batida é real: passa pela mesma fila offline e pelo mesmo payload do fluxo normal. Só a identificação pelo rosto está sendo pulada.")}
            </Text>
          </>
        ) : null}
      </ScrollView>

      {__DEV__ ? (
        <FlatList
          data={pessoas}
          keyExtractor={(p) => String(p.id_adm_colaborador)}
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}
          ListEmptyComponent={
            <Text
              style={{
                color: "rgba(255,255,255,0.6)",
                fontSize: 13,
                textAlign: "center",
                marginTop: 20,
                lineHeight: 19,
              }}
            >
              {T("Nenhum colaborador carregado. Verifique o vínculo do TirvuTab e a conexão com o T-ARC.")}
            </Text>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => aoEscolher(item)}
              disabled={ocupado}
              style={{
                backgroundColor: "rgba(255,255,255,0.10)",
                borderRadius: 12,
                padding: 14,
                marginBottom: 8,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                opacity: ocupado ? 0.5 : 1,
              }}
            >
              <Ionicons name="person-circle-outline" size={22} color="white" />
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: "white", fontSize: 14 }}
              >
                {item.nome}
              </Text>
              <Ionicons
                name="arrow-forward-circle"
                size={20}
                color="rgba(255,255,255,0.6)"
              />
            </Pressable>
          )}
        />
      ) : null}

      {ocupado ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: "rgba(6,26,33,0.75)",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
          }}
        >
          <ActivityIndicator color="white" size="large" />
          <Text style={{ color: "white", fontSize: 15 }}>
            {T("Registrando o ponto...")}
          </Text>
        </View>
      ) : null}

      {resultado ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: "rgba(6,26,33,0.92)",
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
          }}
        >
          <Ionicons
            name={
              resultado.tipo === "ok"
                ? "checkmark-circle"
                : resultado.tipo === "aviso"
                  ? "information-circle"
                  : "alert-circle"
            }
            size={82}
            color={
              resultado.tipo === "ok"
                ? Theme.Colors.Success
                : resultado.tipo === "aviso"
                  ? Theme.Colors.Warning
                  : Theme.Colors.Danger
            }
          />
          <Text
            style={{
              color: "white",
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 22,
              marginTop: 14,
              textAlign: "center",
            }}
          >
            {resultado.tipo === "ok" ? resultado.nome : resultado.titulo}
          </Text>
          <Text
            style={{
              color: "rgba(255,255,255,0.8)",
              fontSize: 15,
              marginTop: 8,
              textAlign: "center",
              lineHeight: 22,
            }}
          >
            {resultado.tipo === "ok"
              ? T("Ponto registrado em {data} às {hora}{v}", { data: resultado.data, hora: resultado.hora, v: resultado.pendente ? T(" (pendente de envio)") : "" })
              : resultado.texto}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
