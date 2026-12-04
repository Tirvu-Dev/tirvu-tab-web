/**
 * Utilidades dos substitutos web: carregar biblioteca por <script> (uma vez só) e decodificar
 * imagem por URL com cache curto.
 *
 * As bibliotecas de visão (ORT, face-api, tfjs-tflite) ficam em public/vendor e entram por
 * <script>, fora do Metro — ver scripts/web/copiar-wasm.mjs.
 */
const scripts = new Map<string, Promise<void>>();

export function carregarScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = false; // ordem de execução = ordem de chamada (tf-core antes do tflite)
      el.onload = () => resolve();
      el.onerror = () => reject(new Error(`não carregou ${src}`));
      document.head.appendChild(el);
    });
    scripts.set(src, p);
    p.catch(() => scripts.delete(src));
  }
  return p;
}

/**
 * O face-api com o TensorFlow.js que ele traz (4.22, WebGL). É o ÚNICO tfjs da página: o
 * tfjs-tflite usa este mesmo `tf` (ver web/shims/fast-tflite.ts). Dois tfjs dividiriam o motor
 * global (o tfjs guarda motor e kernels no escopo global) e um `setBackend` de um tiraria o
 * detector do WebGL.
 */
let faceApiBase: Promise<any> | null = null;

export function carregarFaceApi(): Promise<any> {
  if (!faceApiBase) {
    faceApiBase = (async () => {
      await carregarScript("/vendor/face-api/face-api.js");
      const faceapi = (window as any).faceapi;
      if (!faceapi) throw new Error("face-api não carregou");
      try {
        await faceapi.tf.setBackend("webgl");
      } catch {
        await faceapi.tf.setBackend("cpu");
      }
      await faceapi.tf.ready();
      return faceapi;
    })();
    faceApiBase.catch(() => (faceApiBase = null));
  }
  return faceApiBase;
}

/**
 * Imagem decodificada por URL. O detector facial e o recorte do rosto leem a MESMA foto um
 * logo depois do outro (e o ciclo seguinte já começa a próxima): guardar as últimas evita
 * decodificar o mesmo JPEG três vezes por ciclo.
 */
const CACHE_IMAGENS = 4;
const imagens = new Map<string, Promise<HTMLImageElement>>();

export function carregarImagem(uri: string): Promise<HTMLImageElement> {
  const chave = uri;
  const existente = imagens.get(chave);
  if (existente) {
    imagens.delete(chave);
    imagens.set(chave, existente); // LRU
    return existente;
  }
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`imagem ilegível: ${uri.slice(0, 80)}`));
    img.src = urlCarregavel(uri);
  });
  imagens.set(chave, p);
  p.catch(() => imagens.delete(chave));
  while (imagens.size > CACHE_IMAGENS) {
    const velha = imagens.keys().next().value as string;
    imagens.delete(velha);
  }
  return p;
}

/** Tira o `file://` que o app às vezes põe na frente de data:/blob:/http. */
export function urlCarregavel(uri: string): string {
  let u = String(uri ?? "");
  while (u.startsWith("file://")) u = u.slice("file://".length);
  if (u.startsWith("/") && /^\/(data|blob|https?):/.test(u)) u = u.slice(1);
  return u;
}

/** Canvas 2D reaproveitável (OffscreenCanvas quando houver). */
export function canvas2d(largura: number, altura: number): {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(largura, altura)
      : Object.assign(document.createElement("canvas"), { width: largura, height: altura });
  const ctx = canvas.getContext("2d", { willReadFrequently: true } as any) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D;
  return { canvas, ctx };
}
