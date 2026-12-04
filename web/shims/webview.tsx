/**
 * `react-native-webview` no navegador: um <iframe srcdoc> com a mesma ponte do nativo.
 *
 * O app usa o WebView em três lugares (câmera com carimbo, quadro de assinatura e o player de
 * vídeo do checklist), sempre com HTML próprio em `source.html`. O que eles precisam, e o que
 * este componente entrega:
 *  - `window.ReactNativeWebView.postMessage(texto)` dentro da página → `onMessage({ nativeEvent: { data } })`
 *    (a câmera também cai em `parent.postMessage`, que é aceito igual);
 *  - `ref.injectJavaScript(código)` → roda o código na página (iframe da mesma origem);
 *  - `ref.reload()`, `onLoadStart`, `style`/`containerStyle`;
 *  - câmera e microfone liberados ao iframe (`allow`), como o `mediaCapturePermissionGrantType="grant"`.
 *
 * O srcdoc herda a origem e o Service Worker da página: o <video src> do checklist, que aponta
 * para um arquivo do app (/__arquivos/...), carrega normalmente.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { urlBlobDe } from "./arquivos-url";

const URL_ARQUIVO = /(?:https?:\/\/[^/"'\s]+)?\/__arquivos\/[^"'\s)<>]+/g;

/**
 * O documento do iframe não passa pelos desvios da página (web/shims/arquivos-url.ts): troca as
 * URLs de arquivo do app no HTML por blob: antes de montar — o <video> do checklist depende disso
 * quando o Service Worker não está ativo.
 */
async function resolverArquivos(html: string): Promise<string> {
  const urls = [...new Set(html.match(URL_ARQUIVO) ?? [])];
  if (!urls.length) return html;
  const pares = await Promise.all(urls.map(async (u) => [u, await urlBlobDe(u).catch(() => u)] as const));
  return pares.reduce((h, [de, para]) => h.split(de).join(para), html);
}

type Props = {
  source?: { html?: string; uri?: string; baseUrl?: string };
  onMessage?: (e: { nativeEvent: { data: string } }) => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  onLoad?: () => void;
  onError?: (e: unknown) => void;
  onRenderProcessGone?: (e: unknown) => void;
  style?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  [outra: string]: unknown;
};

export type WebViewRef = {
  injectJavaScript: (codigo: string) => void;
  reload: () => void;
  postMessage: (dados: string) => void;
  goBack: () => void;
  goForward: () => void;
  stopLoading: () => void;
};

let contador = 0;

/** Ponte posta no topo do <head>: o script da página já encontra window.ReactNativeWebView. */
const ponte = (id: string) =>
  `<script>(function(){var id=${JSON.stringify(id)};` +
  `window.ReactNativeWebView={postMessage:function(d){parent.postMessage({__rnwv:id,data:String(d)},"*")}};` +
  `})();</script>`;

function comPonte(html: string, id: string): string {
  const script = ponte(id);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + script);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${script}</head>`);
  if (/^\s*<!doctype[^>]*>/i.test(html)) return html.replace(/^\s*<!doctype[^>]*>/i, (m) => m + script);
  return script + html;
}

const WebView = forwardRef<WebViewRef, Props>(function WebView(props, ref) {
  const { source, onMessage, onLoadStart, onLoadEnd, onLoad, style, containerStyle } = props;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const id = useMemo(() => `rnwv_${++contador}_${Math.random().toString(36).slice(2, 8)}`, []);
  const [geracao, setGeracao] = useState(0);

  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  // Mensagens da página: pela ponte (com o id deste WebView) ou o postMessage cru da câmera.
  useEffect(() => {
    const aoReceber = (ev: MessageEvent) => {
      const janela = iframeRef.current?.contentWindow;
      if (!janela || ev.source !== janela) return;
      const d = ev.data as any;
      const texto = d && typeof d === "object" && d.__rnwv === id ? d.data : typeof d === "string" ? d : JSON.stringify(d);
      onMessageRef.current?.({ nativeEvent: { data: texto } });
    };
    window.addEventListener("message", aoReceber);
    return () => window.removeEventListener("message", aoReceber);
  }, [id]);

  useEffect(() => {
    onLoadStart?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geracao, source?.html, source?.uri]);

  const executar = useCallback((codigo: string) => {
    const janela = iframeRef.current?.contentWindow as (Window & { eval?: (c: string) => unknown }) | null;
    try {
      janela?.eval?.(codigo);
    } catch (e) {
      console.warn("[WebView web] injectJavaScript falhou:", e);
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      injectJavaScript: executar,
      reload: () => setGeracao((g) => g + 1),
      postMessage: (dados: string) =>
        executar(
          `(function(){var e=new MessageEvent("message",{data:${JSON.stringify(String(dados))}});` +
            `window.dispatchEvent(e);document.dispatchEvent(e);})();`,
        ),
      goBack: () => {},
      goForward: () => {},
      stopLoading: () => {},
    }),
    [executar],
  );

  const [htmlResolvido, setHtmlResolvido] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    setHtmlResolvido(null);
    if (source?.html == null) return;
    resolverArquivos(source.html).then((h) => vivo && setHtmlResolvido(h));
    return () => {
      vivo = false;
    };
  }, [source?.html]);

  const srcDoc = htmlResolvido != null ? comPonte(htmlResolvido, id) : undefined;
  if (source?.html != null && htmlResolvido == null) {
    return <View style={[{ flex: 1 }, containerStyle as any, style as any]} />;
  }

  return (
    <View style={[{ flex: 1, overflow: "hidden" }, containerStyle as any, style as any]}>
      <iframe
        key={geracao}
        ref={iframeRef}
        title="webview"
        srcDoc={srcDoc}
        src={srcDoc == null ? source?.uri : undefined}
        allow="camera; microphone; autoplay; fullscreen"
        onLoad={() => {
          onLoad?.();
          onLoadEnd?.();
        }}
        style={{ border: 0, width: "100%", height: "100%", display: "block", background: "transparent" }}
      />
    </View>
  );
});

export { WebView };
export default WebView;
