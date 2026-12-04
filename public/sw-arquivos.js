/**
 * Service Worker dos ARQUIVOS DO APP (web/shims/expo-file-system.ts).
 *
 * O app guarda fotos, áudio, vídeo, o modelo ArcFace e o índice da galeria "em disco" — na web,
 * no IndexedDB "tirvutab-arquivos". Os diretórios do app são URLs desta origem
 * (/__arquivos/documentos/..., /__arquivos/cache/...); este worker responde essas URLs lendo o
 * mesmo IndexedDB, então <img>, <video>, <audio> e fetch carregam o arquivo como qualquer URL.
 *
 * Não faz cache de nada mais: o resto do site passa direto para a rede.
 */
const PREFIXO = "/__arquivos/";
const BASE = "tirvutab-arquivos";
const STORE = "itens";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

let dbPromessa = null;
function db() {
  if (!dbPromessa) {
    dbPromessa = new Promise((resolve, reject) => {
      const req = indexedDB.open(BASE, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => {
          d.close();
          dbPromessa = null;
        };
        resolve(d);
      };
      req.onerror = () => reject(req.error);
    });
    dbPromessa.catch(() => (dbPromessa = null));
  }
  return dbPromessa;
}

async function ler(chave) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE, "readonly").objectStore(STORE).get(chave);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const TIPOS = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  json: "application/json",
  mp4: "video/mp4",
  webm: "video/webm",
  m4a: "audio/mp4",
  wav: "audio/wav",
};

async function responder(request, url) {
  const chave = decodeURIComponent(url.pathname.slice(PREFIXO.length));
  const reg = await ler(chave).catch(() => undefined);
  if (!reg || reg.dir) return new Response("", { status: 404 });

  const dados = typeof reg.d === "string" ? new TextEncoder().encode(reg.d) : reg.d ?? new Uint8Array(0);
  const tipo = reg.t || TIPOS[chave.split(".").pop().toLowerCase()] || "application/octet-stream";
  const total = dados.byteLength;
  const base = {
    "Content-Type": tipo,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  // Range (o <video>/<audio> pede pedaços).
  const range = request.headers.get("range");
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m && total > 0) {
    let ini = m[1] ? Number(m[1]) : NaN;
    let fim = m[2] ? Number(m[2]) : NaN;
    if (Number.isNaN(ini)) {
      ini = Math.max(0, total - fim);
      fim = total - 1;
    } else if (Number.isNaN(fim) || fim >= total) {
      fim = total - 1;
    }
    if (ini > fim || ini >= total) {
      return new Response("", { status: 416, headers: { "Content-Range": `bytes */${total}` } });
    }
    return new Response(request.method === "HEAD" ? null : dados.slice(ini, fim + 1), {
      status: 206,
      headers: { ...base, "Content-Length": String(fim - ini + 1), "Content-Range": `bytes ${ini}-${fim}/${total}` },
    });
  }

  return new Response(request.method === "HEAD" ? null : dados, {
    status: 200,
    headers: { ...base, "Content-Length": String(total) },
  });
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIXO)) return;
  e.respondWith(responder(e.request, url));
});
