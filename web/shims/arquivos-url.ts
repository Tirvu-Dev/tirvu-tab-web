/**
 * URLs dos arquivos do app (/__arquivos/...) resolvidas SEM depender do Service Worker.
 *
 * O caminho principal é o Service Worker (public/sw-arquivos.js), que serve essas URLs do
 * IndexedDB para qualquer consumidor. Mas ele pode não estar ativo: primeira visita (ainda não
 * controla a página), navegador que não deixa registrar (WebView embutido, modo privado), ou
 * HTTP fora de localhost. Para não depender disso, os pontos de entrada que o app usa são
 * desviados aqui:
 *   - fetch(url)                       → Response com os bytes do IndexedDB;
 *   - <img>/<audio>/<video>/<source>   → `src` trocado por um blob: com os mesmos bytes;
 *   - carregarImagem (pipeline facial) → idem (web/shims/carregar.ts).
 *
 * O cache de blob: é por URL e cai quando o arquivo é reescrito/apagado (`__esquecerUrl`).
 */
type LerRegistro = (uri: string) => Promise<{ bytes: Uint8Array; tipo?: string } | null>;

const origem = typeof window !== "undefined" ? window.location.origin : "";
const PREFIXO = "/__arquivos/";

export const ehUrlDeArquivo = (u: unknown): u is string =>
  typeof u === "string" && (u.startsWith(origem + PREFIXO) || u.startsWith(PREFIXO));

let ler: LerRegistro | null = null;
const blobs = new Map<string, Promise<string>>();

/** blob: com os bytes do arquivo (cacheado por URL). Rejeita se não existe. */
export function urlBlobDe(url: string): Promise<string> {
  const chave = url.startsWith(PREFIXO) ? origem + url : url;
  let p = blobs.get(chave);
  if (!p) {
    p = (async () => {
      const reg = ler ? await ler(chave) : null;
      if (!reg) throw new Error(`arquivo não encontrado: ${chave}`);
      return URL.createObjectURL(new Blob([reg.bytes as BlobPart], { type: reg.tipo }));
    })();
    blobs.set(chave, p);
    p.catch(() => blobs.delete(chave));
  }
  return p;
}

/** O arquivo mudou ou sumiu: o próximo pedido gera um blob: novo. */
export function __esquecerUrl(url: string): void {
  const p = blobs.get(url);
  if (!p) return;
  blobs.delete(url);
  p.then((b) => URL.revokeObjectURL(b)).catch(() => {});
}

let instalado = false;

export function instalarDesvios(lerRegistro: LerRegistro): void {
  ler = lerRegistro;
  if (instalado || typeof window === "undefined") return;
  instalado = true;

  // ── fetch ──
  const fetchOriginal = window.fetch.bind(window);
  window.fetch = async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    if (!ehUrlDeArquivo(url)) return fetchOriginal(entrada as RequestInfo, init);
    const reg = await lerRegistro(url.startsWith(PREFIXO) ? origem + url : url);
    if (!reg) return new Response("", { status: 404 });
    return new Response(reg.bytes as BodyInit, {
      status: 200,
      headers: { "Content-Type": reg.tipo ?? "application/octet-stream", "Content-Length": String(reg.bytes.byteLength) },
    });
  };

  // ── src de <img>/<audio>/<video>/<source> ──
  const desviarSrc = (proto: any) => {
    const desc = Object.getOwnPropertyDescriptor(proto, "src");
    if (!desc?.set || !desc.get) return;
    Object.defineProperty(proto, "src", {
      configurable: true,
      enumerable: desc.enumerable,
      get() {
        return desc.get!.call(this);
      },
      set(valor: string) {
        if (!ehUrlDeArquivo(valor)) return desc.set!.call(this, valor);
        urlBlobDe(valor).then(
          (b) => desc.set!.call(this, b),
          () => desc.set!.call(this, valor), // sem o arquivo: deixa o erro normal acontecer
        );
      },
    });
  };
  desviarSrc(HTMLImageElement.prototype);
  desviarSrc(HTMLMediaElement.prototype);
  desviarSrc(HTMLSourceElement.prototype);

  const setAttributeOriginal = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (nome: string, valor: string) {
    if (nome === "src" && ehUrlDeArquivo(valor) && /^(IMG|AUDIO|VIDEO|SOURCE)$/.test(this.tagName)) {
      (this as any).src = valor; // passa pelo setter desviado acima
      return;
    }
    return setAttributeOriginal.call(this, nome, valor);
  };
}
