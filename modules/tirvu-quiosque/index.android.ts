import { requireOptionalNativeModule } from "expo-modules-core";

import type { TirvuQuiosqueModule } from "./tipos";

/**
 * Ponte Android do TirvuQuiosque.
 *
 * `requireOptionalNativeModule` devolve null num build sem o módulo (um APK gerado
 * antes desta mudança rodando o bundle novo) em vez de derrubar o app: o coletor
 * continua batendo ponto, só sem quiosque.
 */
const TirvuQuiosque =
  requireOptionalNativeModule<TirvuQuiosqueModule>("TirvuQuiosque");

export default TirvuQuiosque;
