/**
 * Hosts do backend NO NAVEGADOR. Estende utils/Environment.tsx do app (que continua a fonte dos
 * hosts) trocando cada um pelo caminho do proxy desta mesma origem — o nginx do container
 * (nginx/default.conf.template) ou o `npm run servir` local repassam ao backend de verdade.
 *
 * Por quê: o coletor nativo fala direto com tab.tirvumais.com.br, o T-ARC e o t-credentials.
 * No navegador isso exigiria CORS em todos eles; pela própria origem, não exige nada.
 *
 * Host novo no app sem entrada em PROXIES fica como está (e o console avisa): aí ele precisa de
 * uma rota no nginx e de uma linha aqui.
 */
import * as Original from "../../../utils/Environment";

export * from "../../../utils/Environment";

/** Host (início da URL) → caminho do proxy nesta origem. A ordem importa: o mais específico antes. */
const PROXIES: [string, string][] = [
  ["https://tab.tirvumais.com.br/", "/proxy/tab/"],
  ["https://tirvu-container-t-arc.xud9uj.easypanel.host/", "/proxy/tarc/"],
  ["https://tirvu-container-t-credentials.xud9uj.easypanel.host/", "/proxy/tcred/"],
  ["https://tirvu-containers-t-credentials.7hvqs4.easypanel.host/", "/proxy/tcred2/"],
  ["https://tirvumais.com.br/", "/proxy/img/"],
];

const origem = () =>
  typeof window !== "undefined" && window.location ? window.location.origin : "";

const peloProxy = (url: string): string => {
  for (const [host, caminho] of PROXIES) {
    if (url.startsWith(host)) return origem() + caminho + url.slice(host.length);
  }
  if (/^https?:\/\//.test(url)) console.warn(`[Environment web] host sem proxy: ${url}`);
  return url;
};

const trocar = (v: unknown): unknown =>
  typeof v === "string" ? peloProxy(v) : Array.isArray(v) ? v.map(trocar) : v;

export const Environment = Object.fromEntries(
  Object.entries(Original.Environment).map(([k, v]) => [k, trocar(v)]),
) as typeof Original.Environment;
