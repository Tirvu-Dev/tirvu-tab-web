import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";

/**
 * O aviso falado de "ponto registrado".
 *
 * ── Por que existe ──────────────────────────────────────────────────────────
 * O coletor fica na parede e quem bate ponto está a um braço de distância, de
 * uniforme, muitas vezes com o crachá na mão e a fila atrás. A confirmação
 * visual dura poucos segundos e exige que a pessoa esteja OLHANDO para a tela
 * no instante certo — quem já virou para sair não vê nada, e volta para bater
 * de novo "porque não apareceu". O som resolve isso sem depender de atenção
 * nem de leitura.
 *
 * ── Por que é módulo, e não `useAudioPlayer` na tela ────────────────────────
 * Duas razões, as duas medidas em cima do jeito como o aparelho é usado:
 *
 * 1. LATÊNCIA. O player é criado uma vez e fica carregado. Montá-lo no instante
 *    da batida colocaria a decodificação do arquivo entre o registro e o som —
 *    justamente quando a pessoa já está se virando para ir embora.
 *
 * 2. VIDA ÚTIL. A tela da câmera monta e desmonta dezenas de vezes por dia num
 *    posto movimentado. Um player preso ao ciclo do componente seria criado e
 *    destruído a cada visita, para tocar 1,3 segundo de áudio.
 *
 * ── Nunca derruba a batida ──────────────────────────────────────────────────
 * Tudo aqui é `catch` vazio de propósito. Tablet com o alto-falante queimado,
 * sessão de áudio tomada por outro app, arquivo corrompido — nada disso pode
 * transformar um ponto registrado em erro na tela. O som é confirmação
 * REDUNDANTE: a tela, o háptico e o registro em si continuam de pé sem ele.
 *
 * ── Sem microfone ───────────────────────────────────────────────────────────
 * O plugin do `expo-audio` pede permissão de gravação por padrão. Aqui ele está
 * configurado no app.json com `microphonePermission: false` e
 * `recordAudioAndroid: false`, porque este módulo só REPRODUZ — pedir microfone
 * num relógio de ponto é permissão sensível aparecendo na loja para uma
 * funcionalidade que não existe. Sobra `MODIFY_AUDIO_SETTINGS`, que é o
 * necessário para tocar e não gera prompt em runtime.
 */
const ARQUIVO = require("../assets/pontoresistradoaudio.wav");

let player: AudioPlayer | null = null;
let preparando: Promise<void> | null = null;

const preparar = (): Promise<void> => {
  if (player) return Promise.resolve();
  // A promessa é guardada para o caso de duas chamadas se cruzarem (a tela
  // monta e alguém bate ponto quase junto): sem isto sairiam dois players, e o
  // segundo vazaria sem nunca ser tocado.
  if (preparando) return preparando;

  preparando = (async () => {
    /* `playsInSilentMode` é o ponto todo no iPad: sem ele o iOS silencia o app
       quando a chavinha lateral está no mudo, e um coletor de parede quase
       sempre está — ninguém quer o tablet apitando notificação o dia inteiro.
       Mas o aviso de ponto TEM de sair mesmo assim, porque não é notificação: é
       a confirmação do registro.

       `allowsRecording: false` anda junto e não é detalhe: com `true` o iOS
       entra na categoria de gravação, que roteia o som para o alto-falante da
       ORELHA e sai baixo. O app só tira foto, nunca grava áudio — declarar isso
       é o que garante volume de sala.

       `mixWithOthers` para não pedir foco de áudio: é um efeito sonoro de 1,3
       segundo, não uma faixa de música. Pedir foco faria o sistema pausar/
       retomar o que estiver tocando a cada batida, e a troca de foco tem custo
       justamente no aparelho velho, que é onde não se pode perder tempo. */
    await setAudioModeAsync({
      playsInSilentMode: true,
      allowsRecording: false,
      shouldPlayInBackground: false,
      interruptionMode: "mixWithOthers",
    }).catch(() => {});

    player = createAudioPlayer(ARQUIVO);
  })()
    .catch(() => {
      // Deixa `preparando` nulo para uma próxima tentativa: a falha pode ter
      // sido a sessão de áudio estar ocupada num instante ruim.
      preparando = null;
    })
    .then(() => undefined);

  return preparando;
};

export const SomPonto = {
  /**
   * Carrega o áudio. Chamado quando a câmera abre — dali até a batida existir
   * há uma detecção de rosto inteira, tempo de sobra para o arquivo estar
   * pronto. Chamar de novo com o player já carregado não faz nada.
   */
  preparar,

  /**
   * Toca o "ponto registrado". Não espera por nada: quem chama está no meio de
   * mostrar o resultado na tela, e o som acompanha em vez de atrasar.
   */
  tocar: () => {
    const tocarAgora = (p: AudioPlayer) => {
      // Rebobina ANTES de tocar: depois da primeira batida o cursor fica no fim
      // do arquivo, e um `play()` seco ali não emite som nenhum — o coletor
      // avisaria a primeira pessoa do dia e ficaria mudo para todas as outras.
      p.seekTo(0)
        .catch(() => {})
        .then(() => p.play())
        .catch(() => {});
    };

    if (player) {
      tocarAgora(player);
      return;
    }

    // Ainda não preparado (câmera aberta por um caminho que não passou pelo
    // `preparar`, ou a primeira tentativa falhou): carrega e toca. Aqui o som
    // sai atrasado, e sair atrasado é melhor que não sair.
    preparar()
      .then(() => {
        if (player) tocarAgora(player);
      })
      .catch(() => {});
  },
};
