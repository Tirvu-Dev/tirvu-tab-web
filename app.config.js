/**
 * Configuração do Expo para o build WEB. O app.json vem do app do coletor (sincronizado: nome,
 * versão, ícones, splash); aqui só o que muda no navegador:
 *
 *  - `web.output: "single"`: SPA de verdade. O "static" do app pré-renderiza as rotas no Node, e
 *    as telas do coletor (câmera, galeria facial, IndexedDB) só existem no navegador.
 *  - plugins: os nativos (./plugins, onnxruntime, build-properties...) só servem ao prebuild do
 *    Android/iOS — e a pasta ./plugins nem vem para cá.
 */
const NATIVOS = new Set([
  "expo-build-properties",
  "onnxruntime-react-native",
  "expo-camera",
  "expo-file-system",
  "expo-audio",
  "expo-location",
]);

const nomeDoPlugin = (p) => String(Array.isArray(p) ? p[0] : p);

module.exports = ({ config }) => ({
  ...config,
  name: config.name ?? "TirvuTab",
  web: {
    ...(config.web ?? {}),
    output: "single",
    bundler: "metro",
    name: "TirvuTab",
    shortName: "TirvuTab",
    themeColor: "#294956",
    backgroundColor: "#294956",
    lang: "pt-BR",
  },
  plugins: (config.plugins ?? []).filter((p) => {
    const nome = nomeDoPlugin(p);
    return !nome.startsWith("./plugins/") && !NATIVOS.has(nome);
  }),
  experiments: {
    ...(config.experiments ?? {}),
    // O React Compiler do app fica: é o mesmo código.
    typedRoutes: false,
  },
});
