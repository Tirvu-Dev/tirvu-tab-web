/**
 * `expo-application` no navegador: o pacote web devolve `null` para versão e build, o que
 * apagaria o rótulo de versão da Home/Onboarding (suporte usa) e o cabeçalho
 * `X-TirvuTab-Versao` das chamadas. Aqui eles vêm do app.json (sincronizado do app): a versão
 * web é o mesmo código daquela versão.
 *
 * O aviso de atualização da loja não usa isto na web: lá a atualização é o deploy (ver
 * web/overrides/components/AtualizarAppModal.tsx).
 */
import Constants from "expo-constants";

export * from "expo-application";

const config: any = Constants.expoConfig ?? {};

export const nativeApplicationVersion: string | null = config.version ?? null;
export const nativeBuildVersion: string | null =
  config.android?.versionCode != null ? String(config.android.versionCode) : null;
export const applicationName: string | null = config.name ?? "TirvuTab";
export const applicationId: string | null = config.android?.package ?? "com.dntecnologia.tirvutab";
