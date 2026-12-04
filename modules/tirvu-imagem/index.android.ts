import { requireOptionalNativeModule } from "expo-modules-core";

import type { TirvuImagemModule } from "./tipos";

/**
 * Ponte Android do TirvuImagem. `null` num build sem o módulo: o reconhecimento
 * continua pelo caminho antigo, só que mais lento.
 */
const TirvuImagem = requireOptionalNativeModule<TirvuImagemModule>("TirvuImagem");

export default TirvuImagem;
