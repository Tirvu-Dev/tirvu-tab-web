import { NativeModules, TurboModuleRegistry } from "react-native";

/**
 * ── Sondagem de módulo nativo, SEM importar ─────────────────────────────────
 *
 * `react-native-fast-tflite` e `expo-face-detector` estouram **no import**, não no
 * uso: o primeiro chama `TurboModuleRegistry.getEnforcing('Tflite')` e o segundo
 * `requireNativeModule('ExpoFaceDetector')`, ambos no escopo do módulo. Envolver o
 * `await import()` em try/catch **não basta** — em desenvolvimento o erro sobe ao
 * handler global antes do catch e vira `[GlobalError] FATAL` na tela vermelha:
 *
 *     FATAL Cannot find native module 'ExpoFaceDetector'
 *     FATAL TurboModuleRegistry.getEnforcing(...): 'Tflite' could not be found
 *
 * Que é exatamente o que acontece no **Expo Go**, onde nenhum dos dois existe.
 *
 * A saída é perguntar ao registro nativo ANTES de importar. As duas funções abaixo
 * respondem sem tocar no módulo, então quando a resposta é "não existe" o import
 * simplesmente nunca acontece — e o app degrada em silêncio, como deve.
 */

/** Um TurboModule/NativeModule está registrado no binário? */
export const temModuloNativo = (nome: string): boolean => {
  try {
    // `get` (não `getEnforcing`) devolve null em vez de lançar.
    return TurboModuleRegistry.get(nome) != null;
  } catch {
    return false;
  }
};

/**
 * Um módulo da ponte legada (`NativeModules.X`) está registrado?
 *
 * É o caso do `onnxruntime-react-native`, que faz no escopo do módulo:
 *
 *     const Module = NativeModules.Onnxruntime;
 *     if (typeof globalThis.OrtApi === 'undefined') Module.install();
 *
 * Sem o nativo, `Module` é `undefined` e isso vira `TypeError: Cannot read
 * property 'install' of undefined` **durante a avaliação do módulo** — mesma
 * classe de problema do Tflite, mesma solução: perguntar antes de importar.
 *
 * Checa os dois registros porque, sob a New Architecture, `NativeModules` é um
 * proxy para o TurboModuleRegistry e um módulo pode aparecer em um e não no outro
 * dependendo de como foi ligado.
 */
export const temModuloPonte = (nome: string): boolean => {
  try {
    if ((NativeModules as any)?.[nome] != null) return true;
  } catch {
    /* o proxy pode lançar quando o registro nem existe */
  }
  return temModuloNativo(nome);
};

/**
 * Um módulo do sistema Expo Modules está registrado? Eles não passam pelo
 * TurboModuleRegistry — ficam em `globalThis.expo.modules`.
 */
export const temModuloExpo = (nome: string): boolean => {
  try {
    const modulos = (globalThis as any)?.expo?.modules;
    return !!modulos && modulos[nome] != null;
  } catch {
    return false;
  }
};
