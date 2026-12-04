import { Platform } from "react-native";

import TirvuFaceVision from "@/modules/tirvu-face-vision";

import { temModuloExpo } from "./NativeProbe";

/**
 * Camada fina que escolhe o detector facial por plataforma.
 *
 *   iOS      → Vision (Apple), pelo módulo local modules/tirvu-face-vision.
 *   Android  → expo-face-detector (ML Kit), exatamente como sempre foi.
 *
 * POR QUE O iOS TROCOU DE LIB. O `expo-face-detector` não serve no iOS por dois motivos
 * independentes — ambos medidos no app do colaborador, que roda o MESMO motor de
 * reconhecimento sobre o MESMO detector:
 *
 *   1. Devolve SEMPRE zero rostos. As hipóteses de orientação/EXIF/enquadramento foram
 *      descartadas com medição nos frames reais do aparelho (665×1440, rosto de frente
 *      ocupando ~73–78% da largura, pixels em pé, EXIF Orientation = 1). No MESMO arquivo:
 *      Vision → 1 rosto, ML Kit → 0 rostos. A lib é deprecada e recomenda substituição.
 *   2. Está preso no GoogleMLKit 2.6.0 (2021), cujos pods são `.framework` FAT com x86_64
 *      e arm64-**device**, sem slice arm64-simulador — o link do simulador quebrava em Mac
 *      Apple Silicon.
 *
 * Por isso o `expo-face-detector` está fora do autolinking do iOS
 * (package.json → expo.autolinking.ios.exclude). No iPhone/iPad quem detecta é o Vision,
 * que faz parte do SDK do sistema e não traz pod nenhum.
 *
 * ⚠️ NADA DO ANDROID MUDA. O caminho abaixo para Android é byte a byte o que
 * FaceEngine/FaceRecognition já faziam: mesma sondagem do registro nativo, mesmo
 * `import()`, mesmas opções de detecção, mesmo formato de retorno.
 */

export type FaceBoundsCompat = {
  origin: { x: number; y: number };
  size: { width: number; height: number };
};

/**
 * ⚠️ O contrato é mais largo que `bounds` porque o reconhecimento **alinha** o
 * rosto antes de gerar o descritor, e o alinhamento por 5 pontos
 * (`FaceAlign.cincoPontos`) precisa dos landmarks. Sem eles não sai um descritor
 * pior — sai o descritor de outra coisa, e o app recusa todo mundo com
 * "rosto encoberto".
 *
 * Os campos de ângulo e classificação alimentam as portas de qualidade
 * (`FaceQualidade`). Os landmarks chegam em `bruto`, porque o nome do campo varia
 * por versão do detector — quem normaliza isso é o `cincoPontos`, que aceita
 * `leftEyePosition` e `LEFT_EYE`.
 */
export type RostoDetectado = {
  bounds: FaceBoundsCompat;
  rollAngle?: number;
  yawAngle?: number;
  leftEyeOpenProbability?: number;
  rightEyeOpenProbability?: number;
  smilingProbability?: number;
  faceID?: number;
  /** Índice aberto: os landmarks vêm aqui, com o nome que o detector usar. */
  [chave: string]: any;
};

export type ResultadoDeteccao = {
  faces: RostoDetectado[];
  image: { width: number; height: number };
};

let FaceDetectorModule: any = null;
let detectorSondado = false;

/** Carrega o expo-face-detector (caminho Android). Devolve null se não estiver no build. */
const carregarMlKit = async (): Promise<any> => {
  if (detectorSondado) return FaceDetectorModule;
  detectorSondado = true;

  // Pergunta ao registro nativo ANTES de importar: o expo-face-detector chama
  // `requireNativeModule('ExpoFaceDetector')` no escopo do módulo, e no Expo Go isso vira
  // `[GlobalError] FATAL` (tela vermelha) mesmo dentro de try/catch — o erro sobe ao
  // handler global antes do catch. Ver services/NativeProbe.ts.
  if (!temModuloExpo("ExpoFaceDetector")) {
    FaceDetectorModule = null;
    return null;
  }

  try {
    FaceDetectorModule = await import("expo-face-detector");
  } catch (e) {
    console.warn("[FaceDetect] expo-face-detector indisponível:", e);
    FaceDetectorModule = null;
  }
  return FaceDetectorModule;
};

/**
 * Existe detector neste build? É o que decide o aviso de "reconhecimento indisponível"
 * nas telas — sem isso o coletor ficaria "procurando rosto" para sempre, em silêncio.
 *
 * As duas plataformas entregam LANDMARKS, com os mesmos nomes (`LEFT_EYE`,
 * `RIGHT_EYE`, `LEFT_MOUTH`, `RIGHT_MOUTH`) — é o que o alinhamento consome.
 *
 * ⚠️ No iOS o nariz não vem, de propósito: o `nose` do Vision é região de contorno
 * e não corresponde ao `NOSE_BASE` do ML Kit. O `FaceAlign.cincoPontos` trata o
 * nariz como opcional e alinha com 4 pontos, que bastam para uma similaridade.
 */
export const detectorDisponivel = async (): Promise<boolean> => {
  if (Platform.OS === "ios") return TirvuFaceVision != null;
  return (await carregarMlKit()) != null;
};

/**
 * Detecta rostos numa imagem em disco.
 *
 * Sempre no modo preciso: o coletor decide identidade a partir do recorte do rosto, e um
 * bounding box ruim vira embedding ruim — 5 ms a mais valem menos que uma batida no nome
 * errado. Lista vazia quando não há detector, para o chamador tratar como "sem rosto".
 */
export const detectarRostos = async (uri: string): Promise<ResultadoDeteccao> => {
  const vazio: ResultadoDeteccao = { faces: [], image: { width: 0, height: 0 } };

  if (Platform.OS === "ios") {
    if (!TirvuFaceVision) return vazio;
    // Recebe o arquivo ORIGINAL de propósito: o nativo já aplica a orientação nos pixels
    // antes de detectar, então não é preciso um decode+reencode extra no JS.
    const res = await TirvuFaceVision.detectFaces(uri);
    return {
      faces: (res?.faces ?? []) as unknown as RostoDetectado[],
      image: {
        width: Number(res?.image?.width) || 0,
        height: Number(res?.image?.height) || 0,
      },
    };
  }

  const detector = await carregarMlKit();
  if (!detector) return vazio;

  // ⚠️ `all` nos dois, não `none`.
  //
  // O `none` vinha do pipeline ANTERIOR, que mandava o recorte cru ao modelo sem
  // alinhar. Desde a reestruturação (30/08/2026) o descritor só existe a partir do
  // quadro canônico, e o quadro canônico só existe a partir dos 5 pontos.
  //
  // As classificações (olho aberto, sorriso) alimentam as portas de qualidade. São
  // baratas perto do custo de decodificar o JPEG, que já foi pago aqui.
  const res = await detector.detectFacesAsync(uri, {
    mode: detector.FaceDetectorMode.accurate,
    detectLandmarks: detector.FaceDetectorLandmarks.all,
    runClassifications: detector.FaceDetectorClassifications.all,
  });

  return {
    faces: (res?.faces ?? []) as RostoDetectado[],
    image: {
      width: Number(res?.image?.width) || 0,
      height: Number(res?.image?.height) || 0,
    },
  };
};
