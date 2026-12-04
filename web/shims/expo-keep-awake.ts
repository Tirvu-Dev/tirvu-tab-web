/**
 * `expo-keep-awake` no navegador: Screen Wake Lock, mantido.
 *
 * O pacote web pede a trava uma vez. O navegador a solta sempre que a aba fica oculta (e às vezes
 * recusa o pedido sem gesto do usuário), e num coletor de parede a tela não pode apagar. Aqui a
 * trava é pedida de novo quando a aba volta ao primeiro plano e no próximo toque, e a recusa
 * não vira erro não tratado.
 */
import { useEffect } from "react";

const donos = new Set<string>();
let trava: any = null;
let ouvindo = false;

async function pedir() {
  if (!donos.size || trava || typeof document === "undefined" || document.visibilityState !== "visible") return;
  try {
    trava = await (navigator as any).wakeLock?.request("screen");
    trava?.addEventListener?.("release", () => {
      trava = null;
    });
  } catch {
    trava = null; // sem gesto/aba oculta: tenta de novo na volta ou no próximo toque
  }
}

function ouvir() {
  if (ouvindo || typeof document === "undefined") return;
  ouvindo = true;
  document.addEventListener("visibilitychange", () => void pedir());
  for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => void pedir(), { passive: true });
}

export const ExpoKeepAwakeTag = "ExpoKeepAwakeDefaultTag";

export async function isAvailableAsync(): Promise<boolean> {
  return typeof navigator !== "undefined" && "wakeLock" in navigator;
}

export async function activateKeepAwakeAsync(tag: string = ExpoKeepAwakeTag): Promise<void> {
  donos.add(tag);
  ouvir();
  await pedir();
}

export function activateKeepAwake(tag: string = ExpoKeepAwakeTag): Promise<void> {
  return activateKeepAwakeAsync(tag);
}

export async function deactivateKeepAwake(tag: string = ExpoKeepAwakeTag): Promise<void> {
  donos.delete(tag);
  if (!donos.size && trava) {
    const t = trava;
    trava = null;
    await t.release?.().catch?.(() => {});
  }
}

export function useKeepAwake(tag?: string, _opcoes?: unknown): void {
  useEffect(() => {
    const t = tag ?? `${ExpoKeepAwakeTag}-${Math.random().toString(36).slice(2)}`;
    void activateKeepAwakeAsync(t);
    return () => void deactivateKeepAwake(t);
  }, [tag]);
}

export function addListener() {
  return { remove() {} };
}
