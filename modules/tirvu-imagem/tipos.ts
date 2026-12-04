export type TirvuImagemModule = {
  /**
   * Recorte `largura`×`altura` a partir de (`x`, `y`), redimensionado para
   * `lado`×`lado`, em RGBA cru (`lado * lado * 4` bytes).
   *
   * `null` = use o caminho antigo (EXIF com rotação, região fora da imagem ou
   * arquivo ilegível).
   */
  recortarRgba: (
    uri: string,
    x: number,
    y: number,
    largura: number,
    altura: number,
    lado: number,
  ) => Promise<Uint8Array | null>;
};
