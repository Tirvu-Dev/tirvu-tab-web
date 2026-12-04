import Api from "@/services/Api";
import { VERSAO_APP_KEY } from "@/utils/TabStorage";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { usePathname } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";
import { T, TJ } from "@/utils/i18n";

/**
 * Aviso de versão desatualizada do Tirvu Tab.
 *
 * Compara a versão INSTALADA (nativa) com a publicada na base central —
 * `VERSAO_TIRVUTAB_ANDROID` / `VERSAO_TIRVUTAB_IOS` em `tab_variavel_sistema`,
 * lidas pelo `Tab/versaoApp` do t-credentials.
 *
 * ── Por que não bloqueia ────────────────────────────────────────────────────
 * O coletor é o relógio de ponto do posto. Um aviso que não fecha pararia a
 * batida de todo mundo até alguém com acesso à loja aparecer — um estrago muito
 * maior do que rodar uma versão atrás. Por isso há "Agora não", e o aviso volta
 * de tempos em tempos enquanto a versão não for atualizada.
 *
 * ── Exceção: atualização obrigatória ────────────────────────────────────────
 * `TIRVU_TAB_VERSAO_OBRIGATORIA` lista as versões que ninguém pode pular. Se uma
 * delas está entre a instalada e a publicada, o aviso não fecha de jeito nenhum
 * (nem "Agora não", nem o voltar do Android): o coletor só volta a funcionar
 * atualizado. A última resposta fica gravada, para que fechar e reabrir o app
 * sem rede não seja uma saída.
 *
 * ── Por que consulta periodicamente ─────────────────────────────────────────
 * O app de parede fica aberto por dias. Consultar só na abertura faria uma versão
 * publicada hoje só ser avisada no próximo reinício do tablet.
 */

const LOJA_ANDROID =
  "https://play.google.com/store/apps/details?id=com.dntecnologia.tirvutab&hl=pt_BR";

/** De quanto em quanto tempo a versão publicada é consultada de novo. */
const INTERVALO_CONSULTA_MS = 3 * 60 * 60 * 1000;

/** Depois de "Agora não", quanto tempo até o aviso poder voltar. */
const ADIAMENTO_MS = 3 * 60 * 60 * 1000;

/**
 * "x.y.z": instalada MENOR que a publicada → desatualizada.
 *
 * Menor, e não diferente — mesma regra do app do colaborador. Um tablet com
 * versão MAIS NOVA que a da base (build de teste, ou a loja publicou antes de a
 * variável ser atualizada) não está desatualizado, e mandá-lo para a loja
 * atualizar para uma versão mais velha seria um aviso sem saída.
 */
export function estaDesatualizada(instalada: string, publicada: string): boolean {
  const inst = String(instalada || "").trim();
  const pub = String(publicada || "").trim();
  // Sem dado confiável NÃO alarma: "atualize" falso ensina a ignorar o aviso.
  if (!inst || !pub) return false;
  const partes = (v: string) =>
    v.split(/[.\-+]/).map((n) => parseInt(n, 10) || 0);
  const a = partes(inst);
  const b = partes(pub);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x < y) return true;
    if (x > y) return false;
  }
  return false;
}

/**
 * A atualização da `instalada` para a `publicada` é obrigatória quando alguma
 * versão de `obrigatorias` está no intervalo (instalada, publicada].
 *
 * O teto na publicada é o que impede um bloqueio sem saída: uma versão marcada
 * como obrigatória antes de chegar à loja não pode travar quem já está na última
 * versão que a loja oferece.
 */
export function atualizacaoObrigatoria(
  instalada: string,
  publicada: string,
  obrigatorias: string[],
): boolean {
  if (!estaDesatualizada(instalada, publicada)) return false;
  return obrigatorias.some(
    (v) => estaDesatualizada(instalada, v) && !estaDesatualizada(publicada, v),
  );
}

type RespostaVersao = { android: string; ios: string; obrigatorias: string[] };

function normalizar(done: any): RespostaVersao {
  return {
    android: String(done?.android ?? "").trim(),
    ios: String(done?.ios ?? "").trim(),
    obrigatorias: Array.isArray(done?.obrigatorias)
      ? done.obrigatorias.map((v: unknown) => String(v ?? "").trim()).filter(Boolean)
      : [],
  };
}

export default function AtualizarAppModal() {
  const pathname = usePathname();
  const instalada = Application.nativeApplicationVersion ?? "";

  /** Versão publicada, quando a instalada está atrás dela. `null` = em dia. */
  const [publicada, setPublicada] = useState<string | null>(null);
  /** A `publicada` é de atualização obrigatória: o aviso não fecha. */
  const [obrigatoria, setObrigatoria] = useState(false);
  const [visivel, setVisivel] = useState(false);
  /** Muda a cada consulta, para reavaliar o adiamento mesmo sem mudança de versão. */
  const [consultadoEm, setConsultadoEm] = useState(0);
  const adiadoAteRef = useRef(0);
  const consultandoRef = useRef(false);
  /** O servidor já respondeu nesta execução: a resposta gravada não vale mais. */
  const respondeuRef = useRef(false);

  const aplicar = useCallback(
    (resposta: RespostaVersao) => {
      const alvo = Platform.OS === "ios" ? resposta.ios : resposta.android;
      const desatualizada = estaDesatualizada(instalada, alvo);
      setPublicada(desatualizada ? alvo : null);
      setObrigatoria(
        desatualizada && atualizacaoObrigatoria(instalada, alvo, resposta.obrigatorias),
      );
      setConsultadoEm(Date.now());
    },
    [instalada],
  );

  const consultar = useCallback(async () => {
    if (consultandoRef.current || !instalada) return;
    consultandoRef.current = true;
    try {
      const r = await Api.tab.versaoApp();
      // Sem resposta (offline, servidor antigo sem a rota): mantém o que já se
      // sabia. Esconder o aviso por causa de uma queda seria tão errado quanto
      // mostrá-lo sem dado.
      if (!r.success || !r.done) return;
      const resposta = normalizar(r.done);
      respondeuRef.current = true;
      aplicar(resposta);
      AsyncStorage.setItem(VERSAO_APP_KEY, JSON.stringify(resposta)).catch(() => {});
    } catch {
      // Best-effort: o aviso nunca pode derrubar o app.
    } finally {
      consultandoRef.current = false;
    }
  }, [instalada, aplicar]);

  // A última resposta gravada vale até o servidor responder: sem ela, fechar e
  // reabrir o app sem rede escaparia da atualização obrigatória. Depois de
  // atualizar, a instalada alcança a publicada e o aviso some sozinho.
  useEffect(() => {
    if (!instalada) return;
    let vivo = true;
    AsyncStorage.getItem(VERSAO_APP_KEY)
      .then((salvo) => {
        if (!vivo || !salvo || respondeuRef.current) return;
        aplicar(normalizar(JSON.parse(salvo)));
      })
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, [instalada, aplicar]);

  useEffect(() => {
    consultar();
    const intervalo = setInterval(consultar, INTERVALO_CONSULTA_MS);
    const sub = AppState.addEventListener("change", (estado) => {
      if (estado === "active") consultar();
    });
    return () => {
      clearInterval(intervalo);
      sub.remove();
    };
  }, [consultar]);

  // Não interrompe uma batida: na tela de reconhecimento o aviso espera a pessoa
  // voltar para a tela inicial — também o obrigatório, já que a tela volta
  // sozinha para a Home e dali não se começa outra batida com ele aberto.
  const naCaptura = !!pathname?.includes("reconhecimento");

  useEffect(() => {
    if (!publicada) {
      setVisivel(false);
      return;
    }
    if (naCaptura) return;
    // Um "Agora não" dado antes de a versão virar obrigatória não segura o aviso.
    if (!obrigatoria && Date.now() < adiadoAteRef.current) return;
    setVisivel(true);
  }, [publicada, obrigatoria, naCaptura, consultadoEm]);

  const adiar = useCallback(() => {
    if (obrigatoria) return;
    adiadoAteRef.current = Date.now() + ADIAMENTO_MS;
    setVisivel(false);
  }, [obrigatoria]);

  const abrirLoja = useCallback(() => {
    Linking.openURL(LOJA_ANDROID).catch(() => {});
  }, []);

  if (!visivel || !publicada) return null;

  // Android tem para onde mandar; no iOS o link da loja ainda não existe.
  const temLoja = Platform.OS === "android";

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={adiar}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(15,30,38,0.6)",
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 28,
        }}
      >
        <View
          style={{
            width: "100%",
            maxWidth: 420,
            backgroundColor: "white",
            borderRadius: 22,
            padding: 24,
            alignItems: "center",
          }}
        >
          <View
            style={{
              width: 64,
              height: 64,
              borderRadius: 32,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "#e8f1f4",
            }}
          >
            <Ionicons
              name="cloud-download-outline"
              size={32}
              color={Theme.Colors.Primary}
            />
          </View>

          <Text
            style={{
              marginTop: 16,
              fontSize: 20,
              fontFamily: Theme.FontFamily.Bold,
              color: "#0f2b35",
              textAlign: "center",
            }}
          >
            {obrigatoria ? T("Atualização obrigatória") : T("Versão desatualizada")}
          </Text>

          <Text
            style={{
              marginTop: 8,
              fontSize: 14,
              lineHeight: 21,
              color: "#5b7683",
              textAlign: "center",
            }}
          >
            {TJ("Este coletor está com a versão {0} do Tirvu Tab, e a versão atual é a {1}.", [
              <Text key="instalada" style={{ fontFamily: Theme.FontFamily.SemiBold }}>{instalada}</Text>,
              <Text key="publicada" style={{ fontFamily: Theme.FontFamily.SemiBold }}>{publicada}</Text>,
            ])}{" "}
            {obrigatoria
              ? T("Esta atualização é obrigatória: atualize pela {loja} para continuar usando o coletor.", { loja: temLoja ? "Play Store" : "App Store" })
              : temLoja
                ? T("Atualize pela Play Store para receber as correções e melhorias mais recentes.")
                : T("Atualize pela App Store para receber as correções e melhorias mais recentes.")}
          </Text>

          {/* Obrigatória no iOS: sem link da loja, não há botão — "Entendi" fecharia. */}
          {temLoja || !obrigatoria ? (
            <Pressable
              onPress={temLoja ? abrirLoja : adiar}
              style={{
                marginTop: 22,
                height: 54,
                alignSelf: "stretch",
                borderRadius: 16,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 8,
                backgroundColor: Theme.Colors.Primary,
              }}
            >
              {temLoja ? (
                <Ionicons name="logo-google-playstore" size={18} color="white" />
              ) : null}
              <Text
                style={{
                  color: "white",
                  fontFamily: Theme.FontFamily.Bold,
                  fontSize: 16,
                }}
              >
                {temLoja ? T("Atualizar na Play Store") : T("Entendi")}
              </Text>
            </Pressable>
          ) : null}

          {temLoja && !obrigatoria ? (
            <Pressable
              onPress={adiar}
              hitSlop={8}
              style={{ marginTop: 10, paddingVertical: 10, alignSelf: "stretch" }}
            >
              <Text
                style={{
                  color: "#7d95a1",
                  fontFamily: Theme.FontFamily.SemiBold,
                  fontSize: 14,
                  textAlign: "center",
                }}
              >
                {T("Agora não")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}
