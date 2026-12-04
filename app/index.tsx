import Splash from "@/components/splash/Splash";
import { useTabAuth } from "@/contexts/TabAuthContext";
import { INTRO_SEEN_KEY, PERMISSIONS_COMPLETED_KEY } from "@/utils/TabStorage";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { SplashScreen, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, useWindowDimensions, View } from "react-native";

export default function Index() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { isAuthenticated, isHydrated } = useTabAuth();
  const [pronto, setPronto] = useState(false);
  const [gifTerminou, setGifTerminou] = useState(false);
  const navegouRef = useRef(false);

  useEffect(() => {
    SplashScreen.preventAutoHideAsync();
    setPronto(true);
  }, []);

  // Esconde o splash NATIVO só quando o GIF já está pintado — assim a transição
  // splash-nativo → GIF é contínua (ambos no #294956), sem frame branco.
  const aoPintar = useCallback(() => {
    SplashScreen.hideAsync().catch(() => {});
  }, []);

  const aoTerminar = useCallback(() => setGifTerminou(true), []);

  useEffect(() => {
    if (!gifTerminou || !isHydrated || navegouRef.current) return;
    navegouRef.current = true;

    (async () => {
      // Coletor já vinculado vai direto para a Home: o posto abre o app de manhã e
      // tem que estar batendo ponto, não vendo carrossel.
      if (isAuthenticated) {
        router.replace("/home");
        return;
      }

      const [introVista, permissoesOk] = await Promise.all([
        AsyncStorage.getItem(INTRO_SEEN_KEY),
        AsyncStorage.getItem(PERMISSIONS_COMPLETED_KEY),
      ]);

      if (introVista !== "true") {
        router.replace("/intro");
        return;
      }
      if (permissoesOk !== "true") {
        router.replace("/permissions");
        return;
      }
      router.replace("/onboarding");
    })();
  }, [gifTerminou, isHydrated, isAuthenticated, router]);

  if (!pronto) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: "#294956",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image
          source={require("@/assets/images/splash_nova.png")}
          style={{
            width: width * 0.4,
            height: width * 0.4,
            resizeMode: "contain",
          }}
        />
      </View>
    );
  }

  return <Splash onReady={aoPintar} onDone={aoTerminar} />;
}
