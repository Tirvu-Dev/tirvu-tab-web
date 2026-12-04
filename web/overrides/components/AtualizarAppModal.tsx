/**
 * Atualização NA WEB. No app nativo este componente compara a versão instalada com a publicada
 * na loja (Tab/versaoApp) e pede para atualizar pela Play Store. No navegador não há loja: a
 * versão nova é o próximo deploy do container — mas uma aba de coletor fica aberta por semanas
 * e nunca recarregaria sozinha.
 *
 * Aqui: a cada 30 min (e quando a aba volta ao primeiro plano) o index.html publicado é
 * consultado sem cache; se ele aponta para outro bundle, a página recarrega — fora da tela de
 * reconhecimento (como o original, que também se esconde lá), para não cortar uma batida no meio.
 * Nada se perde no recarregamento: fila offline, galeria e sessão estão no IndexedDB.
 *
 * As funções puras do original continuam exportadas (mesmo contrato do módulo).
 */
import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";

export { atualizacaoObrigatoria, estaDesatualizada } from "../../../components/AtualizarAppModal";

const INTERVALO_MS = 30 * 60 * 1000;
/** Com versão nova pendente na tela de reconhecimento: confere de novo logo que ela sair. */
const RECHECAR_PENDENTE_MS = 30 * 1000;

const PADRAO_BUNDLE = /\/_expo\/static\/js\/web\/[^"'\s]+\.js/;

function bundleAtual(): string | null {
  const s = document.querySelector<HTMLScriptElement>('script[src*="/_expo/static/js/web/"]');
  return s?.getAttribute("src")?.match(PADRAO_BUNDLE)?.[0] ?? null;
}

async function bundlePublicado(): Promise<string | null> {
  try {
    const r = await fetch(`/index.html?v=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    return (await r.text()).match(PADRAO_BUNDLE)?.[0] ?? null;
  } catch {
    return null; // offline: tenta na próxima
  }
}

export default function AtualizarAppModal() {
  const pathname = usePathname();
  const caminhoRef = useRef(pathname);
  caminhoRef.current = pathname;
  const pendenteRef = useRef(false);

  useEffect(() => {
    const carregado = bundleAtual();
    if (!carregado) return; // `expo start` (dev): sem bundle com hash, nada a comparar

    let vivo = true;
    const tentarRecarregar = () => {
      if (!pendenteRef.current) return;
      if (String(caminhoRef.current ?? "").includes("reconhecimento")) return;
      console.log("[Atualizar web] versão nova publicada — recarregando.");
      window.location.reload();
    };
    const consultar = async () => {
      const publicado = await bundlePublicado();
      if (!vivo || !publicado) return;
      if (publicado !== carregado) {
        pendenteRef.current = true;
        tentarRecarregar();
      }
    };

    consultar();
    const intervalo = setInterval(consultar, INTERVALO_MS);
    const pendente = setInterval(tentarRecarregar, RECHECAR_PENDENTE_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") consultar();
    });
    return () => {
      vivo = false;
      clearInterval(intervalo);
      clearInterval(pendente);
      sub.remove();
    };
  }, []);

  return null;
}
