import PerguntaSentido from "@/components/reconhecimento/PerguntaSentido";
import PontoPorCpf from "@/components/reconhecimento/PontoPorCpf";
import SemReconhecimento from "@/components/reconhecimento/SemReconhecimento";
import { useTabAuth } from "@/contexts/TabAuthContext";
// Importado direto (e não relido do `FaceEngine`) para o limiar ficar numa fonte
// única: quem for calibrá-lo mexe em um lugar só.
import { FaceAntiSpoof } from "@/services/FaceAntiSpoof";
import { FaceEngine, type FrameAnalisado } from "@/services/FaceEngine";
import { FaceGaleria, type PessoaGaleria } from "@/services/FaceGaleria";
import { MODO_SO_RECONHECIMENTO } from "@/services/ModoTeste";
import {
  AcumuladorEvidencia,
  FaceMatcher,
  type ResultadoDecisao,
} from "@/services/FaceMatcher";
import {
  mensagemDaRecusa,
  type BotoesPergunta,
  type SentidoDeclarado,
} from "@/services/PontoRegras";
import { RelogioServidor } from "@/services/RelogioServidor";
import { SomPonto } from "@/services/SomPonto";
import { SyncService } from "@/services/Sync";
import { Terminal } from "@/services/Terminal";
import type { TabSession } from "@/services/Api";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "@react-navigation/native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TJ, TC, TM } from "@/utils/i18n";

/**
 * ── O ritmo do coletor ───────────────────────────────────────────────────────
 *
 * A versão anterior trabalhava em LOTE: varria até achar um rosto, aí tirava mais
 * duas fotos, processava as três e só então decidia. Três capturas, três detecções,
 * e o tempo do pior caso pago SEMPRE — mesmo quando o primeiro frame já bastava.
 * Medido: 4 a 8 segundos. E como isso é insuportável na fila, a tela ganhou uma
 * cortina com mensagens rotativas e um piso de 4 segundos para a espera não parecer
 * travamento. Estava-se decorando o problema, não resolvendo.
 *
 * Aqui o laço é UM só. Cada volta tira uma foto, extrai um descritor e pergunta ao
 * acumulador o que fazer. A batida sai no instante em que a evidência fecha — na
 * prática, dois ciclos. Cada foto tirada é usada; nenhuma é tirada "para depois".
 *
 * Sem lote, some também a razão da cortina: não há mais um vão de segundos para
 * disfarçar. O que sobra de espera é a REDE do registro, e essa a tela mostra pelo
 * que é — já com o nome da pessoa, que é a informação que ela veio buscar.
 */

/** Intervalo entre ciclos. Baixo: o custo real é a captura, não este timer. */
const INTERVALO_CICLO_MS = 60;
/** Quanto tempo o resultado fica na tela antes de voltar a procurar. */
const TEMPO_RESULTADO_MS = 4200;
/**
 * O mesmo, para a batida ACEITA.
 *
 * Menor que os 4,2s dos avisos porque aqui não há o que ler nem o que decidir:
 * o nome e a hora se leem de relance, o ponto JÁ está registrado, e o coletor
 * ainda anunciou em voz alta. Segurar a tela além disso é só fila parada — a
 * próxima pessoa está esperando a câmera voltar.
 */
const TEMPO_SUCESSO_MS = 3000;
/**
 * Teto ABSOLUTO da tela "Ponto registrado em…" — o vigia.
 *
 * Quem tira essa tela é o efeito do resultado, com os 3 s acima. Ele já falhou
 * em campo (a fase era sobrescrita por baixo e o timer nunca era armado), e a
 * tela ficava parada com o nome de quem passou antes até alguém fechar o app.
 * O vigia não depende de efeito nenhum: um relógio da montagem inteira olha há
 * quanto tempo o sucesso está à vista e, passado o teto, volta para a Home. Com
 * tudo funcionando ele nunca age — os 3 s chegam antes.
 */
const TEMPO_MAXIMO_RESULTADO_OK_MS = 6000;
/**
 * O mesmo, para o resultado que PEDE uma escolha (tentar de novo / cadastrar).
 *
 * Maior que os 4,2s porque ali só se lê; aqui se lê, decide e toca. E bem menor
 * que "o tempo que a pessoa quiser": agora TODA recusa de identificação mostra os
 * botões, e a recusa mais comum é quem só precisa se reenquadrar — deixar o
 * coletor parado meio minuto em cada uma dessas seguraria a fila inteira. Quem
 * quiser ir mais rápido toca em "Tentar novamente".
 */
const TEMPO_RESULTADO_COM_ACAO_MS = 10000;
/** Silêncio após uma identificação, para a mesma pessoa não ser capturada de novo. */
const COOLDOWN_MS = 2500;
/**
 * Câmera aberta sem rosto UTILIZÁVEL por este tempo → volta sozinha para a Home.
 * Alguém abre a tela e se afasta, e o coletor ficaria pendurado na captura: a
 * próxima pessoa da fila chega e não encontra o relógio nem os últimos registros,
 * que é a tela que ela espera ver.
 *
 * "Utilizável" = passou pela qualidade. Contar qualquer detecção deixava um rosto
 * pequeno ao fundo (gente passando no corredor, que o detector acha e a qualidade
 * reprova) segurar a câmera aberta indefinidamente.
 */
const TEMPO_OCIOSO_MS = 15000;
/**
 * Teto de UMA captura (`takePictureAsync`).
 *
 * As capturas passam por uma fila (duas simultâneas na mesma câmera falham), e
 * uma captura que o nativo nunca resolve prendia a fila para sempre: o laço
 * parava no meio do ciclo, a ociosidade — que mora no ciclo — nunca disparava, e
 * o coletor ficava na câmera congelada até alguém tocar no X. Passado o teto a
 * captura vale como falha e a fila anda; a foto que chegar atrasada é apagada.
 */
const TETO_CAPTURA_MS = 5000;
/**
 * O vigia da MONTAGEM: procurando/identificando sem nenhum ciclo concluído por
 * este tempo → volta para a Home.
 *
 * Cobre o que o laço não enxerga porque nem chega a rodar: a câmera que dá
 * `onMountError` ou nunca dispara `onCameraReady` (a tela preta de alguns
 * aparelhos), e um ciclo preso em algo que não é a captura. Com o laço vivo os
 * ciclos concluem a cada fração de segundo e o vigia nunca age.
 */
const TEMPO_SEM_PROGRESSO_MS = 20000;
/** O mesmo vigia, para o overlay "Registrando" (a batida é local primeiro). */
const TEMPO_MAXIMO_REGISTRANDO_MS = 45000;
/**
 * O mesmo vigia, para QUALQUER resultado na tela. O efeito do resultado o tira
 * em 3 a 10 s; o vigia do sucesso, em 6. Este é o último: nenhum resultado —
 * aviso, recusa com botões — fica mais que isso na parede.
 */
const TEMPO_MAXIMO_RESULTADO_MS = 20000;
/**
 * O mesmo vigia, para o registro por CPF abandonado no meio: a câmera ficava
 * aberta com o CPF de quem saiu na tela para o próximo da fila ler. Largo de
 * propósito — digitar, escolher o contrato e até três fotos cabem com folga.
 */
const TEMPO_MAXIMO_CPF_MS = 2 * 60 * 1000;
/**
 * Escala de ciclo: quanto tempo a pergunta ENTRADA/SAÍDA espera o toque. Sem resposta, a
 * batida é registrada assim mesmo e o servidor decide pela regra de sempre: quem já foi
 * embora não pode ficar sem ponto, e a fila não pode ficar parada numa pergunta.
 */
const TEMPO_PERGUNTA_SENTIDO_MS = 12000;
/**
 * Teto da pergunta com a pessoa mexendo nela: confirmar um registro pulado ou liberar os extras
 * renova os 12 s, mas a pergunta nunca passa disto (a fila não pode ficar parada).
 */
const TEMPO_PERGUNTA_ESTENDIDA_MS = 40000;

/**
 * O tipo da batida (id_rh_ponto_tipo) pelo que a pessoa tocou — é por ele que vem o checklist
 * do registro de ponto. Os cards de uma jornada de 4 marcações; os extras vão pelo previsto.
 */
const TIPO_DO_SENTIDO: Partial<Record<SentidoDeclarado, number>> = { E: 1, SI: 2, RI: 3, S: 4 };
/** O vigia da montagem para a pergunta: ela mesma se encerra em `TEMPO_PERGUNTA_ESTENDIDA_MS`. */
const TEMPO_MAXIMO_SENTIDO_MS = TEMPO_PERGUNTA_ESTENDIDA_MS + 10000;
/**
 * Recusas seguidas antes de oferecer o caminho alternativo. Duas podem ser
 * enquadramento ou luz; na terceira a hipótese mais provável deixa de ser a
 * tentativa e passa a ser o CADASTRO — e insistir não resolve cadastro.
 */
const LIMITE_FALHAS_SEGUIDAS = 3;

/**
 * Dicas por motivo de descarte de qualidade.
 *
 * Só aparecem enquanto o laço está procurando, e são a única forma de a pessoa saber
 * o que corrigir. "Não identificamos você" depois de 6 ciclos gastos com o rosto
 * cortado é uma resposta pior que "chegue mais perto" no primeiro ciclo.
 */
const DICA_QUALIDADE: Record<string, string> = {
  "rosto-pequeno": TC("Chegue mais perto da câmera"),
  "rosto-torto": TC("Olhe direto para a câmera"),
  "sem-landmarks": TC("Tire o boné, os óculos escuros ou a máscara"),
  "olhos-fechados": TC("Mantenha os olhos abertos"),
  borrado: TC("Fique parado por um instante"),
  iluminacao: TC("Procure um lugar mais iluminado"),
};

/**
 * O posto do checklist depois da batida: a lotação da pessoa, quando ela é um dos postos
 * deste coletor; senão, o posto do coletor. A batida segue a lotação (pode ser posto do
 * rodízio, até de outro coletor) — o checklist é do LUGAR onde foi respondido.
 */
function postoDoTerminal(
  sessao: TabSession | null | undefined,
  idClientePessoa?: number | null,
): number {
  const postos = Array.isArray(sessao?.postos) ? sessao!.postos! : [];
  const id = Number(idClientePessoa) || 0;
  if (id && postos.some((p) => Number(p.id_adm_cliente) === id)) return id;
  return Number(sessao?.id_adm_cliente) || Number(postos[0]?.id_adm_cliente) || 0;
}

type Fase =
  | "procurando"
  | "conferindo"
  | "registrando"
  /**
   * Registro por CPF, quando o coletor permite (`permite_registro_cpf`).
   *
   * Uma fase só: o `PontoPorCpf` cuida da digitação E da foto (contagem 3-2-1,
   * rosto conferido, até três tentativas), pela fila de capturas desta tela. Ela
   * não está na lista que libera o laço de detecção (ver a guarda do `ciclo`),
   * então o reconhecimento fica parado enquanto isso.
   *
   * Havia uma segunda fase ("foto-cpf"), com a contagem e UMA foto tiradas aqui.
   * Era o caminho usado de fato — a captura do componente não estava ligada —,
   * e sem rosto na foto a pessoa voltava ao começo e redigitava o CPF inteiro;
   * o overlay dela ainda cobria o X da tela, sem um Cancelar próprio.
   */
  | "cpf"
  /**
   * Escala de ciclo (4x4, 7x7): a pessoa já foi reconhecida e a tela pergunta ENTRADA ou
   * SAÍDA antes de registrar (ver `PerguntaSentido`). Fora do laço de captura, como o CPF.
   */
  | "sentido"
  | "resultado";

type Resultado =
  | {
      tipo: "ok";
      nome: string;
      data: string;
      hora: string;
      pendente: boolean;
      /** Escala de ciclo: o que a pessoa tocou ("Entrada registrada"); ausente = não perguntado. */
      sentido?: SentidoDeclarado;
      /** Quem bateu e o posto do terminal — o checklist depois da batida abre para esta pessoa. */
      id_adm_colaborador?: number;
      id_adm_cliente?: number;
      /** id_rh_ponto_tipo da batida (1..4), 0 = desconhecido. */
      tipo_ponto?: number;
    }
  | {
      tipo: "aviso";
      titulo: string;
      texto: string;
    }
  | {
      /**
       * Só existe no build de teste (`MODO_SO_RECONHECIMENTO`). Mostra QUEM foi
       * reconhecido e com que folga, sem registrar ponto. As linhas de medida são
       * o que interessa em teste de campo: se a distância chega perto do teto, o
       * reconhecimento passou raspando e vale investigar aquele rosto.
       */
      tipo: "teste";
      nome: string;
      linhas: string[];
    }
  | {
      tipo: "erro";
      titulo: string;
      texto: string;
      /**
       * Encerra a sessão de tentativas: mostra a mensagem e volta para a Home, em
       * vez de voltar a procurar. Insistir não resolveria.
       */
      voltarParaHome?: boolean;
      /**
       * Mostra "Tentar novamente" e "Cadastrar" e ESPERA o toque.
       *
       * Só na recusa por falhas seguidas, onde a hipótese dominante é que a pessoa
       * não tem biometria neste coletor. É a única mensagem que oferece uma saída
       * em vez de só explicar o problema, e uma saída que some sozinha em 4
       * segundos não é uma saída.
       */
      ofereceCadastro?: boolean;
    };

export default function Reconhecimento() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focado = useIsFocused();
  const { width, height } = useWindowDimensions();
  const { sessao, location } = useTabAuth();
  const [permissao, pedirPermissao] = useCameraPermissions();

  const camRef = useRef<any>(null);
  const [pronta, setPronta] = useState(false);
  /* Sem nenhuma biometria na galeria (cache descartado na atualização, sem rede
     para a carga), a câmera abre DIRETO no CPF onde ele é permitido: procurar um
     rosto contra uma galeria vazia só levaria a pessoa, depois de posar, à mesma
     recusa com o mesmo botão. A Home libera o registro nesse caso justamente
     para o CPF continuar funcionando offline. */
  const [faseInicial] = useState<Fase>(() =>
    FaceGaleria.indice.linhas === 0 && sessao?.permiteRegistroCpf === "S"
      ? "cpf"
      : "procurando",
  );
  const [fase, setFase] = useState<Fase>(faseInicial);
  const [rostoNoQuadro, setRostoNoQuadro] = useState(false);
  const [dica, setDica] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [suporte, setSuporte] = useState(FaceEngine.suporteNativo());
  /** Nome de quem foi identificado, mostrado JÁ durante o registro. */
  const [identificado, setIdentificado] = useState<string | null>(null);
  const [tamanhoFoto, setTamanhoFoto] = useState<string | null>(null);

  // O `aquecer` é memoizado (os modelos carregam uma vez por processo), então
  // chamar aqui é barato — e garante o estado certo mesmo se esta tela for aberta
  // antes de a Home terminar o aquecimento.
  useEffect(() => {
    FaceEngine.aquecer().then(setSuporte).catch(() => {});
  }, []);

  // Refs para o laço: `fase`/`focado` mudam a cada render e o laço é assíncrono —
  // ler do state dentro dele daria decisões com valor velho.
  const faseRef = useRef<Fase>(faseInicial);
  const montadoRef = useRef(true);
  /** Último ciclo do laço CONCLUÍDO (qualquer desfecho). Base do vigia da montagem. */
  const ultimoCicloRef = useRef(Date.now());
  const cooldownAteRef = useRef(0);
  /** Última vez que houve rosto no quadro — base do abandono por ociosidade. */
  const ultimoRostoRef = useRef(Date.now());
  /** Recusas de identificação seguidas, sem ninguém reconhecido no meio. */
  const falhasSeguidasRef = useRef(0);
  /** Quem foi o melhor candidato da última recusa, para detectar troca de pessoa. */
  const candidatoFalhaRef = useRef<number | null>(null);
  /** A resolução de captura já foi escolhida nesta montagem? */
  const tamanhoEscolhidoRef = useRef(false);
  /**
   * Geração do laço de captura. Cada subida do laço pega um número novo, e a
   * limpeza o invalida: um ciclo que volta de um `await` com a geração trocada
   * sabe que foi substituído e não escreve mais nada na tela.
   */
  const geracaoRef = useRef(0);
  /** Desde quando o SUCESSO está na tela (0 = não está). Base do vigia. */
  const resultadoOkDesdeRef = useRef(0);

  /* Sessão e localização por REF, e não como dependência do `registrar`.

     Com elas nas dependências, toda troca de identidade recriava o `registrar`
     — e com ele o laço inteiro da câmera, que o tem nas dependências. Essas
     identidades trocavam o tempo todo: a lista de postos regravava a sessão
     depois de cada batida, e o tablet sem GPS gravava um `0,0` novo por minuto.
     Cada reinício deixava um ciclo em voo que, ao voltar, escrevia "conferindo"
     por cima da tela "Ponto registrado em…" — e ela não saía mais. A batida só
     precisa do valor ATUAL no instante em que acontece; é isso que o ref dá. */
  const sessaoRef = useRef(sessao);
  const locationRef = useRef(location);
  /** Batida aceita com checklist depois do ponto, à espera da volta para a Home. */
  const checklistPendenteRef = useRef<{ id: number; nome: string; posto: number; tipo: number } | null>(
    null,
  );

  /**
   * Volta para a Home — `dismissTo`, nunca `replace` (ver `irParaCadastro`). Com checklist
   * pendente, leva quem bateu nos params e a Home abre o checklist. Um uso só: o efeito do
   * resultado e o vigia do sucesso podem chegar aqui os dois, e o checklist abre uma vez.
   */
  const voltarParaHome = useCallback(() => {
    const ck = checklistPendenteRef.current;
    checklistPendenteRef.current = null;
    if (ck) {
      router.dismissTo({
        pathname: "/home",
        params: {
          checklistColab: String(ck.id),
          checklistNome: ck.nome,
          checklistPosto: String(ck.posto),
          checklistTipo: String(ck.tipo),
        },
      });
    } else {
      router.dismissTo("/home");
    }
  }, [router]);
  useEffect(() => {
    sessaoRef.current = sessao;
    locationRef.current = location;
  }, [sessao, location]);

  const paisagem = width > height;

  const setFaseSegura = useCallback((f: Fase) => {
    faseRef.current = f;
    if (montadoRef.current) setFase(f);
  }, []);

  /**
   * Mostra um resultado — o ÚNICO caminho até a tela de resultado.
   *
   * Fase, resultado e cooldown mudam juntos. Separados, cada caminho (laço, CPF,
   * tela de reserva) tinha de lembrar de pôr a fase em "resultado" depois de
   * preencher o resultado, e o que esquecia deixava o laço capturando por baixo
   * da tela. O cooldown vem junto para a mesma pessoa não ser recapturada no
   * primeiro ciclo depois que a tela sair.
   */
  const mostrarResultado = useCallback((r: Resultado) => {
    cooldownAteRef.current = Date.now() + COOLDOWN_MS;
    // Checklist do registro de ponto (08/11/2026: o do cadastro do checklist, gatilho "Ponto
    // eletrônico" + público-alvo, como no app): a batida aceita deixa anotado QUEM bateu e o
    // TIPO da batida, e a volta para a Home leva isso nos params (ver `voltarParaHome`). A Home
    // pergunta ao servidor; sem checklist para essa pessoa e batida, nada abre.
    checklistPendenteRef.current =
      r.tipo === "ok" && (r.id_adm_colaborador ?? 0) > 0
        ? { id: r.id_adm_colaborador!, nome: r.nome, posto: r.id_adm_cliente ?? 0, tipo: r.tipo_ponto ?? 0 }
        : null;
    faseRef.current = "resultado";
    if (!montadoRef.current) return;
    setFase("resultado");
    setResultado(r);
  }, []);

  /* ── Escala de ciclo: a pergunta ENTRADA / SAÍDA ─────────────────────────────
     A pergunta na tela e quem a responde. `responderSentidoRef` é a resposta pendente: o toque,
     o tempo esgotado, a perda de foco e a desmontagem chamam a mesma função, e só a primeira
     vale. Sem toque, a resposta é null e a batida segue sem ela (o servidor decide). */
  const [pergunta, setPergunta] = useState<{
    nome: string;
    ate: number;
    botoes: BotoesPergunta;
  } | null>(null);
  const responderSentidoRef = useRef<((s: SentidoDeclarado | null) => void) | null>(null);
  /** A pessoa está mexendo na pergunta (confirmação, extras): renova o prazo, até o teto. */
  const estenderSentidoRef = useRef<(() => void) | null>(null);

  const perguntarSentido = useCallback(
    (nome: string, botoes: BotoesPergunta): Promise<SentidoDeclarado | null> =>
      new Promise((resolve) => {
        let tempo: ReturnType<typeof setTimeout> | undefined;
        let respondida = false;
        const inicio = Date.now();
        const responder = (s: SentidoDeclarado | null) => {
          if (respondida) return;
          respondida = true;
          if (tempo) clearTimeout(tempo);
          if (responderSentidoRef.current === responder) responderSentidoRef.current = null;
          if (estenderSentidoRef.current === estender) estenderSentidoRef.current = null;
          if (montadoRef.current) setPergunta(null);
          resolve(s);
        };
        const estender = () => {
          if (respondida) return;
          const ate = Math.min(Date.now() + TEMPO_PERGUNTA_SENTIDO_MS, inicio + TEMPO_PERGUNTA_ESTENDIDA_MS);
          if (tempo) clearTimeout(tempo);
          tempo = setTimeout(() => responder(null), Math.max(0, ate - Date.now()));
          if (montadoRef.current) setPergunta((p) => (p ? { ...p, ate } : p));
        };
        responderSentidoRef.current?.(null); // pergunta velha (não deveria haver): encerra sem resposta
        responderSentidoRef.current = responder;
        estenderSentidoRef.current = estender;
        tempo = setTimeout(() => responder(null), TEMPO_PERGUNTA_SENTIDO_MS);
        setFaseSegura("sentido");
        if (montadoRef.current) {
          setIdentificado(nome);
          setPergunta({ nome, ate: Date.now() + TEMPO_PERGUNTA_SENTIDO_MS, botoes });
        }
      }),
    [setFaseSegura],
  );

  // Desmontou com a pergunta aberta: a batida segue sem a resposta (a pessoa foi reconhecida).
  useEffect(() => () => responderSentidoRef.current?.(null), []);

  /* A galeria sabe quando a câmera está aberta.

     Uma sincronização que cai no caminho pesado (remontar, gravar e calibrar a
     galeria inteira) roda no mesmo JS do reconhecimento e congela a tela de quem
     está batendo ponto. Esta tela é quem sabe quando o uso começa e termina, e
     avisa; o que a galeria faz com isso é política dela (ver
     `FaceGaleria.definirEmUso`). Pelo foco, e não pela montagem: a tela pode
     continuar montada durante a transição de saída. */
  useEffect(() => {
    if (!focado) return;
    FaceGaleria.definirEmUso(true);
    return () => FaceGaleria.definirEmUso(false);
  }, [focado]);

  useEffect(() => {
    montadoRef.current = true;
    // Carrega o aviso falado enquanto a câmera ainda está abrindo. Daqui até
    // existir uma batida há uma detecção de rosto inteira — tempo de sobra — e
    // fazer isso no instante do registro colocaria a decodificação do arquivo
    // entre o ponto e o som.
    SomPonto.preparar().catch(() => {});
    return () => {
      montadoRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (permissao && !permissao.granted && permissao.canAskAgain) {
      pedirPermissao();
    }
  }, [permissao, pedirPermissao]);

  /**
   * Escolhe a menor resolução de captura que ainda sustenta o reconhecimento.
   *
   * O preset padrão da câmera é o do SENSOR — 12, 48 megapixels em tablets atuais.
   * Cada `takePictureAsync` nesse tamanho codifica um JPEG gigante, grava em disco e
   * obriga o detector a decodificá-lo de volta. Era uma fração enorme dos segundos
   * gastos por batida, e para absolutamente nada: o modelo enxerga 112×112.
   *
   * 1280×720 é o piso confortável — um rosto ocupando 20% da largura ainda dá 256 px,
   * mais que o dobro do que o modelo consome. Abaixo de 640 de largura a coisa começa
   * a apertar, então o filtro exige isso no mínimo.
   */
  const escolherTamanhoFoto = useCallback(async () => {
    // Uma vez por montagem. Definir `pictureSize` reconfigura a câmera, o que
    // dispara `onCameraReady` de novo — sem esta trava seria um ciclo de
    // reconfiguração a cada volta, e o preview piscaria sem parar.
    if (tamanhoEscolhidoRef.current) return;
    tamanhoEscolhidoRef.current = true;
    try {
      const tamanhos: string[] =
        (await camRef.current?.getAvailablePictureSizesAsync?.()) ?? [];
      if (!tamanhos.length) {
        tamanhoEscolhidoRef.current = false;
        return;
      }

      const analisadas = tamanhos
        .map((t) => {
          const [l, a] = String(t).split("x").map(Number);
          return { t, l: l || 0, a: a || 0 };
        })
        .filter((x) => x.l >= 640 && x.a >= 480)
        .sort((x, y) => x.l * x.a - y.l * y.a);

      // A menor que ainda tem 1280 de largura; se nenhuma tiver, a maior disponível
      // dentro do filtro (aparelho de resolução baixa).
      const escolhida =
        analisadas.find((x) => x.l >= 1280) ?? analisadas[analisadas.length - 1];
      if (escolhida) {
        setTamanhoFoto(escolhida.t);
        console.log(
          `[Reconhecimento] Captura em ${escolhida.t} (de ${tamanhos.length} disponíveis).`,
        );
      }
    } catch {
      /* sem a lista, fica o padrão do aparelho */
    }
  }, []);

  // ── Captura de um frame ────────────────────────────────────────────────────
  /**
   * Fila de capturas: nunca dois `takePictureAsync` ao mesmo tempo.
   *
   * O laço passou a ADIANTAR a próxima foto enquanto processa a atual, e o registro
   * por CPF tira a própria foto. Qualquer um que chegue com uma captura em curso
   * espera ela terminar — duas simultâneas na mesma câmera falham, e falha de
   * captura aqui é um ciclo perdido.
   */
  const capturaEmCursoRef = useRef<Promise<unknown>>(Promise.resolve());

  const capturarFrame = useCallback(async (): Promise<string | null> => {
    const anterior = capturaEmCursoRef.current;
    let liberar!: () => void;
    capturaEmCursoRef.current = new Promise<void>((r) => (liberar = r));
    let teto: ReturnType<typeof setTimeout> | null = null;
    try {
      await anterior.catch(() => {});
      if (!montadoRef.current || !camRef.current) return null;
      const tirada: Promise<any> = Promise.resolve(
        camRef.current.takePictureAsync?.({
          base64: false,
          mirror: false,
          shutterSound: false,
          // Orientação e compressão vêm do motor, não daqui. Estavam duplicadas
          // entre esta tela e o cadastro, e foi assim que o celular quebrou sem
          // ninguém notar: no tablet os dois caminhos funcionavam igual e o defeito
          // não aparecia. Ver o bloco "Frame girado" no FaceEngine.
          ...FaceEngine.opcoesCaptura(),
        }),
      );
      // Ver TETO_CAPTURA_MS: a fila de capturas não pode ficar presa numa só.
      const ESGOTOU = Symbol("esgotou");
      const foto: any = await Promise.race([
        tirada,
        new Promise((r) => {
          teto = setTimeout(() => r(ESGOTOU), TETO_CAPTURA_MS);
        }),
      ]);
      if (foto === ESGOTOU) {
        console.warn(
          `[Reconhecimento] Captura sem resposta em ${TETO_CAPTURA_MS} ms — descartada ` +
            "para não prender a fila de capturas.",
        );
        tirada.then((f) => apagar(f?.uri)).catch(() => {});
        return null;
      }
      return foto?.uri ?? null;
    } catch (e) {
      console.warn("[Reconhecimento] Falha ao capturar o frame:", e);
      return null;
    } finally {
      if (teto) clearTimeout(teto);
      liberar();
    }
  }, []);

  const apagar = (uri?: string | null) => {
    if (!uri) return;
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  };

  // ── Registro do ponto ──────────────────────────────────────────────────────
  /**
   * Registra e DEVOLVE o resultado; quem chamou decide se ainda pode mostrá-lo.
   *
   * Antes esta função escrevia o resultado na tela por conta própria, e com isso
   * nenhum dos três caminhos que chegam aqui (laço, CPF, tela de reserva) tinha
   * como impedir a escrita quando já não era o dono da tela. Também não lança:
   * uma exceção aqui deixava a fase em "registrando", com o overlay de registro
   * por cima de tudo e nada que o tirasse de lá.
   */
  const registrar = useCallback(
    async (
      pessoa: PessoaGaleria,
      fotoUri: string | null,
      expressao: string,
      opcoes?: { viaCpf?: boolean },
    ): Promise<Resultado> => {
      // Guarda do build de teste. Fica AQUI, e não só no laço, porque o laço não
      // é o único caminho até a batida: a tela de reserva do Expo Go escolhe a
      // pessoa na mão e chama esta função direto. A trava de última instância fica
      // em `SyncService.submitPonto`.
      if (MODO_SO_RECONHECIMENTO) {
        return {
          tipo: "teste",
          nome: pessoa.nome,
          linhas: [T("Build de teste — nenhum ponto foi registrado.")],
        };
      }

      /* ── Sem permissão para registrar ponto ──────────────────────────────
       *
       * `tab_adm_colaboradores.registra_ponto = 'N'`: a pessoa É do cadastro e FOI
       * reconhecida — o que falta é a permissão. Por isso a recusa acontece aqui,
       * depois da identificação, e não filtrando a galeria: com o nome na tela a
       * mensagem é específica e a pessoa entende que não adianta insistir.
       *
       * Antes da `submitPonto` de propósito. Nada é gravado e nada entra na fila
       * offline — uma batida que o backend recusaria ficaria pendente para sempre
       * no aparelho, tentando de novo a cada dreno.
       */
      if ((pessoa.registra_ponto ?? "S").toUpperCase() === "N") {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
          () => {},
        );
        return {
          tipo: "aviso",
          titulo: T("{nome}, você não registra ponto", { nome: pessoa.nome }),
          texto:
            T("Seu cadastro está marcado para não registrar ponto neste sistema. Se isso não estiver certo, procure o seu fiscal ou o RH."),
        };
      }

      /* ── ENTRADA ou SAÍDA ───────────────────────────────────────────────────
       *
       * No 4x4/7x7 a noite é o espelho do dia: quem entra às 06:20 e quem sai às 06:20 de uma
       * noite batem igual, e o servidor não separa os dois pelo horário. A pessoa responde, e a
       * resposta vai com a batida. O instante da batida é o do RECONHECIMENTO, não o do toque.
       * Sem resposta no tempo da pergunta, a batida segue sem ela.
       *
       * Por padrão só a escala de ciclo pergunta. O coletor configurado no TirvuAdm com
       * "Perguntar entrada ou saída" pergunta a TODO MUNDO (qualquer cargo e jornada).
       *
       * A pergunta segue a ordem dos cards, como o app do colaborador: ENTRADA, SAÍDA
       * INTERVALO, RETORNO INTERVALO e SAÍDA (o último), cada um liberado só quando a batida vai
       * cair no card dele (ver `botoesDaPergunta`). O intervalo não vai ao servidor como
       * sentido: a batida segue a sequência da regra. */
      const instante = RelogioServidor.agora();
      let sentido: SentidoDeclarado | null = null;
      // null = não pergunta; senão, o estado dos quatro botões (próximo, já batido, pulado...).
      const botoes = await SyncService.perguntaSentido(
        pessoa.id_adm_colaborador,
        sessaoRef.current?.id_adm_cliente_tab ?? 0,
        instante,
        { todos: sessaoRef.current?.perguntaSentido === "S" },
      );
      if (botoes) {
        Haptics.selectionAsync().catch(() => {});
        sentido = await perguntarSentido(pessoa.nome, botoes);
      }

      setFaseSegura("registrando");
      if (montadoRef.current) setIdentificado(pessoa.nome);

      // O valor de AGORA, não o do render em que esta função nasceu.
      const sessao = sessaoRef.current;
      const location = locationRef.current;

      let retorno: Awaited<ReturnType<typeof SyncService.submitPonto>>;
      try {
        retorno = await SyncService.submitPonto({
          id_adm_colaborador: pessoa.id_adm_colaborador,
          // ── Os ids são os do CADASTRO DA PESSOA, não os do TAB ──────────────
          //
          // O colaborador pode bater num posto do rodízio, ou num coletor de outra
          // empresa: a batida tem que cair no cadastro DELE, não no do tablet.
          //
          // ⚠️ Esta intenção já estava aqui, e não funcionava: até 30/08/2026 a
          // `Facial/listaBiometrias` devolvia em `id_adm_cliente` a PROCEDÊNCIA da
          // foto (o posto onde a captura aconteceu, ou **0** quando o cadastro veio
          // do app do colaborador) e não devolvia `id_adm_empresa` nenhum. Ou seja:
          // o zero caía no fallback e a batida ia para o posto do TABLET, e o outro
          // caso mandava para um posto onde a pessoa talvez nem trabalhe mais.
          //
          // O backend passou a devolver a LOTAÇÃO EFETIVA (respeitando
          // `data_vigencia`) e a empresa do colaborador. O fallback continua aqui
          // como rede para tablet que ainda não sincronizou depois do deploy —
          // NÃO como caminho normal.
          id_adm_cliente: pessoa.id_adm_cliente || (sessao?.id_adm_cliente ?? 0),
          id_adm_empresa: pessoa.id_adm_empresa || (sessao?.id_adm_empresa ?? 0),
          nome: pessoa.nome,
          latitude: location?.latitude ?? "0",
          longitude: location?.longitude ?? "0",
          fotoUri,
          expressao,
          registra_almoco: pessoa.registra_almoco ?? "S",
          // O coletor vai junto com a batida: o T-ARC confere o dispositivo no banco do
          // tenant antes de aceitá-la.
          id_adm_cliente_tab: sessao?.id_adm_cliente_tab ?? 0,
          tab: sessao?.tab ?? "",
          // A MARCA de origem: batida por CPF não teve reconhecimento nenhum, e
          // precisa ser separável da facial por quem confere a folha.
          viaCpf: opcoes?.viaCpf === true,
          sentido,
          instante,
        });
      } catch (e) {
        console.error("[Reconhecimento] Falha ao registrar o ponto:", e);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
          () => {},
        );
        return {
          tipo: "erro",
          titulo: T("Erro ao registrar o ponto"),
          texto: T("Tente novamente em instantes."),
        };
      }

      Haptics.notificationAsync(
        retorno.success
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      ).catch(() => {});

      if (retorno.success) {
        /* "Ponto registrado" em voz alta.

           Vale para a batida OFFLINE também: `success` cobre os dois casos, e do
           ponto de vista de quem está ali o registro aconteceu — ficou no
           aparelho e sobe quando a rede voltar. Era o que a tela já dizia; o som
           só passou a dizer junto.

           Sem `await`: o resultado aparece na tela no mesmo instante, e o áudio
           acompanha em vez de atrasar. Falhar aqui não muda nada — a batida está
           registrada, e a tela e o háptico continuam confirmando. */
        SomPonto.tocar();
        return {
          tipo: "ok",
          nome: pessoa.nome,
          data: retorno.localPonto.data,
          hora: retorno.localPonto.hora,
          pendente: retorno.offline,
          ...(sentido ? { sentido } : {}),
          id_adm_colaborador: pessoa.id_adm_colaborador,
          id_adm_cliente: postoDoTerminal(sessao, pessoa.id_adm_cliente),
          // O tipo desta batida (1..4): o que a pessoa tocou na pergunta, senão o card previsto
          // pelas regras do aparelho. É por ele que vem o checklist do registro de ponto.
          tipo_ponto:
            (sentido && TIPO_DO_SENTIDO[sentido]) || Number(retorno.previsto?.ordem) || 0,
        };
      }

      // Recusas das TRAVAS da batida (services/PontoRegras.ts) — cada uma com a sua
      // mensagem, porque o colaborador precisa saber o que fazer a seguir. Nada foi
      // gravado e nada entrou na fila.
      if (retorno.recusa) {
        const { titulo, texto } = mensagemDaRecusa(retorno.recusa, pessoa.nome);
        return { tipo: "aviso", titulo, texto };
      }

      return {
        tipo: "erro",
        titulo: T("Erro ao registrar o ponto"),
        texto: retorno.erros?.[0] ?? T("Tente novamente em instantes."),
      };
    },
    // Estável de propósito — ver `sessaoRef`. É dependência do laço da câmera.
    [setFaseSegura, perguntarSentido],
  );

  // ── Recusa ─────────────────────────────────────────────────────────────────
  // Devolve a tela de recusa em vez de escrevê-la: quem mostra é o laço, e só se
  // ele ainda for o dono da tela (ver `mostrarResultado`).
  const recusar = useCallback((decisao: ResultadoDecisao): Resultado => {
    // Quem não foi identificado não tem nome, então "a mesma pessoa" é inferida:
    // recusas seguidas sem ninguém reconhecido no meio são, na prática, a mesma
    // pessoa insistindo. Quando a recusa traz um melhor candidato e ele MUDA, é
    // outra pessoa na frente da câmera e a contagem recomeça. Sem candidato nenhum
    // a contagem segue — é justamente o caso de quem não tem biometria cadastrada.
    const ranking = decisao.motivo === "ok" ? undefined : decisao.ranking;
    const candidato = ranking?.melhor.pessoa?.id_adm_colaborador ?? null;
    if (
      candidato !== null &&
      candidatoFalhaRef.current !== null &&
      candidato !== candidatoFalhaRef.current
    ) {
      falhasSeguidasRef.current = 0;
    }
    if (candidato !== null) candidatoFalhaRef.current = candidato;
    falhasSeguidasRef.current += 1;

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
      () => {},
    );

    // Terminal monitorado: rosto VISTO e não reconhecido vai para a central (no máximo um
    // por minuto por tablet — ver Terminal.biometriaRecusada). Sem rosto no quadro e posto
    // sem biometria não são tentativa de identificação, e não vão. O bloqueio é o de sempre.
    if (decisao.motivo !== "sem-rosto" && decisao.motivo !== "galeria-vazia") {
      Terminal.biometriaRecusada(
        falhasSeguidasRef.current >= LIMITE_FALHAS_SEGUIDAS
          ? `Não conseguimos identificar (${falhasSeguidasRef.current} tentativas seguidas)`
          : `Rosto não reconhecido (${decisao.motivo})`,
        sessaoRef.current,
      );
    }

    if (falhasSeguidasRef.current >= LIMITE_FALHAS_SEGUIDAS) {
      // Depois de três recusas, a hipótese dominante é que a pessoa não TEM
      // biometria neste coletor — e agora o coletor sabe resolver isso sozinho:
      // o autocadastro confere o CPF na base e a lotação contra os postos
      // permitidos antes de deixar cadastrar. Mandar embora quem está na frente
      // da câmera, pronta para se cadastrar, era o desperdício do fluxo antigo.
      return {
        tipo: "erro",
        titulo: T("Não conseguimos identificar você"),
        texto:
          T("Se você ainda não tem biometria neste coletor, toque em Cadastrar e informe o seu CPF."),
        ofereceCadastro: true,
      };
    }

    const msg = FaceMatcher.mensagemRecusa(decisao);
    // Os botões saem em TODA recusa de identificação, não só na terceira: quem
    // nunca cadastrou vê "Não identificamos você" já na primeira tentativa, e
    // fazer essa pessoa insistir duas vezes contra uma galeria onde ela não está
    // é gastar o tempo dela e o da fila para chegar na mesma conclusão.
    //
    // A exceção é `sem-rosto`: ali o detector não viu ninguém, então não há o que
    // cadastrar — o que falta é a pessoa se enquadrar, e é isso que a mensagem
    // pede. Oferecer "Cadastrar" para uma tela que não enxergou rosto nenhum
    // mandaria digitar CPF quem só precisava tirar o boné.
    return {
      tipo: "erro",
      titulo: msg.titulo,
      texto: msg.texto,
      ofereceCadastro: decisao.motivo !== "sem-rosto",
    };
  }, []);

  /**
   * "Tentar novamente" — volta a procurar SEM herdar as recusas anteriores.
   *
   * Zerar a contagem é o ponto: sem isso a próxima recusa já bateria o limite e a
   * mesma tela voltaria no primeiro ciclo, transformando o botão em enfeite.
   */
  const tentarDeNovo = useCallback(() => {
    falhasSeguidasRef.current = 0;
    candidatoFalhaRef.current = null;
    setResultado(null);
    setRostoNoQuadro(false);
    setIdentificado(null);
    ultimoRostoRef.current = Date.now();
    setFaseSegura("procurando");
  }, [setFaseSegura]);

  /**
   * "Cadastrar" — leva para a tela de CPF, que a Home abre pelo parâmetro.
   *
   * `dismissTo`, e NUNCA `replace`: esta tela é aberta por cima da Home com
   * `push`, e o `replace` trocava a câmera por uma Home NOVA — a de baixo
   * continuava montada. A cada batida a pilha ganhava mais uma Home viva, cada
   * uma com relógio, sincronização e listeners próprios, e depois de um dia de
   * fila o JS saturava até a tela "Ponto registrado em…" não sair mais; fechar o
   * app "resolvia" porque zerava a pilha. O `dismissTo` desempilha até a Home
   * que já existe e entrega os parâmetros a ela.
   */
  const irParaCadastro = useCallback(() => {
    router.dismissTo({ pathname: "/home", params: { abrir: "cadastro" } });
  }, [router]);

  /**
   * Este coletor aceita bater ponto por CPF?
   *
   * Fail-CLOSED: só um 'S' explícito libera. Sessão gravada antes do campo
   * existir, backend sem a coluna, tenant sem a migração — tudo cai em não, e o
   * botão simplesmente não aparece. É o único caminho do coletor que dispensa a
   * biometria; ele não pode surgir por omissão de ninguém.
   */
  const permiteCpf = sessao?.permiteRegistroCpf === "S";

  /**
   * O registro por CPF, do fim da digitação até a batida.
   *
   * ── Decisão do dono: SÓ o CPF, sem conferir o rosto — mas com FOTO ──────────
   * Ninguém é reconhecido neste caminho; quem sabe o CPF de um colega bate por
   * ele. O que sobra como prova de quem estava na frente do coletor é a foto, e
   * por isso ela é OBRIGATÓRIA: sem foto, sem batida. E a batida vai MARCADA
   * (`viaCpf`), para o RH separar as batidas por CPF das faciais — sem a marca as
   * duas eram indistinguíveis no aparelho e no banco.
   *
   * A foto vem PRONTA do `PontoPorCpf`, pela fila de capturas desta tela
   * (`capturar={capturarFrame}`): contagem 3-2-1 com o nome na tela, rosto
   * conferido pelo detector e até três tentativas orientando "olhe para a
   * câmera" — com o CPF ainda digitado entre uma e outra. Até 27/09/2026 a
   * captura do componente não estava ligada e valia a reserva desta tela: UMA
   * foto, e sem rosto a pessoa voltava ao começo e redigitava os 11 dígitos.
   *
   * O arquivo ainda é conferido aqui (existe no disco?), porque é ele, e não o
   * caminho, que vai para a batida.
   */
  const registrarPorCpf = useCallback(
    async (pessoa: PessoaGaleria, foto?: string | null) => {
      const uri = foto ?? null;

      // Sair da tela ou fechar o CPF reseta a fase COM o componente ainda
      // montado. Sem conferir a fase a cada passo o coletor registraria o ponto
      // de alguém que já foi embora.
      const noCpf = () => montadoRef.current && faseRef.current === "cpf";
      if (!noCpf()) {
        apagar(uri);
        return;
      }

      /* Sem foto, sem batida.

         Antes valia o contrário ("frame nulo não cancela a batida — o ponto vale
         mais que a foto"), e isso fazia do CPF um substituto completo do rosto:
         câmera tapada, ponto registrado, nenhuma prova de quem estava ali. */
      const arquivo = uri
        ? await FileSystem.getInfoAsync(uri).catch(() => null)
        : null;
      if (!noCpf()) {
        apagar(uri);
        return;
      }
      if (!arquivo?.exists) {
        apagar(uri);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
          () => {},
        );
        // Com os botões: quem ficou sem foto quer tentar de novo pelo CPF, não
        // recomeçar pelo rosto que já falhou três vezes.
        mostrarResultado({
          tipo: "erro",
          titulo: T("Não foi possível tirar a sua foto"),
          texto:
            T("No registro por CPF a foto do seu rosto é obrigatória, e o ponto NÃO foi registrado. Olhe para a câmera, sem boné nem máscara, e toque em Bater ponto com CPF de novo."),
          ofereceCadastro: true,
        });
        return;
      }

      const r = await registrar(pessoa, uri, "", { viaCpf: true });
      // O `submitPonto` já copiou a foto para o lugar dela; esta é a captura.
      apagar(uri);
      mostrarResultado(r);
    },
    [registrar, mostrarResultado],
  );

  // ── Laço único: procura, identifica e decide ───────────────────────────────
  useEffect(() => {
    if (!focado || !pronta || !permissao?.granted) return;
    // Sem os módulos nativos não há o que varrer: o laço só gastaria bateria
    // tirando fotos que ninguém consegue analisar.
    if (!suporte.reconhecimento) return;

    /**
     * ── Quem é o dono da tela ──────────────────────────────────────────────
     *
     * O ciclo é assíncrono e o efeito pode ser desmontado com um ciclo em voo.
     * O antigo `cancelado` só era olhado logo depois da captura; o resto do
     * ciclo seguia e, ao terminar, escrevia "conferindo" por cima da tela
     * "Ponto registrado em…" que o laço seguinte (ou a conclusão em curso) já
     * tinha posto. O efeito de saída não era armado e a tela ficava parada.
     *
     * Agora cada subida do laço tem uma geração, e o ciclo a confere depois de
     * CADA `await`. Além dela, as escritas da captura (fase, dica, rosto no
     * quadro) só acontecem com a tela EM captura — nunca por cima de um
     * resultado, de um registro em curso ou do CPF.
     */
    const geracao = ++geracaoRef.current;
    const vigente = () => geracaoRef.current === geracao && montadoRef.current;
    const emCaptura = () =>
      faseRef.current === "procurando" || faseRef.current === "conferindo";
    const podeEscrever = () => vigente() && emCaptura();

    let timer: any = null;

    // A janela de ociosidade começa a contar quando o laço sobe, não quando o
    // componente montou: entre montar e a câmera ficar pronta passa tempo.
    ultimoRostoRef.current = Date.now();
    // Laço novo, tentativa nova. Um "conferindo" herdado de outro laço prendia a
    // tela: o acumulador daqui nasce vazio, e o ramo que devolve a fase a
    // "procurando" (e com ela a ociosidade) nunca disparava.
    if (faseRef.current === "conferindo") setFaseSegura("procurando");

    /**
     * ── Medição da prova de vida (só no build de teste) ────────────────────
     *
     * Medido em aparelho em 30/08/2026: duas batidas da MESMA pessoa viva, com 9 s
     * de intervalo, deram score 0,541 e 0,006 — a primeira recusada como ataque
     * (o limiar é 0,2, e maior = mais ataque). Isso não é limiar mal ajustado, é
     * instabilidade: num posto, significa acusar gente de fraude sem padrão.
     *
     * Aqui a prova de vida roda em TODO ciclo, não só no aceite, para render a
     * distribuição em vez de dois pontos soltos. O contexto vai junto porque as
     * hipóteses são distinguíveis pelos números: se o score correlaciona com
     * proporção/ângulo, o recorte que chega ao modelo é que está errado; se não
     * correlaciona com nada, é ruído do modelo nessa resolução.
     *
     * ⚠️ Isto ADICIONA uma inferência por ciclo. Os tempos de batida deste build
     * NÃO servem para medir latência — ela já foi medida antes (919 ms, 1110 ms).
     */
    const vivacidades: number[] = [];

    /** Evidência da tentativa em curso. Recriado a cada resultado. */
    let acumulador = new AcumuladorEvidencia();
    /**
     * O melhor frame da SEQUÊNCIA em curso — é ele que vira a foto da batida, e o
     * descritor dele é o oferecido ao aprendizado. Ver `acompanharSequencia`.
     */
    let melhorFrame: FrameAnalisado | null = null;
    let melhorDescritor: Float32Array | null = null;
    /**
     * Os últimos frames analisados desta tentativa, para a prova de vida decidir
     * sobre MAIS DE UM. Ver `decidirVivacidade`. Dois bastam: é o número de ciclos
     * que a evidência de identidade já exige, e cada frame carrega um patch de
     * 288×288 — guardar muitos custaria memória num aparelho que já opera perto do
     * teto de heap.
     */
    const framesRecentes: FrameAnalisado[] = [];
    let melhorUri: string | null = null;
    const t0Tentativa = { valor: 0 };

    /** Solta o melhor frame guardado (e apaga a foto dele, salvo `manterUri`). */
    const soltarMelhor = (manterUri?: string | null) => {
      if (melhorUri && melhorUri !== manterUri) apagar(melhorUri);
      melhorFrame = null;
      melhorDescritor = null;
      melhorUri = null;
    };

    const limparTentativa = (manterUri?: string | null) => {
      soltarMelhor(manterUri);
      framesRecentes.length = 0;
      acumulador = new AcumuladorEvidencia();
      t0Tentativa.valor = 0;
    };

    /**
     * ── A foto da batida é da sequência VENCEDORA ──────────────────────────
     *
     * Chamado logo depois de `acumulador.registrar`, com o frame que acabou de
     * entrar. O acumulador zera a SEQUÊNCIA quando o rosto muda (fila andando),
     * mas a tentativa continua; e a foto era "o frame mais nítido da tentativa
     * inteira". Resultado: A tenta, B entra sem o quadro esvaziar, B é aceito — e
     * a batida de B levava a foto de A (que pode virar a foto de perfil de B no
     * servidor), com o descritor de A oferecido como template adaptativo de B.
     *
     * Agora os frames guardados acompanham a sequência:
     *  - frame fora de qualquer sequência (concordância 0) → a sequência anterior
     *    foi desfeita, e o que era dela é solto;
     *  - frame que ABRE uma sequência (concordância 1) → substitui o guardado;
     *  - frame que ESTENDE a sequência → fica o mais nítido dos dois.
     * Quando o acumulador aceita, tudo o que está guardado é da sequência aceita.
     *
     * Devolve se a foto deste frame ficou guardada (quem a apaga passa a ser a
     * tentativa, e não o ciclo).
     */
    const acompanharSequencia = (
      frame: FrameAnalisado,
      uri: string,
      descritor: Float32Array,
    ): boolean => {
      const naSequencia = acumulador.concordancia;
      if (naSequencia === 0) {
        soltarMelhor();
        framesRecentes.length = 0;
        return false;
      }
      if (naSequencia === 1) framesRecentes.length = 0;
      framesRecentes.push(frame);
      if (framesRecentes.length > 2) framesRecentes.shift();

      if (naSequencia === 1 || !melhorFrame || frame.nitidez > melhorFrame.nitidez) {
        soltarMelhor();
        melhorFrame = frame;
        melhorDescritor = descritor;
        melhorUri = uri;
        return true;
      }
      return false;
    };

    /**
     * Encerra a tentativa: arma o cooldown e mostra o resultado.
     *
     * TODO caminho de saída de `concluir` tem que passar por aqui (é o
     * `mostrarResultado`, com o resumo da prova de vida do build de teste).
     */
    const encerrarTentativa = (r: Resultado) => {
      if (MODO_SO_RECONHECIMENTO && vivacidades.length > 0) {
        const ord = [...vivacidades].sort((a, b) => a - b);
        const p = (q: number) => ord[Math.min(ord.length - 1, Math.floor(q * ord.length))];
        const acima = vivacidades.filter((s) => s > 0.2).length;
        console.warn(
          `[Vivacidade] RESUMO ${vivacidades.length} amostras · ` +
            `min=${ord[0].toFixed(4)} P50=${p(0.5).toFixed(4)} max=${ord[ord.length - 1].toFixed(4)} · ` +
            `acima do limiar 0,2: ${acima}/${vivacidades.length} · ` +
            `amostras=[${vivacidades.map((s) => s.toFixed(3)).join(", ")}]`,
        );
        vivacidades.length = 0;
      }
      mostrarResultado(r);
    };

    const concluir = async (decisao: ResultadoDecisao) => {
      const ms = t0Tentativa.valor ? Date.now() - t0Tentativa.valor : 0;

      if (decisao.motivo !== "ok" || !decisao.pessoa) {
        console.log(
          `[Reconhecimento] Recusa "${decisao.motivo}" em ${ms}ms, ` +
            `${acumulador.totalCiclos} ciclo(s).`,
        );
        limparTentativa();
        encerrarTentativa(recusar(decisao));
        return;
      }

      // O que a tentativa guardou, tudo da sequência aceita. Tirado da tentativa
      // antes de qualquer `await`: se o laço for desmontado no meio, a limpeza
      // dele não apaga a foto da batida em curso. Daqui em diante quem a apaga é
      // o `finally` abaixo.
      const aceite = {
        decisao,
        pessoa: decisao.pessoa,
        frame: melhorFrame,
        recentes: [...framesRecentes],
        descritorDoMelhor: melhorDescritor,
        uri: melhorUri,
        ms,
      };
      limparTentativa(aceite.uri);
      try {
        await confirmarAceite(aceite);
      } finally {
        apagar(aceite.uri);
      }
    };

    /** O aceite, da prova de vida até a batida. A foto (`uri`) é de quem chama. */
    const confirmarAceite = async ({
      decisao,
      pessoa,
      frame,
      recentes,
      descritorDoMelhor,
      uri,
      ms,
    }: {
      decisao: ResultadoDecisao;
      pessoa: PessoaGaleria;
      frame: FrameAnalisado | null;
      recentes: FrameAnalisado[];
      descritorDoMelhor: Float32Array | null;
      uri: string | null;
      ms: number;
    }) => {
      // Prova de vida e expressão em PARALELO, sobre o MESMO patch já decodificado.
      // São duas inferências independentes: em série somavam meio segundo à batida
      // sem nenhum ganho.
      /**
       * ── Prova de vida sobre MAIS DE UM frame ────────────────────────────
       *
       * Medido em aparelho em 30/08/2026, 7 batidas do MESMO rosto vivo, sem
       * nenhuma tentativa de ataque: 5 de 14 frames (36%) pontuaram acima do
       * limiar de 0,2, e 3 das 7 batidas foram recusadas como fraude. Uma delas
       * trazia `[-0,005 · 0,323]` em frames praticamente idênticos (proporção
       * 0,204 → 0,207, roll −6,0° → −5,8°, yaw 8,4° → 8,7°): o mesmo rosto, a um
       * segundo de distância, com vereditos opostos.
       *
       * A decisão por FRAME ISOLADO transformava esse ruído em acusação de
       * fraude. A identidade nunca foi decidida assim — ela exige dois ciclos
       * coerentes e funde os vetores. A prova de vida tinha ficado de fora dessa
       * disciplina; agora usa a MEDIANA dos frames recentes.
       *
       * ⚠️ Isto reduz o dano, NÃO resolve o problema: mesmo pela mediana, 2 das 7
       * batidas continuariam recusadas. O limiar de 0,2 não é calibrável sem
       * amostras de ataque REAL, que ainda não existem. Enquanto não houver essa
       * medida, esta porta não deve ir para produção bloqueando.
       */
      const decidirVivacidade = async () => {
        const alvos = recentes.length > 0 ? recentes : frame ? [frame] : [];
        if (alvos.length === 0) {
          return { real: true, score: 0, indisponivel: true, amostras: [] as number[] };
        }
        const medidas = await Promise.all(
          alvos.map((f) => FaceEngine.vivacidadeDoFrame(f)),
        );
        if (medidas.every((m) => m.indisponivel)) {
          return { real: true, score: 0, indisponivel: true, amostras: [] as number[] };
        }
        const scores = medidas.map((m) => m.score).sort((a, b) => a - b);
        // Mediana e não média: com 2 amostras dá no mesmo, com 3+ resiste melhor a
        // um único frame delirante, que é exatamente o modo de falha medido.
        const meio = Math.floor(scores.length / 2);
        const mediana =
          scores.length % 2 === 1
            ? scores[meio]
            : (scores[meio - 1] + scores[meio]) / 2;

        /* Recusa por UNANIMIDADE acima do limiar alto.
         *
         * Antes bastava a mediana passar de 0,90, e era isso que estava barrando
         * gente de verdade: o score do modelo varia mais entre PESSOAS do que
         * entre vivo e ataque, e a calibração de 0,90 veio de outro aparelho.
         *
         * Duas travas agora, e as duas precisam ceder para alguém ser recusado:
         * o limiar sobe para 0,99 e TODAS as amostras têm de estar acima dele.
         * Um único frame abaixo já é evidência de rosto vivo — e no conjunto
         * medido as capturas do mesmo rosto vivo variavam de −0,006 a 0,323,
         * enquanto o ataque era alto de forma consistente. É a consistência, e
         * não o pico, que distingue os dois.
         */
        const limiar = FaceAntiSpoof.CONFIG.REFUSE_THRESHOLD;
        const todasAcima = scores.every((s) => s > limiar);

        // Com a prova de vida DESLIGADA o score segue sendo medido e indo para o
        // log; o que não acontece é a recusa. Manter a medição é o que permite
        // recalibrar depois com dado real da frota, em vez de adivinhar de novo.
        // Ver `PROVA_DE_VIDA_ATIVA` em services/FaceAntiSpoof.ts.
        const reprova = FaceAntiSpoof.CONFIG.PROVA_DE_VIDA_ATIVA && todasAcima;

        return {
          real: !reprova,
          score: mediana,
          indisponivel: false,
          amostras: scores,
        };
      };

      /* A prova de vida só roda quando pode DECIDIR alguma coisa — ligada — ou no
         build de teste, que existe para medi-la.

         Desligada, ela eram duas inferências (e dois warps de 256×256 em JS) entre
         o reconhecimento e o ponto, a cada batida, só para alimentar um
         `console.log` — que o build de produção REMOVE (babel.config.js). Espera
         sem nenhum efeito. */
      const provaDeVidaConta =
        FaceAntiSpoof.CONFIG.PROVA_DE_VIDA_ATIVA || MODO_SO_RECONHECIMENTO;
      const semProvaDeVida = {
        real: true,
        score: 0,
        indisponivel: true,
        amostras: [] as number[],
      };

      const [viva, expressao] = frame
        ? await Promise.all([
            provaDeVidaConta ? decidirVivacidade() : Promise.resolve(semProvaDeVida),
            FaceEngine.expressaoDoFrame(frame),
          ])
        : [semProvaDeVida, "padrão"];

      // Voltou do `await`: este laço ainda é o dono da tela, e ela ainda está em
      // captura? Se não, a batida NÃO acontece — ninguém viu o resultado dela, e
      // quem estava na frente é reconhecido de novo em dois ciclos pelo laço que
      // assumiu. Registrar agora seria um ponto que ninguém vê confirmado.
      if (!podeEscrever()) return;

      console.log(
        `[Reconhecimento] ${pessoa.nome} em ${ms}ms · ` +
          `${decisao.vencedor?.ciclos} ciclos · ` +
          `d=${decisao.vencedor?.distancia.toFixed(3)} (fundido) · ` +
          `pior ciclo=${decisao.vencedor?.piorCiclo.toFixed(3)} · ` +
          `2º=${decisao.vencedor?.segundo.toFixed(3)} · ` +
          `vivacidade=${viva.score.toFixed(3)} (mediana de [${viva.amostras
            .map((s) => s.toFixed(3))
            .join(", ")}])`,
      );

      // A prova de vida só importa quando alguém FOI reconhecido — rodá-la em todo
      // ciclo descartado custaria uma inferência por volta sem mudar nenhuma decisão.
      if (!viva.real) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
          () => {},
        );
        encerrarTentativa({
          tipo: "erro",
          titulo: T("Identidade não confirmada"),
          texto:
            T("A captura não parece ser de uma pessoa presente. Olhe direto para a câmera, sem foto ou tela na frente do coletor."),
        });
        return;
      }

      // Identificou: a sequência de recusas acabou.
      falhasSeguidasRef.current = 0;
      candidatoFalhaRef.current = null;

      // Aprendizado: o rosto de hoje entra na galeria ao lado da foto do cadastro.
      // É o que faz o reconhecimento melhorar sozinho, sem retrabalho da empresa.
      // As travas de quando isso vale estão em `registrarTemplateAdaptativo`.
      // O descritor é o do melhor frame da sequência ACEITA (ver
      // `acompanharSequencia`), guardado no ciclo — nunca o de outro rosto que
      // passou pelo quadro na mesma tentativa.
      // Sem `await`: o aprendizado não pode segurar a batida.
      if (decisao.vencedor && descritorDoMelhor) {
        FaceGaleria.registrarTemplateAdaptativo(
          pessoa.id_adm_colaborador,
          descritorDoMelhor,
          decisao.vencedor.distancia,
          decisao.vencedor.segundo,
        ).catch(() => {});
      }

      // ── Build de teste: identificou, mostra e PARA aqui ──────────────────
      // Nada de `submitPonto`: sem chamada ao backend não há batida criada, nem
      // batida pendente na fila de envio, nem regra de negócio consultada. A foto
      // não vai para lugar nenhum: quem chamou a apaga.
      if (MODO_SO_RECONHECIMENTO) {
        const v = decisao.vencedor;
        encerrarTentativa({
          tipo: "teste",
          nome: pessoa.nome,
          linhas: [
            `${ms} ms · ${v?.ciclos ?? 0} ciclo(s)`,
            `distância ${v?.distancia.toFixed(3) ?? "—"} (fundida) · pior ciclo ${
              v?.piorCiclo.toFixed(3) ?? "—"
            }`,
            `2º lugar ${v?.segundo.toFixed(3) ?? "—"} · folga ${
              v ? (v.segundo - v.distancia).toFixed(3) : "—"
            }`,
            `prova de vida ${viva.indisponivel ? "indisponível" : viva.score.toFixed(3)} · expressão ${expressao}`,
          ],
        });
        return;
      }

      /* ── Ponto sem volta ──────────────────────────────────────────────────
         Daqui para baixo a batida EXISTE, e o resultado dela é mostrado mesmo
         que este laço tenha sido substituído no meio do registro: a fase está em
         "registrando" (que nenhum outro caminho sobrescreve) e esconder a
         confirmação de um ponto gravado deixaria o overlay de registro parado na
         tela. A geração só vale ANTES deste ponto. */
      encerrarTentativa(await registrar(pessoa, uri, expressao));
    };

    /**
     * ── Captura adiantada ──────────────────────────────────────────────────
     *
     * Um ciclo tem duas metades: captura + detecção (câmera e ML Kit) e análise +
     * descritor (recorte, alinhamento e ArcFace). Em série, a foto seguinte só
     * começava a ser tirada quando a anterior terminava de passar pelo modelo — e a
     * batida precisa de no mínimo dois ciclos concordando.
     *
     * Agora, assim que um frame chega, o PRÓXIMO já começa a ser capturado e
     * detectado enquanto este vai para o ArcFace. As metades rodam juntas, em
     * threads nativas diferentes, e o vão entre ciclos cai para a mais lenta delas
     * em vez da soma das duas.
     *
     * A POLÍTICA NÃO MUDA: os frames continuam decididos um a um, na ordem em que
     * foram tirados, pelo mesmo acumulador, com os mesmos limiares. Muda só QUANDO
     * cada foto começou a ser tirada. Quando a tentativa acaba, o frame adiantado é
     * descartado sem ser olhado — foto de antes de um resultado nunca entra na
     * tentativa seguinte.
     */
    type FramePreparado = {
      uri: string | null;
      deteccao: Awaited<ReturnType<typeof FaceEngine.detectar>>;
    };
    let adiantado: Promise<FramePreparado> | null = null;

    const prepararFrame = async (): Promise<FramePreparado> => {
      const uri = await capturarFrame();
      if (!uri || !vigente()) return { uri, deteccao: null };
      return { uri, deteccao: await FaceEngine.detectar(uri) };
    };

    const adiantar = () => {
      if (!adiantado && vigente()) adiantado = prepararFrame();
    };

    const descartarAdiantado = () => {
      const pendente = adiantado;
      adiantado = null;
      pendente?.then((f) => apagar(f.uri)).catch(() => {});
    };

    const ciclo = async () => {
      if (!vigente()) return;

      const reagendar = () => {
        if (vigente()) timer = setTimeout(ciclo, INTERVALO_CICLO_MS);
      };

      if (!emCaptura()) {
        // Fora da captura (registrando, resultado, CPF): o frame adiantado é de
        // antes disso e não pode entrar na próxima tentativa.
        descartarAdiantado();
        timer = setTimeout(ciclo, 300);
        return;
      }
      if (Date.now() < cooldownAteRef.current) {
        descartarAdiantado();
        timer = setTimeout(ciclo, 300);
        return;
      }

      let uri: string | null = null;
      let guardado = false;

      try {
        const emPreparo = adiantado ?? prepararFrame();
        adiantado = null;
        const preparado = await emPreparo;
        uri = preparado.uri;
        // Depois de CADA `await` deste ciclo a mesma pergunta: o laço ainda é o
        // dono da tela, e a tela ainda está em captura? Um "não" encerra o ciclo
        // sem escrever nada — é o que impede um ciclo velho de apagar o resultado.
        if (!podeEscrever()) return;

        // Ociosidade: nenhum rosto UTILIZÁVEL há tempo demais. Fica AQUI, antes
        // de olhar o frame, e não só no ramo "sem rosto": com um rosto pequeno ao
        // fundo aquele ramo nunca era alcançado, e a câmera ficava aberta para
        // sempre. Vale em "conferindo" também — uma tentativa sem rosto bom há 15 s
        // já morreu, e era assim que a tela ficava presa em "Identificando...".
        // E ANTES de conferir se a captura veio: com a câmera falhando toda
        // captura (null), o ciclo saía antes daqui e a ociosidade nunca contava.
        if (Date.now() - ultimoRostoRef.current >= TEMPO_OCIOSO_MS) {
          geracaoRef.current++; // este laço acabou; nada dele escreve mais
          if (timer) clearTimeout(timer);
          router.dismissTo("/home");
          return;
        }
        if (!uri) return;

        // Este frame já está em mãos: o próximo começa a ser tirado AGORA, em
        // paralelo com a análise deste.
        adiantar();

        const deteccao = preparado.deteccao;
        const temRosto = !!deteccao;
        setRostoNoQuadro(temRosto);

        if (!temRosto) {
          // Rosto saiu do quadro no meio de uma tentativa: a evidência acumulada
          // era de um rosto que não está mais ali. Um "conferindo" sem ciclo
          // nenhum (herdado de um laço anterior) também volta a procurar.
          if (acumulador.totalCiclos > 0 || faseRef.current === "conferindo") {
            limparTentativa();
            setFaseSegura("procurando");
            setDica(null);
          }
          return;
        }

        if (!t0Tentativa.valor) t0Tentativa.valor = Date.now();

        const frame = await FaceEngine.analisarFrame(uri, deteccao);
        if (!podeEscrever()) return;
        if (!frame) {
          // Reprovado numa porta que nem chegou a decodificar pixels (rosto pequeno,
          // muito torto, sem landmarks). O motivo exato está no diagnóstico.
          const d = FaceEngine.diagnostico();
          const pior = Object.entries(d.descartados).sort((a, b) => b[1] - a[1])[0];
          if (pior) setDica(DICA_QUALIDADE[pior[0]] ?? null);
          return;
        }

        if (!frame.qualidade.ok) {
          setDica(DICA_QUALIDADE[frame.qualidade.motivo ?? ""] ?? null);
          return;
        }

        // Só agora é "gente na frente da câmera" para a ociosidade: o rosto
        // passou pela qualidade. Ver TEMPO_OCIOSO_MS.
        ultimoRostoRef.current = Date.now();

        // Enquadramento NÃO reprova o frame — só pede o ajuste. O ganho medido vem
        // de cadastro e batida acontecerem na mesma distância (0,087 de distância,
        // metade da taxa de recusa), e isso se consegue pedindo. Bloquear deixaria
        // de fora quem é baixo demais para o tablet daquela parede.
        setDica(
          frame.enquadramento === "longe"
            ? T("Chegue um pouco mais perto")
            : frame.enquadramento === "perto"
              ? T("Afaste um pouco o rosto")
              : null,
        );

        if (MODO_SO_RECONHECIMENTO) {
          const v = await FaceEngine.vivacidadeDoFrame(frame);
          if (!podeEscrever()) return;
          vivacidades.push(v.score);
          console.warn(
            `[Vivacidade] score=${v.score.toFixed(4)} ${v.real ? "REAL" : "ATAQUE"} · ` +
              `proporção=${frame.deteccao.proporcao.toFixed(3)} ` +
              `roll=${frame.deteccao.rollAngle.toFixed(1)}° yaw=${frame.deteccao.yawAngle.toFixed(1)}° · ` +
              `nitidez=${frame.nitidez.toFixed(5)} brilho=${frame.brilho.toFixed(3)} · ` +
              `enquadramento=${frame.enquadramento}`,
          );
        }

        const descritor = await FaceEngine.descritorDoFrame(frame);
        if (!podeEscrever()) return;
        if (!descritor) return;

        const veredicto = acumulador.registrar(descritor);
        // A foto que vai para o banco é a do frame mais NÍTIDO da sequência que
        // está sustentando o candidato — é ela a prova visual da batida.
        guardado = acompanharSequencia(frame, uri, descritor);

        if (veredicto.acao === "continuar") {
          setFaseSegura("conferindo");
          return;
        }
        await concluir(veredicto.decisao);
      } catch (e) {
        console.error("[Reconhecimento] Erro no ciclo:", e);
        limparTentativa();
        if (podeEscrever()) {
          encerrarTentativa({
            tipo: "erro",
            titulo: T("Não foi possível processar a captura"),
            texto: T("Tente novamente. Se persistir, reinicie o coletor."),
          });
        }
      } finally {
        if (!guardado) apagar(uri);
        // Um ciclo terminou, qualquer que tenha sido o desfecho: o laço está vivo
        // (é o que o vigia da montagem confere).
        ultimoCicloRef.current = Date.now();
        // O laço nunca para: quando a fase não é de captura, ele volta devagar e
        // só observa, até o efeito do resultado devolver a tela para "procurando".
        reagendar();
      }
    };

    ciclo();

    return () => {
      // Invalida a geração: um ciclo ainda em voo volta do `await` e não escreve.
      // Ler o valor ATUAL aqui é o ponto (não é ref de elemento).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      geracaoRef.current++;
      if (timer) clearTimeout(timer);
      limparTentativa();
      descartarAdiantado();
    };
  }, [
    focado,
    pronta,
    permissao?.granted,
    suporte.reconhecimento,
    capturarFrame,
    registrar,
    recusar,
    mostrarResultado,
    router,
    setFaseSegura,
  ]);

  // ── Depois de mostrar o resultado ─────────────────────────────────────────
  // Batida ACEITA → volta para a Home. É lá que estão o relógio e os últimos
  // registros, e é onde a próxima pessoa da fila espera encontrar o app. Ficar na
  // câmera depois de registrar deixaria o coletor "pendurado" na tela de captura,
  // que foi o comportamento reclamado em campo.
  // Recusa → continua na câmera para tentar de novo sem mais um toque, EXCETO
  // quando a recusa encerra a sessão: aí tentar de novo é o que já se provou inútil.
  //
  // Depende do RESULTADO, e não da fase. Era `if (fase !== "resultado") return`:
  // bastava qualquer escrita de fase por baixo da tela (um ciclo velho pondo
  // "conferindo") para o timer ser desarmado e nunca mais armado — com o
  // resultado continuando desenhado, porque quem o desenha é `resultado`, não a
  // fase. Agora o que está na tela é o que decide quando ela sai.
  useEffect(() => {
    if (!resultado) return;
    const encerra =
      resultado.tipo === "ok" ||
      (resultado.tipo === "erro" && resultado.voltarParaHome === true);
    // A tela com botões espera mais: 4,2s é o tempo de LER um aviso, não o de
    // decidir entre duas ações e tocar numa delas. Mas continua tendo fim — o
    // coletor está na parede e a próxima pessoa da fila não pode encontrá-lo
    // parado numa pergunta que já não é dela.
    const espera =
      resultado.tipo === "ok"
        ? TEMPO_SUCESSO_MS
        : resultado.tipo === "erro" && resultado.ofereceCadastro
          ? TEMPO_RESULTADO_COM_ACAO_MS
          : TEMPO_RESULTADO_MS;

    const t = setTimeout(() => {
      if (!montadoRef.current) return;
      if (encerra) {
        // `dismissTo`, nunca `replace` — ver `irParaCadastro`.
        voltarParaHome();
        return;
      }
      setResultado(null);
      setRostoNoQuadro(false);
      setIdentificado(null);
      // Volta a procurar com a janela de ociosidade zerada: os segundos gastos
      // mostrando a recusa não são segundos de coletor ocioso.
      ultimoRostoRef.current = Date.now();
      setFaseSegura("procurando");
    }, espera);
    return () => clearTimeout(t);
  }, [resultado, router, setFaseSegura, voltarParaHome]);

  // ── O vigia da tela de sucesso ───────────────────────────────────────────
  // Ver TEMPO_MAXIMO_RESULTADO_OK_MS. Um relógio da montagem inteira, de
  // propósito fora do efeito acima: se aquele efeito for desarmado por qualquer
  // caminho que ainda não se conhece, este continua olhando.
  useEffect(() => {
    resultadoOkDesdeRef.current = resultado?.tipo === "ok" ? Date.now() : 0;
  }, [resultado]);

  useEffect(() => {
    const vigia = setInterval(() => {
      const desde = resultadoOkDesdeRef.current;
      if (!desde || !montadoRef.current) return;
      if (Date.now() - desde < TEMPO_MAXIMO_RESULTADO_OK_MS) return;
      resultadoOkDesdeRef.current = 0;
      console.warn(
        "[Reconhecimento] Tela de sucesso passou do teto — voltando para a Home pelo vigia.",
      );
      voltarParaHome();
    }, 1000);
    return () => clearInterval(vigia);
  }, [voltarParaHome]);

  // ── O vigia da montagem ──────────────────────────────────────────────────
  // O vigia acima só olha o SUCESSO, e a volta por ociosidade mora dentro do
  // laço. Nenhum dos dois age quando o laço nem sobe (câmera com `onMountError`,
  // `onCameraReady` que não chega — a tela preta) ou quando um ciclo fica preso,
  // nem sobre um "Registrando" ou uma recusa que não saem da tela. Este olha a
  // FASE: há quanto tempo ela está na tela e, na captura, há quanto tempo o laço
  // não conclui um ciclo. Passado o teto da fase, volta para a Home.
  useEffect(() => {
    if (!focado || !permissao?.granted || !suporte.reconhecimento) return;
    let faseVista: Fase | null = null;
    let desde = Date.now();
    // Subir a tela conta como progresso: o laço ainda vai subir.
    ultimoCicloRef.current = Date.now();
    const vigia = setInterval(() => {
      if (!montadoRef.current) return;
      const agora = Date.now();
      const f = faseRef.current;
      if (f !== faseVista) {
        faseVista = f;
        desde = agora;
      }
      const emCaptura = f === "procurando" || f === "conferindo";
      const parada = emCaptura
        ? agora - Math.max(desde, ultimoCicloRef.current)
        : agora - desde;
      const teto = emCaptura
        ? TEMPO_SEM_PROGRESSO_MS
        : f === "registrando"
          ? TEMPO_MAXIMO_REGISTRANDO_MS
          : f === "resultado"
            ? TEMPO_MAXIMO_RESULTADO_MS
            : f === "sentido"
              ? TEMPO_MAXIMO_SENTIDO_MS
              : TEMPO_MAXIMO_CPF_MS;
      if (parada < teto) return;
      clearInterval(vigia);
      console.warn(
        `[Reconhecimento] Vigia da montagem: fase "${f}" parada há ` +
          `${Math.round(parada / 1000)} s — voltando para a Home.`,
      );
      geracaoRef.current++; // o laço, se houver, não escreve mais nada
      router.dismissTo("/home");
    }, 2000);
    return () => clearInterval(vigia);
  }, [focado, permissao?.granted, suporte.reconhecimento, router]);

  // ── Ao perder o foco, volta ao estado inicial ─────────────────────────────
  useEffect(() => {
    if (focado) return;
    // A pergunta ENTRADA/SAÍDA aberta encerra sem resposta: a batida de quem foi
    // reconhecido segue (o servidor decide), como no tempo esgotado.
    responderSentidoRef.current?.(null);
    setPronta(false);
    setResultado(null);
    setRostoNoQuadro(false);
    setIdentificado(null);
    setDica(null);
    tamanhoEscolhidoRef.current = false;
    // Sair da tela encerra a sessão de tentativas: quem voltar aqui depois começa
    // do zero, e não herda as recusas de quem estava antes na fila.
    falhasSeguidasRef.current = 0;
    candidatoFalhaRef.current = null;
    ultimoRostoRef.current = Date.now();
    faseRef.current = "procurando";
    setFase("procurando");
  }, [focado]);

  // ── Permissão negada ──────────────────────────────────────────────────────
  if (permissao && !permissao.granted) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: Theme.Colors.Primary,
          alignItems: "center",
          justifyContent: "center",
          padding: 30,
        }}
      >
        <Ionicons name="camera-outline" size={54} color="white" />
        <Text
          style={{
            color: "white",
            fontFamily: Theme.FontFamily.Bold,
            fontSize: 19,
            marginTop: 14,
            textAlign: "center",
          }}
        >
          {T("Câmera bloqueada")}
        </Text>
        <Text
          style={{
            color: "rgba(255,255,255,0.75)",
            fontSize: 14,
            marginTop: 8,
            textAlign: "center",
            lineHeight: 20,
          }}
        >
          {T("O coletor não consegue identificar ninguém sem a câmera. Libere a permissão nas configurações do aparelho.")}
        </Text>
        <Pressable
          onPress={() => router.back()}
          style={{
            marginTop: 22,
            paddingHorizontal: 26,
            paddingVertical: 13,
            borderRadius: 12,
            backgroundColor: "white",
          }}
        >
          <Text
            style={{
              color: Theme.Colors.Primary,
              fontFamily: Theme.FontFamily.Bold,
            }}
          >
            {T("Voltar")}
          </Text>
        </Pressable>
      </View>
    );
  }

  // ── Sem os módulos nativos (Expo Go) ─────────────────────────────────────
  if (!suporte.reconhecimento) {
    return (
      <SemReconhecimento
        suporte={suporte}
        aoVoltar={() => router.back()}
        aoEscolher={async (p) => {
          // O efeito do resultado limpa a tela sozinho depois de alguns
          // segundos — o mesmo caminho do fluxo normal.
          mostrarResultado(await registrar(p, null, "padrão"));
        }}
        ocupado={fase === "registrando"}
        resultado={
          // `SemReconhecimento` recebe `ResultadoBatida`, que não tem a variante do
          // build de teste. Traduz para um aviso com o mesmo recado, em vez de
          // alargar o tipo de uma tela que não deveria nem existir em produção.
          resultado?.tipo === "teste"
            ? {
                tipo: "aviso" as const,
                titulo: resultado.nome,
                texto: T("Reconhecido. Build de teste — nenhum ponto foi registrado."),
              }
            : resultado
        }
      />
    );
  }

  const guiaTamanho = Math.min(width, height) * (paisagem ? 0.62 : 0.74);
  const conferindo = fase === "conferindo";
  const registrando = fase === "registrando";

  return (
    <View style={{ flex: 1, backgroundColor: "#08181f" }}>
      {/* Monta a CameraView SÓ quando a tela está focada, com `active` verdadeiro
          desde o 1º render. Com `active={focado}` o preview ia de false→true na
          transição de foco e alguns aparelhos (MIUI / New Architecture) não
          iniciam o preview nesse toggle → tela PRETA. */}
      {focado ? (
        <CameraView
          ref={(r: any) => (camRef.current = r)}
          style={{ flex: 1 }}
          active
          facing="front"
          mirror={false}
          animateShutter={false}
          {...(Platform.OS === "ios"
            ? ({ pictureSize: "Photo" } as any)
            : tamanhoFoto
              ? ({ pictureSize: tamanhoFoto } as any)
              : null)}
          onCameraReady={() => {
            setPronta(true);
            escolherTamanhoFoto();
          }}
          onMountError={() => setPronta(false)}
        />
      ) : (
        <View style={{ flex: 1 }} />
      )}

      {/* Guia do rosto */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View
          style={{
            width: guiaTamanho,
            height: guiaTamanho * 1.25,
            borderRadius: guiaTamanho,
            borderWidth: 4,
            borderColor: conferindo
              ? "rgba(126,226,184,0.95)"
              : rostoNoQuadro
                ? "rgba(255,255,255,0.85)"
                : "rgba(255,255,255,0.45)",
          }}
        />
      </View>

      {/* Barra superior */}
      <View
        style={{
          position: "absolute",
          top: insets.top + 10,
          left: 16,
          right: 16,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Pressable
          onPress={() => router.back()}
          hitSlop={14}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: "rgba(0,0,0,0.4)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons name="close" size={22} color="white" />
        </Pressable>

        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 999,
            backgroundColor: "rgba(0,0,0,0.4)",
          }}
        >
          <Text style={{ color: "white", fontSize: 12 }}>
            {TJ("{0} biometrias", [FaceGaleria.comBiometria().length])}</Text>
        </View>
      </View>

      {/* Tarja do build de teste. Fica SEMPRE visível, inclusive por cima da
          câmera: quem estiver na frente do coletor precisa saber, sem depender de
          ninguém avisar, que aquilo ali não está registrando ponto. */}
      {MODO_SO_RECONHECIMENTO ? (
        <View
          style={{
            position: "absolute",
            top: insets.top + 64,
            left: 16,
            right: 16,
            alignItems: "center",
          }}
        >
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 7,
              borderRadius: 999,
              backgroundColor: "rgba(249,115,22,0.92)",
            }}
          >
            <Text
              style={{
                color: "#20130a",
                fontSize: 12,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("BUILD DE TESTE · NÃO REGISTRA PONTO")}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Instrução / status
          A dica de qualidade tem prioridade sobre a instrução genérica: ela é a
          única coisa na tela que diz o que a pessoa precisa MUDAR. */}
      <View
        style={{
          position: "absolute",
          bottom: insets.bottom + 26,
          left: 20,
          right: 20,
          alignItems: "center",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 20,
            paddingVertical: 14,
            borderRadius: 18,
            backgroundColor: conferindo
              ? "rgba(21,90,72,0.75)"
              : "rgba(0,0,0,0.55)",
          }}
        >
          <Ionicons
            name={conferindo ? "scan" : rostoNoQuadro ? "eye-outline" : "person-outline"}
            size={20}
            color="white"
          />
          <Text style={{ color: "white", fontSize: 15 }}>
            {conferindo
              ? T("Identificando...")
              : (TM(dica) ?? (rostoNoQuadro
                  ? T("Fique parado...")
                  : T("Posicione seu rosto no círculo")))}
          </Text>
        </View>
      </View>

      {/* ── Registro ────────────────────────────────────────────────────────
          Já com o NOME. A pessoa não precisa esperar para saber se deu certo:
          no instante em que a identificação fecha, o nome dela está na tela, e o
          que resta de espera é só a rede — que a tela nomeia pelo que é, em vez
          de disfarçar com mensagens rotativas. */}
      {/* Escala de ciclo: ENTRADA ou SAÍDA, com o nome de quem foi reconhecido. */}
      {fase === "sentido" && pergunta ? (
        <PerguntaSentido
          nome={pergunta.nome}
          ate={pergunta.ate}
          botoes={pergunta.botoes}
          onResponder={(s) => responderSentidoRef.current?.(s)}
          onInteragir={() => estenderSentidoRef.current?.()}
        />
      ) : null}

      {registrando ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: "rgba(18,58,73,0.86)",
            alignItems: "center",
            justifyContent: "center",
            padding: 30,
          }}
        >
          <View
            style={{
              width: 118,
              height: 118,
              borderRadius: 59,
              backgroundColor: "rgba(255,255,255,0.10)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator size="large" color="white" />
          </View>

          <Text
            style={{
              color: "white",
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 27,
              marginTop: 24,
              textAlign: "center",
            }}
          >
            {identificado ?? T("Registrando")}
          </Text>

          <Text
            style={{
              color: "rgba(255,255,255,0.7)",
              fontSize: 15,
              marginTop: 10,
              textAlign: "center",
            }}
          >
            {T("Registrando seu ponto. Pode abaixar o rosto.")}
          </Text>
        </View>
      ) : null}

      {/* Resultado */}
      {resultado ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: "rgba(6,26,33,0.92)",
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
          }}
        >
          {resultado.tipo === "ok" ? (
            <>
              <Ionicons
                name="checkmark-circle"
                size={92}
                color={Theme.Colors.Success}
              />
              <Text
                style={{
                  color: "white",
                  fontFamily: Theme.FontFamily.Bold,
                  fontSize: 26,
                  marginTop: 14,
                  textAlign: "center",
                }}
              >
                {resultado.nome}
              </Text>
              <Text
                style={{
                  color: "rgba(255,255,255,0.85)",
                  fontSize: 17,
                  marginTop: 6,
                  textAlign: "center",
                }}
              >
                {/* Frase inteira por sentido (cada idioma põe data e hora na sua ordem). */}
                {TJ(
                  resultado.sentido === "E"
                    ? TC("Entrada registrada em {0} às {1}")
                    : resultado.sentido === "S"
                      ? TC("Saída registrada em {0} às {1}")
                      : resultado.sentido === "SI"
                        ? TC("Saída do intervalo registrada em {0} às {1}")
                        : resultado.sentido === "RI"
                          ? TC("Retorno do intervalo registrado em {0} às {1}")
                          : resultado.sentido === "EE"
                            ? TC("Entrada extra registrada em {0} às {1}")
                            : resultado.sentido === "SE"
                              ? TC("Saída extra registrada em {0} às {1}")
                              : TC("Ponto registrado em {0} às {1}"),
                  [
                    <Text key="data" style={{ fontFamily: Theme.FontFamily.Bold }}>
                      {resultado.data}
                    </Text>,
                    <Text key="hora" style={{ fontFamily: Theme.FontFamily.Bold }}>
                      {resultado.hora}
                    </Text>,
                  ],
                )}
              </Text>
              {resultado.pendente ? (
                <View
                  style={{
                    marginTop: 16,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 999,
                    backgroundColor: "rgba(249,115,22,0.2)",
                  }}
                >
                  <Ionicons
                    name="cloud-upload-outline"
                    size={16}
                    color="#ffd7ae"
                  />
                  <Text style={{ color: "#ffd7ae", fontSize: 13 }}>
                    {T("Salvo no aparelho, será enviado quando houver internet")}
                  </Text>
                </View>
              ) : null}
            </>
          ) : resultado.tipo === "teste" ? (
            <>
              <Ionicons name="scan-circle" size={92} color="#7ee2b8" />
              <Text
                style={{
                  color: "white",
                  fontFamily: Theme.FontFamily.Bold,
                  fontSize: 30,
                  marginTop: 14,
                  textAlign: "center",
                }}
              >
                {resultado.nome}
              </Text>
              <View
                style={{
                  marginTop: 14,
                  paddingHorizontal: 14,
                  paddingVertical: 7,
                  borderRadius: 999,
                  backgroundColor: "rgba(249,115,22,0.22)",
                }}
              >
                <Text style={{ color: "#ffd7ae", fontSize: 13 }}>
                  {T("Modo de teste — nenhum ponto foi registrado")}
                </Text>
              </View>
              <View style={{ marginTop: 18, alignItems: "center", gap: 4 }}>
                {resultado.linhas.map((linha) => (
                  <Text
                    key={linha}
                    style={{
                      color: "rgba(255,255,255,0.72)",
                      fontSize: 13,
                      textAlign: "center",
                    }}
                  >
                    {linha}
                  </Text>
                ))}
              </View>
            </>
          ) : (
            <>
              <Ionicons
                name={
                  resultado.tipo === "aviso"
                    ? "information-circle"
                    : "alert-circle"
                }
                size={82}
                color={
                  resultado.tipo === "aviso"
                    ? Theme.Colors.Warning
                    : Theme.Colors.Danger
                }
              />
              <Text
                style={{
                  color: "white",
                  fontFamily: Theme.FontFamily.Bold,
                  fontSize: 21,
                  marginTop: 14,
                  textAlign: "center",
                }}
              >
                {resultado.titulo}
              </Text>
              <Text
                style={{
                  color: "rgba(255,255,255,0.8)",
                  fontSize: 15,
                  marginTop: 8,
                  textAlign: "center",
                  lineHeight: 22,
                  maxWidth: 460,
                }}
              >
                {resultado.texto}
              </Text>

              {resultado.tipo === "erro" && resultado.ofereceCadastro ? (
                // `alignSelf: center` e larguras próprias, NÃO `stretch` + `flex`.
                // Esticada e depois limitada pelo `maxWidth`, a linha encostava na
                // esquerda: o `alignSelf: stretch` anula o `alignItems: center` do
                // overlay, e o corte do maxWidth acontece a partir do início.
                // `wrap` para o par empilhar (e continuar centrado) quando não
                // couber lado a lado num aparelho estreito.
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    gap: 12,
                    marginTop: 26,
                    // Três botões não cabem em 460: a linha quebraria no tablet
                    // também, e não só no aparelho estreito onde o `wrap` é bem-vindo.
                    maxWidth: permiteCpf ? 560 : 460,
                    alignSelf: "center",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Pressable
                    onPress={tentarDeNovo}
                    style={{
                      minWidth: 172,
                      paddingHorizontal: 20,
                      height: 54,
                      borderRadius: 16,
                      alignItems: "center",
                      justifyContent: "center",
                      flexDirection: "row",
                      gap: 8,
                      borderWidth: 1,
                      borderColor: "rgba(255,255,255,0.35)",
                    }}
                  >
                    <Ionicons name="refresh" size={18} color="white" />
                    <Text
                      style={{
                        color: "white",
                        fontFamily: Theme.FontFamily.SemiBold,
                        fontSize: 15,
                      }}
                    >
                      {T("Tentar novamente")}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={irParaCadastro}
                    style={{
                      minWidth: 172,
                      paddingHorizontal: 20,
                      height: 54,
                      borderRadius: 16,
                      alignItems: "center",
                      justifyContent: "center",
                      flexDirection: "row",
                      gap: 8,
                      backgroundColor: "white",
                    }}
                  >
                    <Ionicons
                      name="person-add"
                      size={18}
                      color={Theme.Colors.Primary}
                    />
                    <Text
                      style={{
                        color: Theme.Colors.Primary,
                        fontFamily: Theme.FontFamily.Bold,
                        fontSize: 15,
                      }}
                    >
                      {T("Cadastrar")}
                    </Text>
                  </Pressable>

                  {/* A saída de emergência. Só existe onde o fiscal ligou
                      `permite_registro_cpf` no TirvuAdm, e só DEPOIS de a câmera
                      ter desistido — quem é reconhecido nunca chega a ver este
                      botão, que é o que o mantém como exceção e não como atalho.

                      Contornado, e não sólido: o desenho diz a hierarquia. O
                      caminho normal é o rosto; este é o que sobra quando ele
                      falha, e não pode competir de igual para igual com ele. */}
                  {permiteCpf ? (
                    <Pressable
                      onPress={() => {
                        // Limpa o resultado ANTES de trocar de fase: é ele que
                        // desenha a tela de recusa, e o efeito de "resultado"
                        // conta os 10 s para voltar sozinho à Home. Sem sair
                        // dessa fase o coletor abandonaria a pessoa no meio da
                        // digitação do CPF.
                        setResultado(null);
                        setIdentificado(null);
                        setFaseSegura("cpf");
                      }}
                      style={{
                        minWidth: 172,
                        paddingHorizontal: 20,
                        height: 54,
                        borderRadius: 16,
                        alignItems: "center",
                        justifyContent: "center",
                        flexDirection: "row",
                        gap: 8,
                        borderWidth: 1,
                        borderColor: "rgba(255,255,255,0.35)",
                      }}
                    >
                      <Ionicons name="keypad" size={18} color="white" />
                      <Text
                        style={{
                          color: "white",
                          fontFamily: Theme.FontFamily.SemiBold,
                          fontSize: 15,
                        }}
                      >
                        {T("Bater ponto com CPF")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </>
          )}
        </View>
      ) : null}

      <PontoPorCpf
        visivel={fase === "cpf"}
        // Cancelar volta a PROCURAR, e não à recusa que estava na tela: quem
        // desistiu do CPF quer tentar o rosto de novo, e a sessão de tentativas
        // recomeça limpa — sem herdar as falhas de antes.
        aoFechar={tentarDeNovo}
        aoIdentificar={registrarPorCpf}
        // A câmera DESTA tela, pela fila de capturas (duas simultâneas falham):
        // com ela o componente faz a contagem, confere o rosto e tenta de novo
        // orientando, sem a pessoa redigitar o CPF. Ver `registrarPorCpf`.
        capturar={capturarFrame}
        hash={sessao?.Hash ?? ""}
        postos={sessao?.postos}
      />
    </View>
  );
}
