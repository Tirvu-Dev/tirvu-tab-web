import * as FileSystem from "expo-file-system/legacy";
import Api from "./Api";
import { TC } from "@/utils/i18n";

/**
 * ── Foto e vídeo do checklist do terminal: arquivos no aparelho e envio ──────
 *
 * Os arquivos carimbados ficam em `documentDirectory/checklist_midia/` (não no cache: o
 * checklist pode ir para a fila offline e o sistema limparia o cache antes de a rede voltar).
 * São apagados quando a execução sai (ou quando a pessoa refaz, remove ou fecha sem enviar).
 *
 * O envio é em dois passos, como no app: cada arquivo sobe pelo `Tab/uploadChecklist`
 * (t-credentials → storage `Arquivos/<HASH>/CheckList/...`) e a URL devolvida vira a resposta
 * da pergunta no `Tab/salvarChecklist` — uma linha por arquivo em
 * `tab_adm_inspecoes_respostas.texto_resposta`, que o Visualizar e o PDF do TirvuAdm mostram.
 */

export const PASTA_MIDIA = `${FileSystem.documentDirectory ?? ""}checklist_midia/`;

export type TipoMidia = "foto" | "video" | "audio" | "assinatura";

/** Um arquivo respondido: o caminho local e, depois de subir, a URL no storage. */
export type MidiaResposta = {
  perguntaId: number;
  tipo: TipoMidia;
  uri: string;
  url?: string | null;
};

export const garantirPastaMidia = async (): Promise<void> => {
  try {
    const info = await FileSystem.getInfoAsync(PASTA_MIDIA);
    if (!info.exists) await FileSystem.makeDirectoryAsync(PASTA_MIDIA, { intermediates: true });
  } catch (e) {
    console.warn("[MidiaChecklist] pasta:", e);
  }
};

export const novoNomeMidia = (prefixo: string, ext: string): string =>
  `${PASTA_MIDIA}${prefixo}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;

/** Apaga arquivos locais (só os desta pasta: nunca mexe no que não é do checklist). */
export const apagarMidias = async (uris: (string | null | undefined)[]): Promise<void> => {
  for (const u of uris) {
    const uri = String(u ?? "");
    if (!uri.startsWith(PASTA_MIDIA)) continue;
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
};

/**
 * Arquivos órfãos (checklist que travou no meio, app morto): o que passou de 7 dias e não
 * está em `emUso` (os da fila offline). Barato e best-effort.
 */
export const limparMidiasAntigas = async (emUso: string[] = []): Promise<void> => {
  try {
    const info = await FileSystem.getInfoAsync(PASTA_MIDIA);
    if (!info.exists) return;
    const usados = new Set(emUso);
    const limite = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const nome of await FileSystem.readDirectoryAsync(PASTA_MIDIA)) {
      const uri = `${PASTA_MIDIA}${nome}`;
      if (usados.has(uri)) continue;
      const i = await FileSystem.getInfoAsync(uri);
      const quando = (i as any)?.modificationTime ? (i as any).modificationTime * 1000 : 0;
      if (quando && quando < limite) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  } catch {
    /* limpeza é conveniência */
  }
};

/** O payload do `salvarChecklist` com as URLs das mídias JÁ subidas como respostas. */
export function comRespostasDasMidias<P extends { respostas: { perguntaId: number; resposta: string }[] }>(
  payload: P,
  midias: MidiaResposta[],
): P {
  const daMidia = midias
    .filter((m) => !!m.url)
    .map((m) => ({ perguntaId: m.perguntaId, resposta: String(m.url) }));
  if (!daMidia.length) return payload;
  const ids = new Set(daMidia.map((m) => m.perguntaId));
  return {
    ...payload,
    respostas: [...(payload.respostas ?? []).filter((r) => !ids.has(r.perguntaId)), ...daMidia],
  };
}

export type ResultadoSubida =
  | { ok: true; midias: MidiaResposta[] }
  /** Rede/servidor fora: guardar tudo e tentar depois. */
  | { ok: false; offline: true; midias: MidiaResposta[]; erro?: string }
  /** Recusado (arquivo inválido, pergunta errada...): reenviar não muda nada. */
  | { ok: false; offline: false; midias: MidiaResposta[]; erro: string };

/**
 * Sobe as mídias que ainda não têm URL. Devolve a lista com as URLs preenchidas (as já
 * subidas numa tentativa anterior não sobem de novo). Para no primeiro "offline".
 * `aoProgresso(i, total)` é chamado antes de cada arquivo.
 */
export async function subirMidias(
  contexto: {
    hash: string;
    idTab: number;
    tab: string;
    checklistId: number;
    idColaborador: number;
  },
  midias: MidiaResposta[],
  aoProgresso?: (atual: number, total: number) => void,
): Promise<ResultadoSubida> {
  const saida = midias.map((m) => ({ ...m }));
  const pendentes = saida.filter((m) => !m.url);
  let n = 0;
  for (const m of pendentes) {
    n += 1;
    aoProgresso?.(n, pendentes.length);
    const existe = await FileSystem.getInfoAsync(m.uri).catch(() => ({ exists: false }) as any);
    if (!existe?.exists) {
      return { ok: false, offline: false, midias: saida, erro: TC("Arquivo da foto/vídeo não está mais no coletor.") };
    }
    const r = await Api.terminal.uploadChecklist({ ...contexto, perguntaId: m.perguntaId, uri: m.uri, tipo: m.tipo });
    if (r.success && r.done?.url) {
      m.url = String(r.done.url);
      continue;
    }
    if (r.offline) return { ok: false, offline: true, midias: saida, erro: r.erros?.[0] };
    return { ok: false, offline: false, midias: saida, erro: r.erros?.[0] ?? TC("Arquivo recusado pelo servidor.") };
  }
  return { ok: true, midias: saida };
}
