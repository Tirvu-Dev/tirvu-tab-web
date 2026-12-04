/**
 * TirvuImagem NA WEB: o recorte rápido do rosto por canvas, no lugar do módulo Android
 * (BitmapRegionDecoder + escala bilinear). Mesmo contrato (modules/tirvu-imagem/tipos.ts):
 * recorte `largura`×`altura` a partir de (`x`,`y`), redimensionado para `lado`×`lado`, RGBA cru.
 *
 * Sem ele o app cai no caminho de referência (ImageManipulator → JPEG → jpeg-js), que no
 * navegador custa uma codificação e uma decodificação JPEG por quadro. A foto já está
 * decodificada (o detector acabou de ler a mesma URL — ver web/shims/carregar.ts).
 *
 * `null` = região fora da imagem ou imagem ilegível (o app usa o caminho de referência).
 */
import type { TirvuImagemModule } from "../../../../modules/tirvu-imagem/tipos";
import { canvas2d, carregarImagem } from "../../../shims/carregar";

const TirvuImagem: TirvuImagemModule = {
  async recortarRgba(uri, x, y, largura, altura, lado) {
    try {
      const img = await carregarImagem(uri);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (largura <= 0 || altura <= 0 || x < 0 || y < 0 || x + largura > w || y + altura > h) return null;
      const { ctx } = canvas2d(lado, lado);
      ctx.imageSmoothingEnabled = true;
      (ctx as CanvasRenderingContext2D).imageSmoothingQuality = "high";
      ctx.drawImage(img, x, y, largura, altura, 0, 0, lado, lado);
      const dados = ctx.getImageData(0, 0, lado, lado).data;
      return new Uint8Array(dados.buffer, dados.byteOffset, dados.byteLength);
    } catch {
      return null;
    }
  },
};

export default TirvuImagem;
