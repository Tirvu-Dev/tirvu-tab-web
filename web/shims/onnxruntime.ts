/**
 * `onnxruntime-react-native` no navegador → onnxruntime-web (WASM), carregado de
 * public/vendor/ort por <script>. Roda o MESMO ArcFace `w600k_mbf.onnx` do coletor nativo e do
 * tab web do portal: mesmo espaço de descritor, então o `descritor` do banco vale aqui também.
 *
 * O app usa só `InferenceSession.create(caminho, opções)` e `new Tensor(...)`:
 *  - `caminho` chega como texto (o app tira o `file://`): na web é a URL do arquivo do app em
 *    /__arquivos/... — lido direto do IndexedDB (não depende do Service Worker já controlar a página);
 *  - os provedores do nativo (`xnnpack`, `cpu`) viram `wasm`.
 */
import { carregarScript } from "./carregar";
import { __lerBytes } from "./expo-file-system";

type OrtWeb = any;

let carregando: Promise<OrtWeb> | null = null;

function ortWeb(): Promise<OrtWeb> {
  if (!carregando) {
    carregando = carregarScript("/vendor/ort/ort.wasm.min.js").then(() => {
      const ort = (window as any).ort;
      if (!ort) throw new Error("onnxruntime-web não expôs window.ort");
      ort.env.wasm.wasmPaths = "/vendor/ort/";
      // Threads só com isolamento entre origens (SharedArrayBuffer); sem ele, 1 thread.
      ort.env.wasm.numThreads = (globalThis as any).crossOriginIsolated
        ? Math.min(4, navigator.hardwareConcurrency || 2)
        : 1;
      ort.env.wasm.simd = true;
      return ort;
    });
    carregando.catch(() => (carregando = null));
  }
  return carregando;
}

async function fonteDoModelo(caminho: unknown): Promise<unknown> {
  if (typeof caminho !== "string") return caminho; // ArrayBuffer/Uint8Array: já são bytes
  const bytes = await __lerBytes(caminho);
  return bytes ?? caminho; // fora de /__arquivos/: a URL vai direto ao ORT (fetch)
}

export const InferenceSession = {
  async create(caminho: unknown, opcoes: Record<string, unknown> = {}) {
    const ort = await ortWeb();
    const { executionProviders: _nativos, intraOpNumThreads: _threads, ...resto } = opcoes;
    return ort.InferenceSession.create(await fonteDoModelo(caminho), {
      ...resto,
      executionProviders: ["wasm"],
    });
  },
};

/** `new Tensor(tipo, dados, dims)` — só depois do `create` (o app sempre cria a sessão antes). */
export const Tensor = function Tensor(this: unknown, ...args: unknown[]) {
  const ort = (window as any).ort;
  if (!ort) throw new Error("onnxruntime-web ainda não carregado");
  return new ort.Tensor(...args);
} as unknown as new (...args: unknown[]) => any;

export const env = new Proxy(
  {},
  { get: (_alvo, chave) => (window as any).ort?.env?.[chave as string] },
);

export default { InferenceSession, Tensor, env };
