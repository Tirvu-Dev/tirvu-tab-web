import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import jpeg from 'jpeg-js';
import type { TensorflowModel } from 'react-native-fast-tflite';
import { detectarRostos, detectorDisponivel } from './FaceDetectorCompat';
import { temModuloNativo } from './NativeProbe';
import { TC } from "@/utils/i18n";

const MODEL_INPUT_SIZE = 112;
const EMBEDDING_SIZE = 192;
const SIMILARITY_THRESHOLD = 0.6;
const REFERENCE_STORAGE_KEY = '@TirvuMais:face_reference';

export type FaceBounds = {
  origin: { x: number; y: number };
  size: { width: number; height: number };
};

type StoredReference = {
  embedding: number[];
  updatedAt: number;
  sourceHash?: string;
  /** URI (em documentDirectory) da foto do cadastro facial, p/ preview na tela de dados. */
  imageUri?: string;
};

// Hash determinístico (djb2) — rápido o suficiente pra base64 grande, sem dep extra.
const hashBase64 = (base64: string): string => {
  let hash = 5381;
  for (let i = 0; i < base64.length; i++) {
    hash = ((hash << 5) + hash + base64.charCodeAt(i)) | 0;
  }
  return `${base64.length}_${(hash >>> 0).toString(36)}`;
};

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
        return await loadTensorflowModel(require('../assets/models/mobilefacenet.tflite'));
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

const expandBounds = (bounds: FaceBounds, imgW: number, imgH: number, factor = 0.25): FaceBounds => {
  const { origin, size } = bounds;
  const padX = Math.max(0, size.width * factor);
  const padY = Math.max(0, size.height * factor);

  let x = Math.max(0, origin.x - padX);
  let y = Math.max(0, origin.y - padY);
  let w = Math.max(1, size.width + padX * 2);
  let h = Math.max(1, size.height + padY * 2);

  if (x + w > imgW) {
    w = Math.max(1, imgW - x);
  }
  if (y + h > imgH) {
    h = Math.max(1, imgH - y);
  }
  if (x < 0) {
    x = 0;
  }
  if (y < 0) {
    y = 0;
  }

  return { origin: { x, y }, size: { width: w, height: h } };
};

const cropAndResize = async (
  imageUri: string,
  bounds: FaceBounds | null,
  sourceWidth: number,
  sourceHeight: number,
): Promise<{ pixels: Uint8Array; width: number; height: number }> => {
  const actions: ImageManipulator.Action[] = [];

  let validWidth = sourceWidth > 0 ? sourceWidth : 1920;
  let validHeight = sourceHeight > 0 ? sourceHeight : 1080;

  if (bounds) {
    const expanded = expandBounds(bounds, validWidth, validHeight);
    
    const cropW = Math.round(Math.max(1, expanded.size.width));
    const cropH = Math.round(Math.max(1, expanded.size.height));
    const cropX = Math.round(Math.max(0, Math.min(validWidth - cropW, expanded.origin.x)));
    const cropY = Math.round(Math.max(0, Math.min(validHeight - cropH, expanded.origin.y)));
    
    actions.push({
      crop: {
        originX: cropX,
        originY: cropY,
        width: cropW,
        height: cropH,
      },
    });
  }

  actions.push({ resize: { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE } });

  const result = await ImageManipulator.manipulateAsync(imageUri, actions, {
    base64: true,
    compress: 1,
    format: ImageManipulator.SaveFormat.JPEG,
  });

  if (!result.base64) {
    throw new Error('Falha ao extrair pixels da foto');
  }

  const decoded = jpeg.decode(base64ToUint8Array(result.base64), { useTArray: true });
  return { pixels: decoded.data, width: decoded.width, height: decoded.height };
};

const buildModelInput = (rgba: Uint8Array): Float32Array => {
  const total = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const input = new Float32Array(total * 3);

  for (let i = 0, j = 0; i < total; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    input[j++] = (r - 127.5) / 127.5;
    input[j++] = (g - 127.5) / 127.5;
    input[j++] = (b - 127.5) / 127.5;
  }

  return input;
};

const l2Normalize = (vector: Float32Array | number[]): Float32Array => {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] / norm;
  return out;
};

const cosineSimilarity = (a: Float32Array | number[], b: Float32Array | number[]): number => {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
};

export const FaceRecognition = {
  /** Pré-carrega o modelo em memória (use no login pra evitar latência no ponto). */
  warmup: async (): Promise<void> => {
    await loadModel();
  },

  /**
   * O modelo TFLite realmente carregou? `false` no Expo Go e em qualquer build sem o
   * módulo nativo (`react-native-fast-tflite`). Quem chama decide o que fazer — aqui
   * não se lança exceção, porque a resposta "não dá" é uma informação legítima.
   */
  isAvailable: async (): Promise<boolean> => (await loadModel()) != null,

  /**
   * Gera o embedding facial a partir de uma foto.
   * Se `bounds` for informado (do FaceDetector), recorta o rosto antes — mais preciso.
   */
  generateEmbedding: async (
    imageUri: string,
    bounds: FaceBounds | null,
    sourceWidth: number,
    sourceHeight: number,
  ): Promise<Float32Array> => {
    const model = await loadModel();
    if (!model) throw new Error('Módulo TFLite indisponível (requer dev build)');
    const { pixels } = await cropAndResize(imageUri, bounds, sourceWidth, sourceHeight);
    const input = buildModelInput(pixels);

    // Defesa: o fast-tflite só valida shape/dtype em build DEBUG; em release um
    // mismatch de buffer pode estourar nativamente (não capturável). Validamos no
    // JS p/ degradar com Error capturável em vez de fechar o app.
    const inT: any = (model as any).inputs?.[0];
    if (inT?.dataType && inT.dataType !== 'float32') {
      throw new Error(`mobilefacenet.tflite dtype ${inT.dataType} (esperado float32)`);
    }
    const inElems = Array.isArray(inT?.shape)
      ? inT.shape.reduce((a: number, n: number) => a * (n || 1), 1)
      : 0;
    if (inElems && inElems !== input.length) {
      throw new Error(`mobilefacenet.tflite espera ${inElems} elems, recebeu ${input.length}`);
    }

    const outputs = await model.run([input]);
    const raw = outputs[0] as Float32Array;

    if (!raw || raw.length !== EMBEDDING_SIZE) {
      throw new Error(`Embedding inesperado (esperado ${EMBEDDING_SIZE}, veio ${raw?.length})`);
    }

    return l2Normalize(raw);
  },

  /**
   * Embedding a partir do tensor NHWC 112×112×3 JÁ montado e normalizado.
   *
   * É por aqui que o `FaceEngine` fala com este modelo quando o ONNX Runtime não
   * está disponível: o recorte já vem ALINHADO pelos 5 pontos (o MobileFaceNet ganha
   * com isso tanto quanto o ArcFace) e os pixels já foram decodificados uma vez.
   * O `generateEmbedding` acima continua existindo para os caminhos antigos, que
   * partem de uma URI.
   */
  embeddingDeTensor: async (input: Float32Array): Promise<Float32Array | null> => {
    const model = await loadModel();
    if (!model) return null;

    const inT: any = (model as any).inputs?.[0];
    if (inT?.dataType && inT.dataType !== 'float32') {
      throw new Error(`mobilefacenet.tflite dtype ${inT.dataType} (esperado float32)`);
    }
    const inElems = Array.isArray(inT?.shape)
      ? inT.shape.reduce((a: number, n: number) => a * (n || 1), 1)
      : 0;
    if (inElems && inElems !== input.length) {
      throw new Error(`mobilefacenet.tflite espera ${inElems} elems, recebeu ${input.length}`);
    }

    const outputs = await model.run([input]);
    const raw = outputs[0] as Float32Array;
    if (!raw || raw.length !== EMBEDDING_SIZE) {
      throw new Error(`Embedding inesperado (esperado ${EMBEDDING_SIZE}, veio ${raw?.length})`);
    }
    return l2Normalize(raw);
  },

  /** Compara dois embeddings já normalizados. Retorna similaridade [0,1]. */
  compare: (a: Float32Array | number[], b: Float32Array | number[]): number => {
    return cosineSimilarity(a, b);
  },

  /** Verifica se a similaridade passa do threshold. */
  isMatch: (similarity: number): boolean => similarity >= SIMILARITY_THRESHOLD,

  /** Salva o embedding de referência do colaborador no device. */
  saveReference: async (embedding: Float32Array, sourceHash?: string, imageUri?: string): Promise<void> => {
    const payload: StoredReference = {
      embedding: Array.from(embedding),
      updatedAt: Date.now(),
      sourceHash,
      imageUri,
    };
    await AsyncStorage.setItem(REFERENCE_STORAGE_KEY, JSON.stringify(payload));
  },

  /** Lê o embedding de referência salvo. Retorna null se não houver cadastro. */
  loadReference: async (): Promise<Float32Array | null> => {
    const raw = await AsyncStorage.getItem(REFERENCE_STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredReference;
      if (!Array.isArray(parsed.embedding) || parsed.embedding.length !== EMBEDDING_SIZE) {
        return null;
      }
      return Float32Array.from(parsed.embedding);
    } catch {
      return null;
    }
  },

  /** Lê o hash da foto que originou a referência salva (pra evitar reprocessar). */
  loadReferenceHash: async (): Promise<string | null> => {
    const raw = await AsyncStorage.getItem(REFERENCE_STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredReference;
      return parsed.sourceHash ?? null;
    } catch {
      return null;
    }
  },

  hasReference: async (): Promise<boolean> => {
    const ref = await FaceRecognition.loadReference();
    return ref != null;
  },

  clearReference: async (): Promise<void> => {
    // Remove também a foto persistida do cadastro.
    try {
      const raw = await AsyncStorage.getItem(REFERENCE_STORAGE_KEY);
      const uri = raw ? (JSON.parse(raw) as StoredReference).imageUri : null;
      if (uri) {
        try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    await AsyncStorage.removeItem(REFERENCE_STORAGE_KEY);
  },

  /**
   * Persiste a foto do cadastro facial (BiometricSetup/câmera) em documentDirectory,
   * com nome único (evita cache do componente <Image> ao re-cadastrar) e removendo a
   * imagem anterior. Retorna a nova URI persistida, ou null em caso de falha.
   */
  persistReferenceImage: async (srcUri: string): Promise<string | null> => {
    try {
      if (!srcUri) return null;
      // Nome do arquivo anterior (pra remover após copiar o novo).
      let oldName: string | null = null;
      try {
        const raw = await AsyncStorage.getItem(REFERENCE_STORAGE_KEY);
        if (raw) oldName = (JSON.parse(raw) as StoredReference).imageUri ?? null;
      } catch { /* ignore */ }

      const dir = (FileSystem as any).documentDirectory;
      if (!dir) return null;
      const fileName = `biometria_ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
      const destUri = `${dir}${fileName}`;

      // Persiste via ImageManipulator (lê file://, content://, ph:// de forma confiável —
      // o MESMO caminho que o generateEmbedding já usa), gerando um JPEG pequeno em cache;
      // depois copia para documentDirectory. Evita falha silenciosa do copyAsync direto
      // sobre a URI bruta da câmera (que pode não ser um file:// puro).
      let persisted = false;
      try {
        const manip = await ImageManipulator.manipulateAsync(
          srcUri,
          [{ resize: { width: 512 } }],
          { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG },
        );
        if (manip && manip.uri) {
          await FileSystem.copyAsync({ from: manip.uri, to: destUri });
          persisted = true;
          try { await FileSystem.deleteAsync(manip.uri, { idempotent: true }); } catch { /* ignore */ }
        }
      } catch (e) { console.warn("[BIO] persist via manipulator falhou:", e); }

      // Fallback: cópia direta da URI de origem.
      if (!persisted) {
        await FileSystem.copyAsync({ from: srcUri, to: destUri });
      }

      const info = await FileSystem.getInfoAsync(destUri);
      if (!info.exists) return null;

      // Remove a imagem anterior (reconstrói do documentDirectory ATUAL + nome do arquivo).
      const oldBase = oldName ? oldName.split("/").pop() : null;
      if (oldBase && oldBase !== fileName) {
        try { await FileSystem.deleteAsync(`${dir}${oldBase}`, { idempotent: true }); } catch { /* ignore */ }
      }

      // IMPORTANTE: guarda só o NOME do arquivo (relativo), não a URI absoluta. O caminho
      // absoluto do documentDirectory muda entre execuções/updates (principalmente no iOS),
      // o que faria a URI salva ficar inválida e a foto "sumir" ao reiniciar o app.
      return fileName;
    } catch {
      return null;
    }
  },

  /** URI da foto do cadastro facial salvo (BiometricSetup/câmera), ou null se não existir. */
  getReferenceImageUri: async (): Promise<string | null> => {
    try {
      const raw = await AsyncStorage.getItem(REFERENCE_STORAGE_KEY);
      if (!raw) return null;
      const stored = (JSON.parse(raw) as StoredReference).imageUri;
      if (!stored) return null;
      // Reconstrói a URI a partir do documentDirectory ATUAL — uma URI absoluta salva fica
      // inválida quando o container muda (iOS/updates). Aceita o formato novo (só o nome)
      // E o antigo (URI absoluta), sempre usando apenas o nome do arquivo.
      const dir = (FileSystem as any).documentDirectory || "";
      const fileName = String(stored).split("/").pop() || String(stored);
      const uri = `${dir}${fileName}`;
      const info = await FileSystem.getInfoAsync(uri);
      return info.exists ? uri : null;
    } catch {
      return null;
    }
  },

  /**
   * Cadastra (ou atualiza) o embedding de referência a partir de uma foto base64.
   * Usa hash da foto pra evitar reprocessar quando o backend manda a mesma foto.
   * Retorna `skipped=true` quando a foto já estava processada.
   */
  enrollFromBase64: async (base64: string): Promise<{
    enrolled: boolean;
    skipped: boolean;
    reason?: string;
    similarity?: number;
  }> => {
    if (!base64 || base64.length < 100) {
      return { enrolled: false, skipped: false, reason: TC("Foto vazia ou inválida") };
    }

    const sourceHash = hashBase64(base64);
    const existingHash = await FaceRecognition.loadReferenceHash();
    if (existingHash === sourceHash) {
      return { enrolled: false, skipped: true };
    }

    const tempUri = `${(FileSystem as any).cacheDirectory}face_enroll_${Date.now()}.jpg`;
    try {
      await FileSystem.writeAsStringAsync(tempUri, base64, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const info = await FileSystem.getInfoAsync(tempUri);
      if (!info.exists) {
        return { enrolled: false, skipped: false, reason: TC("Falha ao salvar foto temporária") };
      }

      const detector = await detectorDisponivel();
      let bounds: FaceBounds | null = null;
      let imgW = 0;
      let imgH = 0;

      if (detector) {
        try {
          const detection = await detectarRostos(tempUri);

          if (!detection?.faces?.length) {
            return { enrolled: false, skipped: false, reason: TC("Nenhum rosto identificado na foto cadastrada") };
          }

          const face = detection.faces[0];
          bounds = face?.bounds ?? null;
          imgW = Number(detection.image?.width) || 0;
          imgH = Number(detection.image?.height) || 0;
        } catch {
          // Detector indisponível (expo-face-detector removido no SDK 51+) → usa a
          // imagem inteira (sem recorte). Não bloqueia o cadastro.
          bounds = null;
          imgW = 0;
          imgH = 0;
        }
      }

      const embedding = await FaceRecognition.generateEmbedding(tempUri, bounds, imgW, imgH);
      // Persiste a foto ANTES do finally apagar o tempUri da cache.
      const savedImageUri = await FaceRecognition.persistReferenceImage(tempUri);
      await FaceRecognition.saveReference(embedding, sourceHash, savedImageUri ?? undefined);

      return { enrolled: true, skipped: false };
    } catch (err: any) {
      return { enrolled: false, skipped: false, reason: err?.message || TC("Falha ao gerar embedding") };
    } finally {
      try {
        await FileSystem.deleteAsync(tempUri, { idempotent: true });
      } catch {
        // ignora — arquivo temporário em cacheDirectory é limpo pelo SO
      }
    }
  },

  /**
   * Cadastra o embedding a partir de uma URI de câmera (uso no onboarding).
   * Não requer base64 — aceita diretamente a URI retornada por takePictureAsync.
   */
  enrollFromUri: async (
    imageUri: string,
    bounds: FaceBounds | null,
    sourceWidth: number,
    sourceHeight: number,
  ): Promise<{ enrolled: boolean; reason?: string }> => {
    try {
      const detector = await detectorDisponivel();
      let detectedBounds: FaceBounds | null = bounds;
      let imgW = sourceWidth;
      let imgH = sourceHeight;

      if (detector) {
        try {
          const detection = await detectarRostos(imageUri);

          if (!detection?.faces?.length) {
            // NÃO bloqueia o cadastro por detecção (ex.: olhos fechados, ângulo, luz):
            // segue com os bounds aproximados (centro). O usuário está cadastrando
            // intencionalmente — nunca validamos olhos fechados no cadastro/atualização.
            detectedBounds = bounds;
            imgW = sourceWidth;
            imgH = sourceHeight;
          } else {
            const face = detection.faces[0];
            detectedBounds = face?.bounds ?? null;
            imgW = Number(detection.image?.width) || sourceWidth;
            imgH = Number(detection.image?.height) || sourceHeight;
          }
        } catch {
          // Detector indisponível neste build (expo-face-detector foi removido a partir
          // do Expo SDK 51). Usa os bounds aproximados (centro) já fornecidos — não
          // bloqueia o cadastro nem lança "value is undefined, expected an object".
          detectedBounds = bounds;
          imgW = sourceWidth;
          imgH = sourceHeight;
        }
      }

      const embedding = await FaceRecognition.generateEmbedding(imageUri, detectedBounds, imgW, imgH);
      const savedImageUri = await FaceRecognition.persistReferenceImage(imageUri);
      console.log("[BIO] enrollFromUri: savedImageUri=", savedImageUri);
      await FaceRecognition.saveReference(embedding, `camera_${Date.now()}`, savedImageUri ?? undefined);
      return { enrolled: true };
    } catch (err: any) {
      return { enrolled: false, reason: err?.message || TC("Falha ao gerar embedding") };
    }
  },

  /**
   * Verifica uma foto contra a referência salva.
   * Retorna { matched, similarity }. Se não houver referência, retorna matched=false.
   */
  verifyAgainstReference: async (
    imageUri: string,
    bounds: FaceBounds | null,
    sourceWidth: number,
    sourceHeight: number,
  ): Promise<{ matched: boolean; similarity: number; hasReference: boolean }> => {
    const reference = await FaceRecognition.loadReference();
    if (!reference) {
      return { matched: false, similarity: 0, hasReference: false };
    }

    const candidate = await FaceRecognition.generateEmbedding(imageUri, bounds, sourceWidth, sourceHeight);
    const similarity = cosineSimilarity(reference, candidate);
    return {
      matched: similarity >= SIMILARITY_THRESHOLD,
      similarity,
      hasReference: true,
    };
  },

  CONFIG: {
    INPUT_SIZE: MODEL_INPUT_SIZE,
    EMBEDDING_SIZE,
    THRESHOLD: SIMILARITY_THRESHOLD,
  },
};
