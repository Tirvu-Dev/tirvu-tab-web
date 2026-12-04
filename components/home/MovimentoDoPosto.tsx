import { RelogioServidor } from "@/services/RelogioServidor";
import type { ResumoDoDia } from "@/services/Sync";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { T, TJ } from "@/utils/i18n";

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";
/** Barra de uma hora que já passou e teve movimento. */
const BARRA = "#4a7286";
/** Barra da hora corrente — a mais escura, "você está aqui". */
const BARRA_AGORA = "#0f2b35";
/** Trilho das horas sem batida e das que ainda não chegaram. */
const TRILHO = "#e6eef2";

const ALTURA_GRAFICO = 92;

/** "há 3 min", "há 2h10", "agora mesmo" — o jeito como se fala isso no posto. */
function desdeQuando(minutos: number): string {
  if (minutos <= 0) return "agora mesmo";
  if (minutos === 1) return T("há 1 min");
  if (minutos < 60) return T("há {minutos} min", { minutos });
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return m === 0 ? T("há {h}h", { h }) : T("há {h}h{n}", { h, n: String(m).padStart(2, "0") });
}

/**
 * O que a Home mostra no lugar da lista de últimos registros quando o coletor
 * está configurado para não exibi-la.
 *
 * ── Por que a lista some ────────────────────────────────────────────────────
 * O aparelho fica na PAREDE. Num posto de circulação, "FULANO DE TAL · 07:12" é
 * dado de terceiro à vista de todo mundo que passa no corredor — inclusive de
 * quem não trabalha ali. Quem instala decide isso no TirvuAdm
 * (`tab_adm_clientes_tab.mostra_ultimos_registros`).
 *
 * ── Por que não ficar em branco ─────────────────────────────────────────────
 * Um coletor com meia tela vazia lê como app quebrado — e a primeira reação de
 * quem opera é reiniciar o tablet ou abrir chamado. Além disso, a lista não era
 * enfeite: era por ela que o fiscal via se o aparelho estava sendo usado, e era
 * nela que quem acabou de bater conferia que deu certo. Escondê-la sem repor
 * nada tira as duas coisas.
 *
 * O que fica no lugar responde às MESMAS perguntas sem identificar ninguém —
 * ninguém é reconhecido em "84 registros hoje":
 *
 *   • o coletor está funcionando?   → o número do dia e o "há X min"
 *   • o movimento está normal?      → a comparação com ontem NO MESMO horário
 *   • quando é o aperto?            → o histograma por hora (troca de turno)
 *   • minha batida entrou?          → a confirmação sem nome, que expira
 *   • falta alguma coisa subir?     → a fila de envio
 *
 * A confirmação de batida é o único elemento com o horário de um indivíduo, e é
 * por isso que ela some sozinha em dois minutos: serve para quem está de pé na
 * frente do aparelho, que acabou de registrar e viu o próprio rosto na câmera —
 * não para quem passar no corredor daqui a meia hora.
 */
export default function MovimentoDoPosto({
  resumo,
  pendentes,
  agora,
}: {
  resumo: ResumoDoDia | null;
  pendentes: number;
  /**
   * O relógio da Home, só como GATILHO DE RENDER — é ele que faz o "há X min"
   * andar de minuto em minuto sem reler o disco.
   *
   * As contas de horário releem o RelogioServidor (o relógio do aparelho, o mesmo
   * que carimba as batidas) em vez de usar este valor, que pode estar parado.
   */
  agora: Date;
}) {
  const pulso = useSharedValue(1);

  useEffect(() => {
    // A hora corrente respira. Numa tela que fica ligada o dia inteiro é o que
    // diferencia "coletor vivo" de "print congelado na parede" — é o mesmo
    // recurso que o botão de registrar já usa.
    pulso.value = withRepeat(
      withTiming(0.45, { duration: 1400, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
  }, [pulso]);

  const estiloPulso = useAnimatedStyle(() => ({ opacity: pulso.value }));

  // Relê o relógio a cada tique da Home — é o que faz o "há X min" andar sem
  // tocar no disco. O valor de `agora` não entra em conta nenhuma: ele é a
  // DEPENDÊNCIA, e o RelogioServidor é a fonte (ver o comentário da prop).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const relogio = useMemo(() => RelogioServidor.agora(), [agora]);
  const horaAtual = relogio.getHours();
  const minutosAgora = horaAtual * 60 + relogio.getMinutes();

  const porHora = resumo?.porHora ?? new Array(24).fill(0);
  const total = resumo?.total ?? 0;
  const maximo = Math.max(1, ...porHora);

  const minutosUltima = resumo?.ultimaHora
    ? Number(resumo.ultimaHora.slice(0, 2)) * 60 +
      Number(resumo.ultimaHora.slice(3, 5))
    : null;
  const desde =
    minutosUltima === null ? null : Math.max(0, minutosAgora - minutosUltima);

  // Janela curta de propósito: ver a confirmação é a razão pela qual as pessoas
  // olhavam a lista, e passar disso vira exposição de horário de terceiro.
  const recemRegistrado = desde !== null && desde <= 1;

  // Sem nenhum movimento ontem não há comparação a fazer — e um "+12" contra
  // zero diria mais sobre o dia em que o tablet foi instalado do que sobre hoje.
  const comparavel = (resumo?.ontemTotal ?? 0) > 0;
  const delta = total - (resumo?.ontemAteAgora ?? 0);

  return (
    <View style={{ gap: 12 }}>
      {recemRegistrado ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            backgroundColor: "#e7f7f0",
            borderWidth: 1,
            borderColor: "#b6e6d3",
            borderRadius: 16,
            paddingVertical: 13,
            paddingHorizontal: 15,
          }}
        >
          <Ionicons
            name="checkmark-circle"
            size={22}
            color={Theme.Colors.Success}
          />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: "#06603f",
                fontSize: 14.5,
                fontFamily: Theme.FontFamily.SemiBold,
              }}
            >
              {TJ("Ponto registrado às {0}", [resumo?.ultimaHora])}
            </Text>
            <Text style={{ color: "#3d8a6d", fontSize: 11.5, marginTop: 1 }}>
              {T("Pode seguir — o registro já está no aparelho.")}
            </Text>
          </View>
        </View>
      ) : null}

      <View
        style={{
          backgroundColor: "white",
          borderRadius: 18,
          borderWidth: 1,
          borderColor: "#e6eef2",
          paddingTop: 16,
          paddingBottom: 14,
          paddingHorizontal: 16,
        }}
      >
        {/* ── Manchete ──────────────────────────────────────────────────── */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <View style={{ flexShrink: 1 }}>
            <View
              style={{ flexDirection: "row", alignItems: "baseline", gap: 7 }}
            >
              <Text
                style={{
                  color: TEXTO_ESCURO,
                  fontSize: 40,
                  lineHeight: 44,
                  fontFamily: Theme.FontFamily.Bold,
                }}
              >
                {total}
              </Text>
              <Text style={{ color: TEXTO_SUAVE, fontSize: 13.5 }}>
                {total === 1 ? T("registro hoje") : T("registros hoje")}</Text>
            </View>

            {total === 0 ? (
              <Text style={{ color: TEXTO_SUAVE, fontSize: 12, marginTop: 3 }}>
                {comparavel
                  ? T("Nenhuma batida ainda. Ontem foram {ontemTotal}.", { ontemTotal: resumo?.ontemTotal })
                  : T("Nenhuma batida ainda hoje.")}
              </Text>
            ) : null}
          </View>

          {comparavel ? (
            <View
              style={{ alignItems: "flex-end", paddingBottom: 3, flexShrink: 0 }}
            >
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
              >
                <Ionicons
                  name={
                    delta > 0
                      ? "trending-up"
                      : delta < 0
                        ? "trending-down"
                        : "remove"
                  }
                  size={15}
                  color={delta === 0 ? TEXTO_SUAVE : BARRA}
                />
                <Text
                  style={{
                    color: delta === 0 ? TEXTO_SUAVE : TEXTO_ESCURO,
                    fontSize: 15,
                    fontFamily: Theme.FontFamily.SemiBold,
                  }}
                >
                  {delta > 0 ? "+" : ""}
                  {delta}
                </Text>
              </View>
              <Text style={{ color: TEXTO_SUAVE, fontSize: 10.5, marginTop: 1 }}>
                {T("vs. ontem nesta hora")}
              </Text>
            </View>
          ) : null}
        </View>

        {/* ── Histograma do dia ─────────────────────────────────────────── */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-end",
            gap: 2,
            height: ALTURA_GRAFICO,
            marginTop: 18,
          }}
        >
          {porHora.map((qtd: number, h: number) => {
            // Hora futura fica num traço mais claro que a hora vazia que já
            // passou: "ainda não chegou" e "chegou e não teve ninguém" são
            // fatos diferentes, e é essa distinção que faz o gráfico contar o
            // dia em vez de mostrar 24 barrinhas.
            const futura = h > horaAtual;
            const atual = h === horaAtual;
            const altura =
              qtd === 0
                ? 3
                : Math.max(7, Math.round((qtd / maximo) * ALTURA_GRAFICO));

            const comum = {
              flex: 1,
              height: altura,
              borderRadius: 3,
              backgroundColor: qtd === 0 ? TRILHO : atual ? BARRA_AGORA : BARRA,
              opacity: futura ? 0.45 : 1,
            } as const;

            // Só a hora corrente pulsa. Animar tudo viraria discoteca — e o
            // ponto é justamente destacar ONDE o dia está agora.
            return atual ? (
              <Animated.View
                key={h}
                style={[
                  comum,
                  { backgroundColor: qtd === 0 ? "#c8d9e0" : BARRA_AGORA },
                  estiloPulso,
                ]}
              />
            ) : (
              <View key={h} style={comum} />
            );
          })}
        </View>

        <View style={{ flexDirection: "row", gap: 2, marginTop: 6 }}>
          {porHora.map((_: number, h: number) => (
            <View key={h} style={{ flex: 1, alignItems: "center" }}>
              {h % 6 === 0 ? (
                <Text style={{ color: TEXTO_SUAVE, fontSize: 9.5 }}>
                  {String(h).padStart(2, "0")}h
                </Text>
              ) : null}
            </View>
          ))}
        </View>

        {/* ── Os três números que o fiscal olha ─────────────────────────── */}
        <View
          style={{
            flexDirection: "row",
            marginTop: 16,
            paddingTop: 14,
            borderTopWidth: 1,
            borderTopColor: "#eef4f7",
          }}
        >
          <Indicador
            rotulo={T("PICO DO DIA")}
            valor={
              resumo?.pico ? `${String(resumo.pico.hora).padStart(2, "0")}h` : "—"
            }
            nota={
              resumo?.pico
                ? `${resumo.pico.total} registro${
                    resumo.pico.total === 1 ? "" : "s"
                  }`
                : T("sem movimento")
            }
          />
          <Divisor />
          <Indicador
            rotulo={T("ÚLTIMA BATIDA")}
            valor={desde === null ? "—" : desdeQuando(desde)}
            nota={desde === null ? "nenhuma hoje" : "neste coletor"}
          />
          <Divisor />
          <Indicador
            rotulo={T("FILA DE ENVIO")}
            valor={String(pendentes)}
            nota={pendentes === 0 ? "tudo enviado" : "aguardando rede"}
            alerta={pendentes > 0}
          />
        </View>
      </View>

      {/* Sem esta linha, "cadê a lista?" vira chamado aberto — e o suporte gasta
          a visita para descobrir que estava desligado de propósito. */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 4,
          paddingTop: 2,
        }}
      >
        <Ionicons name="eye-off-outline" size={13} color={TEXTO_SUAVE} />
        <Text style={{ color: TEXTO_SUAVE, fontSize: 11.5, flexShrink: 1 }}>
          {T("Lista de registros ocultada neste coletor — configuração de privacidade do TirvuAdm.")}
        </Text>
      </View>
    </View>
  );
}

function Indicador({
  rotulo,
  valor,
  nota,
  alerta,
}: {
  rotulo: string;
  valor: string;
  nota: string;
  alerta?: boolean;
}) {
  return (
    <View style={{ flex: 1, alignItems: "center", paddingHorizontal: 2 }}>
      <Text
        style={{
          color: TEXTO_SUAVE,
          fontSize: 9,
          letterSpacing: 0.5,
          fontFamily: Theme.FontFamily.SemiBold,
        }}
      >
        {rotulo}
      </Text>
      <Text
        numberOfLines={1}
        style={{
          color: alerta ? "#b45309" : TEXTO_ESCURO,
          fontSize: 16,
          marginTop: 5,
          fontFamily: Theme.FontFamily.SemiBold,
        }}
      >
        {valor}
      </Text>
      <Text
        numberOfLines={1}
        style={{ color: TEXTO_SUAVE, fontSize: 10, marginTop: 2 }}
      >
        {nota}
      </Text>
    </View>
  );
}

const Divisor = () => (
  <View style={{ width: 1, backgroundColor: "#eef4f7", marginVertical: 2 }} />
);
