/**
 * Stub ANDROID/web do TirvuFaceVision (detecção facial pelo Vision, da Apple).
 *
 * O módulo nativo é iOS-ONLY por construção (`"platforms": ["apple"]` no
 * expo-module.config.json): no Android ele não é compilado nem registrado, e o detector
 * de lá continua sendo o ML Kit do expo-face-detector, sem nenhuma alteração.
 *
 * ⚠️ ESTE ARQUIVO EXISTE PARA O METRO RESOLVER O IMPORT. Sem ele o bundle do ANDROID
 * INTEIRO quebra ("Unable to resolve @/modules/tirvu-face-vision"), mesmo o Android
 * nunca executando este caminho — o Metro resolve imports em tempo de BUILD, não de
 * execução. O consumidor (services/FaceDetectorCompat.ts) trata `null` como
 * "indisponível" e cai no expo-face-detector.
 */

export type TirvuFaceVisionModule = {
  /**
   * Detecção facial. Precisa constar aqui mesmo o Android nunca chamando: o tipo é o
   * mesmo usado no iOS e o `tsc` compila o projeto inteiro, não só o caminho iOS.
   *
   * Bounds em PIXELS da imagem já rotacionada, origem no canto superior esquerdo —
   * mesmo contrato do expo-face-detector, para o JS não precisar saber quem detectou.
   */
  detectFaces: (uri: string) => Promise<{
    faces: {
      bounds: {
        origin: { x: number; y: number };
        size: { width: number; height: number };
      };
      yawAngle: number;
      rollAngle: number;

      /**
       * Landmarks em PIXELS da imagem já rotacionada, com os MESMOS nomes que o
       * ML Kit usa no Android — o JS não precisa saber quem detectou.
       *
       * Ausentes quando o Vision não conseguiu os pontos (rosto muito de perfil).
       * Isso não é erro: o `FaceAlign.cincoPontos` devolve null e o laço segue para
       * o próximo frame.
       *
       * ⚠️ Não há NOSE_BASE. O `nose` do Vision é região de contorno e o centroide
       * dela não cai onde o ML Kit põe a base do nariz — emitir esse ponto
       * degradaria o alinhamento em silêncio. Quatro pontos bastam para uma
       * similaridade, e o `cincoPontos` trata o nariz como opcional.
       */
      LEFT_EYE?: { x: number; y: number };
      RIGHT_EYE?: { x: number; y: number };
      LEFT_MOUTH?: { x: number; y: number };
      RIGHT_MOUTH?: { x: number; y: number };
    }[];
    image: { width: number; height: number };
  }>;
};

const TirvuFaceVision: TirvuFaceVisionModule | null = null;

export default TirvuFaceVision;
