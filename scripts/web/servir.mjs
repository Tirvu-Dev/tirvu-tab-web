#!/usr/bin/env node
/**
 * Serve o build web (dist/) como o nginx do container: arquivos estáticos, SPA (rota
 * desconhecida → index.html) e o proxy /proxy/* para os backends. Para testar sem Docker.
 *
 *   npm run build && npm run servir            → http://localhost:8080
 *   PORTA=9000 npm run servir
 *
 * Câmera no navegador exige HTTPS ou localhost: em outro aparelho da rede, use o container.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = path.join(RAIZ, "dist");
const PORTA = Number(process.env.PORTA) || 8080;

// Os mesmos do Dockerfile (nginx/default.conf.template).
const UPSTREAMS = {
  "/proxy/tab/": process.env.UPSTREAM_TAB || "https://tab.tirvumais.com.br",
  "/proxy/tarc/": process.env.UPSTREAM_TARC || "https://tirvu-container-t-arc.xud9uj.easypanel.host",
  "/proxy/tcred/": process.env.UPSTREAM_TCRED || "https://tirvu-container-t-credentials.xud9uj.easypanel.host",
  "/proxy/tcred2/": process.env.UPSTREAM_TCRED2 || "https://tirvu-containers-t-credentials.7hvqs4.easypanel.host",
  "/proxy/img/": process.env.UPSTREAM_IMAGES || "https://tirvumais.com.br",
};

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".txt": "text/plain; charset=utf-8",
};

function proxy(req, res, prefixo) {
  const alvo = new URL(UPSTREAMS[prefixo]);
  const caminho = alvo.pathname.replace(/\/$/, "") + "/" + req.url.slice(prefixo.length);
  const cabecalhos = { ...req.headers, host: alvo.host };
  delete cabecalhos.origin;
  delete cabecalhos.referer;
  const sub = https.request(
    { hostname: alvo.hostname, port: alvo.port || 443, path: caminho, method: req.method, headers: cabecalhos, servername: alvo.hostname },
    (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    },
  );
  sub.on("error", (e) => {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end(`proxy: ${e.message}`);
  });
  sub.setTimeout(90000, () => sub.destroy(new Error("timeout")));
  req.pipe(sub);
}

http
  .createServer((req, res) => {
    const prefixo = Object.keys(UPSTREAMS).find((p) => req.url.startsWith(p));
    if (prefixo) return proxy(req, res, prefixo);
    if (req.url === "/saude") return res.end("ok\n");
    // Arquivos do app: só o Service Worker responde (ver nginx/default.conf.template).
    if (req.url.startsWith("/__arquivos/")) return res.writeHead(404).end();

    const url = decodeURIComponent(req.url.split("?")[0]);
    let arquivo = path.join(DIST, url);
    if (!arquivo.startsWith(DIST)) return res.writeHead(403).end();
    if (!fs.existsSync(arquivo) || fs.statSync(arquivo).isDirectory()) arquivo = path.join(DIST, "index.html");
    res.writeHead(200, {
      "content-type": TIPOS[path.extname(arquivo)] || "application/octet-stream",
      "cache-control": arquivo.endsWith("index.html") ? "no-cache" : "public, max-age=3600",
    });
    fs.createReadStream(arquivo).pipe(res);
  })
  .listen(PORTA, () => console.log(`TirvuTab web em http://localhost:${PORTA} (dist: ${DIST})`));
