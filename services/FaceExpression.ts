import * as ImageManipulator from 'expo-image-manipulator';
import jpeg from 'jpeg-js';
import type { TensorflowModel } from 'react-native-fast-tflite';

import type { FaceBounds } from './FaceRecognition';
import { temModuloNativo } from './NativeProbe';

// Classificação de expressão facial — modelo FER+ (ferplus_model_pd_best.tflite,
// repo vicksam/fer-model), no MESMO padrão de FaceRecognition/FaceAntiSpoof.
//   Entrada : 48x48x1 (grayscale), pixel/255 → [0,1]
//   Saída   : 8 floats (probabilidades); argmax = classe
//   Ordem   : 0 neutral, 1 happiness, 2 surprise, 3 sadness, 4 anger, 5 disgust, 6 fear, 7 contempt
const MODEL_INPUT_SIZE = 48;
const NUM_CLASSES = 8;

// Índice da classe FER+ → valor do campo `expressao`. O domínio não tem "desprezo",
// então contempt cai em "padrão".
const EXPRESSAO_POR_CLASSE = [
  'padrão', // 0 neutral
  'feliz', // 1 happiness
  'surpreso', // 2 surprise
  'triste', // 3 sadness
  'nervoso', // 4 anger
  'com nojo', // 5 disgust
  'com medo', // 6 fear
  'padrão', // 7 contempt (sem rótulo próprio)
];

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
        return await loadTensorflowModel(require('../assets/models/emotion.tflite'));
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

// Recorte do rosto com leve padding — o FER é treinado em rostos bem enquadrados.
const expandBounds = (bounds: FaceBounds, imgW: number, imgH: number, factor = 0.1): FaceBounds => {
  const padX = bounds.size.width * factor;
  const padY = bounds.size.height * factor;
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

  if (bounds && sourceWidth > 0 && sourceHeight > 0) {
    const expanded = expandBounds(bounds, sourceWidth, sourceHeight);
    actions.push({
      crop: {
        originX: Math.round(expanded.origin.x),
        originY: Math.round(expanded.origin.y),
        width: Math.round(Math.max(1, expanded.size.width)),
        height: Math.round(Math.max(1, expanded.size.height)),
      },
    });
  }

  actions.push({ resize: { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE } });

  const result = await ImageManipulator.manipulateAsync(imageUri, actions, {
    base64: true,
    compress: 1,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  if (!result.base64) throw new Error('Falha ao extrair pixels do crop de expressão');

  const decoded = jpeg.decode(base64ToUint8Array(result.base64), { useTArray: true });
  return decoded.data;
};

// Grayscale (luma) normalizado [0,1], 1 canal — formato esperado pelo FER+.
const buildModelInput = (rgba: Uint8Array): Float32Array => {
  const total = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const input = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    input[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  return input;
};

export const FaceExpression = {
  /** Pré-carrega o modelo (chamar no warmup junto com FaceRecognition/AntiSpoof). */
  warmup: async (): Promise<void> => {
    await loadModel();
  },

  /**
   * Classifica a expressão facial da foto em um dos valores do campo `expressao`:
   * 'com medo', 'com nojo', 'feliz', 'nervoso', 'padrão', 'surpreso', 'triste'.
   * Retorna `null` se o modelo TFLite não estiver disponível (ex.: build sem nativo)
   * ou se algo falhar — o caller decide o default.
   */
  classify: async (
    imageUri: string,
    bounds: FaceBounds | null,
    sourceWidth: number,
    sourceHeight: number,
  ): Promise<string | null> => {
    const model = await loadModel();
    if (!model) return null;

    const pixels = await cropAndResize(imageUri, bounds, sourceWidth, sourceHeight);
    return FaceExpression.classificarTensor(buildModelInput(pixels));
  },

  /**
   * A mesma classificação, a partir do tensor 48×48×1 [0,1] JÁ montado.
   * Ver a justificativa em `FaceAntiSpoof.avaliarTensor`: um decode por batida,
   * compartilhado pelos três modelos.
   */
  classificarTensor: async (input: Float32Array): Promise<string | null> => {
    const model = await loadModel();
    if (!model) return null;

    // Defesa: o fast-tflite só valida shape/dtype em build DEBUG; em release, um
    // model.run com buffer de tamanho/tipo errado pode estourar nativamente (não
    // capturável por try/catch). Validamos no JS p/ degradar (vira null no caller)
    // em vez de fechar o app caso o emotion.tflite seja trocado por outro shape.
    const inT: any = (model as any).inputs?.[0];
    if (inT?.dataType && inT.dataType !== 'float32') {
      throw new Error(`emotion.tflite dtype ${inT.dataType} (esperado float32)`);
    }
    const inElems = Array.isArray(inT?.shape)
      ? inT.shape.reduce((a: number, n: number) => a * (n || 1), 1)
      : 0;
    if (inElems && inElems !== input.length) {
      throw new Error(`emotion.tflite espera ${inElems} elems, recebeu ${input.length}`);
    }

    const outputs = await model.run([input]);
    const probs = outputs[0] as Float32Array;
    if (!probs || probs.length < NUM_CLASSES) return null;

    let best = 0;
    for (let i = 1; i < NUM_CLASSES; i++) {
      if (probs[i] > probs[best]) best = i;
    }
    return EXPRESSAO_POR_CLASSE[best] ?? 'padrão';
  },

  LABELS: EXPRESSAO_POR_CLASSE,
};
