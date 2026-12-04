import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * Ponte iOS para o TirvuFaceVision (detecção facial com o Vision framework da Apple).
 *
 * `requireOptionalNativeModule` devolve **null** quando o módulo nativo não está no
 * build — em vez de lançar. É proposital: num build antigo (TestFlight anterior a esta
 * mudança, ou cache de Pods sem o módulo) o app continua abrindo e o coletor apenas
 * reporta "detector indisponível", que é o comportamento seguro. Nada de tela branca.
 */

export type TirvuFaceVisionModule = {
  /**
   * Bounds em PIXELS da imagem já rotacionada, origem no canto superior esquerdo;
   * ângulos em graus. Consumido por services/FaceDetectorCompat.
   */
  detectFaces: (uri: string) => Promise<{
    faces: {
      bounds: {
        origin: { x: number; y: number };
        size: { width: number; height: number };
      };
      yawAngle: number;
      rollAngle: number;
    }[];
    image: { width: number; height: number };
  }>;
};

const TirvuFaceVision =
  requireOptionalNativeModule<TirvuFaceVisionModule>("TirvuFaceVision");

export default TirvuFaceVision;
