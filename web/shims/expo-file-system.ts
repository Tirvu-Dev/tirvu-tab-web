/**
 * `expo-file-system/legacy` no navegador — a parte que o app usa (levantada arquivo a arquivo):
 * documentDirectory, cacheDirectory, EncodingType, FileSystemUploadType, getInfoAsync,
 * readAsStringAsync, writeAsStringAsync, deleteAsync, makeDirectoryAsync, readDirectoryAsync,
 * moveAsync, copyAsync, downloadAsync, createUploadTask (+ uploadAsync).
 *
 * ── Onde ficam os arquivos ──────────────────────────────────────────────────────────────────
 * IndexedDB ("tirvutab-arquivos"), chave = caminho relativo ("documentos/tirvutab_data/x.json").
 * Os diretórios são URLs DESTA origem: `${origin}/__arquivos/documentos/`. O Service Worker
 * (public/sw-arquivos.js) responde /__arquivos/* lendo o mesmo IndexedDB — então <Image>,
 * expo-image, ImageManipulator, o player de áudio e o <video> carregam o arquivo do app como
 * uma URL qualquer, sem o app saber que não existe sistema de arquivos.
 *
 * ── Entradas que não são arquivo do app ─────────────────────────────────────────────────────
 * Na web a câmera devolve `data:`, o gravador e o ImageManipulator `blob:`/`data:`, o expo-asset
 * uma URL http. Tudo isso é lido por fetch (copyAsync/moveAsync/readAsStringAsync/getInfoAsync),
 * inclusive quando o app prefixa `file://` (Sync.normalizeFileUri faz isso com o `data:`).
 */
import { __esquecerUrl, instalarDesvios } from "./arquivos-url";
import { base } from "./idb";

const arquivos = base("tirvutab-arquivos");

const PREFIXO_URL = "/__arquivos/";
const origem = typeof window !== "undefined" && window.location ? window.location.origin : "";
const RAIZ = `${origem}${PREFIXO_URL}`;

export const documentDirectory: string | null = `${RAIZ}documentos/`;
export const cacheDirectory: string | null = `${RAIZ}cache/`;
export const bundleDirectory: string | null = null;

export const EncodingType = { UTF8: "utf8", Base64: "base64" } as const;
export const FileSystemUploadType = { BINARY_CONTENT: 0, MULTIPART: 1 } as const;
export const FileSystemSessionType = { BACKGROUND: 0, FOREGROUND: 1 } as const;

type Registro = { d?: Uint8Array | string; dir?: true; m: number; t?: string };

// ── Service Worker que serve /__arquivos/* ────────────────────────────────────────────────
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw-arquivos.js", { scope: "/" }).catch((e) => {
    console.warn("[expo-file-system web] Service Worker não registrado:", e);
  });
}

// ── Caminhos ──────────────────────────────────────────────────────────────────────────────

type Alvo = { tipo: "local"; chave: string } | { tipo: "externo"; url: string };

/** URI do app → chave no IndexedDB, ou URL externa (data:, blob:, http) para ler por fetch. */
function alvo(uri: string): Alvo {
  let u = String(uri ?? "").trim();
  // O app às vezes prefixa file:// em qualquer coisa (inclusive em data: e em http).
  while (u.startsWith("file://")) u = u.slice("file://".length);
  if (u.startsWith("/") && /^\/(data|blob|https?):/.test(u)) u = u.slice(1);
  if (u.startsWith(RAIZ)) return { tipo: "local", chave: decodeURIComponent(u.slice(RAIZ.length)) };
  if (u.startsWith(PREFIXO_URL)) return { tipo: "local", chave: decodeURIComponent(u.slice(PREFIXO_URL.length)) };
  if (/^(data|blob|https?):/.test(u)) return { tipo: "externo", url: u };
  // Caminho absoluto desta origem (o expo-asset web devolve o modelo embarcado como
  // "/assets/assets/models/w600k_mbf.<hash>.onnx"): é uma URL, lida por fetch.
  if (u.startsWith("/")) return { tipo: "externo", url: origem + u };
  // Caminho solto (ex.: nome de arquivo sem pasta): trata como relativo aos documentos.
  return { tipo: "local", chave: `documentos/${u.replace(/^\/+/, "")}` };
}

const semBarra = (c: string) => c.replace(/\/+$/, "");
const comoPasta = (c: string) => (c === "" ? "" : `${semBarra(c)}/`);
const urlDe = (chave: string) => RAIZ + chave.split("/").map(encodeURIComponent).join("/");

const TIPOS: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  json: "application/json",
  mp4: "video/mp4",
  webm: "video/webm",
  m4a: "audio/mp4",
  wav: "audio/wav",
  onnx: "application/octet-stream",
  bin: "application/octet-stream",
};
const tipoDe = (chave: string) => TIPOS[chave.split(".").pop()?.toLowerCase() ?? ""];

// ── Base64 (rápido o bastante para os índices de dezenas de MB da galeria) ───────────────────

function base64ParaBytes(b64: string): Uint8Array {
  const limpo = b64.replace(/^data:[^,]*,/, "").replace(/[\r\n\s]/g, "");
  const bin = atob(limpo);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesParaBase64(bytes: Uint8Array): string {
  let s = "";
  const PASSO = 0x8000;
  for (let i = 0; i < bytes.length; i += PASSO) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + PASSO) as unknown as number[]);
  }
  return btoa(s);
}

const utf8 = new TextEncoder();
const deUtf8 = new TextDecoder();
const comoBytes = (d: Uint8Array | string | undefined) =>
  d == null ? new Uint8Array(0) : typeof d === "string" ? utf8.encode(d) : d;
const tamanho = (d: Uint8Array | string | undefined) =>
  d == null ? 0 : typeof d === "string" ? utf8.encode(d).length : d.byteLength;

async function bytesExternos(url: string, headers?: Record<string, string>): Promise<{ bytes: Uint8Array; status: number; headers: Record<string, string>; tipo?: string }> {
  const r = await fetch(url, headers ? { headers } : undefined);
  const h: Record<string, string> = {};
  r.headers.forEach((v, k) => (h[k] = v));
  const bytes = new Uint8Array(await r.arrayBuffer());
  return { bytes, status: r.status, headers: h, tipo: r.headers.get("content-type") ?? undefined };
}

const erroNaoExiste = (uri: string) =>
  Object.assign(new Error(`File '${uri}' could not be read (ENOENT).`), { code: "ERR_FILE_NOT_FOUND" });

/** Gravou/apagou: o blob: antigo dessa URL não vale mais (web/shims/arquivos-url.ts). */
const mudou = (chave: string) => __esquecerUrl(urlDe(chave));

// fetch / <img> / <audio> / <video> com URL de arquivo do app, mesmo sem o Service Worker.
instalarDesvios(async (url) => {
  const a = alvo(url);
  if (a.tipo !== "local") return null;
  const chave = semBarra(a.chave);
  const reg = await arquivos.get<Registro>(chave).catch(() => undefined);
  if (!reg || reg.dir) return null;
  return { bytes: comoBytes(reg.d), tipo: reg.t ?? tipoDe(chave) };
});

// ── API ───────────────────────────────────────────────────────────────────────────────────

export async function getInfoAsync(uri: string, _opcoes?: { md5?: boolean; size?: boolean }) {
  const a = alvo(uri);
  if (a.tipo === "externo") {
    try {
      const { bytes, status } = await bytesExternos(a.url);
      const ok = status >= 200 && status < 300;
      return ok
        ? { exists: true, isDirectory: false, uri, size: bytes.byteLength, modificationTime: Date.now() / 1000 }
        : { exists: false, isDirectory: false, uri };
    } catch {
      return { exists: false, isDirectory: false, uri };
    }
  }
  const chave = semBarra(a.chave);
  const reg = await arquivos.get<Registro>(chave);
  if (reg && !reg.dir) {
    return { exists: true, isDirectory: false, uri, size: tamanho(reg.d), modificationTime: reg.m / 1000 };
  }
  const marcador = reg?.dir ? reg : await arquivos.get<Registro>(comoPasta(chave));
  if (marcador?.dir) return { exists: true, isDirectory: true, uri, size: 0, modificationTime: marcador.m / 1000 };
  const filhos = (await arquivos.chaves()).some((c) => c.startsWith(comoPasta(chave)));
  if (filhos) return { exists: true, isDirectory: true, uri, size: 0, modificationTime: Date.now() / 1000 };
  return { exists: false, isDirectory: false, uri };
}

export async function readAsStringAsync(
  uri: string,
  opcoes?: { encoding?: "utf8" | "base64"; position?: number; length?: number },
): Promise<string> {
  const a = alvo(uri);
  let bytes: Uint8Array;
  let texto: string | null = null;
  if (a.tipo === "externo") {
    const r = await bytesExternos(a.url);
    if (r.status < 200 || r.status >= 300) throw erroNaoExiste(uri);
    bytes = r.bytes;
  } else {
    const reg = await arquivos.get<Registro>(semBarra(a.chave));
    if (!reg || reg.dir) throw erroNaoExiste(uri);
    if (typeof reg.d === "string") texto = reg.d;
    bytes = comoBytes(reg.d);
  }
  if (opcoes?.position != null || opcoes?.length != null) {
    const ini = opcoes.position ?? 0;
    bytes = bytes.subarray(ini, opcoes.length != null ? ini + opcoes.length : undefined);
    texto = null;
  }
  if (opcoes?.encoding === "base64") return bytesParaBase64(bytes);
  return texto ?? deUtf8.decode(bytes);
}

export async function writeAsStringAsync(
  uri: string,
  conteudo: string,
  opcoes?: { encoding?: "utf8" | "base64"; append?: boolean },
): Promise<void> {
  const a = alvo(uri);
  if (a.tipo !== "local") throw new Error(`Não dá para escrever em ${uri}`);
  const chave = semBarra(a.chave);
  let d: Uint8Array | string = opcoes?.encoding === "base64" ? base64ParaBytes(conteudo) : String(conteudo);
  if (opcoes?.append) {
    const atual = await arquivos.get<Registro>(chave);
    if (atual && !atual.dir) {
      const antes = comoBytes(atual.d);
      const depois = comoBytes(d);
      const junto = new Uint8Array(antes.length + depois.length);
      junto.set(antes);
      junto.set(depois, antes.length);
      d = typeof atual.d === "string" && typeof d === "string" ? atual.d + d : junto;
    }
  }
  await arquivos.set(chave, { d, m: Date.now(), t: tipoDe(chave) } satisfies Registro);
  mudou(chave);
}

export async function deleteAsync(uri: string, opcoes?: { idempotent?: boolean }): Promise<void> {
  const a = alvo(uri);
  if (a.tipo === "externo") {
    if (a.url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(a.url);
      } catch {}
    }
    return;
  }
  const chave = semBarra(a.chave);
  const pasta = comoPasta(chave);
  const todas = await arquivos.chaves();
  const apagar = todas.filter((c) => c === chave || c === pasta || c.startsWith(pasta));
  if (!apagar.length) {
    if (opcoes?.idempotent) return;
    throw Object.assign(new Error(`File '${uri}' could not be deleted because it could not be found`), {
      code: "ERR_FILESYSTEM_CANNOT_FIND_FILE",
    });
  }
  await arquivos.del(apagar);
  apagar.forEach(mudou);
}

export async function makeDirectoryAsync(uri: string, _opcoes?: { intermediates?: boolean }): Promise<void> {
  const a = alvo(uri);
  if (a.tipo !== "local") return;
  const partes = semBarra(a.chave).split("/").filter(Boolean);
  const pares: [string, Registro][] = [];
  for (let i = 1; i <= partes.length; i++) pares.push([`${partes.slice(0, i).join("/")}/`, { dir: true, m: Date.now() }]);
  const existentes = new Set(await arquivos.chaves());
  await arquivos.setMuitos(pares.filter(([c]) => !existentes.has(c)));
}

export async function readDirectoryAsync(uri: string): Promise<string[]> {
  const a = alvo(uri);
  if (a.tipo !== "local") return [];
  const pasta = comoPasta(semBarra(a.chave));
  const nomes = new Set<string>();
  for (const c of await arquivos.chaves()) {
    if (!c.startsWith(pasta) || c === pasta) continue;
    const resto = c.slice(pasta.length);
    const nome = resto.split("/")[0];
    if (nome) nomes.add(nome);
  }
  return [...nomes];
}

async function lerParaCopiar(de: string): Promise<Registro> {
  const a = alvo(de);
  if (a.tipo === "externo") {
    const r = await bytesExternos(a.url);
    if (r.status < 200 || r.status >= 300) throw erroNaoExiste(de);
    return { d: r.bytes, m: Date.now(), t: r.tipo };
  }
  const reg = await arquivos.get<Registro>(semBarra(a.chave));
  if (!reg || reg.dir) throw erroNaoExiste(de);
  return reg;
}

export async function copyAsync({ from, to }: { from: string; to: string }): Promise<void> {
  const destino = alvo(to);
  if (destino.tipo !== "local") throw new Error(`Não dá para copiar para ${to}`);
  const reg = await lerParaCopiar(from);
  const chave = semBarra(destino.chave);
  await arquivos.set(chave, { d: reg.d, m: Date.now(), t: tipoDe(chave) ?? reg.t });
  mudou(chave);
}

export async function moveAsync({ from, to }: { from: string; to: string }): Promise<void> {
  await copyAsync({ from, to });
  const origemAlvo = alvo(from);
  if (origemAlvo.tipo === "local") {
    await arquivos.del(semBarra(origemAlvo.chave));
    mudou(semBarra(origemAlvo.chave));
  } else if (origemAlvo.url.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(origemAlvo.url);
    } catch {}
  }
}

export async function downloadAsync(
  url: string,
  fileUri: string,
  opcoes?: { headers?: Record<string, string>; md5?: boolean },
) {
  const destino = alvo(fileUri);
  if (destino.tipo !== "local") throw new Error(`Destino inválido: ${fileUri}`);
  const r = await bytesExternos(url, opcoes?.headers);
  const chave = semBarra(destino.chave);
  if (r.status >= 200 && r.status < 300) {
    await arquivos.set(chave, { d: r.bytes, m: Date.now(), t: tipoDe(chave) ?? r.tipo } satisfies Registro);
    mudou(chave);
  }
  return { uri: fileUri, status: r.status, headers: r.headers, mimeType: r.tipo ?? null, md5: undefined };
}

type OpcoesUpload = {
  httpMethod?: "POST" | "PUT" | "PATCH";
  uploadType?: number;
  headers?: Record<string, string>;
  fieldName?: string;
  mimeType?: string;
  parameters?: Record<string, string>;
};

async function enviar(url: string, fileUri: string, opcoes: OpcoesUpload | undefined, sinal: AbortSignal) {
  const reg = await lerParaCopiar(fileUri);
  const bytes = comoBytes(reg.d);
  let corpo: BodyInit;
  const headers = { ...(opcoes?.headers ?? {}) };
  if (opcoes?.uploadType === FileSystemUploadType.MULTIPART) {
    const form = new FormData();
    for (const [k, v] of Object.entries(opcoes.parameters ?? {})) form.append(k, v);
    const nome = fileUri.split("/").pop() || "arquivo";
    form.append(opcoes.fieldName ?? "file", new Blob([bytes as BlobPart], { type: opcoes.mimeType ?? reg.t }), nome);
    corpo = form;
    delete headers["Content-Type"];
    delete headers["content-type"];
  } else {
    corpo = new Blob([bytes as BlobPart], { type: headers["Content-Type"] ?? headers["content-type"] ?? reg.t });
  }
  const r = await fetch(url, { method: opcoes?.httpMethod ?? "POST", headers, body: corpo, signal: sinal });
  const h: Record<string, string> = {};
  r.headers.forEach((v, k) => (h[k] = v));
  return { status: r.status, headers: h, body: await r.text(), mimeType: r.headers.get("content-type") };
}

export function createUploadTask(url: string, fileUri: string, opcoes?: OpcoesUpload, _callback?: unknown) {
  const controle = new AbortController();
  return {
    uploadAsync: async () => {
      try {
        return await enviar(url, fileUri, opcoes, controle.signal);
      } catch (e) {
        if (controle.signal.aborted) return undefined;
        throw e;
      }
    },
    cancelAsync: async () => controle.abort(),
  };
}

export async function uploadAsync(url: string, fileUri: string, opcoes?: OpcoesUpload) {
  return enviar(url, fileUri, opcoes, new AbortController().signal);
}

export async function getFreeDiskStorageAsync(): Promise<number> {
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  return est?.quota != null && est.usage != null ? est.quota - est.usage : Number.MAX_SAFE_INTEGER;
}

export async function getTotalDiskCapacityAsync(): Promise<number> {
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  return est?.quota ?? Number.MAX_SAFE_INTEGER;
}

/** Utilidade da web (não existe no nativo): a URL servida pelo Service Worker para uma chave. */
export const __urlDoArquivo = urlDe;

/**
 * Utilidade da web: os bytes de um arquivo DO APP (URL /__arquivos/...), lidos direto do
 * IndexedDB — para quem não pode esperar o Service Worker (ORT/TFLite abrindo o modelo).
 * `null` = não é arquivo do app, ou não existe.
 */
export async function __lerBytes(uri: string): Promise<Uint8Array | null> {
  const a = alvo(uri);
  if (a.tipo !== "local") return null;
  const reg = await arquivos.get<Registro>(semBarra(a.chave));
  return reg && !reg.dir ? comoBytes(reg.d) : null;
}
