import * as ImageManipulator from 'expo-image-manipulator';
import jpeg from 'jpeg-js';
import type { TensorflowModel } from 'react-native-fast-tflite';

import type { FaceBounds } from './FaceRecognition';
import { temModuloNativo } from './NativeProbe';

// Specs do FaceAntiSpoofing.tflite (Deep Tree Learning, CVPR 2019):
//   Input  : 256x256x3 RGB, pixel/255 (normalizado [0,1])
//   Outputs: dois tensores de 8 floats — clss_pred e leaf_node_mask
//   Score  : Σ clss_pred[i] * leaf_node_mask[i]  →  quanto MAIOR, mais ataque
//   Decisão: score > ATTACK_THRESHOLD = spoof
// Fonte: github.com/syaringan357/Android-MobileFaceNet-MTCNN-FaceAntiSpoofing
const MODEL_INPUT_SIZE = 256;
/**
/**
 * ── Limiar de ataque: 0,90 ──────────────────────────────────────────────────
 *
 * ⚠️ LEIA ANTES DE CONFIAR NESTA PORTA. Ela detecta o ataque ÓBVIO e nada além
 * disso. Medido em aparelho em 30/08/2026 (Galaxy S22 / Android 16), 17 tentativas
 * de rosto VIVO de 4 pessoas e 3 de ataque (foto exibida em tela):
 *
 *   LUCAS          11 tentativas · −0,006 a 0,323
 *   CAROLINE        2 tentativas · −0,006 a 0,739
 *   DEMONSTRAÇÃO    3 tentativas ·  0,847 a 0,895
 *   LUIZ            1 tentativa  · −0,003
 *   ATAQUE          3 tentativas ·  0,897 a 0,995
 *
 * Rosto vivo vai até 0,895; ataque começa em 0,897. **O vão é de 0,002.** O score
 * depende da PESSOA, não de ela estar viva: a DEMONSTRAÇÃO pontua 0,85–0,90 sempre,
 * e em qualquer limiar que barre os três ataques ela nunca bate ponto.
 *
 * Consequência de 0,90, com os números medidos:
 *
 *   recusa falsa .... 0 de 17   (nenhum rosto vivo barrado)
 *   ataque que passa. 1 de 3    (o de 0,897)
 *
 * Ou seja: prioriza NÃO barrar quem é de verdade, ao custo de deixar passar o
 * ataque menos evidente. É a escolha certa para um coletor — recusar um
 * colaborador legítimo é um dano diário e certo; a foto na tela é um risco
 * ocasional num posto supervisionado —, mas **não trate isto como uma barreira
 * de segurança**. É um detector de tentativa grosseira.
 *
 * ⚠️ A margem é fina: a DEMONSTRAÇÃO fica a 0,005 do limiar. Qualquer mudança de
 * câmera, luz ou distância pode empurrá-la para cima e voltar a barrá-la. Se isso
 * acontecer em campo, o conserto NÃO é subir o limiar (a 0,99 dois dos três
 * ataques passam) — é trocar o modelo.
 *
 * ⚠️ E o limiar sozinho não basta: a decisão é tomada sobre MAIS DE UM frame.
 * Duas capturas quase idênticas do mesmo rosto vivo deram −0,005 e 0,323. Quem
 * consome isto usa a MEDIANA dos frames recentes — ver `decidirVivacidade` em
 * screens/Reconhecimento.tsx.
 *
 * Histórico: o projeto de referência usava 0,2, que reprovava 7 das 17 tentativas
 * vivas (41%). Uma calibração intermediária em 0,6 foi feita com dados de UMA
 * pessoa e caiu quando a segunda pessoa foi medida — o "vão limpo" de 0,47 era o
 * vão daquela pessoa, não o do modelo.
 */
const ATTACK_THRESHOLD = 0.9;

/**
 * ── Limiar de RECUSA: 0,99, e só por unanimidade ────────────────────────────
 *
 * O `ATTACK_THRESHOLD` acima continua sendo o ponto de MEDIÇÃO — é ele que
 * classifica a amostra no log e alimenta a recalibração. Este aqui é outra
 * coisa: o ponto a partir do qual o coletor RECUSA alguém.
 *
 * Separá-los foi a resposta ao que o comentário do limiar já previa em 30/08/2026:
 * *"a margem é fina — qualquer mudança de câmera, luz ou distância pode empurrar
 * um rosto vivo para cima e voltar a barrá-lo"*. Foi exatamente o que aconteceu.
 * A calibração de 0,90 saiu de um Galaxy S22; a frota roda em tablets de posto,
 * com outra câmera e outra luz, e colaboradores reais passaram a ser recusados
 * como "não é uma pessoa presente".
 *
 * O modelo separa PESSOAS, não vivos de ataques: no próprio conjunto medido, o
 * vão entre o rosto vivo mais alto (0,895) e o ataque mais baixo (0,897) era de
 * **0,002**. Com um vão desse tamanho, qualquer limiar que barre ataque barra
 * gente — e barrar gente é dano diário e certo, enquanto a foto na tela é risco
 * ocasional num posto supervisionado.
 *
 * A 0,99 e por unanimidade, o que sobra é o ataque GROSSEIRO (o de 0,995 medido).
 * Os intermediários passam. É pouco, e é honesto sobre o que este modelo entrega:
 * **não trate isto como barreira de segurança.** O conserto de verdade continua
 * sendo trocar o modelo, não mexer no número.
 */
const REFUSE_THRESHOLD = 0.99;

/**
 * ── A prova de vida está DESLIGADA (08/09/2026) ─────────────────────────────
 *
 * Desligada, não removida: ela continua rodando e continua no log. O que sai é
 * só o poder de RECUSAR — `vivacidadeDoFrame` mede igual, o score aparece na
 * linha de diagnóstico de cada identificação, e é dele que vai sair a
 * recalibração quando houver dado da frota.
 *
 * O motivo é o de sempre, agora confirmado em campo: o modelo pontua por PESSOA,
 * não por vivacidade. O comentário do `ATTACK_THRESHOLD` acima já registrava um
 * vão de **0,002** entre o rosto vivo mais alto medido (0,895) e o ataque mais
 * baixo (0,897). Com esse vão não existe limiar que barre ataque sem barrar
 * gente: as duas calibrações tentadas — 0,90, e depois 0,99 exigindo unanimidade
 * — seguiram recusando colaborador legítimo. Recusar quem é de verdade é dano
 * diário e certo.
 *
 * ⚠️ O que se perde: nada que já funcionasse direito. A porta pegava o ataque
 * GROSSEIRO e só — o próprio comentário acima diz, em negrito, para não tratar
 * isto como barreira de segurança. O que continua no lugar são as defesas que
 * sempre carregaram o peso: o posto é supervisionado, a batida sai com foto
 * anexada, e a identificação exige folga sobre o 2º colocado.
 *
 * Para religar: `PROVA_DE_VIDA_ATIVA = true`. Antes disso, junte os scores do log
 * de gente real E de uma tentativa com foto NOS APARELHOS DA FROTA — a calibração
 * de 0,90 saiu de um Galaxy S22 e não sobreviveu ao primeiro aparelho diferente.
 */
const PROVA_DE_VIDA_ATIVA = false;

const OUTPUT_SIZE = 8;

let modelPromise: Promise<TensorflowModel | null> | null = null;

const loadModel = (): Promise<TensorflowModel | null> => {
  if (!modelPromise) {
    modelPromise = (async () => {
      try {
        // O fast-tflite chama TurboModuleRegistry.getEnforcing('Tflite') no escopo
        // do módulo: no Expo Go isso vira [GlobalError] FATAL antes mesmo do catch
        // aqui. Sondar o registro nativo evita o import. Ver services/NativeProbe.ts.
        if (!temModuloNativo('Tflite')) return null;
        const { loadTensorflowModel } = await import('react-native-fast-tflite');
        return await loadTensorflowModel(require('../assets/models/anti_spoof.tflite'));
      } catch {
        return null;
      }
    })();
  }
  return modelPromise;
};

const base64ToUint8Array = (base64: string): Uint8Array => {
  const binary = global.atob ? global.atob(base64) : Buffer.from(base64, 'base64').toString('binary');
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

// Crop com padding de 40% pra dar contexto ao modelo (bordas, fundo).
// Importante pro anti-spoof — diferente do reconhecimento, queremos ver moiré, bordas de tela, etc.
const expandBoundsForSpoof = (bounds: FaceBounds, imgW: number, imgH: number): FaceBounds => {
  const padX = bounds.size.width * 0.4;
  const padY = bounds.size.height * 0.4;
  const x = Math.max(0, bounds.origin.x - padX);
  const y = Math.max(0, bounds.origin.y - padY);
  const w = Math.min(imgW - x, bounds.size.width + padX * 2);
  const h = Math.min(imgH - y, bounds.size.height + padY * 2);
  return { origin: { x, y }, size: { width: w, height: h } };
};

const cropAndResize = async (
  imageUri: string,
  bounds: FaceBounds | null,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Uint8Array> => {
  const actions: ImageManipulator.Action[] = [];

  if (bounds) {
    const expanded = expandBoundsForSpoof(bounds, sourceWidth, sourceHeight);
    actions.push({
      crop: {
        originX: Math.round(expanded.origin.x),
        originY: Math.round(expanded.origin.y),
        width: Math.round(expanded.size.width),
        height: Math.round(expanded.size.height),
      },
    });
  }

  actions.push({ resize: { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE } });

  const result = await ImageManipulator.manipulateAsync(imageUri, actions, {
    base64: true,
    compress: 1,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  if (!result.base64) throw new Error('Falha ao extrair pixels do crop anti-spoof');

  const decoded = jpeg.decode(base64ToUint8Array(result.base64), { useTArray: true });
  return decoded.data;
};

const buildModelInput = (rgba: Uint8Array): Float32Array => {
  const total = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const input = new Float32Array(total * 3);
  for (let i = 0, j = 0; i < total; i++) {
    input[j++] = rgba[i * 4]     / 255;
    input[j++] = rgba[i * 4 + 1] / 255;
    input[j++] = rgba[i * 4 + 2] / 255;
  }
  return input;
};

export const FaceAntiSpoof = {
  /** Pré-carrega o modelo. Chamar no warmup junto com FaceRecognition. */
  warmup: async (): Promise<void> => {
    await loadModel();
  },

  /** O modelo carregou? Sem ele a prova de vida é fail-open (ver FaceEngine). */
  isAvailable: async (): Promise<boolean> => (await loadModel()) != null,

  /**
   * Analisa se a foto contém um rosto vivo (vs foto impressa, foto em tela, máscara).
   *
   * @returns `{ real, score }`. `real=true` quando score ≤ ATTACK_THRESHOLD.
   *          `score` é a probabilidade de ATAQUE (alto = fraude provável).
   */
  isReal: async (
    imageUri: string,
    bounds: FaceBounds | null,
    sourceWidth: number,
    sourceHeight: number,
  ): Promise<{ real: boolean; score: number }> => {
    const pixels = await cropAndResize(imageUri, bounds, sourceWidth, sourceHeight);
    return FaceAntiSpoof.avaliarTensor(buildModelInput(pixels));
  },

  /**
   * A mesma decisão, a partir do tensor 256×256×3 [0,1] JÁ montado.
   *
   * Existe para o pipeline de frame único: o `FaceEngine` decodifica o recorte do
   * rosto UMA vez e reamostra esse mesmo buffer para os três modelos. Pela porta
   * do `isReal` acima, cada chamada refazia recorte nativo + encode JPEG + base64 +
   * decode em JS — o ciclo que dominava o tempo da batida.
   */
  avaliarTensor: async (
    input: Float32Array,
  ): Promise<{ real: boolean; score: number }> => {
    const model = await loadModel();
    if (!model) throw new Error('Módulo TFLite indisponível (requer dev build)');

    // Defesa: o fast-tflite só valida shape/dtype em build DEBUG; em release um
    // mismatch de buffer pode estourar nativamente (não capturável). Validamos no
    // JS p/ degradar com Error capturável em vez de fechar o app.
    const inT: any = (model as any).inputs?.[0];
    if (inT?.dataType && inT.dataType !== 'float32') {
      throw new Error(`anti_spoof.tflite dtype ${inT.dataType} (esperado float32)`);
    }
    const inElems = Array.isArray(inT?.shape)
      ? inT.shape.reduce((a: number, n: number) => a * (n || 1), 1)
      : 0;
    if (inElems && inElems !== input.length) {
      throw new Error(`anti_spoof.tflite espera ${inElems} elems, recebeu ${input.length}`);
    }

    const outputs = await model.run([input]);
    // Casa as saídas por NOME (clss_pred / leaf_node_mask) quando disponível, com
    // fallback p/ a ordem 0/1 — assim, se o conversor inverter a ordem dos tensores,
    // o score continua correto (senão liberaria spoof silenciosamente).
    const outInfos: any[] = (model as any).outputs ?? [];
    const idxByName = (needle: string, fallback: number) => {
      const i = outInfos.findIndex((o) =>
        String(o?.name ?? '').toLowerCase().includes(needle),
      );
      return i >= 0 ? i : fallback;
    };
    const classPred = outputs[idxByName('clss', 0)] as Float32Array;
    const leafMask = outputs[idxByName('leaf', 1)] as Float32Array;

    if (!classPred || !leafMask || classPred.length < OUTPUT_SIZE || leafMask.length < OUTPUT_SIZE) {
      throw new Error(
        `Output anti-spoof inesperado (clss=${classPred?.length}, leaf=${leafMask?.length})`
      );
    }

    let score = 0;
    for (let i = 0; i < OUTPUT_SIZE; i++) {
      score += classPred[i] * leafMask[i];
    }

    return { real: score <= ATTACK_THRESHOLD, score };
  },

  CONFIG: {
    INPUT_SIZE: MODEL_INPUT_SIZE,
    /** Classifica a amostra no log. NÃO é o ponto de recusa. */
    ATTACK_THRESHOLD,
    /** A partir daqui, e só por unanimidade, o coletor recusaria. */
    REFUSE_THRESHOLD,
    /** Desligada: mede e registra no log, mas não recusa ninguém. */
    PROVA_DE_VIDA_ATIVA,
  },
};
