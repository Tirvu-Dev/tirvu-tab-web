/**
 * `expo-camera` no navegador: o pacote de verdade (ele tem implementação web — prévia por
 * getUserMedia, foto por canvas, leitor de QR), com um ajuste na foto.
 *
 * O expo-camera web só aceita `imageType`/`isImageMirror`/`scale` em `takePictureAsync` e, sem
 * `imageType`, devolve PNG. O laço de reconhecimento tira um quadro a cada ~60 ms e o detector,
 * o recorte e a batida esperam JPEG (a foto vai ao servidor como `data:image/jpeg`): aqui o
 * padrão vira JPEG (qualidade 0,92 do pacote) e sem espelho — o mesmo quadro "de frente" que o
 * nativo entrega com `mirror:false`, para o descritor sair no mesmo espaço do cadastro.
 */
import { forwardRef, useImperativeHandle, useRef } from "react";
import * as Real from "expo-camera";

export * from "expo-camera";

const CameraViewReal = Real.CameraView as any;

export const CameraView = Object.assign(
  forwardRef<any, any>(function CameraView(props, ref) {
    const interno = useRef<any>(null);
    useImperativeHandle(
      ref,
      () =>
        new Proxy(
          {},
          {
            get(_alvo, chave) {
              const atual = interno.current;
              if (chave === "takePictureAsync") {
                return (opcoes: Record<string, unknown> = {}) =>
                  atual?.takePictureAsync({ imageType: "jpg", isImageMirror: false, ...opcoes });
              }
              const valor = atual?.[chave as string];
              return typeof valor === "function" ? valor.bind(atual) : valor;
            },
          },
        ),
      [],
    );
    return <CameraViewReal ref={interno} {...props} />;
  }),
  {
    // Estáticos do CameraView (isAvailableAsync, launchScanner, ...).
    ...Object.fromEntries(
      Object.getOwnPropertyNames(CameraViewReal)
        .filter((k) => !["length", "name", "prototype", "caller", "arguments", "displayName"].includes(k))
        .map((k) => [k, CameraViewReal[k]]),
    ),
  },
);

export default Real;
