/**
 * "Reconhecimento indisponível" NA WEB.
 *
 * No app nativo esta tela só aparece quando faltam os módulos nativos (Expo Go) — o motor sobe
 * em instantes na abertura. No navegador o PRIMEIRO aquecimento leva segundos (baixar o ArcFace
 * de 13 MB para o IndexedDB, abrir o ONNX, carregar os TFLite, compilar o WebGL), e a tela de
 * reconhecimento lê o suporte uma vez só, ao montar (screens/Reconhecimento.tsx). Quem tocava
 * em "Registrar ponto" nesse intervalo via "Faltam módulos nativos" e ficava preso nela mesmo
 * depois de o motor ficar pronto.
 *
 * Aqui: espera o aquecimento (o mesmo, memorizado, que a Home já disparou) e, pronto, reabre o
 * reconhecimento. Se falhar de verdade, mostra QUAL motor falhou e por quê, com "Tentar de novo".
 * Nunca o seletor de nomes da ponte de depuração.
 */
import { FaceArcFace } from "@/services/FaceArcFace";
import { FaceEngine, type SuporteNativo } from "@/services/FaceEngine";
import type { PessoaGaleria } from "@/services/FaceGaleria";
import { Theme } from "@/utils/Utils";
import { T } from "@/utils/i18n";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

export type { ResultadoBatida } from "../../../../components/reconhecimento/SemReconhecimento";

/** Primeiro acesso, rede lenta: passou disto, a tela diz que está demorando (e segue esperando). */
const DEMORA_MS = 45_000;

type Estado = "preparando" | "demorando" | "falhou";

export default function SemReconhecimento({
  suporte,
  aoVoltar,
}: {
  suporte: SuporteNativo;
  aoVoltar: () => void;
  aoEscolher?: (pessoa: PessoaGaleria) => void;
  ocupado?: boolean;
  resultado?: unknown;
}) {
  const router = useRouter();
  const [estado, setEstado] = useState<Estado>("preparando");
  const [atual, setAtual] = useState<SuporteNativo>(suporte);

  useEffect(() => {
    let vivo = true;
    const demora = setTimeout(() => vivo && setEstado((e) => (e === "preparando" ? "demorando" : e)), DEMORA_MS);
    FaceEngine.aquecer()
      .then((s) => {
        if (!vivo) return;
        setAtual(s);
        if (s.reconhecimento) {
          // Remonta o reconhecimento: agora ele lê o suporte já pronto.
          router.replace("/reconhecimento");
        } else {
          setEstado("falhou");
        }
      })
      .catch(() => vivo && setEstado("falhou"));
    return () => {
      vivo = false;
      clearTimeout(demora);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const itens: { nome: string; ok: boolean; motivo?: string | null }[] = [
    { nome: T("Identidade (ArcFace)"), ok: atual.arcface, motivo: atual.arcface ? null : FaceArcFace.motivoIndisponivel() },
    { nome: T("Motor de reserva (TFLite)"), ok: atual.tflite },
    { nome: T("Detector de rosto"), ok: atual.detector },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: Theme.Colors.Primary, padding: 24 }}>
      <Pressable
        onPress={aoVoltar}
        accessibilityRole="button"
        style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 28 }}
      >
        <Ionicons name="arrow-back" size={22} color="white" />
        <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 16 }}>{T("Voltar")}</Text>
      </Pressable>

      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
        {estado === "falhou" ? (
          <>
            <Ionicons name="alert-circle-outline" size={52} color="#fca5a5" />
            <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 22, textAlign: "center" }}>
              {T("O reconhecimento facial não iniciou neste navegador")}
            </Text>
            <View style={{ gap: 8, maxWidth: 560, alignSelf: "stretch" }}>
              {itens.map((i) => (
                <View key={i.nome} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
                  <Ionicons
                    name={i.ok ? "checkmark-circle" : "close-circle"}
                    size={20}
                    color={i.ok ? "#4ade80" : "#fca5a5"}
                  />
                  <Text style={{ color: "rgba(255,255,255,0.9)", fontSize: 15, flex: 1 }}>
                    {i.nome}
                    {!i.ok && i.motivo ? ` — ${i.motivo}` : ""}
                  </Text>
                </View>
              ))}
            </View>
            <Text style={{ color: "rgba(255,255,255,0.7)", fontSize: 14, textAlign: "center", maxWidth: 560 }}>
              {T("Use o Google Chrome atualizado, com a página aberta pelo endereço https. Se continuar, recarregue a página.")}
            </Text>
            <Pressable
              onPress={() => window.location.reload()}
              accessibilityRole="button"
              style={{ backgroundColor: "white", borderRadius: 14, paddingVertical: 14, paddingHorizontal: 28, marginTop: 6 }}
            >
              <Text style={{ color: Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 16 }}>
                {T("Tentar de novo")}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <ActivityIndicator size="large" color="white" />
            <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 22, textAlign: "center" }}>
              {T("Preparando o reconhecimento facial...")}
            </Text>
            <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: 15, textAlign: "center", maxWidth: 560 }}>
              {estado === "demorando"
                ? T("Está demorando mais que o normal (primeiro acesso ou rede lenta). Continuamos esperando.")
                : T("No primeiro acesso o navegador baixa e prepara o modelo. A câmera abre assim que terminar.")}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}
