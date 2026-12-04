import { Quiosque } from "@/services/Quiosque";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

/**
 * ── Descanso: a tela "apaga" sem desligar, e um toque acende ─────────────────
 *
 * O pedido é o de um tablet de parede: apagado quando ninguém usa, aceso com um
 * toque, direto no coletor. Só que um app não consegue acordar uma tela
 * DESLIGADA com um toque — com a tela desligada o touch também é desligado, e o
 * "toque duplo para ligar" é recurso de hardware de alguns modelos, fora do
 * alcance do app. (E desde o Android 14 nem ligar a tela por código é mais
 * permitido sem uma autorização especial do usuário.)
 *
 * Então a tela NUNCA desliga (o `useKeepAwake` do layout raiz já garante isso com
 * o app na frente). Ela só PARECE desligada: cortina preta, brilho da janela no
 * mínimo e barras do sistema escondidas. O touch continua vivo, e o primeiro
 * toque acende.
 *
 * QUANDO apagar é o "tempo limite da tela" do próprio Android. Como o app mantém
 * a tela ligada, o Android nunca aplica esse tempo sozinho — sem isto, quem
 * configurasse 15 segundos no tablet veria a Home acesa para sempre.
 *
 * Vale em QUALQUER tablet, no horário de funcionamento — o motivo é bateria, e
 * isso não depende de o aparelho estar em modo quiosque. E só na Home parada:
 * nunca durante uma batida, um cadastro ou com um painel aberto. Fora do horário
 * quem cuida da tela é a de descanso de atividade, com a própria penumbra.
 */

/** Sem leitura confiável do Android, o descanso usa este tempo. */
const DESCANSO_PADRAO_MS = 2 * 60 * 1000;

/** O menor tempo que as configurações do próprio Android oferecem. */
const DESCANSO_MINIMO_MS = 15 * 1000;

/**
 * Daqui para cima é o "nunca" do Android. Aparelhos diferentes gravam valores
 * diferentes (há quem use Integer.MAX_VALUE), e acima de ~24 dias o `setTimeout`
 * ainda estoura e dispara na hora.
 */
const DESCANSO_NUNCA_MS = 24 * 60 * 60 * 1000;

/** Apagar devagar: um apagão instantâneo lê como travamento. */
const APAGAR_MS = 800;

/** Acender rápido: quem tocou está esperando. */
const ACENDER_MS = 220;

/**
 * Converte o tempo de tela do Android no tempo do descanso: ms até apagar, ou
 * `null` para nunca apagar.
 */
export function tempoDeDescanso(tempoTelaMs: number): number | null {
  if (!Number.isFinite(tempoTelaMs) || tempoTelaMs <= 0) return DESCANSO_PADRAO_MS;
  if (tempoTelaMs >= DESCANSO_NUNCA_MS) return null;
  return Math.max(tempoTelaMs, DESCANSO_MINIMO_MS);
}

/** "15 s", "2 min" — como o Android escreve nas configurações. */
export function descreverTempo(ms: number | null): string {
  if (ms === null) return "nunca";
  if (ms < 60 * 1000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / (60 * 1000))} min`;
}

/**
 * @param permitido a Home está parada, sem painel aberto e no horário de funcionamento.
 * @param aposMs tempo até apagar (`tempoDeDescanso`); `null` nunca apaga.
 */
export function useDescanso(permitido: boolean, aposMs: number | null) {
  const [dormindo, setDormindo] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apagarApos = permitido ? aposMs : null;

  const armar = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current =
      apagarApos !== null
        ? setTimeout(() => setDormindo(true), apagarApos)
        : null;
  }, [apagarApos]);

  // Perdeu a permissão (abriu um painel, saiu da Home, a janela de atividade
  // fechou, pôs "nunca" no Android): acorda e desarma. Ganhou, ou o tempo mudou:
  // recomeça a contar com o tempo novo.
  useEffect(() => {
    if (apagarApos === null) setDormindo(false);
    armar();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [apagarApos, armar]);

  const acordar = useCallback(() => {
    setDormindo(false);
    armar();
  }, [armar]);

  // Voltar para a frente acorda: se alguém apertou o botão de ligar, quer ver o
  // coletor, e não uma tela ainda preta esperando mais um toque.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (estado) => {
      if (estado === "active") acordar();
    });
    return () => sub.remove();
  }, [acordar]);

  // O brilho só cai DEPOIS de a cortina escurecer, e volta no instante em que
  // acorda. O ref evita mexer na janela sem necessidade — inclusive na montagem,
  // quando não há nada para restaurar.
  const escurecidaRef = useRef(false);
  useEffect(() => {
    if (dormindo) {
      const t = setTimeout(() => {
        escurecidaRef.current = true;
        Quiosque.descansar(true);
      }, APAGAR_MS);
      return () => clearTimeout(t);
    }
    if (escurecidaRef.current) {
      escurecidaRef.current = false;
      Quiosque.descansar(false);
    }
  }, [dormindo]);

  // A Home desmontando (desvincular o tablet, por exemplo) não pode deixar a
  // janela no brilho mínimo.
  useEffect(
    () => () => {
      if (escurecidaRef.current) Quiosque.descansar(false);
    },
    [],
  );

  return {
    dormindo,
    /** Para o `onTouchStart` da tela: qualquer toque reinicia a contagem. */
    registrarToque: armar,
    acordar,
  };
}

export function CortinaDescanso({
  dormindo,
  aoAcordar,
}: {
  dormindo: boolean;
  aoAcordar: () => void;
}) {
  const opacidade = useSharedValue(0);
  const [montada, setMontada] = useState(false);

  useEffect(() => {
    if (dormindo) {
      setMontada(true);
      opacidade.value = withTiming(1, {
        duration: APAGAR_MS,
        easing: Easing.in(Easing.quad),
      });
      return;
    }
    opacidade.value = withTiming(0, {
      duration: ACENDER_MS,
      easing: Easing.out(Easing.quad),
    });
    const t = setTimeout(() => setMontada(false), ACENDER_MS);
    return () => clearTimeout(t);
  }, [dormindo, opacidade]);

  const estilo = useAnimatedStyle(() => ({ opacity: opacidade.value }));

  if (!montada) return null;

  return (
    <Animated.View
      // Acendendo, o toque já passa: quem tocou de novo quer a Home.
      pointerEvents={dormindo ? "auto" : "none"}
      // A cortina assume o gesto inteiro. O toque que acorda não pode "vazar" e
      // apertar o botão de registrar que está logo embaixo.
      onStartShouldSetResponder={() => true}
      onResponderGrant={aoAcordar}
      style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }, estilo]}
    />
  );
}
