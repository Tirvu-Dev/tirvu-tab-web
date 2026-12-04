/**
 * `expo-face-detector` (ML Kit) no navegador → @vladmandic/face-api: TinyFaceDetector + os 68
 * pontos, carregado de public/vendor/face-api por <script>.
 *
 * É o MESMO detector e o MESMO recorte de pontos do tab web do portal (TirvuColaborador:
 * assets/face/arcface/arcface.js `_cincoPontos`, assets/script/pages/deteccao-facial-tab.js) —
 * quem gravou boa parte dos `descritor` do banco. Então o alinhamento do ArcFace aqui sai igual
 * ao de lá:
 *   olhos = média dos pontos 36–41 e 42–47 · nariz = ponta (30) · boca = cantos 48 e 54.
 *
 * Devolve o formato do ML Kit que o app lê (services/FaceDetectorCompat.ts, FaceEngine.detectar,
 * FaceAlign.cincoPontos): `bounds`, `rollAngle`, `yawAngle`, `left/rightEyePosition`,
 * `noseBasePosition`, `left/rightMouthPosition`, probabilidades de olho aberto e sorriso.
 * Esquerda/direita = lado da IMAGEM (como o app espera). Coordenadas em pixels da imagem.
 */
import { carregarImagem, carregarScript } from "./carregar";

export const FaceDetectorMode = { fast: 1, accurate: 2 } as const;
export const FaceDetectorLandmarks = { none: 1, all: 2 } as const;
export const FaceDetectorClassifications = { none: 1, all: 2 } as const;

type Ponto = { x: number; y: number };

let carregando: Promise<any> | null = null;

function faceApi(): Promise<any> {
  if (!carregando) {
    carregando = (async () => {
      await carregarScript("/vendor/face-api/face-api.js");
      const faceapi = (window as any).faceapi;
      if (!faceapi) throw new Error("face-api não carregou");
      try {
        await faceapi.tf.setBackend("webgl");
      } catch {
        await faceapi.tf.setBackend("cpu");
      }
      await faceapi.tf.ready();
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri("/vendor/face-api/model"),
        faceapi.nets.faceLandmark68Net.loadFromUri("/vendor/face-api/model"),
      ]);
      await aquecerShaders(faceapi);
      return faceapi;
    })();
    carregando.catch(() => (carregando = null));
  }
  return carregando;
}

/**
 * No WebGL, cada tamanho de entrada compila os shaders na primeira detecção (medido: ~4 s no
 * 416, ~1,6 s no 608). Roda uma vez cada tamanho usado num quadro vazio, e os 68 pontos, antes
 * da primeira pessoa chegar ao coletor.
 */
async function aquecerShaders(faceapi: any): Promise<void> {
  try {
    const c = document.createElement("canvas");
    c.width = 96;
    c.height = 96;
    c.getContext("2d")?.fillRect(0, 0, 96, 96);
    for (const o of [...OPCOES_CICLO, ...OPCOES_FOTO]) {
      await faceapi.detectAllFaces(c, new faceapi.TinyFaceDetectorOptions(o));
    }
    await faceapi.detectFaceLandmarks(c);
  } catch {
    /* aquecimento é só desempenho */
  }
}

// O módulo é importado quando o motor facial sobe (FaceEngine.aquecer, na Home): já começa a
// baixar os pesos e compilar, em segundo plano.
if (typeof window !== "undefined") setTimeout(() => void faceApi().catch(() => {}), 0);

/** Pré-carrega o detector (a primeira detecção não paga o download dos pesos). */
export function __aquecer(): Promise<void> {
  return faceApi().then(() => undefined);
}

const media = (p: Ponto[], ini: number, fim: number): Ponto => {
  let x = 0;
  let y = 0;
  for (let i = ini; i <= fim; i++) {
    x += p[i].x;
    y += p[i].y;
  }
  const n = fim - ini + 1;
  return { x: x / n, y: y / n };
};
const dist = (a: Ponto, b: Ponto) => Math.hypot(a.x - b.x, a.y - b.y);

/** Abertura do olho (EAR) do tab web: (|p1−p5| + |p2−p4|) / (2·|p0−p3|). */
const abertura = (p: Ponto[], i: number): number | null => {
  const largura = dist(p[i], p[i + 3]);
  if (!largura) return null;
  return (dist(p[i + 1], p[i + 5]) + dist(p[i + 2], p[i + 4])) / (2 * largura);
};

/**
 * EAR → "probabilidade de olho aberto" no corte do app (fechado = abaixo de 0,3). O tab web
 * considera fechado abaixo de EAR 0,12: a reta passa por (0,12 → 0,3) e satura em EAR 0,26.
 */
const probOlhoAberto = (ear: number | null): number | undefined =>
  ear == null ? undefined : Math.max(0, Math.min(1, (ear - 0.06) / 0.2));

/** Sorriso (só o reserva do app quando falta o modelo de expressão): boca larga para os olhos. */
const probSorriso = (p: Ponto[], olhoE: Ponto, olhoD: Ponto): number => {
  const razao = dist(p[48], p[54]) / Math.max(1, dist(olhoE, olhoD));
  return Math.max(0, Math.min(1, (razao - 0.95) / 0.3));
};

function paraMlKit(det: any, indice: number) {
  const box = det.detection.box;
  const p: Ponto[] = det.landmarks.positions;
  const olhoA = media(p, 36, 41);
  const olhoB = media(p, 42, 47);
  const [olhoE, olhoD] = olhoA.x <= olhoB.x ? [olhoA, olhoB] : [olhoB, olhoA];
  const [bocaE, bocaD] = p[48].x <= p[54].x ? [p[48], p[54]] : [p[54], p[48]];

  // Roll pela linha dos olhos; yaw pela assimetria nariz × contorno do rosto (modelo do tab web).
  const roll = (Math.atan2(olhoD.y - olhoE.y, olhoD.x - olhoE.x) * 180) / Math.PI;
  const dE = p[30].x - p[0].x;
  const dD = p[16].x - p[30].x;
  const assimetria = dE + dD > 0 ? (dE - dD) / (dE + dD) : 0;
  const yaw = (Math.asin(Math.max(-1, Math.min(1, assimetria))) * 180) / Math.PI;

  const earA = abertura(p, 36);
  const earB = abertura(p, 42);
  return {
    faceID: indice,
    bounds: { origin: { x: box.x, y: box.y }, size: { width: box.width, height: box.height } },
    rollAngle: roll,
    yawAngle: yaw,
    leftEyePosition: olhoE,
    rightEyePosition: olhoD,
    noseBasePosition: { x: p[30].x, y: p[30].y },
    leftMouthPosition: { x: bocaE.x, y: bocaE.y },
    rightMouthPosition: { x: bocaD.x, y: bocaD.y },
    bottomMouthPosition: { x: p[57].x, y: p[57].y },
    leftEyeOpenProbability: probOlhoAberto(olhoA.x <= olhoB.x ? earA : earB),
    rightEyeOpenProbability: probOlhoAberto(olhoA.x <= olhoB.x ? earB : earA),
    smilingProbability: probSorriso(p, olhoE, olhoD),
    score: det.detection.score,
  };
}

/**
 * Quadro da câmera (data:): uma passada, como o ciclo do tab web (320 · 0,4 — aqui 416 para o
 * rosto pequeno do posto). Foto de cadastro/galeria: a cascata do tab web (608 → 416 → 320).
 */
const OPCOES_CICLO = [{ inputSize: 416, scoreThreshold: 0.4 }];
const OPCOES_FOTO = [
  { inputSize: 608, scoreThreshold: 0.3 },
  { inputSize: 416, scoreThreshold: 0.35 },
  { inputSize: 320, scoreThreshold: 0.3 },
];

export async function detectFacesAsync(uri: string, _opcoes?: Record<string, unknown>) {
  const faceapi = await faceApi();
  const img = await carregarImagem(uri);
  const largura = img.naturalWidth;
  const altura = img.naturalHeight;
  const ehQuadroDaCamera = String(uri).replace(/^(file:\/\/)+/, "").startsWith("data:");

  let deteccoes: any[] = [];
  for (const o of ehQuadroDaCamera ? OPCOES_CICLO : OPCOES_FOTO) {
    deteccoes = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions(o)).withFaceLandmarks();
    if (deteccoes.length) break;
  }
  return {
    faces: deteccoes.map(paraMlKit),
    image: { width: largura, height: altura, orientation: 0, uri },
  };
}

export default { detectFacesAsync, FaceDetectorMode, FaceDetectorLandmarks, FaceDetectorClassifications };
