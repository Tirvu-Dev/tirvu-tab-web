/**
 * IndexedDB mínimo para os substitutos web (AsyncStorage e expo-file-system). Uma base por uso,
 * um object store "itens" (chave → valor), operações em transação curta. Sem dependências.
 *
 * Erros de quota/bloqueio sobem como exceção — os serviços do app já tratam falha de disco
 * (é o mesmo contrato do AsyncStorage/FileSystem nativos).
 */
const STORE = "itens";
const abertas = new Map<string, Promise<IDBDatabase>>();

function abrir(nome: string): Promise<IDBDatabase> {
  let p = abertas.get(nome);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const req = indexedDB.open(nome, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        // Outra aba atualizou a base: fecha e reabre na próxima operação.
        db.onversionchange = () => {
          db.close();
          abertas.delete(nome);
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error(`IndexedDB ${nome} bloqueado`));
    });
    abertas.set(nome, p);
    p.catch(() => abertas.delete(nome));
  }
  return p;
}

const promessa = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const fim = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("transação abortada"));
  });

export type Base = {
  get<T = unknown>(chave: string): Promise<T | undefined>;
  getMuitos<T = unknown>(chaves: string[]): Promise<(T | undefined)[]>;
  set(chave: string, valor: unknown): Promise<void>;
  setMuitos(pares: [string, unknown][]): Promise<void>;
  del(chaves: string | string[]): Promise<void>;
  chaves(): Promise<string[]>;
  limpar(): Promise<void>;
};

export function base(nome: string): Base {
  const tx = async (modo: IDBTransactionMode) =>
    (await abrir(nome)).transaction(STORE, modo);

  return {
    async get(chave) {
      const t = await tx("readonly");
      return promessa(t.objectStore(STORE).get(chave)) as Promise<any>;
    },
    async getMuitos(chaves) {
      const t = await tx("readonly");
      const store = t.objectStore(STORE);
      return Promise.all(chaves.map((c) => promessa(store.get(c)))) as Promise<any>;
    },
    async set(chave, valor) {
      const t = await tx("readwrite");
      t.objectStore(STORE).put(valor, chave);
      await fim(t);
    },
    async setMuitos(pares) {
      if (!pares.length) return;
      const t = await tx("readwrite");
      const store = t.objectStore(STORE);
      for (const [c, v] of pares) store.put(v, c);
      await fim(t);
    },
    async del(chaves) {
      const lista = Array.isArray(chaves) ? chaves : [chaves];
      if (!lista.length) return;
      const t = await tx("readwrite");
      const store = t.objectStore(STORE);
      for (const c of lista) store.delete(c);
      await fim(t);
    },
    async chaves() {
      const t = await tx("readonly");
      return (await promessa(t.objectStore(STORE).getAllKeys())).map(String);
    },
    async limpar() {
      const t = await tx("readwrite");
      t.objectStore(STORE).clear();
      await fim(t);
    },
  };
}

/** Pede ao navegador para não apagar o armazenamento sob pressão de espaço (coletor de parede). */
export function pedirArmazenamentoPersistente(): void {
  try {
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    /* navegador sem StorageManager */
  }
}
