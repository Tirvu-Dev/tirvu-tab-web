import { AdminAuth } from "@/services/AdminAuth";
import { rotuloDoTipo } from "@/services/PontoRegras";
import {
  SyncService,
  type EstadoDoEnvio,
  type LocalPonto,
  type SituacaoRegistro,
} from "@/services/Sync";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TC, TJ, TM } from "@/utils/i18n";

/**
 * Relatório dos registros de ponto guardados NESTE tablet — dentro do Acesso restrito.
 *
 * Responde a pergunta que o fiscal faz quando alguém diz "bati e não apareceu": tem registro
 * que não subiu? A lista da Home não serve para isso: mostra só os 12 últimos, pode estar
 * desligada no TirvuAdm (privacidade) e não diz POR QUE uma batida ficou no aparelho.
 *
 * Fica atrás do login do TirvuAdm porque é nome e horário de todo mundo do posto — o mesmo
 * motivo de a lista da Home poder ser desligada.
 *
 * O que o tablet sabe é o espelho local (`SyncService.getRegistrosDoAparelho`): pendentes até
 * subir, gravados por 72 h, recusados por 7 dias, enviados sem desfecho por 8. O que é mais
 * antigo que isso só existe no TirvuAdm, e o rodapé diz isso.
 */

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";
const TEXTO_CORPO = "#5b7683";

/** Releitura do espelho enquanto o relatório está aberto: o dreno roda por trás. */
const ATUALIZAR_MS = 15 * 1000;
/** Enviada há mais que isto sem desfecho é anormal (o normal é segundos). Mesmo corte da Home. */
const SEM_DESFECHO_MS = 15 * 60 * 1000;

type Registro = LocalPonto & { situacao: SituacaoRegistro };
type Filtro = "todos" | "pendente" | "aguardando" | "gravado" | "recusado";

const SITUACOES: Record<
  SituacaoRegistro,
  { rotulo: string; cor: string; fundo: string; icone: keyof typeof Ionicons.glyphMap }
> = {
  pendente: {
    rotulo: TC("No tablet"),
    cor: Theme.Colors.Warning,
    fundo: "#fff1e6",
    icone: "cloud-offline-outline",
  },
  retido: {
    rotulo: TC("Outro Tirvu ID"),
    cor: "#7c3aed",
    fundo: "#f1ecfe",
    icone: "lock-closed-outline",
  },
  aguardando: {
    rotulo: TC("Aguardando servidor"),
    cor: "#64748b",
    fundo: "#eef2f6",
    icone: "hourglass-outline",
  },
  gravado: {
    rotulo: TC("Gravado"),
    cor: "#0284c7",
    fundo: "#e6f3fb",
    icone: "checkmark-done",
  },
  recusado: {
    rotulo: TC("Não gravado"),
    cor: Theme.Colors.Danger,
    fundo: "#fdecec",
    icone: "close-circle",
  },
};

const FILTROS: { chave: Filtro; rotulo: string }[] = [
  { chave: "todos", rotulo: TC("Todos") },
  { chave: "pendente", rotulo: TC("Não subiram") },
  { chave: "aguardando", rotulo: TC("Aguardando servidor") },
  { chave: "gravado", rotulo: TC("Gravados") },
  { chave: "recusado", rotulo: TC("Não gravados") },
];

const noFiltro = (r: Registro, filtro: Filtro) => {
  if (filtro === "todos") return true;
  // "Não subiram" junta os dois casos que ainda estão no aparelho.
  if (filtro === "pendente") return r.situacao === "pendente" || r.situacao === "retido";
  return r.situacao === filtro;
};

const DIACRITICOS_COMBINANTES = new RegExp("[\\u0300-\\u036f]", "g");
const normalizar = (v: string) =>
  v.toLowerCase().normalize("NFD").replace(DIACRITICOS_COMBINANTES, "");

const dois = (n: number) => String(n).padStart(2, "0");
const ddmmyyyy = (d: Date) => `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()}`;
const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${dois(d.getHours())}:${dois(d.getMinutes())}`;
};

/** "agora", "12 min", "3 h", "2 dias" — quanto tempo faz. */
const haQuanto = (ms: number, agoraMs: number) => {
  const min = Math.max(0, Math.floor((agoraMs - ms) / 60000));
  if (min < 1) return T("agora");
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return T("{n} dias", { n: Math.floor(h / 24) });
};

/** O instante da batida (data_log, a hora que vale) em ms; sem ele, quando foi gravada. */
const instanteDa = (r: LocalPonto) => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(r.data_log || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : r.timestamp;
};

const DIAS = [TC("dom"), TC("seg"), TC("ter"), TC("qua"), TC("qui"), TC("sex"), TC("sáb")];

const rotuloDoDia = (data: string, agoraMs: number) => {
  const hoje = new Date(agoraMs);
  if (data === ddmmyyyy(hoje)) return "Hoje";
  if (data === ddmmyyyy(new Date(agoraMs - 24 * 60 * 60 * 1000))) return "Ontem";
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data);
  if (!m) return data || T("Sem data");
  const d = new Date(+m[3], +m[2] - 1, +m[1]);
  return `${TM(DIAS[d.getDay()])}, ${m[1]}/${m[2]}`;
};

/** A última tentativa de envio, em português de quem vai agir. */
const textoDoEnvio = (e: EstadoDoEnvio): { texto: string; ruim: boolean } => {
  switch (e.resultado) {
    case "ok":
      return { texto: T("concluída"), ruim: false };
    case "sem_conexao":
      return {
        texto: T("sem conexão com o servidor. Confira a internet do posto."),
        ruim: true,
      };
    case "servidor_fora":
      return {
        texto: e.mensagem
          ? T("o servidor não respondeu ({mensagem}). Nova tentativa em instantes.", { mensagem: TM(e.mensagem) })
          : T("o servidor não respondeu. Nova tentativa em instantes."),
        ruim: true,
      };
    case "bloqueado":
      return {
        texto: e.mensagem
          ? T("o servidor recusou este coletor: {mensagem}. Confira o Tirvu TAB no TirvuAdm.", { mensagem: TM(e.mensagem) })
          : T("o servidor recusou este coletor. Confira o Tirvu TAB no TirvuAdm."),
        ruim: true,
      };
    case "erro":
      return {
        texto: e.mensagem
          ? T("falha no tablet: {mensagem}.", { mensagem: TM(e.mensagem) })
          : T("falha no tablet."),
        ruim: true,
      };
    default:
      return { texto: T("ainda não houve tentativa desde que o app abriu."), ruim: false };
  }
};

export default function RelatorioRegistros({
  aoVoltar,
  aoFechar,
}: {
  aoVoltar: () => void;
  aoFechar: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [registros, setRegistros] = useState<Registro[] | null>(null);
  const [envio, setEnvio] = useState<EstadoDoEnvio>(() => SyncService.estadoDoEnvio());
  const [lidoEm, setLidoEm] = useState(() => Date.now());
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [busca, setBusca] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  const montado = useRef(true);
  const filtroInicialFeito = useRef(false);
  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  const carregar = useCallback(async () => {
    const { registros: lista } = await SyncService.getRegistrosDoAparelho();
    if (!montado.current) return;
    setRegistros(lista);
    setEnvio(SyncService.estadoDoEnvio());
    setLidoEm(Date.now());
    // Abre direto no que importa: se tem registro que não subiu, é ele que o fiscal veio ver.
    if (!filtroInicialFeito.current) {
      filtroInicialFeito.current = true;
      if (lista.some((r) => r.situacao === "pendente" || r.situacao === "retido")) {
        setFiltro("pendente");
      }
    }
  }, []);

  useEffect(() => {
    carregar().catch(() => {});
    const iv = setInterval(() => {
      carregar().catch(() => {});
    }, ATUALIZAR_MS);
    return () => clearInterval(iv);
  }, [carregar]);

  /** O mesmo pacote do "puxar para atualizar" da Home: drena a fila e busca os desfechos. */
  const enviarAgora = useCallback(async () => {
    if (enviando) return;
    AdminAuth.tocar();
    setEnviando(true);
    setAviso(null);
    const antes = await SyncService.contarPendentes().catch(() => 0);
    try {
      await SyncService.syncAll();
    } catch {
      // O estado do envio (abaixo) diz o que aconteceu.
    }
    const depois = await SyncService.contarPendentes().catch(() => antes);
    if (!montado.current) return;
    await carregar().catch(() => {});
    setEnviando(false);
    const subiram = Math.max(0, antes - depois);
    setAviso(
      antes === 0
        ? T("Nada pendente no tablet. Os desfechos do servidor foram atualizados.")
        : depois === 0
          ? T("{subiram} registro(s) enviado(s). Nada ficou no tablet.", { subiram })
          : subiram > 0
            ? T("{subiram} enviado(s); {depois} continua(m) no tablet.", { subiram, depois })
            : T("Nenhum registro subiu agora; {depois} continua(m) no tablet.", { depois }),
    );
  }, [enviando, carregar]);

  // ── Números ─────────────────────────────────────────────────────────────────
  const numeros = useMemo(() => {
    const n = { pendente: 0, retido: 0, aguardando: 0, gravado: 0, recusado: 0 };
    let semDesfecho = 0;
    let maisAntigoPendente: Registro | null = null;
    for (const r of registros ?? []) {
      n[r.situacao] += 1;
      if (r.situacao === "aguardando" && (r.syncedEm ?? r.timestamp) < lidoEm - SEM_DESFECHO_MS) {
        semDesfecho += 1;
      }
      if (
        (r.situacao === "pendente" || r.situacao === "retido") &&
        (!maisAntigoPendente || instanteDa(r) < instanteDa(maisAntigoPendente))
      ) {
        maisAntigoPendente = r;
      }
    }
    return {
      ...n,
      naoSubiram: n.pendente + n.retido,
      total: (registros ?? []).length,
      semDesfecho,
      maisAntigoPendente: maisAntigoPendente as Registro | null,
    };
  }, [registros, lidoEm]);

  const contagemDoFiltro = (f: Filtro) =>
    f === "todos"
      ? numeros.total
      : f === "pendente"
        ? numeros.naoSubiram
        : numeros[f];

  // ── Lista, por dia ──────────────────────────────────────────────────────────
  const secoes = useMemo(() => {
    const termo = normalizar(busca.trim());
    const porDia = new Map<string, Registro[]>();
    for (const r of registros ?? []) {
      if (!noFiltro(r, filtro)) continue;
      if (termo && !normalizar(r.nome || "").includes(termo)) continue;
      const dia = r.data || "";
      const lista = porDia.get(dia);
      if (lista) lista.push(r);
      else porDia.set(dia, [r]);
    }
    // `registros` já vem do mais recente para o mais antigo: a ordem dos dias acompanha.
    return [...porDia.entries()].map(([dia, data]) => ({
      titulo: rotuloDoDia(dia, lidoEm),
      dia,
      data,
    }));
  }, [registros, filtro, busca, lidoEm]);

  const resumo =
    registros === null
      ? T("Lendo os registros do tablet...")
      : numeros.naoSubiram > 0
        ? T("{naoSubiram} ainda no tablet, sem subir", { naoSubiram: numeros.naoSubiram })
        : numeros.aguardando > 0
          ? T("Tudo saiu do tablet · {aguardando} aguardando o servidor", { aguardando: numeros.aguardando })
          : T("Tudo enviado ao servidor");

  const ultimaTentativa = textoDoEnvio(envio);

  return (
    <View style={{ flex: 1 }}>
      {/* ── Cabeçalho escuro ──────────────────────────────────────────────── */}
      <View
        style={{
          backgroundColor: Theme.Colors.Primary,
          paddingHorizontal: 18,
          paddingTop: insets.top + 14,
          paddingBottom: 46,
          borderBottomLeftRadius: 26,
          borderBottomRightRadius: 26,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Pressable onPress={aoVoltar} hitSlop={10} style={{ padding: 6 }}>
            <Ionicons name="arrow-back" size={23} color="white" />
          </Pressable>
          <Pressable onPress={aoFechar} hitSlop={10} style={{ padding: 6 }}>
            <Ionicons name="close" size={24} color="white" />
          </Pressable>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginTop: 2 }}>
          <Ionicons name="document-text" size={27} color="white" />
          <View style={{ flex: 1 }}>
            <Text style={{ color: "white", fontSize: 23, fontFamily: Theme.FontFamily.Bold }}>
              {T("Registros de ponto")}
            </Text>
            <Text
              numberOfLines={1}
              style={{ color: "rgba(255,255,255,0.7)", fontSize: 13, marginTop: 1 }}
            >
              {resumo}
            </Text>
          </View>
        </View>
      </View>

      {registros === null ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={Theme.Colors.Primary} />
        </View>
      ) : (
        <SectionList
          style={{ flex: 1, marginTop: -26 }}
          sections={secoes}
          keyExtractor={(r) => r.id}
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => AdminAuth.tocar()}
          initialNumToRender={20}
          contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: insets.bottom + 28 }}
          ListHeaderComponent={
            <View style={{ gap: 14 }}>
              {/* ── A resposta: tem registro que não subiu? ───────────────── */}
              <Cartao>
                <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
                  <Ionicons
                    name={numeros.naoSubiram > 0 ? "alert-circle" : "checkmark-circle"}
                    size={30}
                    color={numeros.naoSubiram > 0 ? Theme.Colors.Warning : Theme.Colors.Success}
                  />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        color: TEXTO_ESCURO,
                        fontSize: 17,
                        fontFamily: Theme.FontFamily.Bold,
                      }}
                    >
                      {numeros.naoSubiram > 0
                        ? T("{naoSubiram} registro(s) ainda não subiram", { naoSubiram: numeros.naoSubiram })
                        : T("Nenhum registro pendente no tablet")}
                    </Text>
                    <Text style={{ color: TEXTO_CORPO, fontSize: 13, lineHeight: 19, marginTop: 3 }}>
                      {numeros.maisAntigoPendente
                        ? T("O mais antigo é de {data} às {hora} (há {haQuanto}). Eles estão guardados e sobem sozinhos quando houver conexão com o servidor.", { data: numeros.maisAntigoPendente.data, hora: numeros.maisAntigoPendente.hora, haQuanto: haQuanto(instanteDa(numeros.maisAntigoPendente), lidoEm) })
                        : T("Todos os registros guardados aqui já saíram do tablet.")}
                    </Text>
                  </View>
                </View>

                <View style={{ marginTop: 14, gap: 8 }}>
                  <Linha
                    icone="sync-outline"
                    titulo={T("Última tentativa de envio")}
                    texto={
                      envio.tentativaEm
                        ? T("{hhmm} (há {haQuanto}): {texto}", { hhmm: hhmm(envio.tentativaEm), haQuanto: haQuanto(envio.tentativaEm, lidoEm), texto: ultimaTentativa.texto })
                        : ultimaTentativa.texto
                    }
                    ruim={ultimaTentativa.ruim}
                  />
                  {envio.ultimoEnvioEm ? (
                    <Linha
                      icone="cloud-upload-outline"
                      titulo={T("Último registro enviado")}
                      texto={T("{hhmm} (há {haQuanto})", { hhmm: hhmm(envio.ultimoEnvioEm), haQuanto: haQuanto(envio.ultimoEnvioEm, lidoEm) })}
                    />
                  ) : null}
                  {numeros.retido > 0 ? (
                    <Linha
                      icone="lock-closed-outline"
                      titulo={T("{retido} de outro Tirvu ID", { retido: numeros.retido })}
                      texto={T("Foram registrados quando o tablet estava vinculado a outra empresa. Ficam guardados e só sobem quando ele voltar a ser vinculado a ela.")}
                      ruim
                    />
                  ) : null}
                  {numeros.semDesfecho > 0 ? (
                    <Linha
                      icone="hourglass-outline"
                      titulo={T("{semDesfecho} enviado(s) há mais de 15 min sem resposta", { semDesfecho: numeros.semDesfecho })}
                      texto={T("Saíram do tablet e o servidor recebeu, mas ainda não confirmou se gravou. O normal é alguns segundos: se não mudar, avise o suporte.")}
                      ruim
                    />
                  ) : null}
                </View>

                <Pressable
                  onPress={enviarAgora}
                  disabled={enviando}
                  style={{
                    marginTop: 16,
                    height: 50,
                    borderRadius: 14,
                    backgroundColor: Theme.Colors.Primary,
                    alignItems: "center",
                    justifyContent: "center",
                    flexDirection: "row",
                    gap: 8,
                    opacity: enviando ? 0.7 : 1,
                  }}
                >
                  {enviando ? (
                    <ActivityIndicator color="white" />
                  ) : (
                    <>
                      <Ionicons name="cloud-upload" size={18} color="white" />
                      <Text style={{ color: "white", fontSize: 15, fontFamily: Theme.FontFamily.Bold }}>
                        {T("Enviar agora")}
                      </Text>
                    </>
                  )}
                </Pressable>
                {aviso ? (
                  <Text
                    style={{
                      color: TEXTO_CORPO,
                      fontSize: 12,
                      lineHeight: 17,
                      marginTop: 10,
                      textAlign: "center",
                    }}
                  >
                    {aviso}
                  </Text>
                ) : null}
              </Cartao>

              {/* ── Busca ─────────────────────────────────────────────────── */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: "white",
                  borderRadius: 16,
                  height: 50,
                  paddingHorizontal: 16,
                  borderWidth: 1,
                  borderColor: "#e3edf1",
                }}
              >
                <Ionicons name="search" size={19} color={TEXTO_SUAVE} />
                <TextInput
                  value={busca}
                  onChangeText={(t) => {
                    AdminAuth.tocar();
                    setBusca(t);
                  }}
                  placeholder={T("Buscar pelo nome...")}
                  placeholderTextColor="#9db4bf"
                  autoCorrect={false}
                  style={{ flex: 1, marginLeft: 10, fontSize: 15, color: TEXTO_ESCURO }}
                />
                {busca ? (
                  <Pressable onPress={() => setBusca("")} hitSlop={10}>
                    <Ionicons name="close-circle" size={19} color="#9db4bf" />
                  </Pressable>
                ) : null}
              </View>

              {/* ── Filtros, com a contagem de cada situação ──────────────── */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 10, paddingRight: 6 }}
              >
                {FILTROS.map((f) => {
                  const ativo = filtro === f.chave;
                  const qtd = contagemDoFiltro(f.chave);
                  const alerta = f.chave === "pendente" && qtd > 0;
                  return (
                    <Pressable
                      key={f.chave}
                      onPress={() => {
                        AdminAuth.tocar();
                        setFiltro(f.chave);
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 7,
                        paddingHorizontal: 15,
                        paddingVertical: 10,
                        borderRadius: 999,
                        backgroundColor: ativo ? Theme.Colors.Primary : "white",
                        borderWidth: 1,
                        borderColor: ativo ? Theme.Colors.Primary : "#e3edf1",
                      }}
                    >
                      <Text
                        style={{
                          color: ativo ? "white" : "#3c5b66",
                          fontSize: 13,
                          fontFamily: Theme.FontFamily.SemiBold,
                        }}
                      >
                        {TM(f.rotulo)}
                      </Text>
                      <View
                        style={{
                          minWidth: 22,
                          paddingHorizontal: 6,
                          height: 20,
                          borderRadius: 10,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: alerta
                            ? Theme.Colors.Warning
                            : ativo
                              ? "rgba(255,255,255,0.22)"
                              : "#eef4f7",
                        }}
                      >
                        <Text
                          style={{
                            color: alerta || ativo ? "white" : TEXTO_CORPO,
                            fontSize: 11,
                            fontFamily: Theme.FontFamily.Bold,
                          }}
                        >
                          {qtd}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          }
          renderSectionHeader={({ section }) => (
            <View
              style={{
                flexDirection: "row",
                alignItems: "baseline",
                justifyContent: "space-between",
                marginTop: 18,
                marginBottom: 8,
                paddingHorizontal: 2,
              }}
            >
              <Text style={{ color: TEXTO_ESCURO, fontSize: 14, fontFamily: Theme.FontFamily.Bold }}>
                {section.titulo}
              </Text>
              <Text style={{ color: TEXTO_SUAVE, fontSize: 12 }}>
                {TJ("{0} registro(s)", [section.data.length])}</Text>
            </View>
          )}
          renderItem={({ item }) => <LinhaRegistro registro={item} agoraMs={lidoEm} />}
          ListEmptyComponent={
            <View style={{ alignItems: "center", paddingVertical: 40 }}>
              <Ionicons name="document-text-outline" size={32} color="#c3d4db" />
              <Text style={{ color: TEXTO_SUAVE, fontSize: 13, marginTop: 8, textAlign: "center" }}>
                {busca || filtro !== "todos"
                  ? T("Nenhum registro com esse filtro.")
                  : T("Nenhum registro guardado neste tablet.")}
              </Text>
            </View>
          }
          ListFooterComponent={
            <Text
              style={{
                color: TEXTO_SUAVE,
                fontSize: 12,
                lineHeight: 17,
                marginTop: 18,
                textAlign: "center",
              }}
            >
              {T("O tablet guarda os registros gravados por 3 dias, os não gravados por 7 e os enviados sem resposta por 8. Os que não subiram ficam até subir. Para períodos maiores, consulte o TirvuAdm.")}
            </Text>
          }
        />
      )}
    </View>
  );
}

// ── Peças ───────────────────────────────────────────────────────────────────
function Cartao({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 20,
        padding: 18,
        shadowColor: "#254550",
        shadowOpacity: 0.1,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
        elevation: 3,
      }}
    >
      {children}
    </View>
  );
}

function Linha({
  icone,
  titulo,
  texto,
  ruim,
}: {
  icone: keyof typeof Ionicons.glyphMap;
  titulo: string;
  texto: string;
  ruim?: boolean;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <Ionicons
        name={icone}
        size={18}
        color={ruim ? Theme.Colors.Warning : TEXTO_SUAVE}
        style={{ marginTop: 1 }}
      />
      <View style={{ flex: 1 }}>
        <Text style={{ color: TEXTO_ESCURO, fontSize: 13, fontFamily: Theme.FontFamily.SemiBold }}>
          {titulo}
        </Text>
        <Text style={{ color: TEXTO_CORPO, fontSize: 12, lineHeight: 17, marginTop: 1 }}>
          {texto}
        </Text>
      </View>
    </View>
  );
}

function Selo({ texto, cor, fundo }: { texto: string; cor: string; fundo: string }) {
  return (
    <View
      style={{
        backgroundColor: fundo,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
      }}
    >
      <Text style={{ color: cor, fontSize: 11, fontFamily: Theme.FontFamily.SemiBold }}>
        {texto}
      </Text>
    </View>
  );
}

/**
 * Um registro: quem, quando, o que foi e onde está. A situação fica no canto, com cor e
 * texto (não só ícone): é o que a pessoa veio procurar nesta tela.
 */
function LinhaRegistro({ registro: r, agoraMs }: { registro: Registro; agoraMs: number }) {
  const s = SITUACOES[r.situacao];

  // O tipo que o SERVIDOR gravou; sem ele, a previsão do coletor, dita como previsão.
  // tipoDescricao e rotuloDoTipo ficam em português no registro (TC): a tela traduz (TM).
  const tipo = r.tipoDescricao
    ? TM(r.tipoDescricao)
    : r.tipoPrevisto
      ? T("previsão: {tipo}", { tipo: TM(rotuloDoTipo(Number(r.tipoPrevisto))) })
      : null;

  const detalhe =
    r.situacao === "pendente"
      ? { texto: T("Guardado no tablet há {haQuanto}, esperando conexão com o servidor.", { haQuanto: haQuanto(r.timestamp, agoraMs) }), cor: Theme.Colors.Warning }
      : r.situacao === "retido"
        ? { texto: T("De outro Tirvu ID: sobe quando o tablet voltar a ser vinculado a ele."), cor: s.cor }
        : r.situacao === "recusado"
          ? { texto: T("Não gravado: {v}", { v: r.rejeitado?.texto ?? T("o servidor recusou este registro.") }), cor: Theme.Colors.Danger }
          : r.situacao === "aguardando" && (r.syncedEm ?? r.timestamp) < agoraMs - SEM_DESFECHO_MS
            ? { texto: T("Enviado há {haQuanto}, sem resposta do servidor.", { haQuanto: haQuanto(r.syncedEm ?? r.timestamp, agoraMs) }), cor: TEXTO_CORPO }
            : null;

  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 16,
        paddingVertical: 12,
        paddingHorizontal: 14,
        marginBottom: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        borderWidth: 1,
        borderColor: r.situacao === "pendente" || r.situacao === "retido" ? "#fbd5b5" : "#e6eef2",
      }}
    >
      <View
        style={{
          width: 46,
          height: 46,
          borderRadius: 23,
          overflow: "hidden",
          backgroundColor: "#eef4f7",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {r.fotoUri ? (
          <Image source={{ uri: r.fotoUri }} style={{ width: 46, height: 46 }} />
        ) : (
          <Ionicons name="person" size={22} color="#9db4bf" />
        )}
      </View>

      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{ color: TEXTO_ESCURO, fontSize: 15, fontFamily: Theme.FontFamily.SemiBold }}
        >
          {r.nome || T("Colaborador")}
        </Text>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            marginTop: 4,
          }}
        >
          <Text style={{ color: TEXTO_ESCURO, fontSize: 17, fontFamily: Theme.FontFamily.Bold }}>
            {r.hora}
          </Text>
          <Text style={{ color: TEXTO_SUAVE, fontSize: 12 }}>{r.data}</Text>
          {tipo ? <Selo texto={tipo} cor={Theme.Colors.Primary} fundo="#eef4f7" /> : null}
          {r.sentido ? (
            <Selo
              texto={
                r.sentido === "E"
                  ? T("tocou ENTRADA")
                  : r.sentido === "SI"
                    ? T("tocou SAÍDA INTERVALO")
                    : r.sentido === "RI"
                      ? T("tocou RETORNO INTERVALO")
                      : r.sentido === "EE"
                        ? T("tocou ENTRADA EXTRA")
                        : r.sentido === "SE"
                          ? T("tocou SAÍDA EXTRA")
                          : T("tocou SAÍDA")
              }
              cor={TEXTO_CORPO}
              fundo="#f3f6f8"
            />
          ) : null}
          {r.via_cpf ? <Selo texto={T("pelo CPF")} cor={TEXTO_CORPO} fundo="#f3f6f8" /> : null}
        </View>

        {detalhe ? (
          <Text style={{ color: detalhe.cor, fontSize: 11.5, lineHeight: 16, marginTop: 5 }}>
            {detalhe.texto}
          </Text>
        ) : null}
      </View>

      <View
        style={{
          alignItems: "center",
          gap: 3,
          backgroundColor: s.fundo,
          paddingHorizontal: 9,
          paddingVertical: 6,
          borderRadius: 12,
          maxWidth: 104,
        }}
      >
        <Ionicons name={s.icone} size={17} color={s.cor} />
        <Text
          style={{
            color: s.cor,
            fontSize: 10.5,
            fontFamily: Theme.FontFamily.SemiBold,
            textAlign: "center",
          }}
        >
          {TM(s.rotulo)}
        </Text>
      </View>
    </View>
  );
}
