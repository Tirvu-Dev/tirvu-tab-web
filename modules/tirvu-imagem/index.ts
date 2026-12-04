/**
 * Stub iOS/web do TirvuImagem.
 *
 * O módulo nativo é ANDROID-ONLY: no iOS o recorte segue pelo caminho de sempre
 * (`expo-image-manipulator` + `jpeg-js`), que é a referência dos dois.
 *
 * ⚠️ Este arquivo existe para o Metro resolver o import fora do Android e para o
 * `tsc` enxergar o tipo. `null` = indisponível.
 */
import type { TirvuImagemModule } from "./tipos";

const TirvuImagem: TirvuImagemModule | null = null;

export default TirvuImagem;
