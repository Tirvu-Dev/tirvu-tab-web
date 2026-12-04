import { INTRO_SEEN_KEY } from "@/utils/TabStorage";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Slide from "./Slide";
import { T } from "@/utils/i18n";

const PRIMARY = "#294956";

/**
 * Apresentação do coletor. Mesma mecânica da intro do app do colaborador
 * (carrossel paginado + dots + botão que avança e conclui no último slide).
 *
 * A largura vem de `useWindowDimensions`, não de `Dimensions.get` no topo do
 * módulo: o Tab roda com `orientation: "default"` e o valor congelado na carga
 * deixaria os slides desalinhados assim que o tablet girasse.
 */
export default function IntroCarousel() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const index = useSharedValue(0);
  const listRef = useRef<FlatList>(null);
  const [current, setCurrent] = useState(0);

  const data = useMemo(
    () => [
      {
        key: "s1",
        title: T("O relógio de ponto do posto"),
        subtitle:
          T("Este aparelho vira o coletor: fica fixo no posto e toda a equipe bate o ponto nele."),
        image: require("@/assets/images/splash-icon.png"),
      },
      {
        key: "s2",
        title: T("Ponto pelo rosto, sem senha"),
        subtitle:
          T("O colaborador chega, olha para a câmera e pronto. Nada de digitar CPF ou matrícula na fila."),
        image: require("@/assets/images/face.png"),
      },
      {
        key: "s3",
        title: T("Sem internet? Continua batendo"),
        subtitle:
          T("O registro é gravado no aparelho na hora e sincroniza sozinho quando a rede voltar."),
        image: require("@/assets/images/no-connection.png"),
      },
      {
        key: "s4",
        title: T("Biometria cadastrada no próprio posto"),
        subtitle:
          T("O fiscal entra com o usuário do TirvuAdm e cadastra a equipe inteira, um nome por vez."),
        image: require("@/assets/images/portal-colaborador.png"),
      },
    ],
    [],
  );

  function Dot({ i }: { i: number }) {
    const style = useAnimatedStyle(() => ({
      width: withTiming(index.value === i ? 18 : 8),
      backgroundColor: PRIMARY,
      opacity: withTiming(index.value === i ? 1 : 0.4),
    }));
    return <Animated.View style={[{ height: 8, borderRadius: 4 }, style]} />;
  }

  const ultimo = current >= data.length - 1;

  return (
    <View style={{ flex: 1, backgroundColor: "#e9f0f3" }}>
      <FlatList
        ref={listRef}
        data={data}
        keyExtractor={(item) => item.key}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => {
          const i = Math.round(e.nativeEvent.contentOffset.x / width);
          index.value = i;
          setCurrent(i);
        }}
        renderItem={({ item }) => (
          <View style={{ width }}>
            <Slide
              title={item.title}
              subtitle={item.subtitle}
              image={item.image}
            />
          </View>
        )}
      />

      <View
        style={{
          position: "absolute",
          bottom: 100,
          alignSelf: "center",
          flexDirection: "row",
          gap: 8,
        }}
      >
        {data.map((_, i) => (
          <Dot key={i} i={i} />
        ))}
      </View>

      <Pressable
        onPress={async () => {
          if (!ultimo) {
            const proximo = current + 1;
            listRef.current?.scrollToOffset({
              offset: proximo * width,
              animated: true,
            });
            index.value = proximo;
            setCurrent(proximo);
            return;
          }
          await AsyncStorage.setItem(INTRO_SEEN_KEY, "true");
          router.replace("/permissions");
        }}
        style={{
          position: "absolute",
          bottom: 130,
          alignSelf: "center",
          backgroundColor: PRIMARY,
          paddingHorizontal: 24,
          paddingVertical: 12,
          borderRadius: 999,
        }}
      >
        <Text style={{ color: "white", fontWeight: "600" }}>
          {ultimo ? T("Começar") : T("Avançar")}
        </Text>
      </Pressable>

    </View>
  );
}
