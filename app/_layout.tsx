import AtualizarAppModal from "@/components/AtualizarAppModal";
import ErrorBoundary from "@/components/ErrorBoundary";
import { TabAuthProvider } from "@/contexts/TabAuthContext";
import { SyncService } from "@/services/Sync";
import { Theme, toastConfig } from "@/utils/Utils";
import { iniciarIdioma, T, useIdioma } from "@/utils/i18n";
import { usarTradutor as usarTradutorPonto } from "@/services/PontoRegras";
import { usarTradutor as usarTradutorChecklist } from "@/services/ChecklistTerminalForm";

// PontoRegras e ChecklistTerminalForm são PUROS (testados no Node, sem imports): o T do
// i18n entra por aqui, antes da primeira tela. Sem isto, as mensagens deles ficam em português.
usarTradutorPonto(T);
usarTradutorChecklist(T);
import {
  Montserrat_400Regular,
  Montserrat_500Medium,
  Montserrat_600SemiBold,
  Montserrat_700Bold,
  useFonts,
} from "@expo-google-fonts/montserrat";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { useKeepAwake } from "expo-keep-awake";
import { SplashScreen, Stack, useNavigationContainerRef } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Toast from "react-native-toast-message";

function applyMontserratDefaults() {
  const baseStyle = { fontFamily: Theme.FontFamily.Default };
  const apply = (Component: any) => {
    Component.defaultProps = Component.defaultProps || {};
    Component.defaultProps.style = [baseStyle, Component.defaultProps.style];
  };
  apply(Text);
  apply(TextInput);
}

applyMontserratDefaults();

SplashScreen.preventAutoHideAsync();

/**
 * Sonda de conectividade + gatilho do dreno.
 *
 * HISTERESE (herdada do app do colaborador): só troca online↔offline depois de 2
 * leituras consecutivas concordando. Sem isso, uma latência alta isolada alternava o
 * estado a cada 5s e CADA transição offline→online disparava um syncAll — foi assim
 * que assinaturas chegaram multiplicadas ao banco lá. Aqui o dano equivalente seria
 * a mesma batida drenada várias vezes.
 */
function SondaDeRede({ onOffline }: { onOffline: (v: boolean) => void }) {
  const estadoEstavel = useRef<boolean | null>(null);
  const trocasSeguidas = useRef(0);

  useEffect(() => {
    let montado = true;
    const TROCAS_NECESSARIAS = 2;

    const aplicarLeitura = async (offlineBruto: boolean) => {
      if (!montado) return;

      if (offlineBruto === estadoEstavel.current) {
        trocasSeguidas.current = 0;
        onOffline(offlineBruto);
        return;
      }

      trocasSeguidas.current += 1;
      if (trocasSeguidas.current < TROCAS_NECESSARIAS) {
        onOffline(estadoEstavel.current === true);
        return;
      }

      trocasSeguidas.current = 0;
      const voltouOnline = estadoEstavel.current === true && !offlineBruto;
      estadoEstavel.current = offlineBruto;
      onOffline(offlineBruto);

      if (voltouOnline) {
        console.warn("[RootLayout] Rede estável novamente, sincronizando.");
        await SyncService.syncAll();
      }
    };

    const checar = async () => {
      const online = await SyncService.checkInternet();
      await aplicarLeitura(!online);
    };

    checar();
    const intervalo = setInterval(checar, 15000);

    // Volta do background: tenta drenar na hora, sem esperar o tick.
    const sub = AppState.addEventListener("change", (estado) => {
      if (estado === "active") SyncService.syncAll().catch(() => {});
    });

    return () => {
      montado = false;
      clearInterval(intervalo);
      sub.remove();
    };
  }, [onOffline]);

  return null;
}

/**
 * Vigia da pilha de telas — só OBSERVA e avisa no log.
 *
 * A tela de captura voltava para a Home com `router.replace`, que no Stack troca
 * a câmera por uma Home NOVA e deixa a de baixo montada. Cada batida empilhava
 * mais uma Home viva (relógio, sincronização, listeners), e depois de um dia de
 * fila o JS saturava até a tela "Ponto registrado em…" não sair mais — fechar o
 * app "resolvia" porque zerava a pilha. A captura agora volta com `dismissTo`,
 * e a regra é: NUNCA mais de uma Home montada.
 *
 * Este vigia existe para essa regra ser conferível no aparelho (logcat) em vez de
 * suposta: se algum caminho novo voltar a empilhar Home, o aviso aparece na
 * primeira batida, não depois de um dia de reclamação.
 */
function VigiaDaPilha() {
  const navegacao = useNavigationContainerRef();

  useEffect(() => {
    const contarHomes = (estado: any): number =>
      (estado?.routes ?? []).reduce(
        (n: number, r: any) =>
          n + (r?.name === "home" ? 1 : 0) + contarHomes(r?.state),
        0,
      );

    let avisado = 0;
    return navegacao.addListener("state", (e) => {
      const homes = contarHomes(e.data?.state);
      if (homes > 1 && homes !== avisado) {
        console.warn(
          `[Navegação] ${homes} Homes montadas na pilha — alguma volta para a ` +
            "Home está usando replace/push em vez de dismissTo.",
        );
      }
      avisado = homes > 1 ? homes : 0;
    });
  }, [navegacao]);

  return null;
}

/**
 * Faixa fixa atrás da barra de status.
 *
 * Com `edgeToEdgeEnabled` (obrigatório no Android 15+), a barra de status fica
 * TRANSPARENTE e assume a cor do que estiver embaixo dela. O `statusBar.
 * backgroundColor` do app.json deixou de ter efeito. Resultado: escura sobre o
 * cabeçalho da Home, clara sobre a intro e a tela de captura, e o relógio branco
 * do sistema sumindo nas telas claras.
 *
 * Esta faixa pinta a área da inset com a cor primária em TODAS as telas, por cima
 * de tudo (é o último filho e não recebe toque). O ícone branco do sistema passa a
 * ter sempre o mesmo fundo.
 */
function FaixaDaStatusBar() {
  const insets = useSafeAreaInsets();
  if (insets.top <= 0) return null;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: insets.top,
        backgroundColor: Theme.Colors.Primary,
      }}
    />
  );
}

export default function RootLayout() {
  // Coletor de parede: a tela não pode apagar enquanto tem gente na fila.
  useKeepAwake();

  const [fontsLoaded, fontError] = useFonts({
    Montserrat_400Regular,
    Montserrat_500Medium,
    Montserrat_600SemiBold,
    Montserrat_700Bold,
  });

  const [, setOffline] = useState(false);

  // Trava de segurança: se o fluxo de splash da index não rodar, o splash nativo
  // não pode ficar preso na tela para sempre.
  useEffect(() => {
    const t = setTimeout(() => {
      SplashScreen.hideAsync().catch(() => {});
    }, 6000);
    return () => clearTimeout(t);
  }, []);

  // IDIOMA (utils/i18n.ts): a escolha guardada no tablet é lida antes da primeira tela,
  // sem nunca segurar a abertura mais de 1,5 s.
  const idioma = useIdioma();
  const [idiomaPronto, setIdiomaPronto] = useState(false);
  useEffect(() => {
    let feito = false;
    const pronto = () => {
      if (feito) return;
      feito = true;
      setIdiomaPronto(true);
    };
    const t = setTimeout(pronto, 1500);
    iniciarIdioma().finally(() => {
      clearTimeout(t);
      pronto();
    });
    return () => clearTimeout(t);
  }, []);

  if ((!fontsLoaded && !fontError) || !idiomaPronto) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ErrorBoundary>
        <TabAuthProvider>
          {/* key = idioma: trocar o idioma remonta as telas, e cada texto passa de novo
              pelo T() (texto guardado em estado ou useMemo também). */}
          <BottomSheetModalProvider key={idioma}>
            <SondaDeRede onOffline={setOffline} />
            <VigiaDaPilha />
            {/* Aviso de versão desatualizada (compara com a base central). */}
            <AtualizarAppModal />
            <View style={{ flex: 1, backgroundColor: Theme.Colors.Primary }}>
              <Stack screenOptions={{ headerShown: false, gestureEnabled: false }}>
                <Stack.Screen name="home" options={{ animation: "fade" }} />
              </Stack>
              <FaixaDaStatusBar />
              {/* Ícones claros SEMPRE: o fundo atrás deles é fixo (FaixaDaStatusBar). */}
              <StatusBar style="light" />
            </View>
          </BottomSheetModalProvider>
          {/* Toast FORA do BottomSheetModalProvider → sempre acima de qualquer sheet. */}
          <Toast config={toastConfig} />
        </TabAuthProvider>
      </ErrorBoundary>
    </GestureHandlerRootView>
  );
}
