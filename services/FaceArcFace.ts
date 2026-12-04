import { Environment } from "@/utils/Environment";
import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system/legacy";
import { temModuloPonte } from "./NativeProbe";

/**
 * ── Motor de descritor: ArcFace (InsightFace w600k_mbf) ──────────────────────
 *
 * É **o mesmo arquivo .onnx** que o tab web já roda em
 * `tab.tirvumais.com.br/assets/face/arcface/w600k_mbf.onnx`, com o **mesmo
 * pré-processo** (alinhamento por 5 pontos, NCHW RGB, `(v−127,5)/127,5`) e a
 * mesma normalização L2 na saída. Isso não é detalhe de implementação — é a
 * premissa que sustenta o resto do sistema:
 *
 *  1. **A galeria deixa de ser fotos e passa a ser texto.** `Facial/listaBiometrias`
 *     já devolve o `descritor` gravado pelo web. Como o espaço é o mesmo, o app lê
 *     esse campo direto. Antes ele era ignorado e cada foto tinha que ser baixada e
 *     reprocessada no tablet: para um posto de 6 mil pessoas isso é da ordem de
 *     horas na primeira carga, o que na prática é "não funciona".
 *  2. **O que o app cadastra, o web enxerga** (e vice-versa). Um único espaço de
 *     embedding no banco, não dois incomparáveis.
 *  3. **A separação é outra.** O comentário no `indexTab.html` registra por que o
 *     web trocou de motor: o descritor anterior media 61,8% de sobreposição entre
 *     "mesma pessoa" e "pessoas diferentes" NESTA população (câmera de tablet,
 *     rosto pequeno, pele escura). Num 1:N de 6 mil identidades, essa sobreposição
 *     é a diferença entre reconhecer e sortear.
 *
 * O modelo vai EMBARCADO no APK (o coletor tem que funcionar no primeiro boot,
 * inclusive sem rede) e pode ser ATUALIZADO pelo host — se o web publicar uma
 * versão nova, os tablets acompanham sem release. Ver `atualizarPeloHost`.
 */

/** Dimensão do descritor do w600k_mbf. */
export const DIMENSAO_ARCFACE = 512;

/** Lado da entrada do modelo. */
export const ENTRADA_ARCFACE = 112;

/** Onde o web publica o modelo — mesma origem, mesmo arquivo. */
const URL_MODELO = `${Environment.T_ARC_BASE}assets/face/arcface/w600k_mbf.onnx`;

const PASTA_MODELOS = "modelos/";
const NOME_MODELO = "w600k_mbf.onnx";
/** Baixado e ainda não promovido — vira o modelo ativo no próximo `aquecer`. */
const SUFIXO_PENDENTE = ".novo";
/** Assinatura (ETag/Last-Modified) do que está em disco, para não rebaixar igual. */
const ARQUIVO_ASSINATURA = "modelos/w600k_mbf.assinatura.json";

/**
 * O ORT passa a string direto para `Ort::Session`, que espera um caminho de
 * arquivo — não uma URI. O `documentDirectory` do Expo vem como
 * `file:///data/user/0/<pacote>/files/`, então o esquema precisa sair, e o que
 * sobra precisa ser des-escapado (um caminho com espaço chegaria como `%20`).
 */
const caminhoNativo = (uri: string): string => {
  const semEsquema = uri.startsWith("file://") ? uri.slice(7) : uri;
  try {
    return decodeURIComponent(semEsquema);
  } catch {
    return semEsquema;
  }
};

const documentos = (): string => (FileSystem as any).documentDirectory ?? "";

const garantirPasta = async () => {
  const pasta = `${documentos()}${PASTA_MODELOS}`;
  const info = await FileSystem.getInfoAsync(pasta);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(pasta, { intermediates: true });
  }
  return pasta;
};

type Assinatura = { etag?: string | null; modificadoEm?: string | null };

const lerAssinatura = async (): Promise<Assinatura | null> => {
  try {
    const uri = `${documentos()}${ARQUIVO_ASSINATURA}`;
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) return null;
    return JSON.parse(await FileSystem.readAsStringAsync(uri));
  } catch {
    return null;
  }
};

const gravarAssinatura = async (a: Assinatura) => {
  try {
    await garantirPasta();
    await FileSystem.writeAsStringAsync(
      `${documentos()}${ARQUIVO_ASSINATURA}`,
      JSON.stringify(a),
    );
  } catch {
    /* assinatura é otimização, não pode derrubar o motor */
  }
};

/**
 * Materializa o modelo embarcado num caminho estável de `documentDirectory`.
 *
 * O asset do bundle vive em cache (e no Android de produção, dentro do APK); o ORT
 * precisa de um arquivo de verdade, e a atualização pelo host precisa de um lugar
 * onde possa escrever. Copiar uma vez resolve os dois.
 */
const materializarEmbarcado = async (destino: string): Promise<boolean> => {
  try {
    const asset = Asset.fromModule(require("../assets/models/w600k_mbf.onnx"));
    await asset.downloadAsync();
    const origem = asset.localUri || asset.uri;
    if (!origem) return false;
    await FileSystem.copyAsync({ from: origem, to: destino });
    return true;
  } catch (e) {
    console.warn("[ArcFace] Falha ao materializar o modelo embarcado:", e);
    return false;
  }
};

/**
 * Promove um download pendente. Roda ANTES de abrir a sessão: trocar o arquivo com
 * a sessão aberta funcionaria no POSIX (o descritor sobrevive ao rename), mas o
 * modelo em uso continuaria sendo o antigo até reiniciar — e aí "atualizou" e "não
 * atualizou" seriam indistinguíveis pelo log.
 */
const promoverPendente = async (destino: string): Promise<boolean> => {
  const pendente = `${destino}${SUFIXO_PENDENTE}`;
  try {
    const info = await FileSystem.getInfoAsync(pendente);
    // Um .onnx truncado (queda de rede no meio) não pode virar o modelo ativo.
    if (!info.exists || (info.size ?? 0) < 1_000_000) {
      if (info.exists) {
        await FileSystem.deleteAsync(pendente, { idempotent: true });
      }
      return false;
    }
    await FileSystem.deleteAsync(destino, { idempotent: true });
    await FileSystem.moveAsync({ from: pendente, to: destino });
    console.log("[ArcFace] Modelo atualizado pelo host promovido.");
    return true;
  } catch (e) {
    console.warn("[ArcFace] Falha ao promover o modelo pendente:", e);
    return false;
  }
};

type Sessao = {
  run: (feeds: Record<string, any>) => Promise<Record<string, any>>;
  inputNames: string[];
  outputNames: string[];
  inputMetadata?: any[];
  outputMetadata?: any[];
};

let ort: any = null;
let sessao: Sessao | null = null;
let nomeEntrada = "input.1";
let nomeSaida = "";
let carregamento: Promise<boolean> | null = null;
let indisponivelPorque: string | null = null;

/**
 * Provedores de execução, em ordem de preferência.
 *
 * XNNPACK é o alvo certo aqui: o w600k_mbf é uma rede float pequena e convolucional,
 * exatamente o caso em que o kernel SIMD de CPU ganha do NNAPI — que, além de
 * depreciado no Android 15, costuma gastar mais tempo particionando o grafo do que
 * economiza. O 'cpu' fecha a lista porque ele existe em toda build.
 */
const PROVEDORES: string[][] = [["xnnpack", "cpu"], ["cpu"]];

const abrirSessao = async (caminho: string): Promise<Sessao | null> => {
  for (const executionProviders of PROVEDORES) {
    try {
      const s = await ort.InferenceSession.create(caminho, {
        executionProviders,
        graphOptimizationLevel: "all",
        // Tablet de posto costuma ser 4 ou 8 núcleos pequenos; 2 threads pegam a
        // maior parte do ganho sem competir com a UI e com o detector do ML Kit.
        intraOpNumThreads: 2,
      });
      console.log(
        `[ArcFace] Sessão aberta com [${executionProviders.join(", ")}].`,
      );
      return s as Sessao;
    } catch (e: any) {
      console.warn(
        `[ArcFace] Provedores [${executionProviders.join(", ")}] falharam:`,
        e?.message ?? e,
      );
    }
  }
  return null;
};

/**
 * Confere que o .onnx é mesmo o que este código pressupõe.
 *
 * O modelo pode ser trocado pelo host, e um arquivo com outro formato de entrada
 * não daria erro — daria **embedding silenciosamente errado**, que é o pior modo de
 * falha possível num coletor de ponto: todo mundo continuaria batendo, no nome de
 * quem o acaso escolhesse. Melhor recusar a sessão.
 */
const validarFormato = (s: Sessao): string | null => {
  const entrada = s.inputMetadata?.[0];
  const saida = s.outputMetadata?.[0];

  if (entrada?.type && entrada.type !== "float32") {
    return `entrada ${entrada.type} (esperado float32)`;
  }
  const forma = entrada?.shape;
  if (Array.isArray(forma) && forma.length === 4) {
    const [, c, h, w] = forma;
    // Dimensões simbólicas (lote dinâmico) vêm como string — só validamos números.
    if (typeof c === "number" && c !== 3) return `entrada com ${c} canais`;
    if (typeof h === "number" && h !== ENTRADA_ARCFACE) return `entrada ${h}px`;
    if (typeof w === "number" && w !== ENTRADA_ARCFACE) return `entrada ${w}px`;
  }
  const formaSaida = saida?.shape;
  if (Array.isArray(formaSaida)) {
    const dim = formaSaida[formaSaida.length - 1];
    if (typeof dim === "number" && dim !== DIMENSAO_ARCFACE) {
      return `saída ${dim}-d (esperado ${DIMENSAO_ARCFACE})`;
    }
  }
  return null;
};

const l2 = (bruto: ArrayLike<number>): Float32Array | null => {
  let norma = 0;
  for (let i = 0; i < bruto.length; i++) norma += bruto[i] * bruto[i];
  norma = Math.sqrt(norma);
  if (!Number.isFinite(norma) || norma === 0) return null;

  const v = new Float32Array(bruto.length);
  for (let i = 0; i < bruto.length; i++) v[i] = bruto[i] / norma;
  return v;
};

export const FaceArcFace = {
  DIMENSAO: DIMENSAO_ARCFACE,
  ENTRADA: ENTRADA_ARCFACE,

  /**
   * Abre a sessão (idempotente). Chamar na abertura do app, nunca na hora da
   * batida — carregar 13 MB de grafo custa alguns segundos.
   */
  aquecer: (): Promise<boolean> => {
    if (!carregamento) {
      carregamento = (async () => {
        try {
          // Sonda o registro nativo ANTES de importar. O onnxruntime-react-native
          // faz `NativeModules.Onnxruntime.install()` no escopo do módulo: sem o
          // nativo isso é um TypeError durante a avaliação, a mesma armadilha que o
          // Tflite e o expo-face-detector já impõem. Ver services/NativeProbe.ts.
          if (!temModuloPonte("Onnxruntime")) {
            indisponivelPorque = "módulo nativo Onnxruntime não registrado (Expo Go?)";
            return false;
          }
          ort = await import("onnxruntime-react-native");

          const pasta = await garantirPasta();
          const destino = `${pasta}${NOME_MODELO}`;

          await promoverPendente(destino);

          let info = await FileSystem.getInfoAsync(destino);
          if (!info.exists || (info.size ?? 0) < 1_000_000) {
            if (!(await materializarEmbarcado(destino))) {
              indisponivelPorque = "modelo não pôde ser materializado";
              return false;
            }
            info = await FileSystem.getInfoAsync(destino);
          }

          const s = await abrirSessao(caminhoNativo(destino));
          if (!s) {
            indisponivelPorque = "nenhum provedor de execução aceitou o modelo";
            return false;
          }

          const problema = validarFormato(s);
          if (problema) {
            indisponivelPorque = `formato inesperado: ${problema}`;
            console.error(`[ArcFace] ${indisponivelPorque}`);
            return false;
          }

          sessao = s;
          nomeEntrada = s.inputNames?.[0] ?? nomeEntrada;
          nomeSaida = s.outputNames?.[0] ?? "";
          console.log(
            `[ArcFace] Pronto (${(((info as any).size ?? 0) / 1048576).toFixed(1)} MB) · ` +
              `entrada "${nomeEntrada}" · saída "${nomeSaida}".`,
          );
          return true;
        } catch (e: any) {
          indisponivelPorque = e?.message ?? String(e);
          console.warn("[ArcFace] Indisponível:", indisponivelPorque);
          return false;
        }
      })();
    }
    return carregamento;
  },

  disponivel: (): boolean => sessao != null,

  /** Por que não está disponível — vai para a tela de diagnóstico. */
  motivoIndisponivel: (): string | null => indisponivelPorque,

  /**
   * Descritor de 512 dimensões, L2-normalizado, a partir do tensor JÁ ALINHADO.
   *
   * Recebe o tensor pronto (NCHW, `(v−127,5)/127,5`) em vez de uma URI de propósito:
   * quem alinha é o `FaceAlign`, sobre pixels decodificados UMA vez e compartilhados
   * com a prova de vida e a expressão. Se este método aceitasse um arquivo, cada
   * inferência voltaria a pagar decodificação de JPEG — que é justamente o que
   * dominava os 4 a 8 segundos da versão anterior.
   */
  descritor: async (tensorNCHW: Float32Array): Promise<Float32Array | null> => {
    if (!sessao) return null;

    const esperado = 3 * ENTRADA_ARCFACE * ENTRADA_ARCFACE;
    if (tensorNCHW.length !== esperado) {
      console.warn(
        `[ArcFace] Tensor com ${tensorNCHW.length} elementos (esperado ${esperado}).`,
      );
      return null;
    }

    try {
      const entrada = new ort.Tensor("float32", tensorNCHW, [
        1,
        3,
        ENTRADA_ARCFACE,
        ENTRADA_ARCFACE,
      ]);
      const saida = await sessao.run({ [nomeEntrada]: entrada });
      const bruto = saida[nomeSaida || Object.keys(saida)[0]]?.data;
      if (!bruto || bruto.length !== DIMENSAO_ARCFACE) {
        console.warn(`[ArcFace] Saída inesperada (${bruto?.length}).`);
        return null;
      }
      return l2(bruto as Float32Array);
    } catch (e) {
      console.warn("[ArcFace] Falha na inferência:", e);
      return null;
    }
  },

  /**
   * Procura uma versão nova do modelo no host e deixa baixada para o próximo boot.
   *
   * Nunca troca o modelo em uso: o download vai para `.novo` e só é promovido no
   * `aquecer` seguinte. Trocar a quente daria uma janela em que parte das batidas
   * usaria um espaço de embedding e parte usaria outro — e nenhuma delas avisaria.
   *
   * Silencioso e não bloqueante por construção: um coletor não pode atrasar a
   * primeira batida do dia por causa de um HEAD que não respondeu.
   */
  atualizarPeloHost: async (): Promise<boolean> => {
    try {
      const cabecalho = await fetch(URL_MODELO, { method: "HEAD" });
      if (!cabecalho.ok) return false;

      const remota: Assinatura = {
        etag: cabecalho.headers.get("etag"),
        modificadoEm: cabecalho.headers.get("last-modified"),
      };
      if (!remota.etag && !remota.modificadoEm) return false;

      const local = await lerAssinatura();
      if (
        local &&
        local.etag === remota.etag &&
        local.modificadoEm === remota.modificadoEm
      ) {
        return false;
      }

      const pasta = await garantirPasta();
      const pendente = `${pasta}${NOME_MODELO}${SUFIXO_PENDENTE}`;
      const r = await FileSystem.downloadAsync(URL_MODELO, pendente);
      if (r.status !== 200) {
        await FileSystem.deleteAsync(pendente, { idempotent: true });
        return false;
      }

      await gravarAssinatura(remota);
      console.log(
        "[ArcFace] Versão nova do modelo baixada; entra em uso no próximo início.",
      );
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Registra a assinatura do modelo EMBARCADO como se fosse a baixada.
   *
   * Sem isso, o primeiro `atualizarPeloHost` de todo tablet novo baixaria 13 MB
   * para reinstalar exatamente o arquivo que já veio no APK.
   */
  registrarAssinaturaInicial: async (): Promise<void> => {
    if (await lerAssinatura()) return;
    try {
      const cabecalho = await fetch(URL_MODELO, { method: "HEAD" });
      if (!cabecalho.ok) return;
      await gravarAssinatura({
        etag: cabecalho.headers.get("etag"),
        modificadoEm: cabecalho.headers.get("last-modified"),
      });
    } catch {
      /* sem rede no primeiro boot: tenta de novo na próxima abertura */
    }
  },
};
