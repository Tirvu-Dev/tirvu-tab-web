import { CARIMBO_CAMERA_HTML } from "@/components/terminal/CarimboCameraHtml";
import {
  BITRATE_VIDEO,
  DURACAO_MINIMA_VIDEO_SEGUNDOS,
  formatarDuracao,
  LADO_MAIOR_FOTO,
  LADO_MAIOR_VIDEO,
  LIMITE_VIDEO_SEGUNDOS,
  type PosicaoCarimbo,
} from "@/services/CarimboMidia";
import { garantirPastaMidia, novoNomeMidia, type TipoMidia } from "@/services/MidiaChecklist";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { Camera } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { WebView as TipoWebView } from "react-native-webview";
import { carregarWebView } from "./webviewSeguro";
import { T, TM } from "@/utils/i18n";

/** O que a câmera entrega: o arquivo JÁ carimbado, na pasta das mídias do checklist. */
export type MidiaCapturada = {
  tipo: TipoMidia;
  uri: string;
  /** Vídeo: capa (último quadro) para a prévia. */
  capaUri?: string | null;
  /** Vídeo: duração em segundos. */
  duracao?: number;
  largura?: number;
  altura?: number;
  bytes?: number;
};

export type CarimboDaCaptura = {
  /** false = o cadastro desligou o carimbo deste tipo de mídia: sai sem faixa. */
  carimbar: boolean;
  linhas: string[];
  /** Índice da linha de DATAHORA (-1 sem ela): a página põe a hora de cada quadro ali. */
  relogio: number;
  posicao: PosicaoCarimbo;
  /** ms a somar ao relógio do aparelho (hoje 0: o carimbo usa a mesma hora da batida). */
  deslocamentoMs?: number;
};

type Estado =
  | { fase: "abrindo" }
  | { fase: "pronta"; audio: boolean }
  | { fase: "gravando"; segundos: number }
  | { fase: "salvando" }
  | { fase: "erro"; mensagem: string };

/**
 * A câmera do checklist do terminal: foto ou vídeo, com o carimbo do cadastro do checklist
 * desenhado AO VIVO no quadro (o que aparece é o que vai para o arquivo). É o WebView de
 * `CarimboCameraHtml` (getUserMedia + canvas + MediaRecorder); aqui só ficam os botões, a
 * permissão e a gravação do arquivo no aparelho.
 *
 * Coletor de parede: começa pela câmera FRONTAL (a traseira costuma estar virada para a
 * parede) e oferece virar. Vídeo para sozinho em 30 s.
 */
export default function CameraCarimbo({
  modo,
  carimbo,
  aoConcluir,
  aoCancelar,
  aoTocar,
}: {
  modo: TipoMidia;
  carimbo: CarimboDaCaptura;
  aoConcluir: (m: MidiaCapturada) => void;
  aoCancelar: () => void;
  /** Cada toque ou tique da gravação: o checklist não fecha por inatividade com a câmera em uso. */
  aoTocar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const WebView = carregarWebView();
  const webRef = useRef<TipoWebView>(null);
  const [estado, setEstado] = useState<Estado>(
    WebView ? { fase: "abrindo" } : { fase: "erro", mensagem: T("Atualize o Tirvu Tab para usar a câmera do checklist.") },
  );
  const [frente, setFrente] = useState(true);
  const [permissaoOk, setPermissaoOk] = useState(false);
  const [paginaPronta, setPaginaPronta] = useState(false);
  const partesRef = useRef<string[]>([]);
  const microfoneRef = useRef(false);
  const vivoRef = useRef(true);
  const concluidoRef = useRef(false);

  useEffect(() => {
    vivoRef.current = true;
    return () => {
      vivoRef.current = false;
    };
  }, []);

  // Permissões ANTES do WebView pedir: câmera sempre; microfone só no vídeo (negado = vídeo mudo).
  useEffect(() => {
    (async () => {
      try {
        const cam = await Camera.requestCameraPermissionsAsync();
        if (!cam.granted) {
          if (vivoRef.current) setEstado({ fase: "erro", mensagem: T("Sem permissão para usar a câmera.") });
          return;
        }
        if (modo === "video") {
          const mic = await Camera.requestMicrophonePermissionsAsync().catch(() => null);
          microfoneRef.current = !!mic?.granted;
        }
        if (vivoRef.current) setPermissaoOk(true);
      } catch (e: any) {
        if (vivoRef.current) setEstado({ fase: "erro", mensagem: e?.message || T("Câmera indisponível.") });
      }
    })();
  }, [modo]);

  const comando = useCallback((m: Record<string, any>) => {
    webRef.current?.injectJavaScript(`window.__cmd && window.__cmd(${JSON.stringify(m)});true;`);
  }, []);

  const abrirCamera = useCallback(
    (naFrente: boolean) => {
      setEstado({ fase: "abrindo" });
      comando({
        cmd: "abrir",
        modo,
        frente: naFrente,
        audio: microfoneRef.current,
        carimbar: carimbo.carimbar,
        linhas: carimbo.linhas,
        relogio: carimbo.relogio,
        posicao: carimbo.posicao,
        deslocamentoMs: carimbo.deslocamentoMs ?? 0,
        ladoMaior: modo === "video" ? LADO_MAIOR_VIDEO : LADO_MAIOR_FOTO,
        qualidade: 0.85,
        bitrate: BITRATE_VIDEO,
        limiteSegundos: LIMITE_VIDEO_SEGUNDOS,
      });
    },
    [carimbo, comando, modo],
  );

  // Abre quando a página E a permissão estiverem prontas.
  useEffect(() => {
    if (paginaPronta && permissaoOk) abrirCamera(frente);
    // `frente` muda pelo botão de virar, que chama abrirCamera direto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paginaPronta, permissaoOk]);

  // Fechou: solta a câmera e o microfone.
  useEffect(() => () => comando({ cmd: "fechar" }), [comando]);

  const concluir = (m: MidiaCapturada) => {
    if (concluidoRef.current) return;
    concluidoRef.current = true;
    comando({ cmd: "fechar" });
    aoConcluir(m);
  };

  const gravarArquivo = async (base64: string, ext: string, prefixo: string) => {
    await garantirPastaMidia();
    const uri = novoNomeMidia(prefixo, ext);
    await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
    return uri;
  };

  const aoMensagem = async (e: any) => {
    let msg: any = null;
    try {
      msg = JSON.parse(String(e?.nativeEvent?.data ?? ""));
    } catch {
      return;
    }
    switch (msg?.tipo) {
      case "PRONTO":
        setPaginaPronta(true);
        return;
      case "CAMERA_OK":
        setEstado({ fase: "pronta", audio: !!msg.audio });
        return;
      case "CAMERA_ERRO":
        console.warn("[CameraCarimbo] câmera:", msg.erro);
        setEstado({ fase: "erro", mensagem: T("Não foi possível abrir a câmera.") });
        return;
      case "ERRO":
        console.warn("[CameraCarimbo]", msg.erro);
        setEstado({ fase: "erro", mensagem: String(msg.erro || T("Falha na câmera.")) });
        return;
      case "FOTO": {
        setEstado({ fase: "salvando" });
        try {
          const uri = await gravarArquivo(String(msg.base64 || ""), "jpg", "foto");
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          concluir({ tipo: "foto", uri, largura: msg.largura, altura: msg.altura });
        } catch (err: any) {
          setEstado({ fase: "erro", mensagem: T("Não foi possível guardar a foto no coletor.") });
        }
        return;
      }
      case "GRAVANDO":
        partesRef.current = [];
        setEstado({ fase: "gravando", segundos: 0 });
        return;
      case "TEMPO":
        aoTocar();
        setEstado((s) => (s.fase === "gravando" ? { fase: "gravando", segundos: Number(msg.segundos) || 0 } : s));
        return;
      case "VIDEO_PARTE":
        aoTocar();
        partesRef.current[Number(msg.i) || 0] = String(msg.dados || "");
        setEstado({ fase: "salvando" });
        return;
      case "VIDEO_FIM": {
        aoTocar();
        const partes = partesRef.current;
        partesRef.current = [];
        const duracao = Number(msg.duracao) || 0;
        if (duracao < DURACAO_MINIMA_VIDEO_SEGUNDOS) {
          // Toque acidental: descarta e volta para a câmera.
          setEstado({ fase: "pronta", audio: microfoneRef.current });
          return;
        }
        if (partes.length !== Number(msg.total) || partes.some((p) => !p)) {
          setEstado({ fase: "erro", mensagem: T("O vídeo não chegou inteiro. Grave de novo.") });
          return;
        }
        try {
          const ext = String(msg.mime || "").includes("mp4") ? "mp4" : "webm";
          const uri = await gravarArquivo(partes.join(""), ext, "video");
          const capaUri = msg.capa ? await gravarArquivo(String(msg.capa), "jpg", "capa").catch(() => null) : null;
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          concluir({
            tipo: "video",
            uri,
            capaUri,
            duracao,
            largura: msg.largura,
            altura: msg.altura,
            bytes: msg.bytes,
          });
        } catch {
          setEstado({ fase: "erro", mensagem: T("Não foi possível guardar o vídeo no coletor.") });
        }
        return;
      }
    }
  };

  const disparar = () => {
    aoTocar();
    if (estado.fase !== "pronta" && estado.fase !== "gravando") return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (modo === "foto") {
      setEstado({ fase: "salvando" });
      comando({ cmd: "foto" });
    } else if (estado.fase === "gravando") {
      comando({ cmd: "parar" });
    } else {
      comando({ cmd: "gravar" });
    }
  };

  const virar = () => {
    aoTocar();
    if (estado.fase === "gravando" || estado.fase === "salvando") return;
    const nova = !frente;
    setFrente(nova);
    abrirCamera(nova);
  };

  const cancelar = () => {
    aoTocar();
    if (estado.fase === "salvando") return;
    concluidoRef.current = true;
    comando({ cmd: "fechar" });
    aoCancelar();
  };

  const gravando = estado.fase === "gravando";
  const ocupado = estado.fase === "abrindo" || estado.fase === "salvando";
  const restante = gravando ? LIMITE_VIDEO_SEGUNDOS - estado.segundos : LIMITE_VIDEO_SEGUNDOS;

  return (
    <View
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: "#000", zIndex: 50 }}
      onTouchStart={aoTocar}
    >
      <View style={{ flex: 1, paddingTop: insets.top }}>
        {WebView ? (
        <WebView
          ref={webRef}
          source={{ html: CARIMBO_CAMERA_HTML, baseUrl: "https://tirvutab.local/" }}
          originWhitelist={["*"]}
          javaScriptEnabled
          mediaPlaybackRequiresUserAction={false}
          allowsInlineMediaPlayback
          mediaCapturePermissionGrantType="grant"
          onLoadStart={() => setPaginaPronta(false)}
          onMessage={aoMensagem}
          onRenderProcessGone={() => {
            setPaginaPronta(false);
            setEstado({ fase: "erro", mensagem: T("A câmera foi encerrada pelo sistema. Tente de novo.") });
          }}
          style={{ flex: 1, backgroundColor: "#000" }}
          containerStyle={{ backgroundColor: "#000" }}
        />
        ) : (
          <View style={{ flex: 1, backgroundColor: "#000" }} />
        )}

        {estado.fase === "abrindo" || estado.fase === "salvando" ? (
          <View
            pointerEvents="none"
            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}
          >
            <View style={{ backgroundColor: "rgba(0,0,0,0.55)", borderRadius: 16, padding: 18, alignItems: "center" }}>
              <ActivityIndicator color="white" size="large" />
              <Text style={{ color: "white", fontSize: 17, marginTop: 10 }}>
                {estado.fase === "abrindo"
                  ? T("Abrindo a câmera...")
                  : modo === "foto"
                    ? T("Guardando a foto...")
                    : T("Guardando o vídeo...")}
              </Text>
            </View>
          </View>
        ) : null}

        {estado.fase === "erro" ? (
          <View
            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 30 }}
          >
            <Ionicons name="videocam-off" size={64} color="#ffd7ad" />
            <Text style={{ color: "white", fontSize: 19, textAlign: "center", marginTop: 12 }}>{TM(estado.mensagem)}</Text>
            <Pressable
              onPress={() => {
                aoTocar();
                if (paginaPronta && permissaoOk) abrirCamera(frente);
                else webRef.current?.reload();
              }}
              style={{ marginTop: 18, backgroundColor: Theme.Colors.Primary, borderRadius: 14, paddingHorizontal: 24, paddingVertical: 14 }}
            >
              <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 18 }}>{T("Tentar de novo")}</Text>
            </Pressable>
          </View>
        ) : null}

        {gravando ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: insets.top + 16,
              alignSelf: "center",
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              backgroundColor: "rgba(0,0,0,0.6)",
              borderRadius: 20,
              paddingHorizontal: 16,
              paddingVertical: 8,
            }}
          >
            <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: "#ff3b30" }} />
            <Text style={{ color: "white", fontSize: 18, fontFamily: Theme.FontFamily.Bold }}>
              {formatarDuracao(estado.segundos)} / {formatarDuracao(LIMITE_VIDEO_SEGUNDOS)}
            </Text>
          </View>
        ) : null}
      </View>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 28,
          paddingTop: 16,
          paddingBottom: insets.bottom + 18,
          backgroundColor: "#0b1c23",
        }}
      >
        <Pressable
          onPress={cancelar}
          disabled={estado.fase === "salvando"}
          hitSlop={10}
          style={({ pressed }) => ({ minWidth: 110, opacity: pressed ? 0.7 : 1 })}
          accessibilityLabel={T("Cancelar")}
        >
          <Text style={{ color: "white", fontSize: 18 }}>{T("Cancelar")}</Text>
        </Pressable>

        <Pressable
          onPress={disparar}
          disabled={ocupado || estado.fase === "erro"}
          accessibilityLabel={modo === "foto" ? T("Tirar foto") : gravando ? T("Parar gravação") : T("Gravar vídeo")}
          style={({ pressed }) => ({
            width: 84,
            height: 84,
            borderRadius: 42,
            borderWidth: 5,
            borderColor: "white",
            alignItems: "center",
            justifyContent: "center",
            opacity: ocupado || estado.fase === "erro" ? 0.4 : pressed ? 0.8 : 1,
          })}
        >
          <View
            style={
              gravando
                ? { width: 30, height: 30, borderRadius: 6, backgroundColor: "#ff3b30" }
                : {
                    width: 62,
                    height: 62,
                    borderRadius: 31,
                    backgroundColor: modo === "video" ? "#ff3b30" : "white",
                  }
            }
          />
        </Pressable>

        <View style={{ minWidth: 110, alignItems: "flex-end" }}>
          <Pressable
            onPress={virar}
            disabled={gravando || ocupado}
            hitSlop={10}
            accessibilityLabel={T("Virar a câmera")}
            style={({ pressed }) => ({ opacity: gravando || ocupado ? 0.35 : pressed ? 0.7 : 1, alignItems: "center" })}
          >
            <Ionicons name="camera-reverse-outline" size={38} color="white" />
          </Pressable>
        </View>
      </View>
      <Text
        style={{
          position: "absolute",
          bottom: insets.bottom + 124,
          alignSelf: "center",
          color: "rgba(255,255,255,0.85)",
          fontSize: 15,
          backgroundColor: "rgba(0,0,0,0.45)",
          paddingHorizontal: 12,
          paddingVertical: 4,
          borderRadius: 10,
        }}
      >
        {modo === "foto"
          ? T("Toque no botão para tirar a foto")
          : gravando
            ? T("Toque para parar · para sozinho em {restante} s", { restante })
            : T("Toque para gravar (até {LIMITE_VIDEO_SEGUNDOS} s)", { LIMITE_VIDEO_SEGUNDOS })}
      </Text>
    </View>
  );
}
