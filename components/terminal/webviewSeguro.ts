import type { ComponentType } from "react";
import { TurboModuleRegistry } from "react-native";

/**
 * O `WebView` do react-native-webview, carregado só quando alguém vai usar (câmera do
 * checklist, player do vídeo) e SEM derrubar o app quando o nativo não está no APK.
 *
 * Por quê: o módulo JS do react-native-webview chama `TurboModuleRegistry.getEnforcing
 * ('RNCWebViewModule')` ao ser importado. Num APK gerado antes da dependência (coletor ainda
 * não atualizado, build de debug antigo com o Metro novo), um `import` no topo de uma tela
 * derrubava a Home inteira com "RNCWebViewModule could not be found". Aqui a falha vira
 * `null` e a tela pede para atualizar o coletor.
 */
let cache: ComponentType<any> | null | undefined;

export function carregarWebView(): ComponentType<any> | null {
  if (cache !== undefined) return cache;
  // Pergunta ANTES de carregar: um `require` que falha fora da carga de outro módulo é
  // reportado pelo Metro como erro FATAL antes de chegar a qualquer catch.
  if (!TurboModuleRegistry.get("RNCWebViewModule")) {
    console.warn("[WebView] RNCWebViewModule ausente neste APK: câmera do checklist indisponível.");
    cache = null;
    return cache;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cache = (require("react-native-webview").WebView as ComponentType<any>) ?? null;
  } catch (e: any) {
    console.warn("[WebView] indisponível neste APK:", e?.message ?? e);
    cache = null;
  }
  return cache;
}
