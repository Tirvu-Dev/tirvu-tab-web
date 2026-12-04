import type {
  BotaoPergunta,
  BotoesPergunta,
  SentidoDeclarado,
} from "@/services/PontoRegras";
import { Theme } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons, MaterialIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { T } from "@/utils/i18n";

/*
 * Os cards de ponto do app do colaborador (tirvumais-app-colaborador/screens/Registro.tsx:
 * `PontoCard`, `corPorPosicao` e os estilos `pontoCard`, `cardNumero`, `pontoLabel`,
 * `proximoBadge`, `registradoOverlay`, `puladoOverlay`), copiados medida por medida, com a mesma
 * fonte (o Montserrat padrão dos dois apps + o mesmo fontWeight), os mesmos ícones e os mesmos
 * rótulos. Quem bate no celular e no coletor vê o mesmo botão. MANTER EM SINCRONIA com o app.
 */

const BRANCO = "#ffffff";
/** COLORS.muted e COLORS.syncBlue do app: 1 check = só no aparelho; 2 checks = no servidor. */
const COR_MUTED = "#8aa4ad";
const COR_SYNC = "#34b7f1";

type CorCard = { bg: string; text: string; accent: string; grad: readonly [string, string] };

/** `corPorPosicao` do app: o 1º verde, o último vermelho, os do meio âmbar e azul-petróleo. */
const corPorPosicao = (indice: number, total: number): CorCard => {
  // Verde (ENTRADA / card único)
  if (total <= 1 || indice === 0)
    return { bg: "#1f9d57", text: BRANCO, accent: "#ffffff", grad: ["#2ec06a", "#147a45"] };
  // Vermelho (SAÍDA)
  if (indice === total - 1)
    return { bg: "#ef2b2b", text: BRANCO, accent: "#ffffff", grad: ["#ff5a5a", "#cf0d0d"] };
  // Amarelo/âmbar (pausas ímpares)
  if (indice % 2 === 1)
    return { bg: "#fcd34d", text: "#122c36", accent: "#f59e0b", grad: ["#ffd95b", "#f5a623"] };
  // Azul-petróleo (pausas pares)
  return { bg: "#1f4a5a", text: BRANCO, accent: "#007aff", grad: ["#2f6577", "#16363f"] };
};

/** O card que falta bater antes, por extenso. */
const faltaAntes = (s: SentidoDeclarado): string => {
  switch (s) {
    case "E":
      return T("Registre a entrada primeiro");
    case "SI":
      return T("Registre a saída do intervalo primeiro");
    case "RI":
      return T("Registre o retorno do intervalo primeiro");
    case "S":
      return T("Registre a saída primeiro");
    case "EE":
      return T("Registre a entrada extra primeiro");
    case "SE":
      return T("Registre a saída extra primeiro");
  }
};

/** "YYYY-MM-DD" → "DD/MM". */
const diaMes = (ymd: string) => ymd.split("-").reverse().slice(0, 2).join("/");

/** "YYYY-MM-DD" de hoje, no relógio do aparelho. */
const hojeYmd = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Um card na tela: `id` único (os extras repetem o sentido), o que responde e o estado. */
type Item = {
  id: string;
  s: SentidoDeclarado;
  rotulo: string;
  icone: any;
  estado: BotaoPergunta;
};

/** O `PontoCard` do app. Registrado não toca; pulado e fora de ordem tocam para explicar. */
function PontoCard({
  item,
  indice,
  total,
  apagado,
  onPress,
}: {
  item: Item;
  indice: number;
  total: number;
  /** Outro card já foi tocado: este apaga enquanto registra. */
  apagado: boolean;
  onPress: (item: Item) => void;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const cor = corPorPosicao(indice, total);
  const e = item.estado;
  const registrado = !e.liberado && e.motivo === "registrado" ? e : null;
  const pulado = !e.liberado && e.motivo === "pulado";
  const foraDeOrdem = !e.liberado && e.motivo === "falta";
  const proximo = e.liberado && e.proximo;
  const bloqueado = !!registrado;

  const pressIn = () => {
    if (bloqueado) return;
    Animated.spring(scale, { toValue: 0.94, useNativeDriver: true, speed: 50, bounciness: 4 }).start();
  };
  const pressOut = () => {
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 50, bounciness: 6 }).start();
  };

  return (
    <TouchableOpacity
      activeOpacity={1} // a escala cuida do feedback visual
      disabled={bloqueado}
      onPressIn={pressIn}
      onPressOut={pressOut}
      onPress={() => !bloqueado && onPress(item)}
      delayPressIn={0}
      hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
      accessibilityRole="button"
      accessibilityLabel={
        registrado
          ? `${item.rotulo}. ${registrado.pendente ? T("Aguardando envio") : T("Registrado")} ${registrado.hora}`
          : pulado
            ? `${item.rotulo}. ${T("Pulado")}`
            : proximo
              ? `${item.rotulo}. ${T("REGISTRAR")}`
              : item.rotulo
      }
      accessibilityState={{ disabled: bloqueado }}
      style={{ opacity: apagado ? 0.35 : 1 }}
    >
      <Animated.View
        style={[
          s.pontoCard,
          { backgroundColor: cor.bg, transform: [{ scale }] },
          proximo && s.pontoCardProximo,
          (pulado || foraDeOrdem) && s.pontoCardBloqueado,
        ]}
      >
        {/* Degradê de fundo (cor base de cada botão) */}
        <LinearGradient
          colors={cor.grad}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {/* Número decorativo de fundo */}
        <Text style={[s.cardNumero, { color: BRANCO }]}>{indice + 1}</Text>

        {/* Ícone central */}
        <View style={s.cardIconCenter}>
          <MaterialCommunityIcons
            name={item.icone}
            size={46}
            color={registrado ? `${cor.text}44` : cor.text}
          />
        </View>

        {/* Label */}
        <Text style={[s.pontoLabel, { color: cor.text }]} numberOfLines={2}>
          {item.rotulo}
        </Text>

        {/* Badge "REGISTRAR" no próximo ponto */}
        {proximo ? (
          <View style={[s.proximoBadge, { borderColor: cor.accent }]}>
            <MaterialIcons name="touch-app" size={9} color={cor.accent} />
            <Text style={[s.proximoBadgeText, { color: cor.accent }]}>{T("REGISTRAR")}</Text>
          </View>
        ) : null}

        {/* Overlay de ponto PULADO (não pode mais ser batido). */}
        {pulado ? (
          <View style={s.puladoOverlay} pointerEvents="none">
            <View style={s.puladoLockCircle}>
              <MaterialIcons name="lock" size={22} color={BRANCO} />
            </View>
            <Text style={s.puladoStatus}>{T("Pulado")}</Text>
          </View>
        ) : null}

        {/* Overlay de ponto registrado */}
        {registrado ? (
          <View style={s.registradoOverlay} pointerEvents="none">
            <View style={s.registradoCheckCircle}>
              <MaterialIcons
                name={registrado.pendente ? "cloud-upload" : "check-circle"}
                size={24}
                color={BRANCO}
              />
            </View>
            <Text style={s.registradoStatus}>
              {registrado.pendente ? T("Aguardando envio") : T("Registrado")}
            </Text>
            <Text style={s.registradoHora}>{registrado.hora}</Text>
            <View style={s.registradoDataRow}>
              <Text style={s.registradoData}>{registrado.data}</Text>
              {/* 1 check = salvo só no aparelho; 2 checks = já sincronizado com o servidor. */}
              <MaterialIcons
                name={registrado.pendente ? "done" : "done-all"}
                size={15}
                color={registrado.pendente ? COR_MUTED : COR_SYNC}
              />
            </View>
          </View>
        ) : null}
      </Animated.View>
    </TouchableOpacity>
  );
}

/**
 * A pergunta do ponto — a quem está em escala de ciclo (4x4, 7x7), ou a todo mundo no coletor
 * configurado assim no TirvuAdm ("Perguntar entrada ou saída"), depois do rosto reconhecido e
 * antes de a batida existir.
 *
 * Os cards são os do app do colaborador, na mesma ordem: ENTRADA, SAÍDA PAUSA, RETORNO PAUSA e
 * SAÍDA (o último ponto do dia), com o selo REGISTRAR no próximo, o overlay "Registrado" no já
 * batido e o cadeado "Pulado" no que ficou para trás. O card fora de ordem fica esmaecido e, ao
 * toque, explica o que falta. Pular adiante (a SAÍDA de quem não bateu a entrada, por exemplo) é
 * permitido com confirmação, como no app. A jornada sem intervalo batido mostra só ENTRADA e SAÍDA.
 *
 * REGISTROS EXTRAS, como no app: com tudo batido, "Registrar mais pontos" libera mais 2 (entrada e
 * saída) para o dia, até 4 a mais e nunca além do tipo 8. Os extras já batidos aparecem sozinhos
 * da próxima vez. Ver `botoesDaPergunta`.
 *
 * Na escala de ciclo a noite é o espelho do dia: quem chega às 06:20 para um dia e quem sai às
 * 06:20 de uma noite batem igual, e o servidor não tem como separar os dois só pelo horário. A
 * pessoa sabe; a resposta vai com a batida e o T-Consumer decide a competência com ela.
 *
 * Sem resposta até `ate`, quem chamou registra a batida assim mesmo (o servidor decide pela
 * regra de sempre): a pessoa que já foi embora não pode ficar sem ponto. Mexer na pergunta
 * (confirmar, ler um aviso, liberar extras) chama `onInteragir`, que renova o prazo até um teto.
 */
export default function PerguntaSentido({
  nome,
  ate,
  botoes,
  onResponder,
  onInteragir,
}: {
  nome: string;
  /** Date.now() em que a pergunta expira. */
  ate: number;
  /** O estado de cada card: próximo, já batido, pulado, extras... */
  botoes: BotoesPergunta;
  onResponder: (sentido: SentidoDeclarado) => void;
  /** A pessoa está mexendo na pergunta: quem chamou renova o prazo. */
  onInteragir?: () => void;
}) {
  const [restante, setRestante] = useState(() => Math.max(0, Math.ceil((ate - Date.now()) / 1000)));
  const [tocado, setTocado] = useState<string | null>(null);
  /** O painel aberto no lugar dos cards: pular registro(s), liberar extras, ou um aviso. */
  const [painel, setPainel] = useState<
    | { tipo: "pulo"; item: Item }
    | { tipo: "extras" }
    | { tipo: "aviso"; titulo: string; texto: string }
    | null
  >(null);
  /** "Registrar mais pontos" confirmado: o próximo par de extras aparece. */
  const [liberouExtras, setLiberouExtras] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setRestante(Math.max(0, Math.ceil((ate - Date.now()) / 1000))), 250);
    return () => clearInterval(t);
  }, [ate]);

  const abrir = (p: NonNullable<typeof painel>) => {
    onInteragir?.();
    setPainel(p);
  };
  const fechar = () => {
    onInteragir?.();
    setPainel(null);
  };

  const responder = (item: Item) => {
    if (tocado) return; // um toque só: o segundo dedo não troca a resposta
    setTocado(item.id);
    onResponder(item.s);
  };

  const tocar = (item: Item) => {
    if (tocado) return;
    const e = item.estado;
    if (e.liberado) {
      if (e.pula) abrir({ tipo: "pulo", item });
      else responder(item);
      return;
    }
    if (e.motivo === "pulado")
      abrir({
        tipo: "aviso",
        titulo: T("Registro pulado"),
        texto: T("Você já registrou um ponto posterior, então não é mais possível bater este registro anterior. Para corrigir, acesse Histórico e Justificativas no app Tirvu+ e solicite o ajuste do ponto pulado."),
      });
    else if (e.motivo === "falta")
      abrir({ tipo: "aviso", titulo: faltaAntes(e.antes), texto: T("Os pontos do dia são registrados em ordem.") });
  };

  // ── A lista do dia, na ordem e com os rótulos e ícones dos cards do app ──
  const b = botoes.botoes;
  const extras = [...botoes.extras, ...(liberouExtras ? botoes.maisExtras : [])];
  const itens: Item[] = [
    { id: "E", s: "E", rotulo: T("ENTRADA"), icone: "account-check", estado: b.E },
    ...(botoes.intervalo
      ? [
          { id: "SI", s: "SI" as const, rotulo: T("SAÍDA PAUSA"), icone: "account-arrow-down", estado: b.SI },
          { id: "RI", s: "RI" as const, rotulo: T("RETORNO PAUSA"), icone: "account-arrow-up", estado: b.RI },
        ]
      : []),
    { id: "S", s: "S", rotulo: T("SAÍDA"), icone: "login", estado: b.S },
    ...extras.map((x) => ({
      id: `X${x.tipo}`,
      s: x.sentido,
      rotulo:
        x.sentido === "EE"
          ? x.par > 1
            ? T("ENTRADA EXTRA {n}", { n: x.par })
            : T("ENTRADA EXTRA")
          : x.par > 1
            ? T("SAÍDA EXTRA {n}", { n: x.par })
            : T("SAÍDA EXTRA"),
      icone: x.sentido === "EE" ? "account-check" : "login",
      estado: x.estado,
    })),
  ];
  const podeLiberar = botoes.maisExtras.length > 0 && !liberouExtras;

  const BotaoTexto = ({ rotulo, onPress, cheio }: { rotulo: string; onPress: () => void; cheio?: boolean }) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        minWidth: 150,
        paddingVertical: 14,
        paddingHorizontal: 22,
        borderRadius: 14,
        alignItems: "center",
        backgroundColor: cheio ? "white" : "transparent",
        borderWidth: cheio ? 0 : 2,
        borderColor: "rgba(255,255,255,0.7)",
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Text style={{ color: cheio ? "#122c36" : "white", fontSize: 16, fontWeight: "800" }}>{rotulo}</Text>
    </Pressable>
  );

  /** O painel no lugar dos cards (o app usa um modal; aqui a tela já é um). */
  const Painel = ({
    icone,
    titulo,
    texto,
    ok,
    cancelar,
  }: {
    icone: any;
    titulo: string;
    texto: string;
    ok: { rotulo: string; onPress: () => void };
    cancelar?: boolean;
  }) => (
    <View style={{ alignItems: "center", maxWidth: 520, marginTop: 18 }}>
      <Ionicons name={icone} size={40} color="white" />
      <Text style={{ color: "white", fontSize: 20, fontWeight: "800", marginTop: 10, textAlign: "center" }}>
        {titulo}
      </Text>
      <Text
        style={{
          color: "rgba(255,255,255,0.85)",
          fontSize: 15,
          lineHeight: 22,
          marginTop: 10,
          textAlign: "center",
        }}
      >
        {texto}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 14, marginTop: 22 }}>
        {cancelar ? <BotaoTexto rotulo={T("Cancelar")} onPress={fechar} /> : null}
        <BotaoTexto rotulo={ok.rotulo} cheio onPress={ok.onPress} />
      </View>
    </View>
  );

  const painelAberto = (() => {
    if (!painel || tocado) return null;
    if (painel.tipo === "aviso")
      return (
        <Painel
          icone="information-circle-outline"
          titulo={painel.titulo}
          texto={painel.texto}
          ok={{ rotulo: T("Entendi"), onPress: fechar }}
        />
      );
    if (painel.tipo === "pulo") {
      const e = painel.item.estado;
      const dia = e.liberado && e.competencia && e.competencia !== hojeYmd() ? diaMes(e.competencia) : null;
      return (
        <Painel
          icone="play-skip-forward-outline"
          titulo={T("Você está pulando um registro")}
          texto={
            T("Ao registrar fora da ordem, um ou mais pontos ficam pendentes. Lembre-se de justificar o ponto pulado em Histórico e Justificativas, no app Tirvu+.") +
            (dia ? ` ${T("Este ponto fica no dia {data}.", { data: dia })}` : "")
          }
          ok={{ rotulo: T("Continuar"), onPress: () => responder(painel.item) }}
          cancelar
        />
      );
    }
    const dia = botoes.competencia ? diaMes(botoes.competencia) : diaMes(hojeYmd());
    return (
      <Painel
        icone="time-outline"
        titulo={T("Registrar mais pontos?")}
        texto={`${T("Vão aparecer mais 2 registros (entrada e saída) somente para o dia {data}.", { data: dia })} ${T("Você pode liberar até 4 registros a mais por dia, de 2 em 2.")}`}
        ok={{
          rotulo: T("Liberar"),
          onPress: () => {
            onInteragir?.();
            setLiberouExtras(true);
            setPainel(null);
          },
        }}
        cancelar
      />
    );
  })();

  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        backgroundColor: "rgba(18,58,73,0.94)",
        alignItems: "center",
        justifyContent: "center",
        padding: 28,
      }}
    >
      <Text
        style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 27, textAlign: "center" }}
      >
        {nome}
      </Text>

      {painelAberto ?? (
        <>
          <Text
            style={{
              color: "rgba(255,255,255,0.85)",
              fontSize: 19,
              marginTop: 8,
              marginBottom: 16,
              textAlign: "center",
            }}
          >
            {itens.length > 2 ? T("Qual ponto você está registrando?") : T("Você está entrando ou saindo?")}
          </Text>

          {/* A grade do app: 2 colunas de 48,5%, na largura de um celular. Rola com os extras. */}
          <ScrollView
            style={{ flexGrow: 0, flexShrink: 1, width: "100%", maxWidth: LARGURA_GRADE }}
            contentContainerStyle={{ paddingTop: 4 }}
          >
            <View style={s.gridPontos}>
              {itens.map((item, i) => (
                <View key={item.id} style={s.gridColuna}>
                  <PontoCard
                    item={item}
                    indice={i}
                    total={itens.length}
                    apagado={!!tocado && tocado !== item.id}
                    onPress={tocar}
                  />
                </View>
              ))}
            </View>
          </ScrollView>

          {/* Registros EXTRAS: libera mais 2 (entrada + saída) só para este dia, como no app. */}
          {podeLiberar ? (
            <TouchableOpacity
              style={[s.extrasBotao, tocado ? { opacity: 0.5 } : null]}
              onPress={() => !tocado && abrir({ tipo: "extras" })}
              disabled={!!tocado}
              activeOpacity={0.85}
              accessibilityRole="button"
            >
              <View style={s.extrasBotaoIcone}>
                <MaterialCommunityIcons name="clock-plus-outline" size={22} color="#122c36" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.extrasBotaoTitulo}>{T("Registrar mais pontos")}</Text>
                <Text style={s.extrasBotaoSub}>{T("Libera mais 2 registros (entrada e saída) só para hoje")}</Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={COR_MUTED} />
            </TouchableOpacity>
          ) : null}
        </>
      )}

      <Text
        style={{
          color: "rgba(255,255,255,0.6)",
          fontSize: 14,
          marginTop: 20,
          textAlign: "center",
        }}
      >
        {tocado
          ? T("Registrando...")
          : T("Sem resposta em {restante} s, o ponto é registrado assim mesmo.", { restante })}
      </Text>
    </View>
  );
}

/** A largura da grade de cards: a de um celular, para os cards terem o tamanho do app. */
const LARGURA_GRADE = 360;

// Os estilos do app (screens/Registro.tsx), com os mesmos nomes e valores.
const s = StyleSheet.create({
  gridPontos: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  gridColuna: { width: "48.5%", marginBottom: 10 },

  pontoCard: {
    width: "100%",
    aspectRatio: 0.88,
    borderRadius: 20,
    padding: 14,
    position: "relative",
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  pontoCardProximo: { shadowOpacity: 0.2, shadowRadius: 16, elevation: 7 },
  pontoCardBloqueado: { opacity: 0.6 },

  cardNumero: {
    fontSize: 56,
    fontWeight: "900",
    position: "absolute",
    top: 6,
    right: 10,
    opacity: 0.3,
  },
  cardIconCenter: { flex: 1, alignItems: "center", justifyContent: "center" },
  pontoLabel: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
    marginTop: 4,
  },

  proximoBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    alignSelf: "flex-start",
    marginTop: 7,
  },
  proximoBadgeText: { fontSize: 8, fontWeight: "800", letterSpacing: 1 },

  registradoOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.65)",
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  registradoCheckCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.15)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  registradoStatus: {
    fontSize: 11,
    fontWeight: "800",
    color: "rgba(255,255,255,0.95)",
  },
  puladoOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(20,20,20,0.55)",
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  puladoLockCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  puladoStatus: {
    fontSize: 11,
    fontWeight: "800",
    color: "rgba(255,255,255,0.95)",
    letterSpacing: 0.5,
  },
  registradoHora: { fontSize: 24, fontWeight: "800", color: BRANCO },
  registradoData: {
    fontSize: 11,
    fontWeight: "500",
    color: "rgba(255,255,255,0.6)",
  },
  registradoDataRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },

  // ── Registros EXTRAS ──
  extrasBotao: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "#b9cdd6",
    backgroundColor: "#f6fafb",
    width: "100%",
    maxWidth: LARGURA_GRADE,
  },
  extrasBotaoIcone: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#e6f0f4",
  },
  extrasBotaoTitulo: {
    fontSize: 14,
    fontWeight: "800",
    color: "#122c36",
  },
  extrasBotaoSub: {
    fontSize: 12,
    color: "#6b7f88",
    marginTop: 2,
  },
});
