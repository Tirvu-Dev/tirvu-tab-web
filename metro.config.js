/**
 * Metro do tirvu-tab-web: o app do coletor (sincronizado de tirvu-app-tab, sem edição) rodando
 * no navegador. Duas trocas, só no build WEB:
 *
 *  1. SUBSTITUTOS (web/shims): módulos nativos viram uma versão de navegador com a mesma API —
 *     arquivos em IndexedDB, ONNX Runtime web, detector facial em JS, WebView em iframe... O
 *     código do app importa o pacote de sempre e recebe o substituto.
 *
 *  2. SOBREPOSIÇÕES (web/overrides): um arquivo do app com versão própria da web mora no mesmo
 *     caminho dentro de web/overrides (ex.: web/overrides/utils/Environment.tsx). Quem importa o
 *     original recebe a sobreposição; a própria sobreposição pode importar o original (para
 *     estender em vez de copiar), porque o pedido que sai dela não é desviado de volta.
 *
 * No Android/iOS nada muda — mas este projeto só gera o web.
 */
const { getDefaultConfig } = require("expo/metro-config");
const fs = require("fs");
const path = require("path");

const RAIZ = __dirname;
const config = getDefaultConfig(RAIZ);

// Os mesmos do app: modelos (tflite/onnx) e o pdf.js embutido (txt).
config.resolver.assetExts.push("tflite", "onnx", "txt");

const shim = (arquivo) => path.join(RAIZ, "web", "shims", arquivo);

/** Pacote nativo → substituto de navegador (mesma API usada pelo app). */
const SUBSTITUTOS = {
  "expo-file-system": shim("expo-file-system.ts"),
  "expo-file-system/legacy": shim("expo-file-system.ts"),
  "@react-native-async-storage/async-storage": shim("async-storage.ts"),
  "onnxruntime-react-native": shim("onnxruntime.ts"),
  "react-native-fast-tflite": shim("fast-tflite.ts"),
  "expo-face-detector": shim("expo-face-detector.ts"),
  "react-native-webview": shim("webview.tsx"),
  "expo-camera": shim("expo-camera.tsx"),
  "expo-application": shim("expo-application.ts"),
  "expo-keep-awake": shim("expo-keep-awake.ts"),
};
const ARQUIVOS_SUBSTITUTOS = new Set(Object.values(SUBSTITUTOS));

const PASTA_OVERRIDES = path.join(RAIZ, "web", "overrides");

const resolverPadrao = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolver = resolverPadrao ?? context.resolveRequest;
  // O substituto pode importar o pacote original (para estender): esse pedido não é desviado.
  if (platform === "web" && SUBSTITUTOS[moduleName] && !ARQUIVOS_SUBSTITUTOS.has(context.originModulePath)) {
    return { type: "sourceFile", filePath: SUBSTITUTOS[moduleName] };
  }
  const resolvido = resolver(context, moduleName, platform);
  if (platform !== "web" || resolvido.type !== "sourceFile") return resolvido;

  const rel = path.relative(RAIZ, resolvido.filePath);
  if (rel.startsWith("..") || rel.startsWith("node_modules") || rel.startsWith("web" + path.sep)) {
    return resolvido;
  }
  const sobreposicao = path.join(PASTA_OVERRIDES, rel);
  // A sobreposição importando o próprio original: entrega o original.
  if (context.originModulePath === sobreposicao) return resolvido;
  return fs.existsSync(sobreposicao) ? { type: "sourceFile", filePath: sobreposicao } : resolvido;
};

module.exports = config;
