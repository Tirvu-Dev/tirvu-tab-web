import { garantirPastaMidia, novoNomeMidia } from "@/services/MidiaChecklist";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system/legacy";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { WebView as TipoWebView } from "react-native-webview";
import { carregarWebView } from "./webviewSeguro";
import { T } from "@/utils/i18n";

/**
 * ── Assinatura do checklist no terminal ──────────────────────────────────────
 *
 * O quadro de assinar do app do colaborador (`SIGNATURE_PAD_HTML` do ChecklistBottomSheet: um
 * <canvas> no WebView, traço #122c36), em tela cheia por cima do checklist: o tablet de parede
 * é tela de toque, e assinar com o dedo é natural. Sai um PNG (fundo BRANCO, para a assinatura
 * aparecer em qualquer fundo do TirvuAdm e no PDF), gravado na pasta das mídias do checklist e
 * enviado como a foto: a URL vira a resposta da pergunta (tipo `A`).
 */
const ASSINATURA_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #fff; }
  canvas { width: 100%; height: 100%; touch-action: none; display: block; }
  #linha { position: absolute; left: 6%; right: 6%; bottom: 22%; border-bottom: 2px dashed #c9dae1; pointer-events: none; }
</style>
</head>
<body>
<canvas id="c"></canvas>
<div id="linha"></div>
<script>
(function () {
  var c = document.getElementById("c");
  var ctx = c.getContext("2d");
  var desenhando = false, temTraco = false, ultimo = null;
  function enviar(o) { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(o)); }
  function preparar() {
    var dpr = window.devicePixelRatio || 1;
    c.width = Math.round(window.innerWidth * dpr);
    c.height = Math.round(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.strokeStyle = "#122c36";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    temTraco = false;
  }
  function pos(e) { var r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  c.addEventListener("pointerdown", function (e) {
    desenhando = true; ultimo = pos(e);
    ctx.beginPath(); ctx.arc(ultimo.x, ultimo.y, 1.4, 0, 6.3); ctx.fillStyle = "#122c36"; ctx.fill();
    temTraco = true; enviar({ tipo: "TOQUE" });
  });
  c.addEventListener("pointermove", function (e) {
    if (!desenhando) return;
    var p = pos(e);
    ctx.beginPath(); ctx.moveTo(ultimo.x, ultimo.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    ultimo = p;
  });
  function parar() { desenhando = false; ultimo = null; }
  c.addEventListener("pointerup", parar);
  c.addEventListener("pointercancel", parar);
  c.addEventListener("pointerleave", parar);
  window.__cmd = function (m) {
    if (m.cmd === "limpar") preparar();
    else if (m.cmd === "pegar") enviar({ tipo: "PNG", base64: temTraco ? c.toDataURL("image/png").split(",")[1] : "" });
  };
  preparar();
  enviar({ tipo: "PRONTO" });
})();
</script>
</body>
</html>`;

export default function AssinaturaTerminal({
  nome,
  aoConcluir,
  aoCancelar,
  aoTocar,
}: {
  /** Quem assina (vai no cabeçalho, como referência). */
  nome?: string;
  aoConcluir: (uri: string) => void;
  aoCancelar: () => void;
  aoTocar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const WebView = carregarWebView();
  const webRef = useRef<TipoWebView>(null);
  const [aviso, setAviso] = useState<string | null>(
    WebView ? null : T("Atualize o Tirvu Tab para assinar no coletor."),
  );
  const [salvando, setSalvando] = useState(false);

  const comando = (m: Record<string, any>) =>
    webRef.current?.injectJavaScript(`window.__cmd && window.__cmd(${JSON.stringify(m)});true;`);

  const aoMensagem = async (e: any) => {
    let msg: any = null;
    try {
      msg = JSON.parse(String(e?.nativeEvent?.data ?? ""));
    } catch {
      return;
    }
    if (msg?.tipo === "TOQUE") {
      aoTocar();
      setAviso(null);
      return;
    }
    if (msg?.tipo !== "PNG") return;
    if (!msg.base64) {
      setSalvando(false);
      setAviso(T("Assine no quadro antes de confirmar."));
      return;
    }
    try {
      await garantirPastaMidia();
      const uri = novoNomeMidia("assinatura", "png");
      await FileSystem.writeAsStringAsync(uri, String(msg.base64), { encoding: FileSystem.EncodingType.Base64 });
      aoConcluir(uri);
    } catch {
      setSalvando(false);
      setAviso(T("Não foi possível guardar a assinatura no coletor."));
    }
  };

  const botao = (rotulo: string, icone: keyof typeof Ionicons.glyphMap, aoTocarBotao: () => void, principal?: boolean) => (
    <Pressable
      onPress={() => {
        aoTocar();
        aoTocarBotao();
      }}
      disabled={salvando}
      style={({ pressed }) => ({
        flex: 1,
        height: 62,
        borderRadius: 16,
        borderWidth: principal ? 0 : 2,
        borderColor: Theme.Colors.Primary,
        backgroundColor: principal ? Theme.Colors.Success : "white",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingHorizontal: 8,
        opacity: salvando ? 0.6 : pressed ? 0.85 : 1,
      })}
    >
      <Ionicons name={icone} size={24} color={principal ? "white" : Theme.Colors.Primary} />
      {/* Tela estreita (celular em pé): reduz a letra em vez de cortar "Confirmar". */}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        style={{ flexShrink: 1, color: principal ? "white" : Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 19 }}
      >
        {rotulo}
      </Text>
    </Pressable>
  );

  return (
    <View
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: "#f2f7f9", zIndex: 55 }}
      onTouchStart={aoTocar}
    >
      <View style={{ paddingTop: insets.top + 16, paddingHorizontal: 20, paddingBottom: 12, backgroundColor: Theme.Colors.Primary }}>
        <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 21 }}>{T("Assine com o dedo no quadro")}</Text>
        {nome ? <Text style={{ color: "rgba(255,255,255,0.85)", fontSize: 16, marginTop: 2 }}>{nome}</Text> : null}
      </View>
      <View style={{ flex: 1, margin: 16, borderRadius: 18, overflow: "hidden", borderWidth: 2, borderColor: "#c9dae1", backgroundColor: "white" }}>
        {WebView ? (
          <WebView
            ref={webRef}
            source={{ html: ASSINATURA_HTML }}
            originWhitelist={["*"]}
            javaScriptEnabled
            scrollEnabled={false}
            overScrollMode="never"
            onMessage={aoMensagem}
            style={{ flex: 1, backgroundColor: "white" }}
          />
        ) : null}
      </View>
      {aviso ? (
        <Text style={{ color: Theme.Colors.Danger, fontSize: 16, textAlign: "center", marginBottom: 8 }}>{aviso}</Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingBottom: insets.bottom + 16 }}>
        {botao("Cancelar", "close", aoCancelar)}
        {botao("Limpar", "refresh", () => {
          setAviso(null);
          comando({ cmd: "limpar" });
        })}
        {botao(salvando ? "Salvando..." : "Confirmar", "checkmark", () => {
          setSalvando(true);
          comando({ cmd: "pegar" });
        }, true)}
      </View>
    </View>
  );
}
