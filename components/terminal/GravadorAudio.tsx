import { formatarDuracao, LIMITE_AUDIO_SEGUNDOS, DURACAO_MINIMA_VIDEO_SEGUNDOS } from "@/services/CarimboMidia";
import { garantirPastaMidia, novoNomeMidia } from "@/services/MidiaChecklist";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
  useAudioRecorder,
  type RecordingOptions,
} from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { T } from "@/utils/i18n";

/**
 * ── Áudio do checklist do terminal ───────────────────────────────────────────
 *
 * O mesmo do app do colaborador (`components/checklist/ChecklistMidia.tsx`): expo-audio, AAC
 * mono 64 kbps em .m4a (o LOW_QUALITY grava .3gp/AMR no Android, que o navegador do TirvuAdm
 * não toca), até 3 min. Áudio não tem imagem, então não tem carimbo. O arquivo vai para a
 * pasta das mídias do checklist (sobrevive à fila offline) e sobe como a foto e o vídeo.
 */

const PRESET_AUDIO: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  numberOfChannels: 1,
  bitRate: 64000,
};

/** O recorder do Android às vezes devolve caminho cru ("/data/..."): o FileSystem exige file://. */
const comEsquema = (uri: string | null | undefined): string | null => {
  const u = String(uri ?? "").trim();
  if (!u) return null;
  return u.startsWith("/") ? `file://${u}` : u;
};

/** Pede o microfone e liga a gravação no modo de áudio. false = sem permissão/sem microfone. */
export async function prepararMicrofone(): Promise<boolean> {
  try {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) return false;
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    return true;
  } catch (e) {
    console.warn("[GravadorAudio] microfone:", e);
    return false;
  }
}

/**
 * Gravação em curso, montada SÓ enquanto grava (o gravador nativo nasce depois do
 * `setAudioModeAsync({ allowsRecording: true })`). Para sozinha no limite. Desmontar no meio
 * (checklist fechado) para o microfone e descarta o arquivo.
 */
export function GravacaoAudio({
  aoConcluir,
  aoTocar,
  limiteSegundos = LIMITE_AUDIO_SEGUNDOS,
}: {
  /** uri = o .m4a já na pasta das mídias; null = falhou ou curto demais. */
  aoConcluir: (r: { uri: string; duracao: number } | null, erro?: string) => void;
  /** Cada tique: o checklist não fecha por inatividade durante a gravação (até 3 min). */
  aoTocar: () => void;
  limiteSegundos?: number;
}) {
  const recorder = useAudioRecorder(PRESET_AUDIO);
  const [segundos, setSegundos] = useState(0);
  const inicioRef = useRef(0);
  const ativoRef = useRef(false);
  const encerradoRef = useRef(false);
  const aoConcluirRef = useRef(aoConcluir);
  const aoTocarRef = useRef(aoTocar);
  useEffect(() => {
    aoConcluirRef.current = aoConcluir;
    aoTocarRef.current = aoTocar;
  });

  const parar = useCallback(async () => {
    if (encerradoRef.current) return;
    encerradoRef.current = true;
    const gravou = ativoRef.current;
    ativoRef.current = false;
    const duracao = gravou ? Math.min((Date.now() - inicioRef.current) / 1000, limiteSegundos) : 0;
    let origem: string | null = null;
    try {
      if (gravou) await recorder.stop();
      origem = comEsquema(recorder.uri);
    } catch (e) {
      console.warn("[GravadorAudio] falha ao parar:", e);
    }
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    if (!origem) return aoConcluirRef.current(null, T("Não foi possível gravar o áudio."));
    if (duracao < DURACAO_MINIMA_VIDEO_SEGUNDOS) {
      await FileSystem.deleteAsync(origem, { idempotent: true }).catch(() => {});
      return aoConcluirRef.current(null, T("Gravação muito curta: fale por pelo menos 1 segundo."));
    }
    try {
      await garantirPastaMidia();
      const destino = novoNomeMidia("audio", "m4a");
      await FileSystem.moveAsync({ from: origem, to: destino });
      aoConcluirRef.current({ uri: destino, duracao });
    } catch (e) {
      console.warn("[GravadorAudio] não guardou o arquivo:", e);
      aoConcluirRef.current(null, T("Não foi possível guardar o áudio no coletor."));
    }
  }, [recorder, limiteSegundos]);

  const pararRef = useRef(parar);
  useEffect(() => {
    pararRef.current = parar;
  });

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        await recorder.prepareToRecordAsync();
        if (!vivo) return;
        recorder.record();
        inicioRef.current = Date.now();
        ativoRef.current = true;
      } catch (e) {
        console.warn("[GravadorAudio] não iniciou:", e);
        if (vivo) {
          encerradoRef.current = true;
          aoConcluirRef.current(null, T("Não foi possível iniciar a gravação do áudio."));
        }
      }
    })();
    const relogio = setInterval(() => {
      if (!ativoRef.current) return;
      const s = (Date.now() - inicioRef.current) / 1000;
      setSegundos(s);
      aoTocarRef.current();
      if (s >= limiteSegundos) void pararRef.current();
    }, 250);
    return () => {
      vivo = false;
      clearInterval(relogio);
      if (ativoRef.current && !encerradoRef.current) {
        encerradoRef.current = true;
        ativoRef.current = false;
        try {
          recorder.stop().catch(() => {});
        } catch {}
        setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      }
    };
    // Monta uma vez: o recorder é estável durante a vida deste componente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pct = Math.min(100, (segundos / limiteSegundos) * 100);
  return (
    <View style={{ borderRadius: 16, borderWidth: 2, borderColor: "#ff3b30", backgroundColor: "#fff5f4", padding: 16, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: "#ff3b30" }} />
        <Text style={{ color: "#b3261e", fontFamily: Theme.FontFamily.Bold, fontSize: 18, flex: 1 }}>{T("Gravando áudio")}</Text>
        <Text style={{ color: "#0f2b35", fontFamily: Theme.FontFamily.Bold, fontSize: 22 }}>
          {formatarDuracao(segundos)}
          <Text style={{ color: "#7d95a1", fontSize: 16 }}> / {formatarDuracao(limiteSegundos)}</Text>
        </Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: "#f3d2cf", overflow: "hidden" }}>
        <View style={{ width: `${pct}%`, height: "100%", backgroundColor: "#ff3b30" }} />
      </View>
      <Pressable
        onPress={() => void parar()}
        accessibilityLabel={T("Parar gravação")}
        style={({ pressed }) => ({
          height: 60,
          borderRadius: 14,
          backgroundColor: "#ff3b30",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <Ionicons name="stop" size={24} color="white" />
        <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 19 }}>{T("Parar")}</Text>
      </Pressable>
    </View>
  );
}

/** Player do áudio gravado (arquivo local): tocar/pausar, barra e tempo. */
export function PlayerAudio({ uri, duracaoConhecida, aoTocar }: { uri: string; duracaoConhecida?: number; aoTocar?: () => void }) {
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  const duracao = status.duration || duracaoConhecida || 0;
  const atual = status.currentTime || 0;
  const pct = duracao > 0 ? Math.min(100, (atual / duracao) * 100) : 0;

  const alternar = () => {
    aoTocar?.();
    if (status.playing) return player.pause();
    if (status.didJustFinish || (duracao > 0 && atual >= duracao - 0.05)) player.seekTo(0);
    player.play();
  };

  return (
    <Pressable
      onPress={alternar}
      accessibilityRole="button"
      accessibilityLabel={status.playing ? T("Pausar áudio") : T("Ouvir áudio")}
      style={{
        flex: 1,
        minHeight: 64,
        borderRadius: 14,
        backgroundColor: "#eef5f8",
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
      }}
    >
      <Ionicons name={status.playing ? "pause-circle" : "play-circle"} size={44} color={Theme.Colors.Primary} />
      <View style={{ flex: 1, gap: 6 }}>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: "#cfe0e7", overflow: "hidden" }}>
          <View style={{ width: `${pct}%`, height: "100%", backgroundColor: Theme.Colors.Primary }} />
        </View>
        <Text style={{ color: "#0f2b35", fontSize: 15 }}>
          {status.playing || atual > 0
            ? `${formatarDuracao(atual)} / ${formatarDuracao(duracao)}`
            : formatarDuracao(duracao)}
        </Text>
      </View>
    </Pressable>
  );
}
