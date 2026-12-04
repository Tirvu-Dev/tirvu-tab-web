/**
 * Chaves do AsyncStorage do coletor. Centralizadas aqui para que o `sair()`
 * (desvincular o dispositivo) saiba exatamente o que apagar — e o que PRESERVAR.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

/** Sessão do coletor (TirvuID validado + TirvuTab vinculado). */
export { TAB_SESSION_STORAGE_KEY } from "@/services/Api";

/** Carrossel de apresentação já foi visto. */
export const INTRO_SEEN_KEY = "@tirvutab:intro-seen";

/** Usuário concluiu a tela de permissões (câmera + localização). */
export const PERMISSIONS_COMPLETED_KEY = "@tirvutab:permissions-completed";

/** Última vez (ms) que a galeria de biometrias foi sincronizada com o servidor. */
export const GALERIA_SYNC_KEY = "@tirvutab:galeria-sync";

/**
 * Última resposta do `Tab/versaoApp` (versão publicada + obrigatórias). Vale para
 * o aparelho, não para o vínculo: o `sair()` não a apaga.
 */
export const VERSAO_APP_KEY = "@tirvutab:versao-app";

export async function marcarPermissoesConcluidas(): Promise<void> {
  await AsyncStorage.setItem(PERMISSIONS_COMPLETED_KEY, "true");
}

export async function lerUltimaSyncGaleria(): Promise<number> {
  const raw = await AsyncStorage.getItem(GALERIA_SYNC_KEY);
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export async function gravarUltimaSyncGaleria(quando = Date.now()): Promise<void> {
  await AsyncStorage.setItem(GALERIA_SYNC_KEY, String(quando));
}
