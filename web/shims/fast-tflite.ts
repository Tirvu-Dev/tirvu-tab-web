/**
 * `react-native-fast-tflite` no navegador → @tensorflow/tfjs-tflite (o runtime TFLite em WASM),
 * carregado de public/vendor/tfjs por <script>. Os MESMOS .tflite do app:
 *  - mobilefacenet.tflite  motor de identidade de reserva (e o cadastro exige que ele exista);
 *  - emotion.tflite        a `expressao` de cada batida;
 *  - anti_spoof.tflite     prova de vida (desligada no app, mas carregável).
 *
 * Contrato que o app usa (FaceRecognition, FaceExpression, FaceAntiSpoof):
 *  `loadTensorflowModel(require(asset))` → modelo com `inputs[0].{dataType, shape}`,
 *  `outputs[i].name` e `run([Float32Array])` → `TypedArray[]` na ordem das saídas.
 */
import { Asset } from "expo-asset";
import { carregarFaceApi, carregarScript, urlCarregavel } from "./carregar";
import { __lerBytes } from "./expo-file-system";

type Tf = any;
let carregando: Promise<{ tf: Tf; tflite: any }> | null = null;

function runtime() {
  if (!carregando) {
    carregando = (async () => {
      // O tfjs-tflite espera um `tf` global: o do face-api (um tfjs só na página — ver
      // carregarFaceApi). A inferência roda no WASM do próprio TFLite (XNNPACK).
      const faceapi = await carregarFaceApi();
      (window as any).tf = faceapi.tf;
      await carregarScript("/vendor/tfjs/tf-tflite.min.js");
      const tf = (window as any).tf;
      const tflite = (window as any).tflite;
      if (!tf || !tflite) throw new Error("tfjs-tflite não carregou");
      tflite.setWasmPath("/vendor/tfjs/");
      return { tf, tflite };
    })();
    carregando.catch(() => (carregando = null));
  }
  return carregando;
}

/** `require(asset)` (número do Metro), `{ url }` ou texto → algo que o tfjs-tflite abre. */
async function fonte(origem: unknown): Promise<string | ArrayBuffer> {
  if (typeof origem === "number") {
    const asset = Asset.fromModule(origem);
    if (!asset.localUri) await asset.downloadAsync().catch(() => {});
    return asset.localUri ?? asset.uri;
  }
  const url = typeof origem === "string" ? origem : (origem as { url?: string })?.url;
  if (!url) throw new Error("modelo TFLite sem origem");
  const bytes = await __lerBytes(url);
  return bytes ? (bytes.slice().buffer as ArrayBuffer) : urlCarregavel(url);
}

type Tensor = { name: string; dataType: string; shape: number[] };

const tipoDe = (dtype: string): string =>
  dtype === "float32" ? "float32" : dtype === "int32" ? "int32" : dtype === "bool" ? "bool" : dtype || "float32";

/**
 * O app abre os três modelos ao mesmo tempo (FaceEngine.aquecer). O tfjs-tflite inicializa o
 * WASM na primeira carga; em fila, ninguém pega o runtime no meio da subida.
 */
let fila: Promise<unknown> = Promise.resolve();

export function loadTensorflowModel(origem: unknown, delegate?: string) {
  const vez = fila.then(() => carregarModelo(origem, delegate));
  fila = vez.catch(() => {});
  return vez;
}

async function carregarModelo(origem: unknown, _delegate?: string) {
  const { tf, tflite } = await runtime();
  const modelo = await tflite.loadTFLiteModel(await fonte(origem), { numThreads: 1 });

  const inputs: Tensor[] = (modelo.inputs ?? []).map((i: any) => ({
    name: i.name,
    dataType: tipoDe(i.dtype),
    shape: i.shape ?? [],
  }));
  const outputs: Tensor[] = (modelo.outputs ?? []).map((o: any) => ({
    name: o.name,
    dataType: tipoDe(o.dtype),
    shape: o.shape ?? [],
  }));

  const runSync = (entradas: ArrayLike<number>[]): ArrayLike<number>[] => {
    const tensores = entradas.map((dados, i) =>
      tf.tensor(dados, inputs[i]?.shape?.length ? inputs[i].shape : undefined, inputs[i]?.dataType === "int32" ? "int32" : "float32"),
    );
    try {
      const r = modelo.predict(tensores.length === 1 ? tensores[0] : tensores);
      const lista: any[] = Array.isArray(r)
        ? r
        : r && typeof r === "object" && !("dataSync" in r)
          ? outputs.map((o) => r[o.name] ?? Object.values(r)[outputs.indexOf(o)])
          : [r];
      const saidas = lista.map((t) => t.dataSync() as ArrayLike<number>);
      lista.forEach((t) => t.dispose?.());
      return saidas;
    } finally {
      tensores.forEach((t) => t.dispose());
    }
  };

  return {
    inputs,
    outputs,
    delegate: "default",
    run: async (entradas: ArrayLike<number>[]) => runSync(entradas),
    runSync,
  };
}

export function useTensorflowModel() {
  throw new Error("useTensorflowModel não é usado pelo app (web)");
}

export default { loadTensorflowModel };
