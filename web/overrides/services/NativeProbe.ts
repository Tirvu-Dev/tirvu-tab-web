/**
 * Sondas de módulo nativo NA WEB. O original (services/NativeProbe.ts) pergunta ao
 * TurboModuleRegistry/NativeModules/expo.modules se o APK tem o módulo — no navegador nada
 * disso existe e tudo daria "ausente", derrubando o reconhecimento para a tela
 * "Reconhecimento indisponível".
 *
 * Aqui a resposta é: existe o que tem substituto web (web/shims), com a mesma API.
 */
const NA_WEB = new Set([
  "Tflite", // react-native-fast-tflite → tfjs-tflite (web/shims/fast-tflite.ts)
  "Onnxruntime", // onnxruntime-react-native → onnxruntime-web (web/shims/onnxruntime.ts)
  "ExpoFaceDetector", // expo-face-detector → face-api (web/shims/expo-face-detector.ts)
  "RNCWebViewModule", // react-native-webview → iframe (web/shims/webview.tsx)
]);

export const temModuloNativo = (nome: string): boolean => NA_WEB.has(nome);

export const temModuloPonte = (nome: string): boolean => NA_WEB.has(nome);

export const temModuloExpo = (nome: string): boolean => NA_WEB.has(nome);
