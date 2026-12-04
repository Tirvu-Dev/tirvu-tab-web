import {
  faltaAte,
  progressoDoDescanso,
  situacaoDaJanela,
  type JanelaAtividade,
} from "@/services/JanelaAtividade";
import { Quiosque } from "@/services/Quiosque";
import { RelogioServidor } from "@/services/RelogioServidor";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { setStatusBarHidden, StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Mask,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import { T, TJ, TC, TM } from "@/utils/i18n";

/**
 * ── Tela de descanso de atividade ──────────────────────────────────────────
 *
 * Fora do horário de atividade do coletor ("tempo limite" desligado no
 * TirvuAdm), a Home dá lugar a esta cena: céu noturno com aurora nas cores da
 * marca, estrelas, uma lua com satélite em órbita e, no centro, a hora e a
 * contagem até o coletor voltar. Ninguém registra ponto aqui — é para quem
 * passa entender, de longe, que o coletor não quebrou: está descansando e tem
 * hora para voltar.
 *
 * Decisões que valem registro:
 *
 * - **Parada por muito tempo, a cena entra em PENUMBRA**: escurece, congela as
 *   animações e cai para o brilho mínimo da janela. Um coletor de parede passa a
 *   noite inteira nesta tela; animação a 60 fps até amanhecer é aquecimento e
 *   consumo à toa. O primeiro toque acorda.
 * - **Tudo deriva devagar** (poucos pixels, em minutos): a hora fica horas no
 *   mesmo lugar, e conteúdo parado é o que marca a tela.
 * - **Animações no thread de UI** (Reanimated) e poucas: as estrelas piscam por
 *   CAMADA, não uma a uma, e as bolhas da aurora são SVG estático movido por
 *   transform. Tem tablet de 2016 na frota.
 * - **Um toque confere o horário** (via `aoTocar`, com teto na Home): se alguém
 *   corrigiu a janela no TirvuAdm, quem está no posto não espera o próximo
 *   tique da sincronização para o coletor voltar.
 * - **Acesso restrito continua alcançável** (segurar o cadeado): ajustar o
 *   coletor fora do horário é justamente quando o técnico costuma ir ao posto.
 */

type Props = {
  visivel: boolean;
  janela: JanelaAtividade;
  /** Logo da empresa, a mesma do cabeçalho da Home. */
  logoEmpresa: string | null;
  /** "PORTARIA 2 · T-539". */
  identificacao: string | null;
  /** Falso com um painel aberto por cima: a penumbra não pode apagar quem está usando. */
  penumbraPermitida: boolean;
  aoTocar: () => void;
  aoAcessoRestrito: () => void;
};

/** Parada sem ninguém tocar por este tempo, a cena entra em penumbra. */
const PENUMBRA_APOS_MS = 3 * 60 * 1000;
const ESCURECER_MS = 2400;
const ENTRAR_MS = 900;
const SAIR_MS = 700;

const AZUL = "#8CCFEC"; // o azul do ícone do app
const OURO = "#fde68a";

const DIAS = [
  TC("domingo"),
  TC("segunda-feira"),
  TC("terça-feira"),
  TC("quarta-feira"),
  TC("quinta-feira"),
  TC("sexta-feira"),
  TC("sábado"),
];
const MESES = [
  TC("janeiro"),
  TC("fevereiro"),
  TC("março"),
  TC("abril"),
  TC("maio"),
  TC("junho"),
  TC("julho"),
  TC("agosto"),
  TC("setembro"),
  TC("outubro"),
  TC("novembro"),
  TC("dezembro"),
];

const doisDigitos = (n: number) => String(n).padStart(2, "0");

const dataPorExtenso = (d: Date) => {
  const texto = T("{dia}, {n} de {mes}", { dia: TM(DIAS[d.getDay()]), n: d.getDate(), mes: TM(MESES[d.getMonth()]) });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
};

const entre = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

export default function TelaDescansoAtividade(props: Props) {
  const { visivel } = props;
  const [montada, setMontada] = useState(visivel);
  const entrada = useSharedValue(0);

  // Monta ao entrar e só desmonta DEPOIS do fade de saída: o "amanhecer" é a
  // última coisa que o posto vê antes de a Home voltar.
  useEffect(() => {
    if (visivel) {
      setMontada(true);
      entrada.value = withTiming(1, {
        duration: ENTRAR_MS,
        easing: Easing.out(Easing.cubic),
      });
      return;
    }
    entrada.value = withTiming(0, {
      duration: SAIR_MS,
      easing: Easing.in(Easing.cubic),
    });
    const t = setTimeout(() => setMontada(false), SAIR_MS);
    return () => clearTimeout(t);
  }, [visivel, entrada]);

  if (!montada) return null;
  return <Cena {...props} entrada={entrada} />;
}

/**
 * Hora do aparelho (a mesma que carimba a batida), batendo na virada do MINUTO.
 *
 * Minuto, e não segundo: a cena mostra horas e minutos e conta o descanso em
 * minutos, e passa a noite inteira na tela — são 60 vezes menos redesenho até
 * amanhecer. Cada tique reagenda a partir da hora de agora, então não acumula
 * atraso. (Os dois-pontos piscando são animação, não tique.)
 */
function useRelogio(): Date {
  const [agora, setAgora] = useState(() => RelogioServidor.agora());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tique = () => {
      const atual = RelogioServidor.agora();
      setAgora(atual);
      timer = setTimeout(tique, 60 * 1000 - (atual.getTime() % (60 * 1000)));
    };
    tique();
    return () => clearTimeout(timer);
  }, []);
  return agora;
}

function Cena({
  visivel,
  janela,
  logoEmpresa,
  identificacao,
  penumbraPermitida,
  aoTocar,
  aoAcessoRestrito,
  entrada,
}: Props & { entrada: SharedValue<number> }) {
  const insets = useSafeAreaInsets();
  const { width: largura, height: altura } = useWindowDimensions();
  const base = Math.min(largura, altura);
  const agora = useRelogio();

  const situacao = situacaoDaJanela(janela, agora);
  // Saindo (a janela acabou de abrir) já não há "volta às": a cena some em
  // menos de um segundo, e "em instantes" é o que ela diria mesmo.
  const inicio = janela.integral ? "--:--" : janela.inicio;
  const fim = janela.integral ? "--:--" : janela.fim;
  // faltaAte (services/JanelaAtividade.ts) fica sem import de propósito (teste no Node): devolve
  // português e a tela traduz pelo TM (chaves-padrão "em {min}min", "em {h}h"...).
  const contagem = TM(situacao.voltaEm ? faltaAte(situacao.voltaEm, agora) : TC("em instantes"));
  const progresso = situacao.voltaEm ? progressoDoDescanso(situacao, agora) : 1;

  const tamanhoLua = Math.round(entre(base * 0.24, 100, 190));
  const tamanhoRelogio = Math.round(entre(base * 0.17, 60, 118));
  const tamanhoTitulo = Math.round(entre(base * 0.042, 21, 32));

  // ── Penumbra ───────────────────────────────────────────────────────────────
  const [penumbra, setPenumbra] = useState(false);
  const timerPenumbra = useRef<ReturnType<typeof setTimeout> | null>(null);
  const podePenumbra = penumbraPermitida && visivel;

  const armarPenumbra = useCallback(() => {
    if (timerPenumbra.current) clearTimeout(timerPenumbra.current);
    timerPenumbra.current = podePenumbra
      ? setTimeout(() => setPenumbra(true), PENUMBRA_APOS_MS)
      : null;
  }, [podePenumbra]);

  useEffect(() => {
    if (!podePenumbra) setPenumbra(false);
    armarPenumbra();
    return () => {
      if (timerPenumbra.current) clearTimeout(timerPenumbra.current);
    };
  }, [podePenumbra, armarPenumbra]);

  const sombra = useSharedValue(0);
  const escurecidaRef = useRef(false);

  useEffect(() => {
    sombra.value = withTiming(penumbra ? 1 : 0, {
      duration: penumbra ? ESCURECER_MS : 320,
      easing: Easing.inOut(Easing.quad),
    });
    if (penumbra) {
      // O brilho cai só depois de a cena escurecer: apagar de uma vez lê como
      // tablet desligando sozinho.
      const t = setTimeout(() => {
        escurecidaRef.current = true;
        Quiosque.descansar(true);
      }, ESCURECER_MS);
      return () => clearTimeout(t);
    }
    if (escurecidaRef.current) {
      escurecidaRef.current = false;
      Quiosque.descansar(false);
      // O `descansar(false)` devolve as DUAS barras do sistema; esta cena mantém
      // a de status escondida.
      setStatusBarHidden(true, "fade");
    }
  }, [penumbra, sombra]);

  useEffect(
    () => () => {
      if (escurecidaRef.current) Quiosque.descansar(false);
    },
    [],
  );

  // ── Toque ──────────────────────────────────────────────────────────────────
  const [ondas, setOndas] = useState<{ id: number; x: number; y: number }[]>([]);
  const dica = useSharedValue(0);

  const tocar = useCallback(
    (e: GestureResponderEvent) => {
      armarPenumbra();
      // O toque que acorda só acorda.
      if (penumbra) {
        setPenumbra(false);
        return;
      }
      const { pageX, pageY } = e.nativeEvent;
      const id = Date.now();
      setOndas((atuais) => [...atuais.slice(-2), { id, x: pageX, y: pageY }]);
      dica.value = withSequence(
        withTiming(1, { duration: 260 }),
        withTiming(1, { duration: 2600 }),
        withTiming(0, { duration: 500 }),
      );
      aoTocar();
    },
    [armarPenumbra, penumbra, dica, aoTocar],
  );

  const removerOnda = useCallback(
    (id: number) => setOndas((atuais) => atuais.filter((o) => o.id !== id)),
    [],
  );

  // ── Deriva anti-marcação ───────────────────────────────────────────────────
  const deriva = useSharedValue(0);
  useEffect(() => {
    deriva.value = withRepeat(
      withTiming(1, { duration: 120000, easing: Easing.linear }),
      -1,
      false,
    );
    return () => cancelAnimation(deriva);
  }, [deriva]);

  const estiloFundo = useAnimatedStyle(() => ({ opacity: entrada.value }));

  const estiloConteudo = useAnimatedStyle(() => {
    const a = deriva.value * Math.PI * 2;
    return {
      opacity: entrada.value,
      transform: [
        { translateX: Math.sin(a) * 10 },
        { translateY: Math.sin(a * 2) * 8 + (1 - entrada.value) * 28 },
      ],
    };
  });

  const estiloDica = useAnimatedStyle(() => ({
    opacity: dica.value,
    transform: [{ translateY: (1 - dica.value) * 8 }],
  }));

  // Brilho quente nas duas transições: pôr do sol ao entrar, amanhecer ao sair.
  const estiloHorizonte = useAnimatedStyle(() => ({
    opacity: interpolate(entrada.value, [0, 0.5, 1], [0, 0.9, 0]),
  }));

  const estiloSombra = useAnimatedStyle(() => ({ opacity: sombra.value * 0.9 }));

  // Na penumbra sobra só a hora, fraquinha e derivando.
  const estiloHoraPenumbra = useAnimatedStyle(() => {
    const a = deriva.value * Math.PI * 2;
    return {
      opacity: sombra.value * 0.22,
      transform: [
        { translateX: Math.cos(a) * 40 },
        { translateY: Math.sin(a * 3) * 60 },
      ],
    };
  });

  const animando = !penumbra;
  const hhmm = `${doisDigitos(agora.getHours())}:${doisDigitos(agora.getMinutes())}`;

  return (
    <View
      style={StyleSheet.absoluteFill}
      onStartShouldSetResponder={() => true}
      onTouchStart={tocar}
    >
      <StatusBar hidden animated />

      {/* ── Céu ─────────────────────────────────────────────────────────── */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, estiloFundo]}>
        <LinearGradient
          colors={["#040d12", "#0a2029", "#12343f"]}
          locations={[0, 0.55, 1]}
          style={StyleSheet.absoluteFill}
        />
        <Aurora largura={largura} altura={altura} ativa={animando} />
        <Estrelas largura={largura} altura={altura} ativa={animando} />
        <EstrelaCadente largura={largura} altura={altura} ativa={animando && visivel} />
      </Animated.View>

      <Animated.View
        pointerEvents="none"
        style={[styles.horizonte, { height: altura * 0.55 }, estiloHorizonte]}
      >
        <LinearGradient
          colors={["rgba(253,186,116,0)", "rgba(253,186,116,0.38)"]}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      {/* ── Conteúdo ────────────────────────────────────────────────────── */}
      <Animated.View
        pointerEvents="box-none"
        style={[
          StyleSheet.absoluteFill,
          {
            paddingTop: insets.top + 22,
            paddingBottom: insets.bottom + 22,
            paddingHorizontal: 24,
          },
          estiloConteudo,
        ]}
      >
        <View style={styles.topo}>
          {logoEmpresa ? (
            <View style={styles.chipLogo}>
              <Image source={{ uri: logoEmpresa }} style={styles.logoEmpresa} />
            </View>
          ) : (
            <View style={styles.lateral} />
          )}
          <Image
            source={require("@/assets/images/logo_tirvu_horizontal_branco.png")}
            style={styles.logoTirvu}
          />
          <View style={[styles.lateral, { alignItems: "flex-end" }]}>
            {identificacao ? (
              <Text numberOfLines={1} style={styles.identificacao}>
                {identificacao}
              </Text>
            ) : null}
          </View>
        </View>

        <View
          style={styles.centro}
          accessibilityLabel={T("Coletor em descanso, fora do horário de atividade. Volta às {inicio}.", { inicio })}
        >
          <LuaComOrbita tamanho={tamanhoLua} ativa={animando} />

          <Text style={styles.sobretitulo}>{T("FORA DO HORÁRIO DE ATIVIDADE")}</Text>
          <Text style={[styles.titulo, { fontSize: tamanhoTitulo }]}>
            {T("Coletor em descanso")}
          </Text>

          <Relogio agora={agora} tamanho={tamanhoRelogio} ativo={animando} />
          <Text style={styles.data}>{dataPorExtenso(agora)}</Text>

          <View style={styles.pilula}>
            <Ionicons name="sunny" size={17} color={OURO} />
            <Text style={styles.pilulaTexto}>
              {TJ("Volta às {0}", [<Text style={styles.pilulaForte}>{inicio}</Text>])}
            </Text>
            <View style={styles.pontinho} />
            <Text style={styles.pilulaTexto}>{contagem}</Text>
          </View>

          <BarraDescanso
            progresso={progresso}
            largura={Math.min(largura * 0.62, 420)}
            inicio={inicio}
            fim={fim}
            ativa={animando}
          />

          <Animated.Text style={[styles.dica, estiloDica]}>
            {TJ("O registro de ponto volta às {0}.", [inicio])}</Animated.Text>
        </View>

        <View style={styles.rodape}>
          <View style={styles.horario}>
            <Ionicons name="time-outline" size={15} color="rgba(255,255,255,0.45)" />
            <Text style={styles.horarioTexto}>
              {TJ("Atividade das {0} às {1}", [inicio, fim])}
            </Text>
          </View>
          <Pressable
            onLongPress={aoAcessoRestrito}
            delayLongPress={900}
            hitSlop={14}
            style={({ pressed }) => [styles.acesso, pressed && { opacity: 1 }]}
          >
            <Ionicons name="lock-closed" size={15} color="rgba(255,255,255,0.6)" />
            <Text style={styles.acessoTexto}>{TJ("Segure para\nacesso restrito", [])}</Text>
          </Pressable>
        </View>
      </Animated.View>

      {ondas.map((o) => (
        <Onda key={o.id} id={o.id} x={o.x} y={o.y} aoTerminar={removerOnda} />
      ))}

      {/* ── Penumbra ────────────────────────────────────────────────────── */}
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }, estiloSombra]}
      />
      <View pointerEvents="none" style={styles.centroAbsoluto}>
        <Animated.Text
          style={[
            styles.horaPenumbra,
            { fontSize: Math.round(tamanhoRelogio * 0.7) },
            estiloHoraPenumbra,
          ]}
        >
          {hhmm}
        </Animated.Text>
      </View>
    </View>
  );
}

// ── Céu ─────────────────────────────────────────────────────────────────────

/** Bolhas de luz nas cores da marca. SVG estático; quem se move é o transform. */
const BOLHAS = [
  { cor: AZUL, forca: 0.34, x: -0.35, y: -0.18, tamanho: 1.15, duracao: 17000, dx: 0.12, dy: 0.07 },
  { cor: "#2dd4bf", forca: 0.17, x: 0.28, y: 0.3, tamanho: 1.0, duracao: 23000, dx: -0.14, dy: 0.09 },
  { cor: "#818cf8", forca: 0.15, x: -0.22, y: 0.6, tamanho: 1.1, duracao: 29000, dx: 0.1, dy: -0.12 },
];

function Aurora({ largura, altura, ativa }: { largura: number; altura: number; ativa: boolean }) {
  return (
    <>
      {BOLHAS.map((b, i) => (
        <BolhaAurora key={i} indice={i} {...b} largura={largura} altura={altura} ativa={ativa} />
      ))}
    </>
  );
}

function BolhaAurora({
  indice,
  cor,
  forca,
  x,
  y,
  tamanho,
  duracao,
  dx,
  dy,
  largura,
  altura,
  ativa,
}: (typeof BOLHAS)[number] & { indice: number; largura: number; altura: number; ativa: boolean }) {
  const t = useSharedValue(0);

  useEffect(() => {
    if (!ativa) {
      cancelAnimation(t);
      return;
    }
    t.value = withRepeat(
      withTiming(1, { duration: duracao, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    return () => cancelAnimation(t);
  }, [ativa, duracao, t]);

  const d = largura * tamanho;
  const estilo = useAnimatedStyle(() => ({
    transform: [
      { translateX: t.value * dx * largura },
      { translateY: t.value * dy * altura },
      { scale: 1 + t.value * 0.12 },
    ],
  }));
  const id = `aurora${indice}`;

  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: "absolute", left: x * largura, top: y * altura, width: d, height: d }, estilo]}
    >
      <Svg width={d} height={d}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={cor} stopOpacity={forca} />
            <Stop offset="1" stopColor={cor} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={d / 2} cy={d / 2} r={d / 2} fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}

/** Pseudoaleatório com semente: as estrelas não trocam de lugar a cada render. */
function sorteador(semente: number) {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Três camadas que piscam em ritmos diferentes — três animações, não trinta. */
const CAMADAS = [
  { semente: 11, quantas: 11, duracao: 2600, atraso: 0 },
  { semente: 23, quantas: 9, duracao: 3900, atraso: 700 },
  { semente: 37, quantas: 8, duracao: 5300, atraso: 1500 },
];

function Estrelas({ largura, altura, ativa }: { largura: number; altura: number; ativa: boolean }) {
  return (
    <>
      {CAMADAS.map((c) => (
        <CamadaEstrelas key={c.semente} {...c} largura={largura} altura={altura} ativa={ativa} />
      ))}
    </>
  );
}

function CamadaEstrelas({
  semente,
  quantas,
  duracao,
  atraso,
  largura,
  altura,
  ativa,
}: (typeof CAMADAS)[number] & { largura: number; altura: number; ativa: boolean }) {
  const estrelas = useMemo(() => {
    const r = sorteador(semente);
    return Array.from({ length: quantas }, () => ({
      x: r() * largura,
      y: r() * altura * 0.72,
      tam: 1.2 + r() * 2.3,
      dourada: r() > 0.72,
    }));
  }, [semente, quantas, largura, altura]);

  const brilho = useSharedValue(0.5);

  useEffect(() => {
    if (!ativa) {
      cancelAnimation(brilho);
      return;
    }
    brilho.value = withDelay(
      atraso,
      withRepeat(
        withTiming(1, { duration: duracao, easing: Easing.inOut(Easing.sin) }),
        -1,
        true,
      ),
    );
    return () => cancelAnimation(brilho);
  }, [ativa, atraso, duracao, brilho]);

  const estilo = useAnimatedStyle(() => ({
    opacity: interpolate(brilho.value, [0, 1], [0.15, 0.95]),
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, estilo]}
    >
      {estrelas.map((e, i) => (
        <View
          key={i}
          style={{
            position: "absolute",
            left: e.x,
            top: e.y,
            width: e.tam,
            height: e.tam,
            borderRadius: e.tam,
            backgroundColor: e.dourada ? "#fef9c3" : "#ffffff",
          }}
        />
      ))}
    </Animated.View>
  );
}

/** A surpresa: de tempos em tempos, uma estrela cadente cruza o céu. */
function EstrelaCadente({ largura, altura, ativa }: { largura: number; altura: number; ativa: boolean }) {
  const p = useSharedValue(0);
  const [origem, setOrigem] = useState({ x: 0.2, y: 0.12 });

  useEffect(() => {
    if (!ativa) {
      cancelAnimation(p);
      p.value = 0;
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const disparar = () => {
      setOrigem({ x: 0.05 + Math.random() * 0.55, y: 0.04 + Math.random() * 0.3 });
      p.value = 0;
      p.value = withTiming(1, { duration: 1150, easing: Easing.out(Easing.quad) });
      timer = setTimeout(disparar, 7000 + Math.random() * 9000);
    };
    timer = setTimeout(disparar, 2500);
    return () => {
      clearTimeout(timer);
      cancelAnimation(p);
    };
  }, [ativa, p]);

  const comprimento = Math.max(largura, altura) * 0.2;
  const estilo = useAnimatedStyle(() => ({
    opacity: p.value < 0.15 ? p.value / 0.15 : 1 - (p.value - 0.15) / 0.85,
    transform: [
      { translateX: p.value * largura * 0.34 },
      { translateY: p.value * largura * 0.17 },
      { rotate: "26.5deg" },
    ],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        { position: "absolute", left: origem.x * largura, top: origem.y * altura, width: comprimento, height: 2 },
        estilo,
      ]}
    >
      <LinearGradient
        colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.95)"]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={{ flex: 1, borderRadius: 1 }}
      />
    </Animated.View>
  );
}

// ── Lua ─────────────────────────────────────────────────────────────────────

/** Inclinação e achatamento da órbita — a perspectiva é toda feita aqui. */
const INCLINACAO = (-16 * Math.PI) / 180;
const ACHATAMENTO = 0.34;

function LuaComOrbita({ tamanho, ativa }: { tamanho: number; ativa: boolean }) {
  const respiro = useSharedValue(0);
  const giro = useSharedValue(0);
  const faisca = useSharedValue(0.2);

  useEffect(() => {
    if (!ativa) {
      cancelAnimation(respiro);
      cancelAnimation(giro);
      cancelAnimation(faisca);
      return;
    }
    respiro.value = withRepeat(
      withTiming(1, { duration: 4200, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    giro.value = 0;
    giro.value = withRepeat(
      withTiming(1, { duration: 26000, easing: Easing.linear }),
      -1,
      false,
    );
    faisca.value = withRepeat(
      withSequence(withTiming(1, { duration: 900 }), withTiming(0.15, { duration: 1700 })),
      -1,
      false,
    );
    return () => {
      cancelAnimation(respiro);
      cancelAnimation(giro);
      cancelAnimation(faisca);
    };
  }, [ativa, respiro, giro, faisca]);

  const caixa = tamanho * 1.9;
  const cx = caixa / 2;
  const cy = caixa / 2;
  const raioOrbita = caixa * 0.44;
  const raioLua = tamanho * 0.4;
  const grausInclinacao = (INCLINACAO * 180) / Math.PI;

  const estiloHalo = useAnimatedStyle(() => ({
    opacity: interpolate(respiro.value, [0, 1], [0.55, 1]),
    transform: [{ scale: interpolate(respiro.value, [0, 1], [0.94, 1.08]) }],
  }));

  const estiloLua = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(respiro.value, [0, 1], [3, -3]) }],
  }));

  // O satélite anda na elipse inclinada. Na metade de TRÁS da órbita ele fica
  // menor e mais fraco, e some quando passa por trás da lua — é o que vende a
  // profundidade sem ordenar camadas a cada frame.
  const estiloSatelite = useAnimatedStyle(() => {
    const a = giro.value * Math.PI * 2;
    const ex = raioOrbita * Math.cos(a);
    const ey = raioOrbita * ACHATAMENTO * Math.sin(a);
    const x = ex * Math.cos(INCLINACAO) - ey * Math.sin(INCLINACAO);
    const y = ex * Math.sin(INCLINACAO) + ey * Math.cos(INCLINACAO);
    const atras = Math.sin(a) < 0;
    const escondido = atras && x * x + y * y < raioLua * raioLua * 0.95;
    return {
      opacity: escondido ? 0 : atras ? 0.5 : 1,
      transform: [
        { translateX: cx + x - 7 },
        { translateY: cy + y - 7 },
        { scale: atras ? 0.75 : 1 },
      ],
    };
  });

  const estiloFaisca = useAnimatedStyle(() => ({
    opacity: faisca.value,
    transform: [{ scale: interpolate(faisca.value, [0.15, 1], [0.7, 1.15]) }],
  }));

  return (
    <View style={{ width: caixa, height: caixa * 0.8, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: caixa, height: caixa, alignItems: "center", justifyContent: "center" }}>
        <Animated.View
          style={[StyleSheet.absoluteFill, estiloHalo]}
        >
          <Svg width={caixa} height={caixa}>
            <Defs>
              <RadialGradient id="haloLua" cx="50%" cy="50%" r="50%">
                <Stop offset="0" stopColor={OURO} stopOpacity={0.3} />
                <Stop offset="0.45" stopColor={AZUL} stopOpacity={0.1} />
                <Stop offset="1" stopColor={AZUL} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Circle cx={cx} cy={cy} r={cx} fill="url(#haloLua)" />
          </Svg>
        </Animated.View>

        {/* Metade de trás da órbita, atrás da lua. */}
        <Svg width={caixa} height={caixa} style={StyleSheet.absoluteFill}>
          <G rotation={grausInclinacao} origin={`${cx}, ${cy}`}>
            <Ellipse
              cx={cx}
              cy={cy}
              rx={raioOrbita}
              ry={raioOrbita * ACHATAMENTO}
              stroke="rgba(140,207,236,0.18)"
              strokeWidth={1.5}
              strokeDasharray="3 8"
              fill="none"
            />
          </G>
        </Svg>

        <Animated.View style={estiloLua}>
          <Svg width={tamanho} height={tamanho} viewBox="0 0 100 100">
            <Defs>
              <RadialGradient id="corpoLua" cx="38%" cy="36%" r="70%">
                <Stop offset="0" stopColor="#fffbeb" />
                <Stop offset="0.6" stopColor={OURO} />
                <Stop offset="1" stopColor="#f5c451" />
              </RadialGradient>
              <Mask id="crescente" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
                <Rect x="0" y="0" width="100" height="100" fill="#ffffff" />
                <Circle cx="66" cy="38" r="37" fill="#000000" />
              </Mask>
            </Defs>
            <Circle cx="50" cy="50" r="40" fill="url(#corpoLua)" mask="url(#crescente)" />
            <Circle cx="30" cy="60" r="5" fill="#eab308" opacity={0.18} mask="url(#crescente)" />
            <Circle cx="22" cy="43" r="3" fill="#eab308" opacity={0.16} mask="url(#crescente)" />
            <Circle cx="40" cy="78" r="3.5" fill="#eab308" opacity={0.14} mask="url(#crescente)" />
          </Svg>
        </Animated.View>

        {/* Metade da frente da órbita, por cima da lua. */}
        <Svg width={caixa} height={caixa} style={StyleSheet.absoluteFill}>
          <G rotation={grausInclinacao} origin={`${cx}, ${cy}`}>
            <Path
              d={`M ${cx - raioOrbita} ${cy} A ${raioOrbita} ${raioOrbita * ACHATAMENTO} 0 0 0 ${cx + raioOrbita} ${cy}`}
              stroke="rgba(140,207,236,0.42)"
              strokeWidth={1.5}
              strokeDasharray="3 8"
              fill="none"
            />
          </G>
        </Svg>

        <Animated.View
          style={[{ position: "absolute", left: 0, top: 0, width: 14, height: 14 }, estiloSatelite]}
        >
          <View style={styles.satelite} />
        </Animated.View>

        <Animated.View
          style={[{ position: "absolute", left: cx + tamanho * 0.38, top: cy - tamanho * 0.62 }, estiloFaisca]}
        >
          <Ionicons name="sparkles" size={Math.round(tamanho * 0.14)} color={OURO} />
        </Animated.View>
      </View>
    </View>
  );
}

// ── Hora e descanso ─────────────────────────────────────────────────────────

function Relogio({ agora, tamanho, ativo }: { agora: Date; tamanho: number; ativo: boolean }) {
  const piscar = useSharedValue(1);

  useEffect(() => {
    if (!ativo) {
      cancelAnimation(piscar);
      piscar.value = 1;
      return;
    }
    piscar.value = withRepeat(
      withSequence(withTiming(1, { duration: 520 }), withTiming(0.2, { duration: 480 })),
      -1,
      false,
    );
    return () => cancelAnimation(piscar);
  }, [ativo, piscar]);

  const estiloDoisPontos = useAnimatedStyle(() => ({ opacity: piscar.value }));

  const fonte = {
    color: "#ffffff",
    fontSize: tamanho,
    lineHeight: Math.round(tamanho * 1.12),
    fontFamily: Theme.FontFamily.Bold,
    includeFontPadding: false,
    letterSpacing: -tamanho * 0.02,
    textShadowColor: "rgba(140,207,236,0.45)",
    textShadowRadius: 22,
  } as const;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
      <Text style={fonte}>{doisDigitos(agora.getHours())}</Text>
      <Animated.Text
        style={[fonte, { marginHorizontal: tamanho * 0.03, marginTop: -tamanho * 0.1 }, estiloDoisPontos]}
      >
        :
      </Animated.Text>
      <Text style={fonte}>{doisDigitos(agora.getMinutes())}</Text>
    </View>
  );
}

/** Do fim da atividade (lua) até a volta (sol), com um brilho correndo. */
function BarraDescanso({
  progresso,
  largura,
  inicio,
  fim,
  ativa,
}: {
  progresso: number;
  largura: number;
  inicio: string;
  fim: string;
  ativa: boolean;
}) {
  const brilho = useSharedValue(0);

  useEffect(() => {
    if (!ativa) {
      cancelAnimation(brilho);
      return;
    }
    brilho.value = 0;
    brilho.value = withRepeat(
      withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.quad) }),
      -1,
      false,
    );
    return () => cancelAnimation(brilho);
  }, [ativa, brilho]);

  const preenchido = Math.max(10, largura * progresso);
  const estiloBrilho = useAnimatedStyle(() => ({
    transform: [{ translateX: -60 + brilho.value * (preenchido + 60) }],
  }));

  return (
    <View style={{ width: largura, marginTop: 18 }}>
      <View style={styles.trilho}>
        <View style={{ width: preenchido, height: "100%", borderRadius: 4, overflow: "hidden" }}>
          <LinearGradient
            colors={[AZUL, OURO]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
          <Animated.View style={[styles.brilhoBarra, estiloBrilho]}>
            <LinearGradient
              colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.7)", "rgba(255,255,255,0)"]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        </View>
      </View>
      <View style={styles.marcos}>
        <View style={styles.marco}>
          <Ionicons name="moon" size={12} color="rgba(140,207,236,0.8)" />
          <Text style={styles.marcoTexto}>{fim}</Text>
        </View>
        <View style={styles.marco}>
          <Text style={styles.marcoTexto}>{inicio}</Text>
          <Ionicons name="sunny" size={12} color={OURO} />
        </View>
      </View>
    </View>
  );
}

function Onda({
  id,
  x,
  y,
  aoTerminar,
}: {
  id: number;
  x: number;
  y: number;
  aoTerminar: (id: number) => void;
}) {
  const p = useSharedValue(0);

  useEffect(() => {
    p.value = withTiming(1, { duration: 950, easing: Easing.out(Easing.cubic) });
    const t = setTimeout(() => aoTerminar(id), 1000);
    return () => clearTimeout(t);
  }, [id, p, aoTerminar]);

  const estilo = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0, 0.15, 1], [0, 0.55, 0]),
    transform: [{ scale: interpolate(p.value, [0, 1], [0.3, 3.2]) }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: "absolute", left: x - 50, top: y - 50 }, styles.onda, estilo]}
    />
  );
}

const styles = StyleSheet.create({
  horizonte: { position: "absolute", left: 0, right: 0, bottom: 0 },
  topo: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  lateral: { width: 110 },
  chipLogo: {
    width: 110,
    backgroundColor: "rgba(255,255,255,0.92)",
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    alignItems: "center",
  },
  logoEmpresa: { width: 86, height: 24, resizeMode: "contain" },
  logoTirvu: { width: 110, height: 32, resizeMode: "contain", opacity: 0.8 },
  identificacao: { color: "rgba(255,255,255,0.55)", fontSize: 11, letterSpacing: 0.4 },
  centro: { flex: 1, alignItems: "center", justifyContent: "center" },
  sobretitulo: {
    color: AZUL,
    fontSize: 12,
    letterSpacing: 2.6,
    fontFamily: Theme.FontFamily.SemiBold,
    marginTop: 2,
  },
  titulo: {
    color: "#ffffff",
    fontFamily: Theme.FontFamily.Bold,
    marginTop: 6,
    textAlign: "center",
  },
  data: { color: "rgba(255,255,255,0.6)", fontSize: 14, marginTop: 2 },
  pilula: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginTop: 22,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  pilulaTexto: { color: "rgba(255,255,255,0.88)", fontSize: 15 },
  pilulaForte: { color: "#ffffff", fontFamily: Theme.FontFamily.Bold },
  pontinho: { width: 4, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.35)" },
  trilho: {
    height: 8,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.08)",
    overflow: "hidden",
  },
  brilhoBarra: { position: "absolute", top: 0, bottom: 0, width: 60 },
  marcos: { flexDirection: "row", justifyContent: "space-between", marginTop: 7 },
  marco: { flexDirection: "row", alignItems: "center", gap: 5 },
  marcoTexto: { color: "rgba(255,255,255,0.5)", fontSize: 11 },
  dica: { color: OURO, fontSize: 14, marginTop: 18, fontFamily: Theme.FontFamily.Medium },
  rodape: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" },
  horario: { flexDirection: "row", alignItems: "center", gap: 7 },
  horarioTexto: { color: "rgba(255,255,255,0.5)", fontSize: 13 },
  acesso: { alignItems: "center", gap: 3, opacity: 0.75, padding: 4 },
  acessoTexto: {
    color: "rgba(255,255,255,0.4)",
    fontSize: 9,
    textAlign: "center",
    lineHeight: 11,
  },
  satelite: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: AZUL,
    borderWidth: 3,
    borderColor: "rgba(140,207,236,0.35)",
  },
  onda: {
    width: 100,
    height: 100,
    borderRadius: 50,
    borderWidth: 2,
    borderColor: AZUL,
  },
  centroAbsoluto: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  horaPenumbra: {
    color: "#ffffff",
    fontFamily: Theme.FontFamily.Bold,
    includeFontPadding: false,
  },
});
