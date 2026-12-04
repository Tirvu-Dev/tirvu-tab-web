import CameraCarimbo, {
  type CarimboDaCaptura,
  type MidiaCapturada,
} from "@/components/terminal/CameraCarimbo";
import AssinaturaTerminal from "@/components/terminal/AssinaturaTerminal";
import { GravacaoAudio, PlayerAudio, prepararMicrofone } from "@/components/terminal/GravadorAudio";
import type { TabSession } from "@/services/Api";
import { configCarimbo, formatarDuracao, linhasCarimbo } from "@/services/CarimboMidia";
import {
  agoraHora,
  ehMidia,
  hojeBr,
  mascaraData,
  mascaraHora,
  mascaraMonetario,
  mascaraNumero,
  mascaraTelefone,
  midiasParaEnvio,
  montarFormulario,
  respostasParaEnvio,
  validar,
  visivel,
  type PerguntaTerminal,
  type Respostas,
} from "@/services/ChecklistTerminalForm";
import { apagarMidias, limparMidiasAntigas } from "@/services/MidiaChecklist";
import { RelogioServidor } from "@/services/RelogioServidor";
import { SyncService } from "@/services/Sync";
import { dataHoraTerminal, Terminal } from "@/services/Terminal";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { carregarWebView } from "./webviewSeguro";
import { T, TJ } from "@/utils/i18n";

/** Sem nenhum toque por este tempo, fecha SEM salvar: a pessoa foi embora. */
export const INATIVIDADE_CHECKLIST_MS = 90 * 1000;
const TEXTO_ESCURO = "#0f2b35";
const BORDA = "#c9dae1";

type Fase = "respondendo" | "enviando" | "enviado" | "pendente";

/** Prévia de um vídeo gravado (a resposta guarda só o arquivo). */
type InfoVideo = { capaUri?: string | null; duracao?: number };

/**
 * O checklist que o terminal abre depois da batida, para a pessoa que ACABOU de ser
 * identificada (o nome dela vai no topo e a execução sai no nome dela).
 *
 * Tablet de parede: alvos grandes, uma coluna, nada de picker nativo (data e hora são
 * digitadas com máscara, com os atalhos "Hoje" e "Agora"). Parado 90 s, fecha sem salvar —
 * o próximo da fila não pode encontrar o checklist de outra pessoa aberto.
 */
export default function ChecklistTerminal({
  checklist,
  pessoa,
  idCliente,
  sessao,
  location,
  aoFechar,
}: {
  /** A definição (`Tab/checklistTerminal`). null = fechado. */
  checklist: any | null;
  pessoa: { id: number; nome: string } | null;
  idCliente: number;
  sessao: TabSession | null;
  location: { latitude: string; longitude: string } | null;
  aoFechar: (motivo: "enviado" | "fechado" | "inatividade") => void;
}) {
  const insets = useSafeAreaInsets();
  const form = useMemo(() => montarFormulario(checklist), [checklist]);
  const aberto = !!form && !!pessoa;
  const [respostas, setRespostas] = useState<Respostas>({});
  const [erros, setErros] = useState<Record<number, string>>({});
  const [fase, setFase] = useState<Fase>("respondendo");
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const ultimoToque = useRef(Date.now());
  const inicio = useRef(dataHoraTerminal());
  const rolagem = useRef<ScrollView>(null);
  const posicoes = useRef<Record<number, number>>({});
  /** A pergunta de foto/vídeo com a câmera aberta agora. */
  const [camera, setCamera] = useState<{
    perguntaId: number;
    tipo: "foto" | "video";
    /** Montado ao abrir a câmera (posição e hora daquele momento; o relógio anda na página). */
    carimbo: CarimboDaCaptura;
  } | null>(null);
  const [videos, setVideos] = useState<Record<number, InfoVideo>>({});
  /** Vídeo tocando na prévia (caminho local). */
  const [assistindo, setAssistindo] = useState<string | null>(null);
  const [progresso, setProgresso] = useState<string | null>(null);
  /** A pergunta de áudio gravando agora (o microfone é um só). */
  const [gravandoAudio, setGravandoAudio] = useState<number | null>(null);
  /** A pergunta de assinatura com o quadro de assinar aberto. */
  const [assinando, setAssinando] = useState<number | null>(null);
  /** Arquivos desta execução ainda no aparelho: saem se ela fechar sem enviar. */
  const arquivosRef = useRef<Set<string>>(new Set());

  // Uma execução nova a cada abertura.
  useEffect(() => {
    if (!aberto) return;
    setRespostas({});
    setErros({});
    setErroEnvio(null);
    setFase("respondendo");
    setCamera(null);
    setVideos({});
    setAssistindo(null);
    setProgresso(null);
    setGravandoAudio(null);
    setAssinando(null);
    arquivosRef.current = new Set();
    inicio.current = dataHoraTerminal();
    ultimoToque.current = Date.now();
    // Fotos/vídeos órfãos (app morto no meio de um checklist): some o que tem mais de 7 dias
    // e não está na fila offline.
    SyncService.getOfflineQueue()
      .then((fila) =>
        limparMidiasAntigas(
          fila.flatMap((a) => (Array.isArray(a.data?.midias) ? a.data.midias.map((m: any) => String(m?.uri ?? "")) : [])),
        ),
      )
      .catch(() => {});
  }, [aberto, checklist, pessoa?.id]);

  const fechar = useCallback(
    (motivo: "enviado" | "fechado" | "inatividade") => {
      // Fechou sem enviar: as fotos e vídeos desta execução não têm mais para onde ir.
      // (Enviado ou na fila: quem cuida dos arquivos é o envio / a fila.)
      if (motivo !== "enviado") apagarMidias([...arquivosRef.current]).catch(() => {});
      arquivosRef.current = new Set();
      setRespostas({});
      setErros({});
      setCamera(null);
      setAssistindo(null);
      setGravandoAudio(null);
      setAssinando(null);
      aoFechar(motivo);
    },
    [aoFechar],
  );

  // O carimbo do cadastro do checklist: quem executa é quem acabou de bater (com o RE que o
  // servidor mandou junto da definição); o posto é o da batida, no terminal.
  const carimboBase = useMemo(() => {
    const cfg = configCarimbo(checklist);
    const postos = Array.isArray(sessao?.postos) ? sessao!.postos! : [];
    const posto =
      postos.find((p) => Number(p.id_adm_cliente) === Number(idCliente))?.nome_razao ??
      (Number(sessao?.id_adm_cliente) === Number(idCliente) ? sessao?.nome_razao : null) ??
      postos[0]?.nome_razao ??
      sessao?.nome_razao ??
      "";
    const executor = checklist?.executor ?? {};
    return {
      cfg,
      nome: String(executor?.nome || pessoa?.nome || ""),
      matricula: String(executor?.matricula || ""),
      posto: String(posto || ""),
    };
  }, [checklist, sessao, idCliente, pessoa?.nome]);

  const carimboDaCaptura = (tipo: "foto" | "video"): CarimboDaCaptura => {
    const { cfg, nome, matricula, posto } = carimboBase;
    const { linhas, relogio } = linhasCarimbo(cfg, {
      quando: RelogioServidor.agora(),
      nome,
      matricula,
      latitude: location?.latitude,
      longitude: location?.longitude,
      posto,
      checklist: form?.titulo,
    });
    return {
      carimbar: tipo === "foto" ? cfg.foto : cfg.video,
      linhas,
      relogio,
      posicao: cfg.posicao,
      deslocamentoMs: RelogioServidor.agora().getTime() - Date.now(),
    };
  };

  const capturou = (perguntaId: number, m: MidiaCapturada) => {
    tocar();
    const anterior = respostas[perguntaId];
    const antigos = [
      typeof anterior === "string" ? anterior : null,
      videos[perguntaId]?.capaUri ?? null,
    ].filter(Boolean) as string[];
    // Refazer: o arquivo anterior desta pergunta sai do aparelho.
    if (antigos.length) {
      antigos.forEach((u) => arquivosRef.current.delete(u));
      apagarMidias(antigos).catch(() => {});
    }
    arquivosRef.current.add(m.uri);
    if (m.capaUri) arquivosRef.current.add(m.capaUri);
    setVideos((v) => {
      const { [perguntaId]: _, ...resto } = v;
      return m.tipo === "video" || m.tipo === "audio"
        ? { ...resto, [perguntaId]: { capaUri: m.capaUri, duracao: m.duracao } }
        : resto;
    });
    setCamera(null);
    setGravandoAudio(null);
    setAssinando(null);
    responder(perguntaId, m.uri);
  };

  /** Áudio: pede o microfone e abre a gravação dentro da própria pergunta. */
  const gravarAudio = async (perguntaId: number) => {
    tocar();
    if (gravandoAudio !== null) return;
    const ok = await prepararMicrofone();
    if (!ok) {
      setErros((e) => ({ ...e, [perguntaId]: T("Sem permissão para usar o microfone.") }));
      return;
    }
    setGravandoAudio(perguntaId);
  };

  const audioConcluido = (perguntaId: number, r: { uri: string; duracao: number } | null, erro?: string) => {
    if (!r) {
      setGravandoAudio(null);
      if (erro) setErros((e) => ({ ...e, [perguntaId]: erro }));
      return;
    }
    capturou(perguntaId, { tipo: "audio", uri: r.uri, duracao: r.duracao });
  };

  const removerMidia = (perguntaId: number) => {
    tocar();
    const atual = respostas[perguntaId];
    const arquivos = [typeof atual === "string" ? atual : null, videos[perguntaId]?.capaUri ?? null].filter(
      Boolean,
    ) as string[];
    arquivos.forEach((u) => arquivosRef.current.delete(u));
    apagarMidias(arquivos).catch(() => {});
    setVideos((v) => {
      const { [perguntaId]: _, ...resto } = v;
      return resto;
    });
    responder(perguntaId, "");
  };

  // Inatividade: 90 s sem toque fecha sem salvar (não durante o envio).
  useEffect(() => {
    if (!aberto || fase !== "respondendo") return;
    const t = setInterval(() => {
      if (Date.now() - ultimoToque.current >= INATIVIDADE_CHECKLIST_MS) {
        console.warn("[Checklist] 90 s sem toque: fechado sem salvar.");
        fechar("inatividade");
      }
    }, 1000);
    return () => clearInterval(t);
  }, [aberto, fase, fechar]);

  // Confirmação some sozinha.
  useEffect(() => {
    if (fase !== "enviado" && fase !== "pendente") return;
    const t = setTimeout(() => fechar("enviado"), 3500);
    return () => clearTimeout(t);
  }, [fase, fechar]);

  const tocar = () => {
    ultimoToque.current = Date.now();
  };

  const responder = (id: number, valor: string | string[]) => {
    tocar();
    setRespostas((r) => ({ ...r, [id]: valor }));
    setErros((e) => {
      if (!e[id]) return e;
      const { [id]: _, ...resto } = e;
      return resto;
    });
  };

  const enviar = async () => {
    tocar();
    if (!form || !pessoa) return;
    const encontrados = validar(form, respostas);
    setErros(encontrados);
    const primeiro = Object.keys(encontrados)[0];
    if (primeiro) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      const y = posicoes.current[Number(primeiro)];
      if (y !== undefined) rolagem.current?.scrollTo({ y: Math.max(0, y - 20), animated: true });
      return;
    }
    setErroEnvio(null);
    setFase("enviando");
    setProgresso(null);
    const midias = midiasParaEnvio(form, respostas);
    const r = await Terminal.salvarChecklist(
      {
        checklistId: form.id,
        idColaborador: pessoa.id,
        idCliente,
        tempoInicio: inicio.current,
        latitude: location?.latitude && location.latitude !== "0" ? location.latitude : null,
        longitude: location?.longitude && location.longitude !== "0" ? location.longitude : null,
        respostas: respostasParaEnvio(form, respostas),
        midias,
      },
      sessao,
      (atual, total) => setProgresso(total > 1 ? T("Enviando arquivo {atual} de {total}...", { atual, total }) : T("Enviando arquivo...")),
    );
    setProgresso(null);
    if (r.enviado || r.pendente) {
      // As capas de vídeo não vão para o servidor: só a prévia daqui.
      apagarMidias(Object.values(videos).map((v) => v.capaUri)).catch(() => {});
      arquivosRef.current = new Set();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setFase(r.enviado ? "enviado" : "pendente");
      return;
    }
    setFase("respondendo");
    setErroEnvio(r.erro || T("Não foi possível enviar. Tente de novo."));
  };

  return (
    <Modal
      visible={aberto}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => {
        // Voltar fecha primeiro o que está por cima (vídeo, câmera), depois o checklist.
        if (assistindo) return setAssistindo(null);
        if (camera) return setCamera(null);
        if (assinando !== null) return setAssinando(null);
        if (fase === "respondendo") fechar("fechado");
      }}
    >
      <View
        style={{ flex: 1, backgroundColor: "#f2f7f9", paddingTop: insets.top }}
        onTouchStart={tocar}
      >
        <View
          style={{
            backgroundColor: Theme.Colors.Primary,
            paddingHorizontal: 20,
            paddingVertical: 16,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Ionicons name="checkbox-outline" size={28} color="white" />
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 20 }}
            >
              {form?.titulo?.toUpperCase() ?? T("CHECKLIST")}
            </Text>
            <Text numberOfLines={1} style={{ color: "rgba(255,255,255,0.8)", fontSize: 15 }}>
              {pessoa?.nome ?? ""}
            </Text>
          </View>
          {fase === "respondendo" ? (
            <Pressable onPress={() => fechar("fechado")} hitSlop={14} accessibilityLabel={T("Fechar sem enviar")}>
              <Ionicons name="close" size={32} color="white" />
            </Pressable>
          ) : null}
        </View>

        {fase === "enviado" || fase === "pendente" ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 30 }}>
            <Ionicons
              name={fase === "enviado" ? "checkmark-circle" : "cloud-offline"}
              size={100}
              color={fase === "enviado" ? Theme.Colors.Success : Theme.Colors.Warning}
            />
            <Text
              style={{
                color: TEXTO_ESCURO,
                fontFamily: Theme.FontFamily.Bold,
                fontSize: 30,
                marginTop: 16,
                textAlign: "center",
              }}
            >
              {T("Checklist enviado")}
            </Text>
            <Text style={{ color: "#5b7380", fontSize: 17, marginTop: 10, textAlign: "center" }}>
              {fase === "enviado"
                ? T("Obrigado, {v}.", { v: pessoa?.nome?.split(" ")[0] ?? "" })
                : T("Sem conexão agora: ficou guardado no coletor e será enviado assim que a internet voltar.")}
            </Text>
          </View>
        ) : form ? (
          <>
            <ScrollView
              ref={rolagem}
              contentContainerStyle={{ padding: 18, paddingBottom: 40 }}
              keyboardShouldPersistTaps="handled"
            >
              {form.secoes.map((secao) => (
                <View key={secao.id} style={{ marginBottom: 10 }}>
                  {secao.titulo ? (
                    <Text
                      style={{
                        color: "#5b7380",
                        fontFamily: Theme.FontFamily.Bold,
                        fontSize: 14,
                        letterSpacing: 0.8,
                        marginBottom: 10,
                        marginTop: 4,
                      }}
                    >
                      {secao.titulo.toUpperCase()}
                    </Text>
                  ) : null}
                  {secao.perguntas
                    .filter((p) => visivel(form, p, respostas))
                    .map((p) => (
                      <View
                        key={p.id}
                        onLayout={(e) => {
                          posicoes.current[p.id] = e.nativeEvent.layout.y;
                        }}
                        style={{
                          backgroundColor: "white",
                          borderRadius: 18,
                          padding: 16,
                          marginBottom: 12,
                          borderWidth: erros[p.id] ? 2 : 0,
                          borderColor: Theme.Colors.Danger,
                        }}
                      >
                        <Text style={{ color: TEXTO_ESCURO, fontFamily: Theme.FontFamily.SemiBold, fontSize: 18 }}>
                          {p.pergunta}
                          {p.obrigatorio ? <Text style={{ color: Theme.Colors.Danger }}> *</Text> : null}
                        </Text>
                        <View style={{ marginTop: 12 }}>
                          {ehMidia(p.tipo) ? (
                            <CampoMidia
                              tipo={p.tipo}
                              uri={typeof respostas[p.id] === "string" ? (respostas[p.id] as string) : ""}
                              video={videos[p.id]}
                              desabilitado={fase !== "respondendo" || (gravandoAudio !== null && gravandoAudio !== p.id)}
                              gravando={gravandoAudio === p.id}
                              aoConcluirAudio={(r, erro) => audioConcluido(p.id, r, erro)}
                              aoTocar={tocar}
                              aoCapturar={() => {
                                tocar();
                                if (p.tipo === "audio") return void gravarAudio(p.id);
                                if (p.tipo === "assinatura") return setAssinando(p.id);
                                const tipo = p.tipo as "foto" | "video";
                                setCamera({ perguntaId: p.id, tipo, carimbo: carimboDaCaptura(tipo) });
                              }}
                              aoRemover={() => removerMidia(p.id)}
                              aoAssistir={(u) => {
                                tocar();
                                setAssistindo(u);
                              }}
                            />
                          ) : (
                            <Campo pergunta={p} valor={respostas[p.id]} aoMudar={(v) => responder(p.id, v)} />
                          )}
                        </View>
                        {erros[p.id] ? (
                          <Text style={{ color: Theme.Colors.Danger, fontSize: 14, marginTop: 8 }}>
                            {erros[p.id]}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                </View>
              ))}
              {form.ignoradas > 0 ? (
                <Text style={{ color: "#7d95a1", fontSize: 13, textAlign: "center", marginTop: 4 }}>
                  {TJ("{0} pergunta(s) deste checklist precisam de assinatura ou outro recurso do app e não aparecem no coletor.", [form.ignoradas])}</Text>
              ) : null}
            </ScrollView>

            <View
              style={{
                paddingHorizontal: 18,
                paddingTop: 12,
                paddingBottom: insets.bottom + 14,
                backgroundColor: "white",
                borderTopWidth: 1,
                borderTopColor: "#e2ecf0",
              }}
            >
              {erroEnvio ? (
                <Text style={{ color: Theme.Colors.Danger, fontSize: 15, marginBottom: 8, textAlign: "center" }}>
                  {erroEnvio}
                </Text>
              ) : Object.keys(erros).length ? (
                <Text style={{ color: Theme.Colors.Danger, fontSize: 15, marginBottom: 8, textAlign: "center" }}>
                  {T("Responda as perguntas marcadas em vermelho.")}
                </Text>
              ) : null}
              <Pressable
                onPress={enviar}
                disabled={fase === "enviando" || gravandoAudio !== null}
                style={({ pressed }) => ({
                  height: 68,
                  borderRadius: 18,
                  backgroundColor: Theme.Colors.Success,
                  alignItems: "center",
                  justifyContent: "center",
                  flexDirection: "row",
                  gap: 10,
                  opacity: gravandoAudio !== null ? 0.5 : pressed || fase === "enviando" ? 0.8 : 1,
                })}
              >
                {fase === "enviando" ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Ionicons name="send" size={24} color="white" />
                )}
                <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 21 }}>
                  {fase === "enviando" ? (progresso ?? T("Enviando...")) : T("Enviar checklist")}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}

        {camera && fase === "respondendo" ? (
          <CameraCarimbo
            key={`${camera.perguntaId}:${camera.tipo}`}
            modo={camera.tipo}
            carimbo={camera.carimbo}
            aoConcluir={(m) => capturou(camera.perguntaId, m)}
            aoCancelar={() => {
              tocar();
              setCamera(null);
            }}
            aoTocar={tocar}
          />
        ) : null}

        {assinando !== null && fase === "respondendo" ? (
          <AssinaturaTerminal
            nome={pessoa?.nome}
            aoConcluir={(uri) => capturou(assinando, { tipo: "assinatura", uri })}
            aoCancelar={() => {
              tocar();
              setAssinando(null);
            }}
            aoTocar={tocar}
          />
        ) : null}

        {assistindo ? <PlayerVideo uri={assistindo} aoFechar={() => setAssistindo(null)} aoTocar={tocar} /> : null}
      </View>
    </Modal>
  );
}

/**
 * Foto ou vídeo de uma pergunta: o botão da câmera e, depois de capturar, a prévia com
 * Refazer e Remover (e Assistir, no vídeo).
 */
function CampoMidia({
  tipo,
  uri,
  video,
  desabilitado,
  gravando,
  aoConcluirAudio,
  aoTocar,
  aoCapturar,
  aoRemover,
  aoAssistir,
}: {
  tipo: PerguntaTerminal["tipo"];
  uri: string;
  /** Vídeo: capa e duração. Áudio: duração. */
  video?: InfoVideo;
  desabilitado: boolean;
  /** Áudio: esta pergunta está gravando agora. */
  gravando: boolean;
  aoConcluirAudio: (r: { uri: string; duracao: number } | null, erro?: string) => void;
  aoTocar: () => void;
  aoCapturar: () => void;
  aoRemover: () => void;
  aoAssistir: (uri: string) => void;
}) {
  const ehVideo = tipo === "video";
  const ehAudio = tipo === "audio";
  const ehAssinatura = tipo === "assinatura";
  if (ehAudio && gravando) return <GravacaoAudio aoConcluir={aoConcluirAudio} aoTocar={aoTocar} />;
  if (ehAudio && uri) {
    return (
      <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
        <PlayerAudio key={uri} uri={uri} duracaoConhecida={video?.duracao} aoTocar={aoTocar} />
        <View style={{ width: 170, gap: 10 }}>
          <BotaoMidia icone="refresh" rotulo={T("Refazer")} aoTocar={aoCapturar} desabilitado={desabilitado} />
          <BotaoMidia icone="trash-outline" rotulo={T("Remover")} aoTocar={aoRemover} desabilitado={desabilitado} perigo />
        </View>
      </View>
    );
  }
  if (!uri) {
    return (
      <Pressable
        onPress={aoCapturar}
        disabled={desabilitado}
        style={({ pressed }) => ({
          minHeight: 96,
          borderRadius: 16,
          borderWidth: 2,
          borderStyle: "dashed",
          borderColor: Theme.Colors.Primary,
          backgroundColor: "#f4f9fb",
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 12,
          opacity: pressed ? 0.8 : 1,
        })}
      >
        <Ionicons
          name={ehAssinatura ? "create-outline" : ehAudio ? "mic" : ehVideo ? "videocam" : "camera"}
          size={34}
          color={Theme.Colors.Primary}
        />
        <Text style={{ color: Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 19 }}>
          {ehAssinatura
            ? T("Assinar")
            : ehAudio
              ? T("Gravar áudio (até 3 min)")
              : ehVideo
                ? T("Gravar vídeo (até 30 s)")
                : T("Tirar foto")}
        </Text>
      </Pressable>
    );
  }

  const capa = ehVideo ? video?.capaUri : uri;
  return (
    <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
      <Pressable
        onPress={() => ehVideo && aoAssistir(uri)}
        disabled={!ehVideo}
        style={{
          width: 200,
          height: 150,
          borderRadius: 14,
          overflow: "hidden",
          backgroundColor: ehAssinatura ? "white" : "#0b1c23",
          borderWidth: ehAssinatura ? 1.5 : 0,
          borderColor: BORDA,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {capa ? (
          <Image
            source={{ uri: capa }}
            style={{ width: "100%", height: "100%" }}
            contentFit={ehAssinatura ? "contain" : "cover"}
          />
        ) : null}
        {ehVideo ? (
          <View style={{ position: "absolute", alignItems: "center" }}>
            <Ionicons name="play-circle" size={54} color="white" />
            <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 15 }}>
              {formatarDuracao(video?.duracao ?? 0)}
            </Text>
          </View>
        ) : null}
      </Pressable>
      <View style={{ flex: 1, gap: 10 }}>
        <BotaoMidia icone="refresh" rotulo={T("Refazer")} aoTocar={aoCapturar} desabilitado={desabilitado} />
        <BotaoMidia icone="trash-outline" rotulo={T("Remover")} aoTocar={aoRemover} desabilitado={desabilitado} perigo />
      </View>
    </View>
  );
}

function BotaoMidia({
  icone,
  rotulo,
  aoTocar,
  desabilitado,
  perigo,
}: {
  icone: keyof typeof Ionicons.glyphMap;
  rotulo: string;
  aoTocar: () => void;
  desabilitado: boolean;
  perigo?: boolean;
}) {
  const cor = perigo ? Theme.Colors.Danger : Theme.Colors.Primary;
  return (
    <Pressable
      onPress={aoTocar}
      disabled={desabilitado}
      style={({ pressed }) => ({
        height: 54,
        borderRadius: 14,
        borderWidth: 2,
        borderColor: cor,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        opacity: desabilitado ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      <Ionicons name={icone} size={22} color={cor} />
      <Text style={{ color: cor, fontFamily: Theme.FontFamily.Bold, fontSize: 17 }}>{rotulo}</Text>
    </Pressable>
  );
}

/** Toca o vídeo gravado (arquivo local) no player do próprio WebView. */
function PlayerVideo({ uri, aoFechar, aoTocar }: { uri: string; aoFechar: () => void; aoTocar: () => void }) {
  const insets = useSafeAreaInsets();
  const WebView = carregarWebView();
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;object-fit:contain}</style>
</head><body><video src=${JSON.stringify(uri)} controls autoplay playsinline></video></body></html>`;
  return (
    <View
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: "#000", zIndex: 60 }}
      onTouchStart={aoTocar}
    >
      <View style={{ flex: 1, paddingTop: insets.top }}>
        {WebView ? (
          <WebView
            source={{ html, baseUrl: "file:///" }}
            originWhitelist={["*"]}
            allowFileAccess
            allowFileAccessFromFileURLs
            mediaPlaybackRequiresUserAction={false}
            allowsInlineMediaPlayback
            style={{ flex: 1, backgroundColor: "#000" }}
          />
        ) : null}
      </View>
      <Pressable
        onPress={aoFechar}
        style={({ pressed }) => ({
          paddingTop: 16,
          paddingBottom: insets.bottom + 18,
          alignItems: "center",
          backgroundColor: "#0b1c23",
          opacity: pressed ? 0.8 : 1,
        })}
      >
        <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 19 }}>{T("Fechar o vídeo")}</Text>
      </Pressable>
    </View>
  );
}

/** Um campo de resposta, pelo tipo da pergunta. */
function Campo({
  pergunta,
  valor,
  aoMudar,
}: {
  pergunta: PerguntaTerminal;
  valor: string | string[] | undefined;
  aoMudar: (v: string | string[]) => void;
}) {
  const texto = Array.isArray(valor) ? valor.join(", ") : (valor ?? "");

  if (pergunta.tipo === "lista_unica" || pergunta.tipo === "lista_multipla") {
    const multipla = pergunta.tipo === "lista_multipla";
    const marcados = Array.isArray(valor) ? valor : valor ? [valor] : [];
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {pergunta.opcoes.map((o) => {
          const sel = marcados.includes(o.id);
          return (
            <Chip
              key={o.id}
              rotulo={o.rotulo}
              selecionado={sel}
              icone={multipla ? (sel ? "checkbox" : "square-outline") : sel ? "radio-button-on" : "radio-button-off"}
              aoTocar={() => {
                if (multipla) aoMudar(sel ? marcados.filter((m) => m !== o.id) : [...marcados, o.id]);
                else aoMudar(sel ? "" : o.id);
              }}
            />
          );
        })}
      </View>
    );
  }

  if (pergunta.tipo === "range") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {Array.from({ length: 10 }, (_, i) => String(i + 1)).map((n) => (
          <Chip key={n} rotulo={n} selecionado={texto === n} quadrado aoTocar={() => aoMudar(texto === n ? "" : n)} />
        ))}
      </View>
    );
  }

  const mascara =
    pergunta.tipo === "data"
      ? mascaraData
      : pergunta.tipo === "hora"
        ? mascaraHora
        : pergunta.tipo === "telefone"
          ? mascaraTelefone
          : pergunta.tipo === "monetario"
            ? mascaraMonetario
            : pergunta.tipo === "numero"
              ? mascaraNumero
              : (v: string) => v;
  const numerico = pergunta.tipo !== "texto";
  const atalho =
    pergunta.tipo === "data"
      ? { rotulo: T("Hoje"), valor: hojeBr() }
      : pergunta.tipo === "hora"
        ? { rotulo: T("Agora"), valor: agoraHora() }
        : null;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      {pergunta.tipo === "monetario" ? (
        <Text style={{ color: TEXTO_ESCURO, fontSize: 20, fontFamily: Theme.FontFamily.SemiBold }}>R$</Text>
      ) : null}
      <TextInput
        value={texto}
        onChangeText={(v) => aoMudar(mascara(v))}
        keyboardType={pergunta.tipo === "telefone" ? "phone-pad" : numerico ? "numeric" : "default"}
        multiline={pergunta.tipo === "texto"}
        maxLength={pergunta.tipo === "texto" ? 2000 : 20}
        placeholder={
          pergunta.tipo === "data"
            ? T("dd/mm/aaaa")
            : pergunta.tipo === "hora"
              ? T("HH:MM")
              : pergunta.tipo === "telefone"
                ? "(00) 00000-0000"
                : pergunta.tipo === "monetario"
                  ? "0,00"
                  : T("Toque para responder")
        }
        placeholderTextColor="#9fb3bd"
        textAlignVertical={pergunta.tipo === "texto" ? "top" : "center"}
        style={{
          flex: 1,
          minHeight: pergunta.tipo === "texto" ? 96 : 58,
          borderRadius: 14,
          borderWidth: 1.5,
          borderColor: BORDA,
          backgroundColor: "#f8fbfc",
          paddingHorizontal: 16,
          paddingVertical: 12,
          fontSize: 19,
          color: TEXTO_ESCURO,
        }}
      />
      {atalho ? (
        <Pressable
          onPress={() => aoMudar(atalho.valor)}
          style={({ pressed }) => ({
            height: 58,
            paddingHorizontal: 18,
            borderRadius: 14,
            backgroundColor: "#e7f0f4",
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ color: Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 17 }}>
            {atalho.rotulo}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Chip({
  rotulo,
  selecionado,
  aoTocar,
  icone,
  quadrado,
}: {
  rotulo: string;
  selecionado: boolean;
  aoTocar: () => void;
  icone?: keyof typeof Ionicons.glyphMap;
  quadrado?: boolean;
}) {
  return (
    <Pressable
      onPress={aoTocar}
      accessibilityRole="button"
      accessibilityState={{ selected: selecionado }}
      style={({ pressed }) => ({
        minHeight: 58,
        minWidth: quadrado ? 58 : 120,
        paddingHorizontal: quadrado ? 0 : 18,
        borderRadius: 14,
        borderWidth: 2,
        borderColor: selecionado ? Theme.Colors.Primary : BORDA,
        backgroundColor: selecionado ? Theme.Colors.Primary : "white",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      {icone ? <Ionicons name={icone} size={22} color={selecionado ? "white" : Theme.Colors.Primary} /> : null}
      <Text
        style={{
          color: selecionado ? "white" : TEXTO_ESCURO,
          fontFamily: Theme.FontFamily.Bold,
          fontSize: 18,
        }}
      >
        {rotulo}
      </Text>
    </Pressable>
  );
}
