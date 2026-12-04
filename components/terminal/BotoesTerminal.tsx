import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";
import { T } from "@/utils/i18n";

/** Quanto tempo o dedo fica no SOS até o alerta sair. */
export const TEMPO_SOS_MS = 2000;

/**
 * A linha de recursos de TERMINAL da Home: o botão de pânico (SOS) e o atalho do livro de
 * ocorrências. Cada um só aparece com o recurso ligado no TirvuAdm; sem nenhum, a linha não
 * existe e a Home é a de sempre.
 *
 * O SOS dispara por TOQUE LONGO de 2 s, com a barra enchendo por dentro do botão: o coletor
 * fica na parede, no caminho de todo mundo, e um alarme na central por um esbarrão custa a
 * confiança no botão. Soltar antes zera. O háptico marca o começo e o disparo.
 */
export default function BotoesTerminal({
  mostrarPanico,
  mostrarOcorrencia,
  aoPanico,
  aoOcorrencia,
}: {
  mostrarPanico: boolean;
  mostrarOcorrencia: boolean;
  aoPanico: () => void;
  aoOcorrencia: () => void;
}) {
  if (!mostrarPanico && !mostrarOcorrencia) return null;
  return (
    <View style={{ flexDirection: "row", gap: 12, marginTop: 14 }}>
      {mostrarOcorrencia ? (
        <Pressable
          onPress={aoOcorrencia}
          accessibilityRole="button"
          accessibilityLabel={T("Registrar ocorrência")}
          style={({ pressed }) => ({
            flex: 1,
            height: 64,
            borderRadius: 18,
            backgroundColor: "white",
            borderWidth: 2,
            borderColor: "#c9dae1",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Ionicons name="book-outline" size={24} color={Theme.Colors.Primary} />
          <Text
            style={{
              color: Theme.Colors.Primary,
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 17,
            }}
          >
            {T("Ocorrência")}
          </Text>
        </Pressable>
      ) : null}
      {mostrarPanico ? <BotaoSos aoDisparar={aoPanico} /> : null}
    </View>
  );
}

function BotaoSos({ aoDisparar }: { aoDisparar: () => void }) {
  const progresso = useRef(new Animated.Value(0)).current;
  const [segurando, setSegurando] = useState(false);
  const disparou = useRef(false);

  useEffect(() => () => progresso.stopAnimation(), [progresso]);

  const comecar = () => {
    disparou.current = false;
    setSegurando(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    progresso.setValue(0);
    Animated.timing(progresso, {
      toValue: 1,
      duration: TEMPO_SOS_MS,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (!finished) return;
      disparou.current = true;
      setSegurando(false);
      progresso.setValue(0);
      aoDisparar();
    });
  };

  const soltar = () => {
    if (disparou.current) return;
    setSegurando(false);
    progresso.stopAnimation();
    Animated.timing(progresso, {
      toValue: 0,
      duration: 150,
      useNativeDriver: false,
    }).start();
  };

  const largura = progresso.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
  });

  return (
    <Pressable
      onPressIn={comecar}
      onPressOut={soltar}
      accessibilityRole="button"
      accessibilityLabel={T("Botão de pânico. Segure por dois segundos para enviar o alerta à central.")}
      style={{
        flex: 1,
        height: 64,
        borderRadius: 18,
        backgroundColor: "#b91c1c",
        overflow: "hidden",
        justifyContent: "center",
      }}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: largura,
          backgroundColor: "#7f1d1d",
        }}
      />
      <View
        pointerEvents="none"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <Ionicons name="warning" size={26} color="white" />
        <View>
          <Text
            style={{
              color: "white",
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 19,
              letterSpacing: 1,
            }}
          >
            {T("SOS")}
          </Text>
          <Text style={{ color: "rgba(255,255,255,0.85)", fontSize: 11 }}>
            {segurando ? T("Continue segurando...") : T("Segure por 2 segundos")}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}
