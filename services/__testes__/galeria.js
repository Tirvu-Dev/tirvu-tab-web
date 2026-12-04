/**
 * A galeria facial põe o rosto no NOME CERTO? Roda `FaceIndice.ts`, `FaceGaleria.ts`,
 * `FaceMatcher.ts` e `FileStorage.ts` de verdade, transpilados pelo `typescript` do
 * projeto. O que é nativo ou de rede (motor facial, Api, expo-file-system, relógio dos
 * timers) é substituído por dublês controláveis — é isso que deixa reproduzir, de forma
 * determinística, as corridas que em campo punham o rosto de A no nome de B:
 *
 *  I · FORMATO DO ÍNDICE — cada linha carrega o dono por IDENTIDADE; export/import com
 *      carimbo; arquivo da versão 1 recusado; linha de outra geração não vale.
 *  R · CORRIDA DO REPROCESSAMENTO — uma sincronização que insere alguém na ordem por
 *      nome termina no meio do download da foto de Bruno. Antes, a foto ia para a
 *      posição velha (que passou a ser da vizinha Ana) como ÂNCORA dela.
 *  D · DISCO — par JSON + binário com o mesmo carimbo, rename, carga uma vez só, par
 *      desalinhado ou de formato antigo descartado e carga cheia pedida.
 *  M · MATCHER — desalinhamento vira recusa (nunca nome errado); troca de galeria no
 *      meio da tentativa zera a evidência.
 *  C · CADASTRO — `jaExistia` não vira âncora (e a face existente chega pela
 *      sincronização que o cadastro dispara); troca de foto offline não apaga as
 *      âncoras do servidor; `conferir1a1`; cadastro offline sem fiscal só com a
 *      galeria conferida; `desvincular` repassa `continuaNoLocal`.
 *  U · EM USO — gravação e calibração esperam a tela de reconhecimento fechar; a
 *      calibração PAUSA (não desiste) e sobrevive a mutações do índice; a montagem
 *      de uma galeria nova espera a câmera fechar.
 *  V · VÍNCULO E MIGRAÇÃO — cache de outro vínculo recusado; cache do formato 1
 *      migrado só com as âncoras provadas e marcado para cura; calibração gravada
 *      vale desde a abertura.
 *  K · CARGA EM LOTES — a cura pede o manifesto e baixa em lotes; uma tentativa
 *      que cai no meio é retomada de onde parou.
 *  Y · SINCRONIZAÇÃO ENCADEADA — a chamada com outra em curso ganha uma rodada
 *      seguinte, em vez de voltar `false` com a lista velha.
 *
 * Como suíte do `executar.js` ela é síncrona: roda a parte assíncrona num processo filho
 * (este mesmo arquivo como `main`) e devolve o número de falhas dele.
 */
const path = require("path");

if (require.main !== module) {
  const { spawnSync } = require("child_process");
  module.exports = function suite() {
    const r = spawnSync(process.execPath, [__filename], { stdio: "inherit" });
    if (r.status == null) {
      console.log("  FALHA a suíte da galeria não terminou (sinal " + r.signal + ")");
      return 1;
    }
    return r.status;
  };
  return;
}

// ═══ Daqui para baixo: o processo filho ══════════════════════════════════════════

const fs = require("fs");
const os = require("os");
const Module = require("module");

const AQUI = __dirname;
const TIRVUTAB = path.resolve(AQUI, "..", "..");
const ts = require(path.join(TIRVUTAB, "node_modules", "typescript"));

const realSetTimeout = global.setTimeout;
const escrever = (s) => process.stdout.write(s + "\n");

// Os módulos falam muito no console; o placar é quem fala aqui. Os logs ficam guardados
// para os testes que conferem o aviso ALTO de desalinhamento.
const logs = [];
const DEPURAR = !!process.env.GALERIA_DEBUG;
for (const nivel of ["log", "info", "warn", "error"]) {
  console[nivel] = (...args) => {
    const linha = `[${nivel}] ${args.map(String).join(" ")}`;
    logs.push(linha);
    if (DEPURAR) process.stdout.write(`        ${linha}\n`);
  };
}

// ── Placar (o de comum.js escreve pelo console, que aqui está capturado) ─────────
const placar = { total: 0, falhas: 0 };
const chk = (nome, obtido, esperado) => {
  placar.total++;
  const ok = String(obtido) === String(esperado);
  if (!ok) placar.falhas++;
  escrever(`  ${ok ? "ok  " : "FALHA"} ${nome}`);
  if (!ok) escrever(`        esperado: ${esperado}\n        obtido:   ${obtido}`);
};
const secao = (t) => escrever(`  ·    ${t}`);

// ── Relógio falso para setTimeout (a manutenção espera 8 s, o reprocesso 40 ms) ──
const relogio = { agora: 0, fila: [], seq: 0 };
global.setTimeout = (fn, ms = 0, ...args) => {
  const id = ++relogio.seq;
  relogio.fila.push({ id, quando: relogio.agora + Math.max(0, Number(ms) || 0), fn: () => fn(...args) });
  return id;
};
global.clearTimeout = (id) => {
  relogio.fila = relogio.fila.filter((t) => t.id !== id);
};
const drenar = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
const avancar = async (ms) => {
  const alvo = relogio.agora + ms;
  for (;;) {
    await drenar();
    relogio.fila.sort((a, b) => a.quando - b.quando || a.id - b.id);
    const t = relogio.fila[0];
    if (!t || t.quando > alvo) break;
    relogio.fila.shift();
    relogio.agora = t.quando;
    t.fn();
  }
  relogio.agora = alvo;
  await drenar();
};

// ── Vetores: pessoas em eixos ortogonais (distância √2 ≈ 1,41 entre pessoas) ────
const DIM = 8;
const unit = (v) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return Float32Array.from(v.map((x) => x / n));
};
const eixo = (i, ruido = 0, j = 7) => {
  const v = new Array(DIM).fill(0);
  v[i] = 1;
  v[j] += ruido;
  return unit(v);
};
const mistura = (pares) => {
  const v = new Array(DIM).fill(0);
  for (const [i, peso] of pares) v[i] += peso;
  return unit(v);
};
const ser = (v) => `v10:${Array.from(v).join(",")}`;

// ── Estado dos dublês ─────────────────────────────────────────────────────────
const H = (global.__galeria = {
  fs: new Map(),
  dirs: new Set(),
  escritas: [],
  leituras: [],
  servidor: { versao: "v1", lista: [], manifesto: false },
  chamadasLista: [],
  portoes: new Map(),
  vetorDaFoto: new Map(),
  offline: false,
  respostaCadastro: null,
  descritoresDevolvidos: [],
  tetos: [],
  aoListar: null,
  lotesAteFalhar: -1,
  chamadasDescritores: [],
  continuaNoLocal: undefined,
});

const criarPortao = (idFoto) => {
  let abrir;
  const promessa = new Promise((r) => (abrir = r));
  H.portoes.set(idFoto, { promessa });
  return {
    abrir: () => {
      H.portoes.delete(idFoto);
      abrir();
    },
  };
};

// Caminho REAL: no macOS o tmpdir é um symlink, e o `require.cache` é indexado pelo
// caminho resolvido — sem isto "reabrir o app" reusaria o mesmo módulo.
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "galeria-facial-")));

fs.writeFileSync(
  path.join(TMP, "mock_fs.js"),
  `const H = global.__galeria;
module.exports = {
  documentDirectory: "file:///doc/",
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64", UTF8: "utf8" },
  async getInfoAsync(p) {
    return { exists: H.fs.has(p) || H.dirs.has(p) };
  },
  async makeDirectoryAsync(p) { H.dirs.add(p); },
  async writeAsStringAsync(p, c) { H.fs.set(p, String(c)); H.escritas.push(p); },
  async readAsStringAsync(p) {
    if (!H.fs.has(p)) throw new Error("ENOENT " + p);
    H.leituras.push(p);
    return H.fs.get(p);
  },
  async moveAsync({ from, to }) {
    if (!H.fs.has(from)) throw new Error("ENOENT " + from);
    H.fs.set(to, H.fs.get(from));
    H.fs.delete(from);
    H.escritas.push(to);
  },
  async deleteAsync(p) { H.fs.delete(p); },
  async downloadAsync(url, destino) {
    const id = Number(String(url).split("/").pop());
    const portao = H.portoes.get(id);
    if (portao) await portao.promessa;
    H.fs.set(destino, "jpeg");
    return { status: 200, uri: destino };
  },
};`,
);

fs.writeFileSync(
  path.join(TMP, "FaceEngine.js"),
  `const H = global.__galeria;
const DIM = ${DIM};
// Espelho dos limiares do perfil ArcFace (services/FaceEngine.ts) — os testes não
// dependem de afinação, só de "mesma pessoa ≈ 0,1" e "outra pessoa ≈ 1,41".
const FaceLimiares = { DIST_MAXIMA: 1.1, DIST_ACEITE_DIRETO: 0.9, MARGEM_2O_LUGAR: 0.2,
  RAZAO_MAXIMA: 0.93, DIST_MAXIMA_1A1: 1.2, LIMITE_CONFLITO_GALERIA: 0.85, CADASTRO_DIST_COLISAO: 0.85 };
const FaceConfig = { CICLOS_PARA_ACEITAR: 2, MAX_CICLOS: 6, DIST_MAXIMA_ENTRE_CICLOS: 0.95,
  MAX_DESCRITORES_POR_PESSOA: 5, MARGEM_TEMPLATE_ADAPTATIVO: 0.24 };
const FaceEngine = {
  dimensao: () => DIM,
  serializar: (v) => "v10:" + Array.from(v).join(","),
  desserializar: (t) => {
    const m = /^v10:(.*)$/.exec(String(t || ""));
    if (!m) return null;
    const v = Float32Array.from(m[1].split(",").map(Number));
    return v.length === DIM ? v : null;
  },
  distancia: (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s); },
  suporteNativo: () => ({ reconhecimento: true }),
  descritorDeArquivo: async (arquivo) => {
    const id = Number(/bio_(\\d+)\\.jpg/.exec(arquivo)?.[1]);
    const v = H.vetorDaFoto.get(id);
    return v ? { descritor: v } : null;
  },
  adotarTetoAdaptativo: (p5, p90) => { H.tetos.push([p5 == null ? null : Number(p5), p90 == null ? null : Number(p90)]); },
};
module.exports = { FaceLimiares, FaceConfig, FaceEngine, VERSAO_DESCRITOR: 10 };`,
);

fs.writeFileSync(
  path.join(TMP, "Api.js"),
  `const H = global.__galeria;
const copia = (x) => JSON.parse(JSON.stringify(x));
const responderLista = (versao, semDescritores) => {
  if (H.offline) return { success: false, offline: true, erros: ["offline"] };
  if (versao && versao === H.servidor.versao) {
    return { success: true, done: { semMudanca: true, versao } };
  }
  const lista = copia(H.servidor.lista);
  if (semDescritores && H.servidor.manifesto) {
    for (const p of lista) for (const f of p.fotos) delete f.descritor;
    return { success: true, done: { versao: H.servidor.versao, manifesto: true, biometrias: lista } };
  }
  return { success: true, done: { versao: H.servidor.versao, biometrias: lista } };
};
const Api = {
  tab: {
    async listarBiometrias(hash, idTab, versao, semDescritores) {
      H.chamadasLista.push({ versao, semDescritores });
      const r = responderLista(versao, semDescritores);
      // Algo muda no servidor DEPOIS desta resposta (um vínculo criado agora).
      if (H.aoListar) H.aoListar();
      return r;
    },
    async descritoresFaciais(hash, idTab, ids) {
      H.chamadasDescritores.push(ids.length);
      if (H.lotesAteFalhar === 0) {
        H.lotesAteFalhar = -1;
        return { success: false, erros: ["timeout"] };
      }
      if (H.lotesAteFalhar > 0) H.lotesAteFalhar--;
      const descritores = {};
      for (const p of H.servidor.lista) for (const f of p.fotos) {
        if (ids.includes(f.id_adm_colaborador_facial) && f.descritor) descritores[f.id_adm_colaborador_facial] = f.descritor;
      }
      return { success: true, done: { descritores } };
    },
    async cadastrarFace(payload) {
      if (H.offline) return { success: false, offline: true, erros: ["offline"] };
      const r = H.respostaCadastro;
      return typeof r === "function" ? r(payload) : r;
    },
    async desvincularFace() {
      return { success: true, done: { removidos: 1, ...(H.continuaNoLocal === undefined ? {} : { continuaNoLocal: H.continuaNoLocal }) } };
    },
    async listarColaboradores() { return { success: true, done: { colaboradores: [] } }; },
  },
  facial: {
    urlFoto: (id) => "https://servidor/foto/" + id,
    async atualizarDescritor(id, texto) { H.descritoresDevolvidos.push(id); return { success: true }; },
  },
};
module.exports = { __esModule: true, default: Api };`,
);

fs.writeFileSync(
  path.join(TMP, "mock_env.js"),
  `module.exports = { Environment: { IMAGES_BASE: "" } };`,
);
fs.writeFileSync(path.join(TMP, "mock_rn.js"), `module.exports = { Platform: { OS: "android" } };`);
// i18n (utils/i18n.ts): no teste vale o português — T aplica as variáveis, TC/TM devolvem o valor.
fs.writeFileSync(
  path.join(TMP, "mock_i18n.js"),
  `const aplicar = (k, v) => v ? k.replace(/\\{(\\w+)\\}/g, (m, n) => (Object.prototype.hasOwnProperty.call(v, n) ? String(v[n]) : m)) : k;
module.exports = { T: aplicar, TC: (k) => k, TM: (k) => k, TJ: (k) => k };`,
);

const APELIDOS = {
  "expo-file-system/legacy": path.join(TMP, "mock_fs.js"),
  "@/utils/Environment": path.join(TMP, "mock_env.js"),
  "@/utils/i18n": path.join(TMP, "mock_i18n.js"),
  "react-native": path.join(TMP, "mock_rn.js"),
};
const resolverOriginal = Module._resolveFilename;
Module._resolveFilename = function (pedido, ...resto) {
  if (APELIDOS[pedido]) return APELIDOS[pedido];
  return resolverOriginal.call(this, pedido, ...resto);
};

for (const nome of ["FaceIndice", "FaceGaleria", "FaceMatcher", "FileStorage"]) {
  const fonte = fs.readFileSync(path.join(TIRVUTAB, "services", `${nome}.ts`), "utf8");
  const js = ts.transpileModule(fonte, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: `${nome}.ts`,
  }).outputText;
  fs.writeFileSync(path.join(TMP, `${nome}.js`), js);
}

/**
 * Carrega os módulos como num processo NOVO (o disco dublê continua o mesmo): é assim
 * que se testa a abertura do app depois de uma gravação.
 */
const abrirApp = () => {
  for (const nome of ["FaceIndice", "FaceGaleria", "FaceMatcher", "FileStorage"]) {
    delete require.cache[path.join(TMP, `${nome}.js`)];
  }
  relogio.fila = []; // timers do "processo" anterior morrem com ele
  const { IndiceFacial } = require(path.join(TMP, "FaceIndice.js"));
  const { FaceGaleria } = require(path.join(TMP, "FaceGaleria.js"));
  const { AcumuladorEvidencia } = require(path.join(TMP, "FaceMatcher.js"));
  return { IndiceFacial, FaceGaleria, AcumuladorEvidencia };
};

// ── Pessoas do posto (ordem por NOME, como o servidor manda) ───────────────────
const V = {
  aaron: eixo(0),
  ana: eixo(1),
  bruno: eixo(2),
  carla: eixo(3),
  davi: eixo(4),
  eva: eixo(5),
};
const registro = (id, nome, fotos) => ({
  id_adm_colaborador: id,
  nome,
  cpf: String(id).padStart(11, "0"),
  id_adm_cliente: 1,
  id_adm_empresa: 1,
  registra_ponto: "S",
  registra_almoco: null,
  fotos,
});
const foto = (id, vetor) => ({
  id_adm_colaborador_facial: id,
  ...(vetor ? { descritor: ser(vetor) } : {}),
  hash: `h${id}`,
});
const ANA = () => registro(1, "Ana", [foto(101, V.ana)]);
const BRUNO_PENDENTE = () => registro(2, "Bruno", [foto(201, null)]);
const BRUNO = () => registro(2, "Bruno", [foto(201, V.bruno)]);
const CARLA = () => registro(3, "Carla", [foto(301, V.carla)]);
const AARON = () => registro(9, "Aaron", [foto(901, V.aaron)]);

/** Toda linha vale, é de quem a posição diz, e toda âncora está nas fotos do dono. */
const conferirInvariantes = (G) => {
  const idx = G.indice;
  const problemas = [];
  for (let l = 0; l < idx.linhas; l++) {
    const dono = G.pessoas[idx.donoDaLinha(l)];
    const idFoto = idx.fotoDaLinha(l);
    if (!idx.linhaValida(l)) problemas.push(`linha ${l} inválida`);
    if (!dono || dono.id_adm_colaborador !== idx.colaboradorDaLinha(l)) {
      problemas.push(`linha ${l}: foto ${idFoto} do colaborador ${idx.colaboradorDaLinha(l)} na posição de ${dono?.nome}`);
    }
    if (idFoto > 0 && dono && !dono.fotos.includes(idFoto)) {
      problemas.push(`linha ${l}: âncora ${idFoto} fora das fotos de ${dono.nome}`);
    }
  }
  return problemas.length ? problemas.join("; ") : "ok";
};

/** Quem a galeria reconhece para um rosto (dois ciclos do mesmo descritor). */
const reconhecer = (Acumulador, vetor) => {
  const a = new Acumulador();
  a.registrar(vetor);
  const v = a.registrar(vetor);
  return v.acao === "aceitar" ? v.decisao.pessoa.nome : `recusa:${v.acao === "desistir" ? v.decisao.motivo : "continuar"}`;
};

const linhasDaFoto = (G, idFoto) => {
  const r = [];
  for (let l = 0; l < G.indice.linhas; l++) {
    if (G.indice.fotoDaLinha(l) === idFoto) r.push(G.pessoas[G.indice.donoDaLinha(l)]?.nome);
  }
  return r.join(",");
};

// Vetores "aleatórios" reprodutíveis (galerias maiores que os eixos do DIM).
let semente = 42;
const aleatorio = () => {
  semente = (semente * 1103515245 + 12345) % 2147483648;
  return semente / 2147483648;
};
const vetorAleatorio = () => unit(Array.from({ length: DIM }, () => aleatorio() * 2 - 1));

/** Um índice do FORMATO 1 (sem dono por identidade), como o app antigo gravava. */
const binarioV1 = (linhas) => {
  const n = linhas.length;
  const bytes = new Uint8Array(16 + n * DIM + n * 12);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 0x54495856, true);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, DIM, true);
  dv.setUint32(12, n, true);
  linhas.forEach(({ dono, idFoto, vetor }, l) => {
    const maximo = Math.max(...Array.from(vetor, Math.abs));
    const escala = maximo / 127;
    for (let i = 0; i < DIM; i++) dv.setInt8(16 + l * DIM + i, Math.round(vetor[i] / escala));
    dv.setFloat32(16 + n * DIM + l * 4, escala, true);
    dv.setInt32(16 + n * DIM + n * 4 + l * 4, dono, true);
    dv.setInt32(16 + n * DIM + n * 8 + l * 4, idFoto, true);
  });
  return Buffer.from(bytes).toString("base64");
};

const cabecalhoCarimbo = (base64) => {
  const bytes = Buffer.from(base64, "base64");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(16, true);
};
const JSON_GALERIA = "file:///doc/tirvutab_data/face_galeria.json";
/** O vínculo da sessão dos testes: dispositivo 10, tenant "h". */
const VINC = { idTab: 10, hash: "h" };
const BIN_INDICE = "file:///doc/face_indice.bin";

async function principal() {
  escrever("\n═══ Galeria facial: o rosto no nome certo ═══");

  // ════ I · FORMATO DO ÍNDICE ════════════════════════════════════════════════
  {
    const { IndiceFacial } = abrirApp();
    for (const dim of [8, 3]) {
      const idx = new IndiceFacial(dim);
      idx.vincularDonos([11, 22, 33]);
      const v = (i) => {
        const a = new Array(dim).fill(0.1);
        a[i % dim] = 1;
        return unit(a);
      };
      idx.adicionar(v(0), 0, 101, 11);
      idx.adicionar(v(1), 1, 201, 22);
      idx.adicionar(v(2), 2, -1, 33);
      idx.adicionar(v(1), 1, 0, 22);
      const bytes = idx.exportar(1234567890123);
      // Força deslocamento desalinhado no buffer, como um subarray do base64 decodificado.
      const torto = new Uint8Array(bytes.length + 1);
      torto.set(bytes, 1);
      const lido = IndiceFacial.importar(torto.subarray(1), dim);
      const iguais =
        !!lido &&
        lido.indice.linhas === 4 &&
        [0, 1, 2, 3].every(
          (l) =>
            lido.indice.donoDaLinha(l) === idx.donoDaLinha(l) &&
            lido.indice.fotoDaLinha(l) === idx.fotoDaLinha(l) &&
            lido.indice.colaboradorDaLinha(l) === idx.colaboradorDaLinha(l),
        );
      chk(`I1 export/import (dim ${dim}) preserva dono, foto e COLABORADOR de cada linha`, iguais, true);
      chk(`I2 carimbo volta do cabeçalho (dim ${dim})`, lido && lido.carimbo, 1234567890123);
      chk(`I3 índice importado nasce SEM vínculo: nenhuma linha vale até conferir`, lido && lido.indice.buscar(v(0)).melhor, -1);
      chk(`I4 vinculado à mesma lista, nenhuma divergência`, lido && lido.indice.vincularDonos([11, 22, 33]), 0);
    }

    // Arquivo da versão 1 (cabeçalho de 16 bytes, sem dono por identidade).
    const v1 = new Uint8Array(16 + 8 + 12);
    const dv = new DataView(v1.buffer);
    dv.setUint32(0, 0x54495856, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, 8, true);
    dv.setUint32(12, 1, true);
    chk("I5 índice do formato 1 é RECUSADO (não prova de quem é cada linha)", IndiceFacial.importar(v1, 8), null);

    // A assinatura em campo: alguém entra no começo da lista por nome e todo mundo
    // desloca uma posição. Com o dono só por posição, o rosto de Ana virava "Aaron".
    const idx = new IndiceFacial(DIM);
    idx.vincularDonos([1, 2, 3]); // Ana, Bruno, Carla
    idx.adicionar(V.ana, 0, 101, 1);
    idx.adicionar(V.bruno, 1, 201, 2);
    idx.adicionar(V.carla, 2, 301, 3);
    const divergentes = idx.vincularDonos([9, 1, 2, 3]); // Aaron entrou na frente
    chk("I6 lista deslocada sob o índice velho: as 3 linhas divergem", divergentes, 3);
    chk("I7 e NENHUMA vale na busca (vira recusa, nunca o vizinho alfabético)", idx.buscar(V.ana).melhor, -1);
    chk("I8 adicionar com a posição de outra geração é recusado", idx.adicionar(V.bruno, 1, 201, 2), false);
    chk("I9 ... e com a posição certa entra", idx.adicionar(V.bruno, 2, 201, 2), true);
    const r = idx.buscar(V.bruno);
    chk("I10 a busca devolve posição E o id conferido do dono", `${r.melhor}|${r.idMelhor}`, "2|2");

    const cheio = new IndiceFacial(DIM);
    cheio.vincularDonos([1, 2, 3]);
    for (let k = 0; k < 7; k++) cheio.adicionar(eixo(k % 3, 0.1 * k), k % 3, 100 + k, (k % 3) + 1);
    const cont = cheio.contagemPorDono(3);
    chk("I11 contagem numa passada = contarDe de cada um", Array.from(cont).join(","), [0, 1, 2].map((d) => cheio.contarDe(d)).join(","));
    const total = cheio.vizinhoMaisProximoExceto(V.ana, 1);
    let parcial = { distancia: Infinity, dono: -1 };
    for (let i = 0; i < cheio.linhas; i += 2) {
      const p = cheio.vizinhoMaisProximoExceto(V.ana, 1, i, i + 2);
      if (p.distancia < parcial.distancia) parcial = p;
    }
    chk("I12 varredura em fatias = varredura inteira (calibração cedendo o processador)", `${parcial.dono}|${parcial.distancia.toFixed(6)}`, `${total.dono}|${total.distancia.toFixed(6)}`);

    // Migração do formato 1: só passa o que quem chama consegue provar.
    const v1bytes = Buffer.from(
      binarioV1([
        { dono: 0, idFoto: 101, vetor: V.ana },
        { dono: 0, idFoto: 201, vetor: V.bruno },
        { dono: 1, idFoto: -3, vetor: V.bruno },
      ]),
      "base64",
    );
    const migrado = IndiceFacial.migrarFormato1(new Uint8Array(v1bytes), DIM, (dono, idFoto) =>
      dono === 0 && idFoto === 101 ? 1 : 0,
    );
    chk("I13 migrarFormato1 mantém só a linha provada, com o id do dono gravado", `${migrado.lidas}|${migrado.indice.linhas}|${migrado.indice.fotoDaLinha(0)}|${migrado.indice.colaboradorDaLinha(0)}`, "3|1|101|1");
    migrado.indice.vincularDonos([1]);
    chk("I14 ... e o vetor migrado é o mesmo (bytes copiados, sem requantizar)", migrado.indice.buscar(V.ana).distanciaMelhor < 0.05, true);
    chk("I15 migrarFormato1 recusa o formato 2", IndiceFacial.migrarFormato1(idx.exportar(1), DIM, () => 1), null);
  }

  // ════ R · CORRIDA DO REPROCESSAMENTO ═══════════════════════════════════════
  {
    secao("R · uma sincronização desloca as posições no meio do download da foto de Bruno");
    H.fs.clear();
    H.chamadasLista.length = 0;
    const { FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO_PENDENTE(), CARLA()], manifesto: false };
    H.vetorDaFoto.set(201, V.bruno);

    const portao = criarPortao(201);
    await G.sincronizar(10, "h");
    await drenar();
    chk("R1 geração 1: Bruno espera o reprocessamento (sem biometria)", G.biometriasDe(2), 0);

    // Enquanto a foto de Bruno baixa, Aaron entra no posto: todos deslocam +1.
    H.servidor = { versao: "v2", lista: [AARON(), ANA(), BRUNO_PENDENTE(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    chk("R2 geração 2 publicada com Aaron na frente", G.pessoas.map((p) => p.nome).join(","), "Aaron,Ana,Bruno,Carla");

    portao.abrir();
    await avancar(2000);

    chk("R3 a foto de Bruno está SÓ sob Bruno (antes: âncora da vizinha Ana)", linhasDaFoto(G, 201), "Bruno");
    chk("R4 invariantes da galeria", conferirInvariantes(G), "ok");
    chk("R5 rosto de Bruno → Bruno", reconhecer(A, V.bruno), "Bruno");
    chk("R6 rosto de Ana → Ana", reconhecer(A, V.ana), "Ana");
    chk("R7 fila de pendentes zerada na geração nova", G.estado.pendentesDeDescritor, 0);
    chk(
      "R8 a execução velha foi interrompida sem gravar",
      logs.some((l) => l.includes("Reprocessamento INTERROMPIDO")),
      true,
    );

    // Templates aprendidos atravessam a sincronização pelo id GRAVADO na linha.
    const variante = mistura([[1, 1], [7, 0.6]]);
    chk("R9 aprende template de Ana", await G.registrarTemplateAdaptativo(1, variante, 0.1, 1.4), true);
    H.servidor = { versao: "v3", lista: [registro(8, "Aa", [foto(801, eixo(6))]), AARON(), ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    let adaptativoDeAna = "";
    for (let l = 0; l < G.indice.linhas; l++) {
      if (G.indice.fotoDaLinha(l) < 0) adaptativoDeAna += G.pessoas[G.indice.donoDaLinha(l)].nome;
    }
    chk("R10 o template aprendido segue com Ana depois de novo deslocamento", adaptativoDeAna, "Ana");
    chk("R11 invariantes depois do resgate", conferirInvariantes(G), "ok");

    // Carregar do disco concorrendo com a sincronização (cada batida montava uma Home).
    await G._gravarNoDisco(0);
    const app2 = abrirApp();
    H.servidor = { versao: "v4", lista: [AARON(), ANA(), BRUNO(), CARLA(), registro(4, "Davi", [foto(401, V.davi)])], manifesto: false };
    const carga = app2.FaceGaleria.carregarDoDisco(VINC);
    const sinc = app2.FaceGaleria.sincronizar(10, "h");
    await Promise.all([carga, sinc]);
    await drenar();
    chk("R12 disco e sincronização juntos: invariantes", conferirInvariantes(app2.FaceGaleria), "ok");
    chk("R13 ... e vale a galeria da sincronização", app2.FaceGaleria.pessoas.map((p) => p.nome).join(","), "Aaron,Ana,Bruno,Carla,Davi");
    chk("R14 ... rosto de Davi → Davi", reconhecer(app2.AcumuladorEvidencia, V.davi), "Davi");
  }

  // ════ D · DISCO ═══════════════════════════════════════════════════════════
  {
    H.fs.clear();
    let { FaceGaleria: G } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO_PENDENTE(), CARLA()], manifesto: false };
    H.vetorDaFoto.delete(201); // a foto de Bruno não gera rosto: fica pendente
    await G.sincronizar(10, "h");
    await avancar(20000); // gravação adiada
    const json = JSON.parse(H.fs.get(JSON_GALERIA) || "{}");
    const bin = H.fs.get(BIN_INDICE);
    chk("D1 a sincronização grava na ociosidade, formato 2", json.formato, 2);
    chk("D2 JSON e binário com o MESMO carimbo", !!bin && cabecalhoCarimbo(bin) === json.carimbo, true);
    chk("D3 nenhum temporário ficou para trás", [...H.fs.keys()].some((k) => k.endsWith(".tmp")), false);
    chk("D4 pendentes gravados por colaborador, não por posição", JSON.stringify(json.pendentes), JSON.stringify([{ idFoto: 201, idColaborador: 2 }]));

    // Reabre o app: o par confere e vale.
    ({ FaceGaleria: G } = abrirApp());
    chk("D5 reabrir: o par conferido é carregado", await G.carregarDoDisco(VINC), true);
    chk("D6 ... com as pessoas e a fila de pendentes", `${G.pessoas.map((p) => p.nome).join(",")}|${G.estado.pendentesDeDescritor}`, "Ana,Bruno,Carla|1");
    const leiturasAntes = H.leituras.filter((p) => p === JSON_GALERIA).length;
    await G.carregarDoDisco(VINC);
    chk("D7 segunda carga no mesmo processo não relê o disco", H.leituras.filter((p) => p === JSON_GALERIA).length, leiturasAntes);

    // Carimbos diferentes: morreu entre as duas gravações.
    const original = H.fs.get(JSON_GALERIA);
    H.fs.set(JSON_GALERIA, JSON.stringify({ ...JSON.parse(original), carimbo: 1 }));
    ({ FaceGaleria: G } = abrirApp());
    chk("D8 carimbos diferentes: o par é DESCARTADO", `${await G.carregarDoDisco(VINC)}|${G.pessoas.length}`, "false|0");
    H.chamadasLista.length = 0;
    await G.sincronizar(10, "h");
    const primeira = H.chamadasLista[0] || {};
    chk("D9 ... e a próxima sincronização pede tudo de novo (sem versão, sem 'sem mudanças'; manifesto + lotes)", `${primeira.versao}|${primeira.semDescritores}`, "|true");

    // JSON sem formato (o do formato 1) com um binário que NÃO é do formato 1: a
    // migração não tem o que ler, e o par é descartado (a migração de verdade é V).
    H.fs.set(JSON_GALERIA, JSON.stringify({ ...JSON.parse(original), formato: undefined }));
    ({ FaceGaleria: G } = abrirApp());
    chk("D10 JSON do formato 1 com binário de outro formato: descartado", await G.carregarDoDisco(VINC), false);

    // O par desalinhado que o 'semMudanca' mantinha por dias: alguém entrou no começo
    // da lista do JSON e o binário ficou o de antes.
    const torto = JSON.parse(original);
    torto.pessoas.unshift({ ...torto.pessoas[0], id_adm_colaborador: 9, nome: "Aaron", fotos: [901] });
    H.fs.set(JSON_GALERIA, JSON.stringify(torto));
    ({ FaceGaleria: G } = abrirApp());
    chk("D11 JSON deslocado sob o binário: a conferência recusa o par", await G.carregarDoDisco(VINC), false);
    chk("D12 ... com aviso alto no log", logs.some((l) => l.includes("Galeria em disco NÃO CONFERE")), true);

    // Sem rede depois do descarte: sem galeria, mas toda tentativa pede a lista cheia.
    H.offline = true;
    H.chamadasLista.length = 0;
    await G.sincronizar(10, "h");
    await G.sincronizar(10, "h");
    chk("D13 offline: cada tentativa volta a pedir tudo (sem versão)", H.chamadasLista.map((c) => `${c.versao}|${c.semDescritores}`).join(" "), "|true |true");
    H.offline = false;
    await G.sincronizar(10, "h");
    chk("D14 com a rede de volta, a galeria é remontada", G.pessoas.length, 3);
  }

  // ════ M · MATCHER ═════════════════════════════════════════════════════════
  {
    H.fs.clear();
    const { FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    chk("M1 rosto de Carla → Carla", reconhecer(A, V.carla), "Carla");

    // Desalinhamento que escape de tudo: `pessoas` trocada por fora, sem publicar.
    const certa = G.pessoas;
    G.pessoas = [...certa].reverse();
    chk("M2 lista trocada por baixo do índice: RECUSA, nunca o nome de outra pessoa", reconhecer(A, V.carla).startsWith("recusa"), true);
    chk("M3 ... aviso alto de galeria desalinhada", logs.some((l) => l.includes("GALERIA DESALINHADA")), true);
    G.pessoas = certa;
    H.chamadasLista.length = 0;
    await G.sincronizar(10, "h");
    chk("M4 ... e a próxima sincronização é carga cheia de cura", `${H.chamadasLista[0]?.versao}|${H.chamadasLista[0]?.semDescritores}`, "|true");

    // Troca de galeria no meio da tentativa: a evidência recomeça.
    const acc = new A();
    acc.registrar(V.ana);
    H.servidor = { versao: "v9", lista: [AARON(), ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    chk("M5 um ciclo antes da troca não conta: continua olhando", acc.registrar(V.ana).acao, "continuar");
    const fim = acc.registrar(V.ana);
    chk("M6 dois ciclos na galeria nova → Ana", fim.acao === "aceitar" ? fim.decisao.pessoa.nome : fim.acao, "Ana");
  }

  // ════ C · CADASTRO ════════════════════════════════════════════════════════
  {
    H.fs.clear();
    const { FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO_PENDENTE(), CARLA()], manifesto: false };
    H.vetorDaFoto.delete(201);
    await G.sincronizar(10, "h");
    const estranho = eixo(6);

    // Online, face já existia (Davi tem a 401 em outro local): a foto capturada foi
    // descartada no servidor, que só criou o vínculo — e a lista passa a trazê-lo.
    H.respostaCadastro = { success: true, done: { id_adm_colaborador_facial: 401, jaExistia: true, atualizada: false } };
    H.servidor = { versao: "v2", lista: [ANA(), BRUNO_PENDENTE(), CARLA(), registro(4, "Davi", [foto(401, V.davi)])], manifesto: false };
    const davi = { id_adm_colaborador: 4, id_adm_cliente: 1, cpf: "4", nome: "Davi" };
    H.chamadasLista.length = 0;
    const r1 = await G.cadastrar(davi, "Zm90bw==", estranho, 10, "h");
    await G.aguardarSincronizacao();
    chk("C1 jaExistia: a selfie NÃO vira âncora — a 401 é a face do servidor", `${r1.ok}|${linhasDaFoto(G, 401)}|${reconhecer(A, V.davi)}`, "true|Davi|Davi");
    chk("C2 ... e o rosto capturado não é reconhecido como Davi", reconhecer(A, estranho).startsWith("recusa"), true);
    chk("C16 ... a face existente chegou pela sincronização que o cadastro disparou", H.chamadasLista.length, 1);

    // Online, face nova: vira âncora com o id do banco.
    H.respostaCadastro = { success: true, done: { id_adm_colaborador_facial: 501, jaExistia: false } };
    await G.cadastrar({ id_adm_colaborador: 5, id_adm_cliente: 1, cpf: "5", nome: "Eva" }, "Zm90bw==", V.eva, 10, "h");
    chk("C3 face nova: âncora com o id do banco", `${linhasDaFoto(G, 501)}|${reconhecer(A, V.eva)}`, "Eva|Eva");
    chk("C4 invariantes depois dos cadastros", conferirInvariantes(G), "ok");

    // Offline, "Atualizar minha biometria" com o CPF de Ana por outra pessoa.
    H.offline = true;
    const anaCad = { id_adm_colaborador: 1, id_adm_cliente: 1, cpf: "1", nome: "Ana" };
    const r2 = await G.cadastrar(anaCad, "Zm90bw==", estranho, 10, "h", true);
    chk("C5 troca offline: as âncoras do servidor FICAM", `${r2.pendente}|${linhasDaFoto(G, 101)}`, "true|Ana");
    chk("C6 ... e o rosto novo não passa na trava da âncora de Ana", reconhecer(A, estranho).startsWith("recusa"), true);

    // A rede volta: o servidor diz que a face já existia e NÃO trocou.
    H.offline = false;
    H.respostaCadastro = { success: true, done: { id_adm_colaborador_facial: 101, jaExistia: true, atualizada: false } };
    await G.enviarCadastrosOffline(10);
    chk("C7 servidor não aceitou a troca: linha provisória sai, âncora original fica", `${G.indice.contarLocaisDe(G.posicaoDe(1))}|${linhasDaFoto(G, 101)}|${reconhecer(A, V.ana)}`, "0|Ana|Ana");

    // Troca legítima (Ana mesma, rosto parecido) aceita pelo servidor.
    const anaHoje = mistura([[1, 1], [7, 0.3]]);
    H.offline = true;
    await G.cadastrar(anaCad, "Zm90bw==", anaHoje, 10, "h", true);
    H.offline = false;
    H.respostaCadastro = { success: true, done: { id_adm_colaborador_facial: 101, jaExistia: true, atualizada: true } };
    await G.enviarCadastrosOffline(10);
    const pos = G.posicaoDe(1);
    chk(
      "C8 servidor aceitou a troca: a âncora 101 passa a ser o rosto novo",
      // A âncora antiga fica a ~0,29 deste rosto; a nova, a ~0,02 (a quantização int8
      // pesa mais perto de zero, onde √(2−2·produto) amplifica o erro).
      `${linhasDaFoto(G, 101)}|${G.indice.distanciaAteAncoras(anaHoje, pos) < 0.1}`,
      "Ana|true",
    );

    // Verificação 1:1 (regra do dono para o autocadastro).
    const ok = G.conferir1a1(3, [mistura([[3, 1], [7, 0.2]])]);
    chk("C9 1:1 do próprio rosto passa", `${ok.ok}|${ok.vizinho && ok.vizinho.idColaborador > 0}`, "true|true");
    chk("C10 1:1 com o rosto de outra pessoa: distante da âncora", G.conferir1a1(3, [V.eva]).motivo, "distante-da-ancora");
    // Parecido com Carla o bastante para o 1:1 folgado, mas mais perto de Eva.
    chk("C11 1:1 folgado mas OUTRA pessoa mais perto: recusa", G.conferir1a1(3, [mistura([[3, 0.6], [5, 0.8]])]).motivo, "outra-pessoa-mais-perto");
    chk("C12 1:1 exige TODOS os descritores (pior caso)", G.conferir1a1(3, [V.carla, V.eva]).ok, false);
    chk("C13 1:1 sem âncora neste coletor", G.conferir1a1(2, [V.bruno]).motivo, "sem-ancora");
    chk("C14 1:1 de quem não está no coletor", G.conferir1a1(77, [V.bruno]).motivo, "fora-do-coletor");
    chk("C15 1:1 sem descritor", G.conferir1a1(3, []).motivo, "sem-descritor");

    // Desvincular repassa o que o servidor disse (antes: 2ª chamada à rota destrutiva).
    H.continuaNoLocal = true;
    const d1 = await G.desvincular(3, 10, "h");
    chk("C17 desvincular repassa continuaNoLocal do servidor", `${d1.ok}|${d1.continuaNoLocal}`, "true|true");
    H.continuaNoLocal = undefined;
    const d2 = await G.desvincular(5, 10, "h");
    chk("C18 servidor sem o campo: null (a tela não afirma nada)", `${d2.ok}|${d2.continuaNoLocal}`, "true|null");
  }

  // ════ C · cadastro SEM fiscal e SEM servidor ═══════════════════════════════
  {
    H.fs.clear();
    const { FaceGaleria: G } = abrirApp();
    const eva = { id_adm_colaborador: 5, id_adm_cliente: 1, cpf: "5", nome: "Eva" };
    const semGaleria = await G.cadastrar(eva, "Zm90bw==", V.eva, 10, "h", false, { offline: true, semFiscal: true });
    chk("C19 offline sem fiscal com a galeria VAZIA (cache descartado): recusado, nada gravado", `${semGaleria.ok}|${G.biometriasDe(5)}|${G.cadastrosPendentes()}`, "false|0|0");

    H.servidor = { versao: "v1", lista: [ANA(), BRUNO_PENDENTE(), CARLA()], manifesto: false };
    H.vetorDaFoto.delete(201);
    await G.sincronizar(10, "h");
    const comGaleria = await G.cadastrar(eva, "Zm90bw==", V.eva, 10, "h", false, { offline: true, semFiscal: true });
    chk("C20 ... com a galeria conferida deste vínculo: vale (linha provisória)", `${comGaleria.ok}|${comGaleria.pendente}|${G.biometriasDe(5)}`, "true|true|1");
    const bruno = { id_adm_colaborador: 2, id_adm_cliente: 1, cpf: "2", nome: "Bruno" };
    const r3 = await G.cadastrar(bruno, "Zm90bw==", V.eva, 10, "h", false, { offline: true, semFiscal: true });
    chk("C21 ... mas quem já tem FOTO (sem descritor aqui) não faz 'primeiro cadastro' offline", `${r3.ok}|${G.biometriasDe(2)}`, "false|0");
    chk("C22 galeriaValidaPara confere dispositivo E empresa", `${G.galeriaValidaPara(10, "h")}|${G.galeriaValidaPara(10, "outro")}|${G.galeriaValidaPara(11, "h")}`, "true|false|false");
  }

  // ════ U · EM USO ══════════════════════════════════════════════════════════
  {
    H.fs.clear();
    const { FaceGaleria: G } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    G.definirEmUso(true);
    await avancar(60000);
    chk("U1 com a tela de reconhecimento em uso, nada é gravado", H.fs.has(JSON_GALERIA), false);
    chk("U2 ... nem calibrado", G.estado.calibracao, null);
    G.definirEmUso(false);
    await avancar(10000);
    chk("U3 liberada a tela, a galeria é gravada", H.fs.has(JSON_GALERIA), true);
    chk("U4 ... e calibrada (em fatias)", G.estado.calibracao && G.estado.calibracao.pessoas, 3);

    // A calibração NÃO desiste por mutação do índice (antes: cada template
    // aprendido numa batida a derrubava, e o teto adaptativo não era aplicado).
    let fim = "pendente";
    G.calibrar().then((r) => (fim = r));
    G.indice.vincularDonos(Array.from(G.pessoas, (x) => x.id_adm_colaborador)); // mutação
    await avancar(1000);
    chk("U5 mutação do índice no meio da calibração: ela termina mesmo assim", fim && fim !== "pendente" && fim.calibracao.pessoas, 3);

    // Com a câmera aberta ela PAUSA — e continua quando fecha.
    fim = "pendente";
    G.calibrar().then((r) => (fim = r));
    G.definirEmUso(true);
    await avancar(30000);
    chk("U6 câmera aberta: a calibração pausa (não desiste)", fim, "pendente");
    G.definirEmUso(false);
    await avancar(3000);
    chk("U7 câmera fechada: continua de onde parou e termina", fim && fim !== "pendente" && fim.calibracao.pessoas, 3);

    // A MONTAGEM de uma galeria nova espera a câmera fechar; a atual segue valendo.
    H.servidor = { versao: "v2", lista: [ANA(), BRUNO(), CARLA(), registro(4, "Davi", [foto(401, V.davi)])], manifesto: false };
    G.definirEmUso(true);
    let publicada = false;
    const s1 = G.sincronizar(10, "h").then(() => (publicada = true));
    await avancar(20000);
    chk("U8 câmera aberta: a lista nova chegou, mas a troca espera", `${publicada}|${G.pessoas.length}`, "false|3");
    G.definirEmUso(false);
    await avancar(2000);
    await s1;
    chk("U9 câmera fechada: a galeria nova é publicada", G.pessoas.map((x) => x.nome).join(","), "Ana,Bruno,Carla,Davi");

    // Galeria VAZIA não espera: ninguém está sendo reconhecido.
    await G.limpar();
    G.definirEmUso(true);
    let feito = false;
    G.sincronizar(10, "h").then(() => (feito = true));
    await drenar();
    await drenar();
    chk("U10 galeria vazia + câmera aberta: a montagem NÃO espera", `${feito}|${G.pessoas.length}`, "true|4");
    G.definirEmUso(false);
  }

  // ════ S · SINCRONIZAÇÃO POR DELTA ═════════════════════════════════════════
  {
    H.fs.clear();
    const { FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO(), CARLA()], manifesto: true };
    await G.sincronizar(10, "h"); // 1ª: cheia
    H.servidor = { versao: "v2", lista: [AARON(), ANA(), BRUNO(), CARLA()], manifesto: true };
    H.chamadasLista.length = 0;
    await G.sincronizar(10, "h"); // 2ª: manifesto + delta
    chk("S1 a 2ª sincronização é por manifesto", H.chamadasLista[0]?.semDescritores, true);
    chk("S2 delta com deslocamento: invariantes", conferirInvariantes(G), "ok");
    chk("S3 ... e cada rosto no seu nome", ["aaron", "ana", "bruno", "carla"].map((k) => reconhecer(A, V[k])).join(","), "Aaron,Ana,Bruno,Carla");
  }

  // ════ V · VÍNCULO E MIGRAÇÃO ═════════════════════════════════════════════
  {
    secao("V · o cache é de UM vínculo; o formato 1 só passa com as âncoras provadas");
    H.fs.clear();
    let { FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    await G._gravarNoDisco(0);
    ({ FaceGaleria: G } = abrirApp());
    chk("V1 cache de OUTRA empresa com o mesmo número de TAB: descartado", await G.carregarDoDisco({ idTab: 10, hash: "outro" }), false);
    ({ FaceGaleria: G } = abrirApp());
    chk("V2 cache de outro TAB: descartado", await G.carregarDoDisco({ idTab: 11, hash: "h" }), false);
    ({ FaceGaleria: G } = abrirApp());
    chk("V3 cache do mesmo vínculo: vale", await G.carregarDoDisco(VINC), true);
    await G.limpar();
    chk("V4 limpar (sair / trocar TAB): memória e disco vazios, galeria sem vínculo", `${G.pessoas.length}|${G.galeriaValidaPara(10, "h")}|${H.fs.has(BIN_INDICE)}`, "0|false|false");

    // O par do FORMATO 1 como o app antigo deixava: a foto de Bruno gravada na
    // posição de Ana (o deslocamento da reclamação), um aprendido e uma linha local.
    H.fs.clear();
    const pessoasV1 = [
      { ...AARON(), fotos: [901] },
      { ...ANA(), fotos: [101] },
      { ...BRUNO(), fotos: [201] },
      { ...CARLA(), fotos: [301] },
    ];
    const jsonV1 = JSON.stringify({ versao: 10, versaoGaleria: "v0", versaoDoDispositivo: 10, id_adm_cliente_tab: 10, id_adm_cliente: 1, atualizadoEm: 1, pessoas: pessoasV1 });
    const binV1 = binarioV1([
      { dono: 0, idFoto: 901, vetor: V.aaron },
      { dono: 1, idFoto: 101, vetor: V.ana },
      { dono: 1, idFoto: 201, vetor: V.bruno },
      { dono: 2, idFoto: -1, vetor: V.bruno },
      { dono: 3, idFoto: 0, vetor: V.carla },
      { dono: 3, idFoto: 301, vetor: V.carla },
    ]);
    H.fs.set(JSON_GALERIA, jsonV1);
    H.fs.set(BIN_INDICE, binV1);
    ({ FaceGaleria: G, AcumuladorEvidencia: A } = abrirApp());
    H.offline = true;
    chk("V5 formato 1 deste dispositivo: migrado (o posto sem rede continua reconhecendo)", await G.carregarDoDisco(VINC), true);
    chk("V6 só as âncoras provadas: a foto de Bruno sob Ana, o aprendido e a local saem", `${G.indice.linhas}|${linhasDaFoto(G, 201)}|${linhasDaFoto(G, 101)}`, "3||Ana");
    chk("V7 o rosto de Bruno NÃO sai no nome de Ana (antes saía)", reconhecer(A, V.bruno).startsWith("recusa"), true);
    chk("V8 ... e Ana é reconhecida offline", reconhecer(A, V.ana), "Ana");
    chk("V9 invariantes da galeria migrada", conferirInvariantes(G), "ok");
    chk("V10 a migrada vale como galeria conferida para o cadastro offline (lista de fotos do cache)", G.galeriaValidaPara(10, "h"), true);
    await avancar(20000); // gravação adiada, já no formato novo
    const regravado = JSON.parse(H.fs.get(JSON_GALERIA) || "{}");
    chk("V11 regravada no formato 2, com a cura pedida junto (sobrevive ao reinício)", `${regravado.formato}|${!!regravado.curaPendente}`, "2|true");

    H.offline = false;
    H.chamadasLista.length = 0;
    H.servidor = { versao: "v1", lista: [AARON(), ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    chk("V12 a 1ª sincronização com rede é a CURA (sem versão, sem 'sem mudanças')", `${H.chamadasLista[0]?.versao}|${H.chamadasLista[0]?.semDescritores}`, "|true");
    chk("V13 ... e depois dela Bruno é Bruno", reconhecer(A, V.bruno), "Bruno");
    H.chamadasLista.length = 0;
    await G.sincronizar(10, "h");
    chk("V14 curada, a seguinte volta ao normal (manda a versão)", H.chamadasLista[0]?.versao, "v1");

    H.fs.set(JSON_GALERIA, JSON.stringify({ ...JSON.parse(jsonV1), id_adm_cliente_tab: 99, versaoDoDispositivo: 99 }));
    H.fs.set(BIN_INDICE, binV1);
    ({ FaceGaleria: G } = abrirApp());
    chk("V15 formato 1 de OUTRO dispositivo: não migra", await G.carregarDoDisco(VINC), false);

    // A calibração vai para o disco, e o teto dela vale desde a abertura.
    H.fs.clear();
    ({ FaceGaleria: G } = abrirApp());
    const grande = [];
    for (let i = 0; i < 25; i++) {
      const base = vetorAleatorio();
      const outra = unit(Array.from(base, (x) => x + (aleatorio() - 0.5) * 0.2));
      grande.push(registro(100 + i, `Q${String(i).padStart(2, "0")}`, [foto(7000 + i * 2, base), foto(7001 + i * 2, outra)]));
    }
    H.servidor = { versao: "v1", lista: grande, manifesto: false };
    await G.sincronizar(10, "h");
    await avancar(40000); // grava, calibra, regrava com a calibração
    const comCal = JSON.parse(H.fs.get(JSON_GALERIA) || "{}");
    chk("V16 a calibração vai para o disco com a galeria", comCal.calibracao && comCal.calibracao.interAmostras, 25);
    H.tetos.length = 0;
    ({ FaceGaleria: G } = abrirApp());
    await G.carregarDoDisco(VINC);
    const ultimo = H.tetos[H.tetos.length - 1] || [];
    chk("V17 ... e o teto dela é aplicado NA ABERTURA, antes de qualquer calibração nova", `${!!G.estado.calibracao}|${ultimo[0]?.toFixed(6)}|${ultimo[1]?.toFixed(6)}`, `true|${comCal.calibracao.interP5.toFixed(6)}|${comCal.calibracao.intraP90.toFixed(6)}`);
  }

  // ════ K · CARGA EM LOTES, RETOMÁVEL ═══════════════════════════════════════
  {
    secao("K · link fraco: a carga cai no 2º lote e a seguinte continua dali");
    H.fs.clear();
    const { FaceGaleria: G } = abrirApp();
    const muitos = [];
    for (let i = 0; i < 260; i++) {
      muitos.push(registro(1000 + i, `P${String(i).padStart(3, "0")}`, [foto(5000 + i, vetorAleatorio())]));
    }
    H.servidor = { versao: "v1", lista: muitos, manifesto: true };
    H.chamadasLista.length = 0;
    H.chamadasDescritores.length = 0;
    H.lotesAteFalhar = 1; // o 1º lote passa, o 2º cai
    await G.sincronizar(10, "h");
    chk("K1 a carga inicial pede o MANIFESTO (sem versão), não tudo num pedido só", `${H.chamadasLista[0]?.versao}|${H.chamadasLista[0]?.semDescritores}`, "|true");
    chk("K2 o 2º lote caiu: nada é publicado pela metade", `${H.chamadasDescritores.join(",")}|${G.pessoas.length}`, "250,10|0");
    chk("K3 ... e a galeria segue pedindo carga", G.aguardandoCarga(10, "h"), true);
    H.chamadasDescritores.length = 0;
    await G.sincronizar(10, "h");
    chk("K4 a tentativa seguinte pede SÓ o que faltou", H.chamadasDescritores.join(","), "10");
    chk("K5 ... e a galeria inteira sobe", `${G.pessoas.length}|${G.comBiometria().length}|${G.aguardandoCarga(10, "h")}`, "260|260|false");
    chk("K6 invariantes", conferirInvariantes(G), "ok");
  }

  // ════ Y · SINCRONIZAÇÃO ENCADEADA ═════════════════════════════════════════
  {
    secao("Y · o vínculo nasce DEPOIS de a rodada em curso ter pedido a lista");
    H.fs.clear();
    const { FaceGaleria: G } = abrirApp();
    H.servidor = { versao: "v1", lista: [ANA(), BRUNO(), CARLA()], manifesto: false };
    await G.sincronizar(10, "h");
    H.aoListar = () => {
      H.aoListar = null;
      H.servidor = { versao: "v2", lista: [ANA(), BRUNO(), CARLA(), registro(4, "Davi", [foto(401, V.davi)])], manifesto: false };
    };
    H.chamadasLista.length = 0;
    const a = G.sincronizar(10, "h");
    const b = G.sincronizar(10, "h");
    const c = G.sincronizar(10, "h");
    chk("Y1 as chamadas com outra em curso se juntam numa rodada seguinte só", b === c, true);
    const rb = await b;
    await a;
    chk("Y2 ... que não volta false: traz o que mudou depois", `${rb}|${G.pessoas.map((p) => p.nome).join(",")}`, "true|Ana,Bruno,Carla,Davi");
    chk("Y3 ... com exatamente duas idas ao servidor", H.chamadasLista.length, 2);
  }

  escrever(`  ── ${placar.total - placar.falhas}/${placar.total} verificações`);
  return placar.falhas;
}

const tempoMaximo = realSetTimeout(() => {
  escrever("  FALHA a suíte da galeria passou de 60 s — algo ficou esperando para sempre.");
  process.exit(1);
}, 60000);

principal()
  .then((falhas) => {
    clearTimeout(tempoMaximo);
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(falhas);
  })
  .catch((e) => {
    escrever(`  FALHA erro na suíte da galeria: ${e && e.stack ? e.stack : e}`);
    const ultimos = logs.slice(-15).join("\n        ");
    if (ultimos) escrever(`        últimos logs:\n        ${ultimos}`);
    process.exit(1);
  });
