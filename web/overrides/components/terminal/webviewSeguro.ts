import type { ComponentType } from "react";
import { WebView } from "react-native-webview";

/**
 * `carregarWebView` NA WEB. O original pergunta ao TurboModuleRegistry se o APK tem o
 * RNCWebViewModule — no react-native-web o TurboModuleRegistry nem existe e a chamada lança,
 * derrubando a câmera com carimbo, a assinatura e o player de vídeo do checklist.
 *
 * Na web o WebView é o iframe de web/shims/webview.tsx, sempre disponível.
 */
export function carregarWebView(): ComponentType<any> | null {
  return WebView as ComponentType<any>;
}
