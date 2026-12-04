/**
 * Layout de DESKTOP do TirvuTab web — inspirado no app do colaborador web
 * (tirvumais-app-colaborador-web: docs/ARQUITETURA.md, src/styles/desktop.css, ShellLateral,
 * PainelLateralDesktop): o celular e o tablet NÃO mudam; no desktop a tela não estica.
 *
 * Como fica no desktop (tela larga + mouse):
 *  - o app vira um PAINEL centralizado da largura de um tablet em pé (LARGURA_COLUNA), flutuando
 *    sobre o fundo claro com a faixa azul do cabeçalho de ponta a ponta;
 *  - com espaço sobrando (≥ 1500 px), painéis laterais em cartões (este coletor, como registrar,
 *    conexão e envios, tela cheia) — ver Laterais.tsx.
 *
 * O app desenha pelo tamanho da janela (useWindowDimensions em Home, Reconhecimento, Onboarding,
 * Intro...). Esticar só por CSS deixaria tudo calculado para 1920 px dentro de uma coluna de 900.
 * Então o `Dimensions` do react-native-web passa a informar as medidas da COLUNA no desktop: o app
 * desenha exatamente o layout de tablet que já tem, só que centralizado.
 *
 * "Desktop" = largura ≥ 1100 px E mouse (hover + ponteiro fino). Tablet em paisagem passa de
 * 1100 px, mas é toque (pointer: coarse): continua igual ao app.
 */
import { Dimensions } from "react-native";

export const CONSULTA_DESKTOP = "(min-width: 1100px) and (hover: hover) and (pointer: fine)";
export const CONSULTA_LATERAIS = "(min-width: 1500px) and (hover: hover) and (pointer: fine)";
/** Largura do painel do app no desktop: um tablet em pé (o layout para o qual o app foi feito). */
export const LARGURA_COLUNA = 900;
/** Respiro do painel em cima e embaixo. */
export const MARGEM = 24;

const CSS = `
@media ${CONSULTA_DESKTOP} {
  html, body {
    background-color: #eef3f6;
  }
  /* Faixa azul do cabeçalho, de ponta a ponta, atrás do painel. */
  body::before {
    content: "";
    position: fixed;
    left: 0;
    right: 0;
    top: 0;
    height: 300px;
    background:
      radial-gradient(120% 140% at 85% -20%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0) 55%),
      linear-gradient(150deg, #355e70 0%, #294956 55%, #213d48 100%);
    z-index: 0;
  }
  html body #root {
    position: relative;
    z-index: 1;
    flex: 0 0 auto;
    width: ${LARGURA_COLUNA}px;
    max-width: calc(100vw - ${MARGEM * 2}px);
    height: calc(100% - ${MARGEM * 2}px) !important;
    margin: ${MARGEM}px auto !important;
    border-radius: 28px;
    overflow: hidden;
    background-color: #f2f7f9;
    box-shadow:
      0 30px 80px rgba(13, 40, 52, 0.28),
      0 0 0 1px rgba(255, 255, 255, 0.06);
  }
}

/* Painéis laterais (Laterais.tsx): só com espaço sobrando. */
#tv-laterais { display: none; }
@media ${CONSULTA_LATERAIS} {
  #tv-laterais { display: block; }
}
.tv-lateral {
  position: fixed;
  top: ${MARGEM}px;
  bottom: ${MARGEM}px;
  width: min(340px, calc((100vw - ${LARGURA_COLUNA}px) / 2 - ${MARGEM * 2}px));
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  scrollbar-width: none;
  z-index: 1;
  font-family: Montserrat_400Regular, Montserrat, system-ui, sans-serif;
  color: #122c36;
}
.tv-lateral::-webkit-scrollbar { display: none; }
.tv-lateral--esquerda { right: calc(50vw + ${LARGURA_COLUNA / 2}px + ${MARGEM}px); }
.tv-lateral--direita { left: calc(50vw + ${LARGURA_COLUNA / 2}px + ${MARGEM}px); }

.tv-marca { padding: 18px 6px 8px; color: #fff; display: flex; flex-direction: column; gap: 10px; }
.tv-marca img { height: 30px; width: auto; align-self: flex-start; }
.tv-marca__titulo { font-family: Montserrat_700Bold, Montserrat, sans-serif; font-weight: 700; font-size: 20px; }
.tv-marca__sub { font-size: 13px; color: rgba(255, 255, 255, 0.72); }

.tv-cartao {
  background-color: #fff;
  border-radius: 20px;
  border: 1px solid #e8eff2;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 6px 18px rgba(11, 39, 51, 0.06);
}
.tv-cartao--escuro {
  background:
    radial-gradient(120% 90% at 100% 0%, rgba(255, 255, 255, 0.1) 0%, rgba(255, 255, 255, 0) 60%),
    linear-gradient(150deg, #355e70 0%, #294956 55%, #213d48 100%);
  border-color: rgba(255, 255, 255, 0.08);
  color: #fff;
  box-shadow: 0 14px 30px rgba(17, 45, 56, 0.25);
}
.tv-cartao__titulo {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #294956;
  font-family: Montserrat_700Bold, Montserrat, sans-serif;
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.2px;
  text-transform: uppercase;
}
.tv-cartao--escuro .tv-cartao__titulo { color: rgba(255, 255, 255, 0.85); }
.tv-linha { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 14px; }
.tv-linha span:first-child { color: #6b7f88; }
.tv-linha strong { font-family: Montserrat_700Bold, Montserrat, sans-serif; font-weight: 700; text-align: right; }
.tv-empresa-logo { max-height: 36px; max-width: 100%; object-fit: contain; align-self: flex-start; }

.tv-passos { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.tv-passos li { display: flex; gap: 12px; align-items: flex-start; font-size: 14px; line-height: 20px; }
.tv-passo__n {
  flex: 0 0 28px; height: 28px; border-radius: 14px;
  background: #e6f0f4; color: #294956;
  display: flex; align-items: center; justify-content: center;
  font-family: Montserrat_700Bold, Montserrat, sans-serif; font-weight: 700; font-size: 13px;
}

.tv-status { display: flex; align-items: center; gap: 10px; font-size: 15px; }
.tv-status__ponto { width: 10px; height: 10px; border-radius: 5px; background: #22c55e; box-shadow: 0 0 0 4px rgba(34, 197, 94, 0.18); }
.tv-status__ponto--off { background: #f97316; box-shadow: 0 0 0 4px rgba(249, 115, 22, 0.18); }
.tv-numero { font-family: Montserrat_700Bold, Montserrat, sans-serif; font-weight: 700; font-size: 34px; line-height: 38px; }
.tv-legenda { font-size: 13px; color: rgba(255, 255, 255, 0.72); }
.tv-cartao:not(.tv-cartao--escuro) .tv-legenda { color: #6b7f88; }

.tv-botao {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  border: 1.5px dashed #b9cdd6; background: #f6fafb; color: #122c36;
  border-radius: 14px; padding: 12px 14px; cursor: pointer;
  font-family: Montserrat_700Bold, Montserrat, sans-serif; font-weight: 700; font-size: 14px;
  transition: transform 0.18s ease, background-color 0.18s ease;
}
.tv-botao:hover { background: #eef5f8; transform: translateY(-1px); }
`;

function injetarCss() {
  if (document.getElementById("tv-desktop-css")) return;
  const el = document.createElement("style");
  el.id = "tv-desktop-css";
  el.textContent = CSS;
  document.head.appendChild(el);
}

/**
 * O react-native-web lê o tamanho da janela por `Dimensions` (e o `useWindowDimensions` por ele).
 * No desktop, a "janela" do app passa a ser a coluna — o mesmo cálculo do CSS acima.
 */
function ajustarDimensions(consulta: MediaQueryList) {
  const D = Dimensions as any;
  if (D.__tvDesktop) return;
  D.__tvDesktop = true;

  const ajustar = (w: any) =>
    w && consulta.matches
      ? {
          ...w,
          width: Math.min(w.width, LARGURA_COLUNA, window.innerWidth - MARGEM * 2),
          height: Math.max(0, w.height - MARGEM * 2),
        }
      : w;

  const get = D.get.bind(D);
  D.get = (chave: string) => (chave === "window" ? ajustar(get(chave)) : get(chave));

  const add = D.addEventListener.bind(D);
  const remove = D.removeEventListener.bind(D);
  const embrulhos = new WeakMap<Function, Function>();
  D.addEventListener = (tipo: string, handler: (d: any) => void) => {
    const embrulho = (d: any) => handler({ ...d, window: ajustar(d?.window) });
    embrulhos.set(handler, embrulho);
    add(tipo, embrulho);
    return { remove: () => remove(tipo, embrulho) };
  };
  D.removeEventListener = (tipo: string, handler: Function) => remove(tipo, embrulhos.get(handler) ?? handler);

  // Mouse conectado/desconectado ou janela cruzando o limite: o app recalcula na hora.
  consulta.addEventListener?.("change", () => {
    const alvo: EventTarget = window.visualViewport ?? window;
    alvo.dispatchEvent(new Event("resize"));
  });
}

async function montarLaterais(consulta: MediaQueryList) {
  const montar = async () => {
    if (!consulta.matches || document.getElementById("tv-laterais")) return;
    const { montarPainelLateral } = await import("./Laterais");
    montarPainelLateral();
  };
  await montar();
  consulta.addEventListener?.("change", () => void montar());
}

if (typeof window !== "undefined" && typeof document !== "undefined" && window.matchMedia) {
  injetarCss();
  ajustarDimensions(window.matchMedia(CONSULTA_DESKTOP));
  const iniciarLaterais = () => void montarLaterais(window.matchMedia(CONSULTA_LATERAIS)).catch(() => {});
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciarLaterais);
  else setTimeout(iniciarLaterais, 0);
}
