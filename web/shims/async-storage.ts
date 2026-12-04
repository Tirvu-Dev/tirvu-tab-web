/**
 * `@react-native-async-storage/async-storage` no navegador, em IndexedDB.
 *
 * O pacote já tem versão web, mas sobre localStorage (~5 MB por origem): a fila offline e o
 * espelho de batidas de um posto movimentado passam disso, e estourar a quota do localStorage
 * perde a escrita. Aqui a mesma API (a parte que o app usa e o resto do contrato público), com
 * valores em string como no nativo.
 *
 * Na primeira abertura, o que houver no localStorage deste domínio com o mesmo nome de chave é
 * migrado (útil se algum build anterior usou o AsyncStorage padrão).
 */
import { base, pedirArmazenamentoPersistente } from "./idb";

const kv = base("tirvutab-async-storage");
pedirArmazenamentoPersistente();

type Callback<T = unknown> = (erro?: Error | null, resultado?: T) => void;

const comCallback = async <T>(p: Promise<T>, cb?: Callback<T>): Promise<T> => {
  try {
    const r = await p;
    cb?.(null, r);
    return r;
  } catch (e) {
    cb?.(e as Error);
    throw e;
  }
};

const texto = (v: unknown): string | null => (v == null ? null : String(v));

const mesclar = (a: any, b: any): any => {
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const r: any = { ...a };
    for (const k of Object.keys(b)) r[k] = mesclar(a[k], b[k]);
    return r;
  }
  return b;
};

const AsyncStorage = {
  getItem: (chave: string, cb?: Callback<string | null>) =>
    comCallback(kv.get<string>(chave).then(texto), cb),

  setItem: (chave: string, valor: string, cb?: Callback<void>) =>
    comCallback(kv.set(chave, String(valor)), cb),

  removeItem: (chave: string, cb?: Callback<void>) => comCallback(kv.del(chave), cb),

  mergeItem: (chave: string, valor: string, cb?: Callback<void>) =>
    comCallback(
      (async () => {
        const atual = await kv.get<string>(chave);
        const novo = atual ? JSON.stringify(mesclar(JSON.parse(atual), JSON.parse(valor))) : valor;
        await kv.set(chave, novo);
      })(),
      cb,
    ),

  clear: (cb?: Callback<void>) => comCallback(kv.limpar(), cb),

  getAllKeys: (cb?: Callback<readonly string[]>) => comCallback(kv.chaves(), cb),

  multiGet: (chaves: readonly string[], cb?: Callback<readonly [string, string | null][]>) =>
    comCallback(
      kv.getMuitos<string>([...chaves]).then((vs) => chaves.map((c, i) => [c, texto(vs[i])] as [string, string | null])),
      cb,
    ),

  multiSet: (pares: readonly (readonly [string, string])[], cb?: Callback<void>) =>
    comCallback(kv.setMuitos(pares.map(([c, v]) => [c, String(v)])), cb),

  multiRemove: (chaves: readonly string[], cb?: Callback<void>) => comCallback(kv.del([...chaves]), cb),

  multiMerge: (pares: readonly (readonly [string, string])[], cb?: Callback<void>) =>
    comCallback(
      (async () => {
        for (const [c, v] of pares) await AsyncStorage.mergeItem(c, v);
      })(),
      cb,
    ),

  flushGetRequests: () => {},
};

/** Migração única do localStorage (chaves que ainda não existem no IndexedDB). */
(async () => {
  try {
    if (typeof localStorage === "undefined" || localStorage.getItem("__tirvutab_migrado_idb")) return;
    const existentes = new Set(await kv.chaves());
    const pares: [string, string][] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const c = localStorage.key(i);
      if (c && !c.startsWith("__") && !existentes.has(c)) pares.push([c, localStorage.getItem(c) ?? ""]);
    }
    await kv.setMuitos(pares);
    localStorage.setItem("__tirvutab_migrado_idb", "1");
  } catch {
    /* sem localStorage (modo privado): nada a migrar */
  }
})();

export function useAsyncStorage(chave: string) {
  return {
    getItem: (cb?: Callback<string | null>) => AsyncStorage.getItem(chave, cb),
    setItem: (v: string, cb?: Callback<void>) => AsyncStorage.setItem(chave, v, cb),
    mergeItem: (v: string, cb?: Callback<void>) => AsyncStorage.mergeItem(chave, v, cb),
    removeItem: (cb?: Callback<void>) => AsyncStorage.removeItem(chave, cb),
  };
}

export default AsyncStorage;
