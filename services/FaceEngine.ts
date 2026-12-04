import TirvuImagem from "@/modules/tirvu-imagem";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";
import jpeg from "jpeg-js";
import { FaceAlign, type Retangulo, type Similaridade } from "./FaceAlign";
import { FaceAntiSpoof } from "./FaceAntiSpoof";
import { FaceArcFace, DIMENSAO_ARCFACE } from "./FaceArcFace";
import { FaceExpression } from "./FaceExpression";
import { detectarRostos, detectorDisponivel } from "./FaceDetectorCompat";
import { FaceRecognition, type FaceBounds } from "./FaceRecognition";

export type { FaceBounds };

/**
 * ── Espaço de embedding ──────────────────────────────────────────────────────
 *
 * O app roda o **MESMO motor do tab web**: ArcFace InsightFace `w600k_mbf`, 512-d,
 * com alinhamento por 5 pontos. Isso reverte a decisão de porte original (que usava
 * MobileFaceNet 192-d "porque já estava no app do colaborador") por três motivos que
 * só ficaram visíveis em escala:
 *
 *  1. **O descritor do banco volta a servir.** `Facial/listaBiometrias` devolve o
 *     `descritor` que o web gravou. Estando no mesmo espaço, o app lê e usa. Antes o
 *     campo era ignorado e cada foto era baixada e reprocessada no tablet: num posto
 *     de 6 mil pessoas, isso é a carga inicial medindo horas.
 *  2. **Um espaço só no banco.** O que o coletor cadastra, o web enxerga — e o
 *     inverso. Dois espaços incomparáveis na mesma coluna é uma armadilha esperando
 *     alguém comparar.
 *  3. **Separação.** O próprio web já tinha medido 61,8% de sobreposição com o motor
 *     anterior NESTA população. Num 1:N de 6 mil identidades, essa sobreposição é a
 *     diferença entre reconhecer e sortear.
 *
 * O MobileFaceNet fica como **rede de segurança**: se o ONNX Runtime não subir na
 * build (módulo nativo ausente), o app cai no motor antigo, com o espaço antigo e a
 * versão de descritor antiga — funcionando exatamente como antes, sem misturar os
 * dois. Quem separa é a VERSÃO no descritor serializado, e a troca de motor invalida
 * o cache sozinha.
 *
 * ⚠️ Formato do descritor: `"v<versao>:<f1,f2,...>"`, **idêntico ao do tab web**
 * (`FaceEngine.Serializar` em `arcface.js`), inclusive o `v` inicial — e o `v` não é
 * enfeite. O parser do web faz `parseInt(texto.slice(1, indexOf(':')))`, ou seja
 * descarta o PRIMEIRO caractere: com o `v` ele lê o número inteiro e tudo funciona,
 * mas o formato numérico puro que a primeira versão deste app gravava (`101:…`)
 * chega nele como `"01"` → 1. No caso do 101 isso é inofensivo (1 não é 3 nem 10, e
 * o descritor é recusado, que é o certo) — mas `103:…` seria lido como v3 e o web
 * compararia um vetor MobileFaceNet como se fosse face-api, sem perceber.
 *
 * Conclusão prática: **sempre gravar com o `v`**. `desserializar` ainda aceita o
 * formato numérico por tolerância com o cache antigo, mas nada novo o escreve.
 */

/** Motores possíveis. O ativo é decidido no `aquecer()`, pelo que a build suporta. */
export type Motor = "arcface" | "mobilefacenet";

type PerfilMotor = {
  versao: number;
  dimensao: number;
  limiares: {
    DIST_MAXIMA: number;
    DIST_ACEITE_DIRETO: number;
    MARGEM_2O_LUGAR: number;
    RAZAO_MAXIMA: number;
    DIST_MAXIMA_1A1: number;
    LIMITE_CONFLITO_GALERIA: number;
    CADASTRO_DIST_COLISAO: number;
  };
};

/**
 * Limiares por motor, em DISTÂNCIA EUCLIDIANA sobre embeddings L2-normalizados.
 *
 * Os do ArcFace são os do tab web (`FaceLimiares.arcface` em `deteccao-facial-tab.js`),
 * já afinados em campo nesta população — não são chute nem tradução: é o mesmo motor,
 * o mesmo pré-processo e a mesma métrica, então transferem literalmente.
 *
 * ⚠️ Nos valores atuais a `RAZAO_MAXIMA` é **redundante**: razão acima de 0,93 exige
 * um 2º colocado abaixo de `DIST_MAXIMA / 0,93 ≈ 1,183`, o que deixa a margem em no
 * máximo 0,083 — e a `MARGEM_2O_LUGAR` de 0,12 já reprovou antes. Ela fica como rede
 * para quem um dia afrouxar a margem; quem for mexer nesses dois números precisa
 * saber que hoje só um deles decide.
 */
const PERFIS: Record<Motor, PerfilMotor> = {
  arcface: {
    versao: 10,
    dimensao: DIMENSAO_ARCFACE,
    limiares: {
      DIST_MAXIMA: 1.1,
      DIST_ACEITE_DIRETO: 0.9,
      /**
       * 0,16 e não os 0,12 do web — a única divergência deliberada do perfil dele.
       *
       * Os limiares do tab web foram afinados em galerias de UM POSTO, dezenas de
       * pessoas. O coletor precisa responder por milhares, e a diferença não é de
       * grau: o 1:N com N grande tem mais sorteios, então o impostor mais próximo
       * de qualquer rosto fica sistematicamente mais perto. É estatística de
       * extremos, não defeito do modelo.
       *
       * A folga é o botão certo para isso, e a medição diz por quê (5.247
       * identidades, 30/08/2026): quem TEM biometria tem o 1º colocado sendo a
       * própria pessoa e o 2º um impostor qualquer — folga grande. Um estranho tem
       * 1º e 2º ambos impostores da mesma distribuição — folga pequena. Apertar a
       * folga separa os dois; apertar o TETO castiga os dois igual.
       *
       *   folga │ identifica │ estranho aceito │ identidade trocada
       *   0,12  │   92,1%    │  6 de 500       │  22 de 7.476
       *   0,16  │   88,1%    │  5 de 500       │  15 de 7.476
       *   0,20  │   81,8%    │  2 de 500       │  ~14 de 7.476
       *
       * 0,16 foi o meio-termo inicial. **Subiu para 0,20 em 02/09/2026**, depois de
       * relatos de campo de rosto batendo com a identidade de OUTRA pessoa — o
       * degrau que o parágrafo anterior já deixava marcado. Pelo que a tabela diz,
       * o ganho está sobretudo no estranho aceito (5 → 2 em 500); a troca entre
       * cadastrados quase não se move (15 → ~14). Aceitar 6 pontos de recall por
       * isso só se justifica porque o erro que se está comprando é o pior do
       * sistema: o ponto de alguém sai no nome de outro, corrompe a folha e não
       * aparece até o fechamento. Recusa a mais é visível na hora e tem saída.
       *
       * ⚠️ DUAS MUDANÇAS ESTRUTURAIS empurraram a taxa de troca para cima, e a
       * folga é só o remédio sintomático delas:
       *
       * 1. **A galeria cresceu.** Ela era o recorte de UM posto e passou a ser
       *    todo mundo vinculado ao APARELHO. O parágrafo acima já explica o efeito:
       *    mais gente na busca 1:N, impostor mais próximo sistematicamente mais
       *    perto, mesma folga valendo menos.
       * 2. **A face virou única e global**, uma foto por pessoa, onde antes cabiam
       *    até `MAX_DESCRITORES_POR_PESSOA` (5) do mesmo rosto. Com uma âncora só,
       *    a distância ao próprio rosto sobe — e é justamente ela que abre a folga
       *    contra o 2º colocado.
       *
       * O conserto de fundo dos dois é a QUALIDADE da âncora: uma foto ruim de
       * cadastro estreita a folga de quem a tem e empurra a pessoa para perto dos
       * vizinhos. É por isso que o autocadastro ganhou o "Atualizar minha foto" —
       * quem aparece trocado ou não reconhecido tem conserto sem passar pelo fiscal.
       *
       * Se ainda aparecer troca em campo com 0,20, o próximo passo NÃO é continuar
       * subindo (a 0,20 o recall já custa 1 em 6 tentativas): é olhar a foto de
       * cadastro das pessoas envolvidas.
       *
       * ⚠️ O conjunto que produziu esses números (LFW) é MUITO mais difícil que o
       * coletor real: fotos de anos diferentes, câmeras diferentes, pose livre.
       * No posto é a mesma câmera, a mesma luz e um cadastro recente. Trate a
       * tabela como o pior caso, não como a expectativa.
       */
      MARGEM_2O_LUGAR: 0.2,
      RAZAO_MAXIMA: 0.93,
      DIST_MAXIMA_1A1: 1.2,
      LIMITE_CONFLITO_GALERIA: 0.85,
      CADASTRO_DIST_COLISAO: 0.85,
    },
  },
  mobilefacenet: {
    versao: 101,
    dimensao: 192,
    limiares: {
      DIST_MAXIMA: 0.9,
      DIST_ACEITE_DIRETO: 0.78,
      MARGEM_2O_LUGAR: 0.1,
      RAZAO_MAXIMA: 0.9,
      DIST_MAXIMA_1A1: 1.0,
      LIMITE_CONFLITO_GALERIA: 0.85,
      CADASTRO_DIST_COLISAO: 0.85,
    },
  },
};

let motorAtivo: Motor = "arcface";

/** Versão do descritor do motor ATIVO. Muda quando o motor muda. */
export let VERSAO_DESCRITOR = PERFIS.arcface.versao;

/**
 * Limiares do motor ativo. Objeto MUTÁVEL de propósito: o `FaceMatcher` guarda a
 * referência, e `aplicarMotor` / `adotarTetoAdaptativo` reescrevem os campos.
 */
export const FaceLimiares = { ...PERFIS.arcface.limiares };

/** Teto de distância originalmente definido pelo perfil, antes da adaptação. */
let tetoBase = FaceLimiares.DIST_MAXIMA;

const aplicarMotor = (motor: Motor) => {
  motorAtivo = motor;
  const perfil = PERFIS[motor];
  VERSAO_DESCRITOR = perfil.versao;
  Object.assign(FaceLimiares, perfil.limiares);
  tetoBase = perfil.limiares.DIST_MAXIMA;
  console.info(
    `[FaceEngine] Motor: ${motor} (descritor v${perfil.versao}, ${perfil.dimensao}-d)`,
  );
};

/** Configuração da captura. */
export const FaceConfig = {
  /**
   * Quantos ciclos precisam concordar na MESMA pessoa para aceitar. Dois, sempre —
   * mesmo quando o primeiro é folgado. Num 1:N de milhares de identidades, um frame
   * isolado é evidência fina demais para lançar ponto no nome de alguém.
   */
  CICLOS_PARA_ACEITAR: 2,
  /**
   * Teto de ciclos por tentativa. Com ~350 ms por ciclo dá pouco mais de 2 s de
   * câmera. Existe para limitar quantas chances um impostor tem de tirar a foto
   * sortuda: a trava contra identidade errada é o limiar, mas tentativa infinita
   * transforma qualquer limiar em questão de tempo.
   */
  MAX_CICLOS: 6,
  /**
   * Distância máxima entre os embeddings de dois ciclos para serem considerados a
   * MESMA captura. Protege contra a troca de pessoa no meio da fila: dois frames
   * podem votar na mesma pessoa da galeria e ainda assim vir de rostos diferentes.
   * Custa um produto interno — não toca a galeria.
   */
  DIST_MAXIMA_ENTRE_CICLOS: 0.95,
  /**
   * Teto de descritores por pessoa no índice.
   *
   * Era 8. A medição de 30/08/2026 (coorte FIXA de 184 pessoas com 9+ fotos, para o
   * N ser a única coisa que muda entre as linhas) mostra onde a curva satura:
   *
   *   biometrias │ identifica │ ganho
   *       1      │   88,4%    │   —
   *       2      │   93,3%    │ +4,9 pp
   *       3      │   94,7%    │ +1,4 pp
   *       4      │   95,7%    │ +0,9 pp
   *       5      │   96,0%    │ +0,4 pp
   *       8      │   96,6%    │ +0,4 pp
   *
   * De 1 para 3 são 6,3 pontos; de 3 para 8, 1,9 pontos — e cada template a mais
   * custa memória e tempo de varredura no 1:N (com 6 mil pessoas, cada slot são 3 MB
   * e ~15 ms de busca). 5 fica um degrau acima da saturação e ainda deixa espaço
   * para a renovação: 1 âncora + 4 rodando.
   */
  MAX_DESCRITORES_POR_PESSOA: 5,
  /**
   * Folga mínima para uma identificação virar TEMPLATE novo da pessoa.
   *
   * Constante própria, e não `MARGEM_2O_LUGAR × 2`, de propósito. Os dois números
   * respondem a perguntas diferentes — "posso registrar o ponto?" e "posso gravar
   * este rosto como referência permanente?" — e amarrá-los faz um apertar o outro
   * em silêncio: subir a margem de aceite para barrar estranho desligaria o
   * aprendizado adaptativo junto, e ninguém notaria até o reconhecimento parar de
   * melhorar com o uso.
   *
   * O valor sai da medição de 30/08/2026: a folga típica de uma identificação
   * correta ficou perto de 0,29 (genuíno P50 0,894 contra impostor mais próximo
   * P01 1,18). Exigir 0,24 aceita a metade mais folgada dos acertos.
   */
  MARGEM_TEMPLATE_ADAPTATIVO: 0.24,
  /** Score mínimo do detector para uma foto servir de biometria. */
  CADASTRO_SCORE_MIN: 0.6,
  /** Proporção mínima do rosto em relação à largura da imagem, no cadastro. */
  CADASTRO_ROSTO_MIN: 0.2,
};

/**
 * ── Portas de qualidade ─────────────────────────────────────────────────────
 *
 * Rodam ANTES da inferência. Servem a dois propósitos ao mesmo tempo, e é por isso
 * que valem tanto: descartam o frame ruim sem gastar o modelo (velocidade) e evitam
 * que um embedding de rosto borrado/torto entre na decisão (precisão).
 *
 * Num coletor de parede o frame ruim é a REGRA — a pessoa chega andando, olha para o
 * lado, pisca. Sem portas, cada um desses vira uma comparação contra 6 mil pessoas
 * com um vetor que não descreve ninguém.
 */
export const FaceQualidade = {
  /** Largura do rosto sobre a largura do frame. Piso ABSOLUTO — abaixo disso o
   *  rosto tem poucos pixels reais e o recorte 112×112 é pura ampliação. */
  PROPORCAO_MINIMA: 0.14,
  /**
   * ── Faixa de enquadramento IDEAL ────────────────────────────────────────
   *
   * O alinhamento por 5 pontos já normaliza escala, rotação e translação: um rosto
   * a 50 cm e outro a 1,5 m viram o MESMO quadro 112×112. Então por que padronizar
   * a distância adiantaria alguma coisa?
   *
   * Porque sobram duas coisas que uma transformada 2-D não desfaz: **resolução**
   * (rosto longe tem menos pixel real e é ampliado) e **perspectiva** (de perto a
   * lente exagera o nariz e afina as orelhas; de longe achata o rosto). Isso é
   * geometria 3-D, e nenhum warp plano corrige.
   *
   * Medido em 30/08/2026 sobre 5.304 pares da mesma pessoa, agrupados pela razão de
   * tamanho do rosto entre as duas fotos:
   *
   *   razão de tamanho │ distância P50 │ acima do teto
   *   1,00–1,02×       │     0,864     │      6,8%
   *   1,05–1,08×       │     0,880     │      8,9%
   *   1,13–1,59×       │     0,915     │     15,0%
   *
   * Enquadramento parecido vale **0,087 de distância** e **corta pela metade** a
   * taxa de recusa. Numa margem de aceite de 0,16, isso é muito.
   *
   * ⚠️ A faixa NÃO é uma trava. Fora dela o frame continua sendo processado — só
   * ganha uma dica na tela. O ganho vem de o CADASTRO e a BATIDA acontecerem no
   * mesmo enquadramento, e isso se consegue pedindo, não bloqueando: bloquear
   * deixaria de fora quem é baixo demais para o tablet daquela parede.
   */
  PROPORCAO_IDEAL_MIN: 0.22,
  PROPORCAO_IDEAL_MAX: 0.45,
  /**
   * Inclinação lateral da cabeça, em graus — cabeça pendendo para o ombro.
   *
   * FOLGADO de propósito, e a razão é estrutural: o alinhamento por 5 pontos
   * REMOVE o roll exatamente (a transformada de similaridade tem a rotação entre
   * seus quatro graus de liberdade). Barrar rosto inclinado é apertar justamente
   * onde o pipeline já resolve. O limite existe só para o absurdo — detector
   * confuso, pessoa deitada — não para a cabecinha torta de quem olha para a
   * câmera. Ver `YAW_MAXIMO`, que é o que de fato não tem conserto.
   */
  ROLL_MAXIMO: 35,
  /**
   * Rotação horizontal (graus) — rosto virado de lado.
   *
   * Esta é a porta que importa. O alinhamento é uma transformada 2-D: ele não
   * desfaz rotação FORA do plano. Rosto de perfil produz landmarks projetados, o
   * ajuste sai deformado, e o embedding descreve um rosto que não existe.
   */
  YAW_MAXIMO: 28,
  /** Probabilidade mínima de olho aberto, quando o detector informa. */
  OLHO_ABERTO_MINIMO: 0.3,
  /**
   * Piso de nitidez (variância do laplaciano no recorte alinhado, normalizado).
   *
   * ⚠️ NÃO é um discriminador de qualidade — é um piso contra borrão catastrófico,
   * e só isso. A distinção veio de medição (646 rostos reais, 30/08/2026): dividindo
   * os pares genuínos em quintis de nitidez, a distância mediana ficou praticamente
   * constante (0,875 · 0,911 · 0,903 · 0,888 · 0,875) e a fração acima do limiar de
   * aceite não seguiu ordem nenhuma (7% · 9% · 7% · 0% · 9%). Ou seja: **nesta faixa
   * a nitidez não prevê acerto**.
   *
   * O valor anterior (0,0025) ficava em cima do P05 medido (0,0027) e reprovava 3,3%
   * dos rostos bons — custo real, benefício nenhum. O piso atual fica abaixo do
   * MENOR valor observado (0,0007), então não barra rosto legítimo: ele existe para
   * o caso que o conjunto de fotos não contém e o coletor de parede tem de sobra —
   * a pessoa que chega andando e o frame sai varrido.
   */
  NITIDEZ_MINIMA: 0.0006,
  /**
   * Faixa de luminância média aceitável, no espaço normalizado [−1, 1].
   *
   * O piso de −0,6 encostava no rosto mais escuro medido (−0,587). Um posto mal
   * iluminado à noite passaria disso e a porta começaria a recusar gente por causa
   * da lâmpada, não do rosto. −0,72 mantém a folga.
   */
  BRILHO_MINIMO: -0.72,
  BRILHO_MAXIMO: 0.88,
};

export type MotivoQualidade =
  | "rosto-pequeno"
  | "sem-landmarks"
  | "rosto-torto"
  | "olhos-fechados"
  | "borrado"
  | "iluminacao";

export type DeteccaoFace = {
  bounds: FaceBounds;
  imagemLargura: number;
  imagemAltura: number;
  /** Proporção da largura do rosto sobre a largura da imagem (0..1). */
  proporcao: number;
  rollAngle: number;
  yawAngle: number;
  olhoEsquerdoAberto: number | null;
  olhoDireitoAberto: number | null;
  sorriso: number | null;
  /** Id de rastreio do ML Kit — mesma pessoa em frames consecutivos. */
  faceID: number | null;
  /** O objeto cru do detector, para o alinhamento buscar os landmarks. */
  bruto: any;
};

/** Pixels do rosto decodificados UMA vez, compartilhados pelos três modelos. */
export type PatchRosto = {
  rgba: Uint8Array;
  largura: number;
  altura: number;
  /** Região da imagem original que virou este patch. */
  recorte: Retangulo;
  /** patch = (original − recorte) × fator */
  fator: number;
};

/** Onde o rosto está em relação à faixa ideal de enquadramento. */
export type Enquadramento = "longe" | "ideal" | "perto";

export type FrameAnalisado = {
  uri: string;
  deteccao: DeteccaoFace;
  patch: PatchRosto;
  /** Transformada patch → quadro canônico 112×112. */
  alinhamento: Similaridade;
  /** NCHW float32, `(v−127,5)/127,5`, pronto para o ArcFace. */
  tensorAlinhado: Float32Array;
  nitidez: number;
  brilho: number;
  /**
   * Distância da pessoa à câmera, traduzida em algo acionável. Não reprova o frame
   * — vira a dica na tela, e é o que faz cadastro e batida acontecerem no mesmo
   * enquadramento (ver FaceQualidade.PROPORCAO_IDEAL_MIN).
   */
  enquadramento: Enquadramento;
  qualidade: { ok: boolean; motivo?: MotivoQualidade };
};

/**
 * Lado do patch decodificado em JS.
 *
 * 288 porque o maior consumidor é a prova de vida, que quer 256 px COM a folga de
 * 40% em volta do rosto. Decodificar 288² em `jpeg-js` (JavaScript puro) custa
 * poucos milissegundos; decodificar o frame inteiro de 720p custaria centenas — e
 * era exatamente isso que a versão anterior fazia, três vezes por batida.
 */
const LADO_PATCH = 288;
/** Área do bounding box — usada para escolher o rosto DOMINANTE do frame. */
const area = (b: FaceBounds) => (b?.size?.width ?? 0) * (b?.size?.height ?? 0);

/**
 * Descritor já calculado de cada frame.
 *
 * O aceite pedia o descritor do melhor frame DE NOVO para o aprendizado adaptativo
 * — uma inferência inteira do ArcFace para um vetor que o laço já tinha na mão. O
 * ONNX é determinístico sobre o mesmo tensor, então o guardado é idêntico ao que
 * seria recalculado. `WeakMap`: some junto com o frame, sem limpeza manual.
 */
const descritoresPorFrame = new WeakMap<FrameAnalisado, Float32Array>();

/**
 * O patch do rosto em RGBA, pelo caminho RÁPIDO: recorte nativo direto em pixels
 * (modules/tirvu-imagem). `null` = use o caminho antigo.
 *
 * O antigo decodificava a foto, recortava, CODIFICAVA um JPEG, passava em base64 e
 * decodificava de novo em JS. O `jpeg-js` sozinho, medido sem JIT (como o Hermes
 * roda), custava ~185 ms por ciclo num desktop — num tablet de posto, meio segundo
 * a um segundo por ciclo. O nativo lê só a região do rosto e redimensiona com o
 * mesmo filtro do `expo-image-manipulator`, sem o JPEG de passagem.
 */
type PatchLido = { rgba: Uint8Array; largura: number; altura: number };

const patchNativo = async (
  uri: string,
  recorte: Retangulo,
): Promise<PatchLido | null> => {
  if (!TirvuImagem) return null;
  try {
    const pixels = await TirvuImagem.recortarRgba(
      uri,
      Math.round(recorte.x),
      Math.round(recorte.y),
      Math.round(recorte.largura),
      Math.round(recorte.altura),
      LADO_PATCH,
    );
    return pixels && pixels.length === LADO_PATCH * LADO_PATCH * 4
      ? { rgba: pixels, largura: LADO_PATCH, altura: LADO_PATCH }
      : null;
  } catch {
    return null;
  }
};

/**
 * O patch pelo caminho de REFERÊNCIA: `expo-image-manipulator` recorta e
 * redimensiona, um JPEG atravessa a fronteira em base64 e o `jpeg-js` decodifica.
 * Lento no Hermes, mas é o que existe no iOS e em build sem o módulo nativo, e é
 * a régua do recorte rápido.
 */
const patchPorJpeg = async (
  uri: string,
  recorte: Retangulo,
): Promise<PatchLido | null> => {
  try {
    const manipulado = await ImageManipulator.manipulateAsync(
      uri,
      [
        {
          crop: {
            originX: Math.round(recorte.x),
            originY: Math.round(recorte.y),
            width: Math.round(recorte.largura),
            height: Math.round(recorte.altura),
          },
        },
        { resize: { width: LADO_PATCH, height: LADO_PATCH } },
      ],
      {
        base64: true,
        // Qualidade alta: este JPEG existe só para atravessar a fronteira nativo→JS.
        // Artefato de compressão aqui vira ruído no embedding.
        compress: 0.95,
        format: ImageManipulator.SaveFormat.JPEG,
      },
    );
    if (!manipulado.base64) return null;
    const decodificado = jpeg.decode(base64ParaBytes(manipulado.base64), {
      useTArray: true,
    });
    return {
      rgba: decodificado.data,
      largura: decodificado.width,
      altura: decodificado.height,
    };
  } catch (e) {
    console.warn("[FaceEngine] Falha ao preparar o recorte:", e);
    return null;
  }
};

const base64ParaBytes = (base64: string): Uint8Array => {
  const binario = global.atob
    ? global.atob(base64)
    : Buffer.from(base64, "base64").toString("binary");
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return bytes;
};

/**
 * ── Suporte nativo ──────────────────────────────────────────────────────────
 *
 * O reconhecimento depende de DOIS módulos nativos que **não existem no Expo Go**:
 * `react-native-fast-tflite` (o embedding) e o detector de rosto — que é
 * `expo-face-detector` no Android e o Vision da Apple no iOS, ver
 * services/FaceDetectorCompat.ts. Ambos são carregados sob guarda, então a ausência
 * deles não derruba o app — mas silenciosamente ninguém seria reconhecido, e a tela
 * ficaria "procurando rosto" para sempre.
 *
 * Preencher isto no `aquecer()` deixa a limitação **explícita**: as telas mostram o
 * aviso certo em vez de simplesmente não funcionar.
 */
export type SuporteNativo = {
  /** ONNX Runtime + w600k_mbf carregaram (motor preferido). */
  arcface: boolean;
  /** `react-native-fast-tflite` carregou o mobilefacenet (rede de segurança). */
  tflite: boolean;
  /** O detector da plataforma respondeu (Vision no iOS, ML Kit no Android). */
  detector: boolean;
  /** Dá para identificar alguém de verdade. */
  reconhecimento: boolean;
  motor: Motor;
};

let suporte: SuporteNativo = {
  arcface: false,
  tflite: false,
  detector: false,
  reconhecimento: false,
  motor: "arcface",
};

/** Últimas medições de qualidade — alimentam o painel de diagnóstico. */
/** Trava do diagnóstico de landmarks: um log por sessão, não um por frame. */
let avisouLandmarks = false;

const diagnostico = {
  frames: 0,
  descartados: {} as Record<string, number>,
  /**
   * Motivo da ÚLTIMA reprovação de qualidade. Existe porque `analisarFrame` devolve
   * `null` para seis causas diferentes e quem chama só enxergava o null: no cadastro
   * isso virava sempre a mesma mensagem genérica ("qualidade baixa"), mandando o
   * fiscal procurar luz quando o problema era rosto torto ou olho fechado.
   */
  ultimoMotivo: null as MotivoQualidade | null,
  /**
   * Últimos ângulos e tamanho medidos pelo detector. Sem isto, "rosto torto" é uma
   * conclusão sem número: não dá para distinguir uma pessoa realmente inclinada de
   * um frame que chegou GIRADO (sensor cru sem rotação aplicada), que produz roll
   * perto de ±90° e a mesma mensagem.
   */
  ultimoRoll: 0,
  ultimoYaw: 0,
  ultimaProporcao: 0,
  nitidezUltima: 0,
  brilhoUltimo: 0,
  msUltimoCiclo: 0,
};

/**
 * ── Frame girado: por que o coletor funciona em tablet e não em celular ─────
 *
 * A captura no Android usa `skipProcessing: true`, que entrega o frame CRU do
 * sensor: rápido, sem recodificar. O preço é que a rotação do sensor não é
 * aplicada aos PIXELS — ela fica só na tag EXIF, e quem lê a imagem como matriz
 * de pixels (o detector, o ArcFace, a prova de vida) não olha EXIF.
 *
 * Num tablet de parede, em paisagem, o sensor já entrega os pixels em pé e o
 * problema não aparece. Num CELULAR em retrato o sensor está montado a 90° e o
 * rosto chega DEITADO nos pixels.
 *
 * ⚠️ O sintoma não é "rosto torto", e foi isso que despistou o diagnóstico. Os
 * dois lados do pipeline leem o MESMO arquivo por caminhos diferentes:
 *
 *   ML Kit (detector) ....... lê pelo Android e HONRA o EXIF → rosto em pé,
 *                             roll normal, nenhuma porta de qualidade reprova.
 *   `jpeg-js` (este arquivo) . decodifica os pixels crus e IGNORA o EXIF → o
 *                             recorte que vai para o ArcFace e para a prova de
 *                             vida sai deitado.
 *
 * O descritor então descreve outra coisa (ninguém é reconhecido) e o anti-spoof
 * pontua alto sobre um rosto de lado — que é exatamente o "identidade não
 * verificada" relatado em celular, sem nenhum aviso de enquadramento antes.
 *
 * Como o roll chega BOM, não há sinal para uma correção adaptativa: a saída é
 * determinística. A rotação passa a ser aplicada aos PIXELS na captura, e todos
 * os consumidores — detector, alinhamento, ArcFace, anti-spoof, expressão —
 * voltam a olhar para a mesma imagem.
 *
 * O custo é uma recodificação por captura, que o tablet passa a pagar sem
 * precisar. É um preço em milissegundos contra um aparelho que simplesmente não
 * funciona — e vale o mesmo argumento de sempre: no coletor, correção antes de
 * velocidade.
 */

export const FaceEngine = {
  /**
   * Opções do `takePictureAsync`, iguais para quem reconhece e para quem cadastra.
   *
   * Centralizado aqui porque a regra de ORIENTAÇÃO é do motor, não da tela, e
   * porque as duas precisam capturar do mesmo jeito: uma âncora gravada com o
   * rosto deitado estraga o reconhecimento daquela pessoa em todos os coletores,
   * não só naquele onde ela se cadastrou.
   *
   * `qualidade` fica por conta de quem chama — é a única coisa que legitimamente
   * difere. O reconhecimento descarta o frame logo depois de extrair o descritor;
   * o cadastro grava a foto no banco e ela é a referência de todo mundo, então
   * comprime menos.
   */
  opcoesCaptura: (qualidade = 0.6): Record<string, unknown> => ({
    quality: qualidade,
    // SEM `skipProcessing` nas duas plataformas — ver o bloco acima.
    // No Android ele entregava o frame cru do sensor, com a rotação só no EXIF;
    // no iOS ele já era evitado por devolver orientação inconsistente. Omitir
    // aqui é o que garante que detector e modelos leiam a MESMA imagem.
  }),

  /**
   * Pré-carrega modelos e detector (chamar na abertura, não na hora da batida) e
   * devolve o que este aparelho realmente suporta.
   */
  aquecer: async (): Promise<SuporteNativo> => {
    const [arcface, tflite, detector] = await Promise.all([
      FaceArcFace.aquecer().catch(() => false),
      FaceRecognition.isAvailable().catch(() => false),
      detectorDisponivel(),
      FaceAntiSpoof.warmup().catch(() => {}),
      FaceExpression.warmup().catch(() => {}),
    ]);

    // ArcFace manda quando existe. O MobileFaceNet só assume se o ONNX não subiu —
    // e aí o app inteiro passa a operar no espaço antigo, coerentemente: outra
    // versão de descritor, outro limiar, cache próprio.
    aplicarMotor(arcface ? "arcface" : "mobilefacenet");

    suporte = {
      arcface,
      tflite,
      detector,
      reconhecimento: (arcface || tflite) && detector,
      motor: motorAtivo,
    };

    if (!suporte.reconhecimento) {
      console.warn(
        `[FaceEngine] Reconhecimento indisponível (arcface=${arcface}, tflite=${tflite}, detector=${detector}). ` +
          "É o esperado no Expo Go; o coletor precisa de um dev build.",
      );
    } else if (!arcface) {
      console.warn(
        "[FaceEngine] ONNX Runtime indisponível — operando no motor de reserva " +
          `(MobileFaceNet 192-d). Motivo: ${FaceArcFace.motivoIndisponivel()}. ` +
          "Nesse modo os descritores do banco NÃO servem e a galeria volta a ser " +
          "reconstruída a partir das fotos.",
      );
    }

    // Atualização do modelo: nunca bloqueia a abertura, e só entra em uso no
    // próximo início. Ver FaceArcFace.atualizarPeloHost.
    if (arcface) {
      FaceArcFace.registrarAssinaturaInicial()
        .then(() => FaceArcFace.atualizarPeloHost())
        .catch(() => {});
    }

    return suporte;
  },

  /** O que este ambiente suporta. Só é confiável depois do `aquecer()`. */
  suporteNativo: (): SuporteNativo => suporte,

  motor: (): Motor => motorAtivo,

  dimensao: (): number => PERFIS[motorAtivo].dimensao,

  diagnostico: () => ({ ...diagnostico, descartados: { ...diagnostico.descartados } }),

  /**
   * Aperta o teto de distância com base na separação MEDIDA da galeria.
   *
   * Os limiares do perfil vieram de um posto com dezenas de pessoas. Com milhares,
   * o 1º colocado impostor fica sistematicamente mais perto — é estatística de
   * extremos, não defeito do modelo: quanto mais sorteios, menor o mínimo. Em vez de
   * chutar um teto mais duro, usa-se o que a própria galeria mostrou (`interP1`, o
   * 1º percentil das distâncias entre pessoas DIFERENTES) com uma folga.
   *
   * Só APERTA, nunca afrouxa: uma galeria bem separada não vira licença para aceitar
   * mais longe do que o perfil permite.
   */
  adotarTetoAdaptativo: (
    /** 5º percentil da distância até o impostor mais próximo. */
    interP5: number | null | undefined,
    /** 90º percentil da distância entre fotos da MESMA pessoa. */
    intraP90: number | null | undefined,
  ) => {
    if (!interP5 || !Number.isFinite(interP5)) {
      FaceLimiares.DIST_MAXIMA = tetoBase;
      return;
    }

    // ⚠️ Duas escolhas aqui existem para o adaptativo não virar um tiro no pé.
    //
    // 1. **P5, não P1.** Medido em 30/08/2026 sobre uma galeria de 5.247 pessoas: o
    //    P1 do impostor mais próximo (0,874) era puxado por meia dúzia de pares que
    //    eram a MESMA pessoa cadastrada duas vezes. Usar o P1 levava o teto para
    //    0,824 — abaixo da mediana das fotos da mesma pessoa (0,884). Ou seja: meia
    //    dúzia de cadastros duplicados faria o posto inteiro parar de reconhecer.
    //
    // 2. **Piso no `intraP90`.** O teto nunca desce abaixo da distância que 90% dos
    //    pares legítimos precisam. Quando a conta pede menos que isso, o problema
    //    não é o limiar — é a galeria: existem pessoas diferentes tão parecidas
    //    quanto as fotos de uma mesma pessoa, e nenhum número resolve. Nesse caso o
    //    certo é manter o coletor funcionando e GRITAR (é o alarme de
    //    "SEPARAÇÃO INSUFICIENTE" da calibração), não estrangular o posto em
    //    silêncio.
    const piso = Math.max(0.7, intraP90 && Number.isFinite(intraP90) ? intraP90 : 0.7);
    const sugerido = Math.max(piso, interP5 - 0.05);
    const novo = Math.min(tetoBase, sugerido);

    if (Math.abs(novo - FaceLimiares.DIST_MAXIMA) > 1e-6) {
      console.info(
        `[FaceEngine] Teto de distância ajustado para ${novo.toFixed(3)} ` +
          `(base ${tetoBase.toFixed(3)}, interP5 ${interP5.toFixed(3)}, ` +
          `piso ${piso.toFixed(3)}).`,
      );
    }
    if (interP5 - 0.05 < piso) {
      console.warn(
        `[FaceEngine] A galeria pediria um teto de ${(interP5 - 0.05).toFixed(3)}, ` +
          `abaixo do piso de ${piso.toFixed(3)}. Não foi aplicado: apertar até aí ` +
          `faria o posto parar de reconhecer gente legítima sem resolver a ` +
          `sobreposição. O que resolve é limpar os cadastros conflitantes ` +
          `(ver a lista de conflitos da calibração).`,
      );
    }
    FaceLimiares.DIST_MAXIMA = novo;
  },

  /**
   * Detecta o rosto DOMINANTE (maior área) de uma imagem, com landmarks e ângulos.
   *
   * Só o maior importa: num coletor de parede sempre há gente atrás na fila, e pegar
   * "o primeiro rosto da lista" faria a batida sair no nome de quem estava passando
   * ao fundo.
   *
   * `landmarks` e `classifications` ligados é mudança em relação à versão anterior,
   * que pedia `none` nos dois. Sem landmarks não há alinhamento — e o alinhamento é
   * o que faz o embedding descrever o rosto em vez do enquadramento.
   */
  detectar: async (uri: string): Promise<DeteccaoFace | null> => {
    try {
      // Detector por plataforma: ML Kit no Android, Vision da Apple no iOS.
      // Ver services/FaceDetectorCompat.ts.
      //
      // ⚠️ A camada precisa devolver os LANDMARKS. O alinhamento por 5 pontos
      // depende deles (`FaceAlign.cincoPontos`), e sem alinhamento não existe
      // descritor — não um pior, um de outra coisa. A versão original do compat
      // pedia `detectLandmarks: none`, herdado do pipeline anterior, que não
      // alinhava.
      const resultado = await detectarRostos(uri);

      const faces = resultado?.faces ?? [];
      if (!faces.length) return null;

      const dominante = faces.reduce((melhor: any, atual: any) =>
        area(atual?.bounds) > area(melhor?.bounds) ? atual : melhor,
      );
      const bounds: FaceBounds | null = dominante?.bounds ?? null;
      if (!bounds) return null;

      const imagemLargura = Number(resultado.image?.width) || 0;
      const imagemAltura = Number(resultado.image?.height) || 0;

      const num = (v: any): number | null =>
        typeof v === "number" && Number.isFinite(v) ? v : null;

      /**
       * Ângulo em (−180, 180].
       *
       * ⚠️ O detector deste aparelho devolve o roll em **0..360**, não no
       * −180..180 que a documentação do ML Kit descreve. Medido em 30/08/2026 num
       * Galaxy S22 (Android 16): cabeça reta reportava `roll=359.6°`.
       *
       * Sem normalizar, a porta `Math.abs(roll) > ROLL_MAXIMO` reprovava
       * **todo rosto reto** (359,6 > 35) e só deixava passar quem estivesse de
       * fato inclinado entre 0° e 35°. E como a porta é a mesma do reconhecimento,
       * o coletor recusaria o posto inteiro — em silêncio, com a mensagem
       * "rosto inclinado" para quem estava olhando reto para a câmera.
       *
       * Normalizado AQUI, na fronteira, e não em cada consumidor: quem usa
       * `DeteccaoFace` não deve precisar saber da convenção do fabricante.
       */
      const angulo = (v: any): number | null => {
        const n = num(v);
        if (n === null) return null;
        const m = ((n % 360) + 360) % 360; // 0..360, inclusive para negativos
        return m > 180 ? m - 360 : m;
      };

      return {
        bounds,
        imagemLargura,
        imagemAltura,
        proporcao: imagemLargura ? (bounds.size?.width ?? 0) / imagemLargura : 0,
        rollAngle: angulo(dominante?.rollAngle) ?? 0,
        yawAngle: angulo(dominante?.yawAngle) ?? 0,
        olhoEsquerdoAberto: num(dominante?.leftEyeOpenProbability),
        olhoDireitoAberto: num(dominante?.rightEyeOpenProbability),
        sorriso: num(dominante?.smilingProbability),
        faceID: num(dominante?.faceID),
        bruto: dominante,
      };
    } catch (e) {
      console.warn("[FaceEngine] Falha na detecção:", e);
      return null;
    }
  },

  /**
   * O passo caro, feito UMA vez: detecta, recorta o mínimo necessário, decodifica e
   * alinha. Devolve o frame pronto para os três modelos.
   *
   * A ordem importa. O recorte é calculado A PARTIR do alinhamento (mapeando os
   * cantos do quadro canônico de volta para a foto), não de um palpite tipo "a caixa
   * do rosto vezes dois": assim o JPEG que vai para o decodificador em JS é o menor
   * que ainda contém tudo que os modelos precisam ver.
   */
  analisarFrame: async (
    uri: string,
    deteccaoConhecida?: DeteccaoFace | null,
  ): Promise<FrameAnalisado | null> => {
    const t0 = Date.now();
    const deteccao =
      deteccaoConhecida !== undefined
        ? deteccaoConhecida
        : await FaceEngine.detectar(uri);
    if (!deteccao) return null;

    diagnostico.frames++;
    diagnostico.ultimoRoll = deteccao.rollAngle;
    diagnostico.ultimoYaw = deteccao.yawAngle;
    diagnostico.ultimaProporcao = deteccao.proporcao;
    const reprovar = (motivo: MotivoQualidade) => {
      diagnostico.descartados[motivo] = (diagnostico.descartados[motivo] ?? 0) + 1;
      diagnostico.ultimoMotivo = motivo;
    };

    // ── Portas que não dependem dos pixels (custam zero) ────────────────────
    if (deteccao.proporcao < FaceQualidade.PROPORCAO_MINIMA) {
      reprovar("rosto-pequeno");
      return null;
    }
    if (
      Math.abs(deteccao.rollAngle) > FaceQualidade.ROLL_MAXIMO ||
      Math.abs(deteccao.yawAngle) > FaceQualidade.YAW_MAXIMO
    ) {
      reprovar("rosto-torto");
      return null;
    }

    const pontos = FaceAlign.cincoPontos(deteccao.bruto);
    if (!pontos) {
      reprovar("sem-landmarks");
      // Diagnóstico UMA vez por sessão: sem os 5 pontos não existe alinhamento e
      // portanto não existe descritor — é uma parede, não uma porta apertada. E o
      // motivo mais provável não é a pessoa estar de boné: é o detector devolver os
      // pontos com OUTROS NOMES de campo (a versão do `expo-face-detector` mudou, ou
      // o aparelho não popula `*Position`). Imprimir o objeto cru é a única forma de
      // saber, e é barato porque só acontece na primeira falha.
      if (!avisouLandmarks) {
        avisouLandmarks = true;
        const bruto: any = deteccao.bruto ?? {};
        console.warn(
          "[FaceEngine] sem-landmarks · campos do detector: " +
            JSON.stringify(Object.keys(bruto)) +
            " · amostra: " +
            JSON.stringify(bruto).slice(0, 700),
        );
      }
      return null;
    }

    // O par vem casado do `cincoPontos`: quando o nariz falta (iOS/Vision), os
    // dois lados encolhem juntos. Emparelhar aqui com a referência inteira faria
    // 4 origens contra 5 destinos e a transformada devolveria null.
    const transformadaOriginal = FaceAlign.transformada(
      pontos.origem,
      pontos.destino,
    );
    if (!transformadaOriginal) {
      reprovar("sem-landmarks");
      return null;
    }

    // ── Recorte mínimo que serve a TODOS os modelos ─────────────────────────
    const janelaAlinhada = FaceAlign.janelaNaOrigem(
      transformadaOriginal,
      FaceAlign.TAMANHO,
    );
    // A prova de vida quer a caixa do rosto com 40% de folga (bordas de tela, moiré).
    const janelaVivacidade = FaceAlign.dilatar(
      {
        x: deteccao.bounds.origin.x,
        y: deteccao.bounds.origin.y,
        largura: deteccao.bounds.size.width,
        altura: deteccao.bounds.size.height,
      },
      0.4,
    );
    const recorte = FaceAlign.quadradoDentro(
      FaceAlign.unir(janelaAlinhada, janelaVivacidade),
      deteccao.imagemLargura || 1,
      deteccao.imagemAltura || 1,
    );
    if (!recorte) return null;

    // O rápido (nativo) primeiro; o de referência quando ele não serve.
    const patchLido =
      (await patchNativo(uri, recorte)) ?? (await patchPorJpeg(uri, recorte));
    if (!patchLido) return null;
    const { rgba: patchRgba, largura: patchLargura, altura: patchAltura } = patchLido;

    const fator = LADO_PATCH / recorte.largura;
    const alinhamento = FaceAlign.comporComRecorte(
      transformadaOriginal,
      recorte.x,
      recorte.y,
      fator,
    );

    const tensorAlinhado = FaceAlign.warp(
      patchRgba,
      patchLargura,
      patchAltura,
      alinhamento,
      { tamanho: FaceAlign.TAMANHO, layout: "nchw" },
    );

    // ── Portas que dependem dos pixels, medidas no quadro CANÔNICO ──────────
    const nitidez = FaceAlign.nitidez(tensorAlinhado, FaceAlign.TAMANHO, "nchw");
    let soma = 0;
    for (let i = 0; i < tensorAlinhado.length; i++) soma += tensorAlinhado[i];
    const brilho = soma / tensorAlinhado.length;

    diagnostico.ultimoMotivo = null;
    diagnostico.nitidezUltima = nitidez;
    diagnostico.brilhoUltimo = brilho;
    diagnostico.msUltimoCiclo = Date.now() - t0;

    let qualidade: FrameAnalisado["qualidade"] = { ok: true };
    const olhos = [deteccao.olhoEsquerdoAberto, deteccao.olhoDireitoAberto].filter(
      (v): v is number => v != null,
    );
    if (
      olhos.length === 2 &&
      olhos.every((v) => v < FaceQualidade.OLHO_ABERTO_MINIMO)
    ) {
      qualidade = { ok: false, motivo: "olhos-fechados" };
    } else if (nitidez < FaceQualidade.NITIDEZ_MINIMA) {
      qualidade = { ok: false, motivo: "borrado" };
    } else if (
      brilho < FaceQualidade.BRILHO_MINIMO ||
      brilho > FaceQualidade.BRILHO_MAXIMO
    ) {
      qualidade = { ok: false, motivo: "iluminacao" };
    }
    if (!qualidade.ok && qualidade.motivo) reprovar(qualidade.motivo);

    const enquadramento: Enquadramento =
      deteccao.proporcao < FaceQualidade.PROPORCAO_IDEAL_MIN
        ? "longe"
        : deteccao.proporcao > FaceQualidade.PROPORCAO_IDEAL_MAX
          ? "perto"
          : "ideal";

    return {
      uri,
      deteccao,
      enquadramento,
      patch: {
        rgba: patchRgba,
        largura: patchLargura,
        altura: patchAltura,
        recorte,
        fator,
      },
      alinhamento,
      tensorAlinhado,
      nitidez,
      brilho,
      qualidade,
    };
  },

  /** Descritor do frame já analisado. É a única porta de geração de embedding. */
  descritorDoFrame: async (
    frame: FrameAnalisado,
  ): Promise<Float32Array | null> => {
    const guardado = descritoresPorFrame.get(frame);
    if (guardado) return guardado;

    let descritor: Float32Array | null;
    if (motorAtivo === "arcface") {
      descritor = await FaceArcFace.descritor(frame.tensorAlinhado);
    } else {
      // Reserva: o MobileFaceNet quer NHWC. O recorte alinhado é o mesmo — alinhar
      // ajuda ele tanto quanto ajuda o ArcFace, só o layout muda.
      const nhwc = FaceAlign.warp(
        frame.patch.rgba,
        frame.patch.largura,
        frame.patch.altura,
        frame.alinhamento,
        { tamanho: FaceAlign.TAMANHO, layout: "nhwc" },
      );
      descritor = await FaceRecognition.embeddingDeTensor(nhwc);
    }

    if (descritor) descritoresPorFrame.set(frame, descritor);
    return descritor;
  },

  /**
   * Prova de vida (anti-spoofing), a partir do patch já decodificado.
   *
   * Num coletor COMPARTILHADO isso não é luxo: o ataque óbvio é apontar a foto de um
   * colega para a câmera, e o 1:N daria match com folga — a foto do cadastro é
   * justamente o que a galeria conhece melhor.
   *
   * FAIL-OPEN por decisão: se o modelo não estiver disponível ou estourar, devolve
   * `real: true`. Bloquear a batida do posto inteiro porque um `.tflite` não carregou
   * é estrago maior do que o ataque que ele evita — e o `indisponivel` fica no
   * retorno para quem quiser endurecer isso depois.
   */
  vivacidadeDoFrame: async (
    frame: FrameAnalisado,
  ): Promise<{ real: boolean; score: number; indisponivel: boolean }> => {
    try {
      // A caixa do rosto com 40% de folga, agora em coordenadas do patch.
      const b = frame.deteccao.bounds;
      const noPatch: Retangulo = FaceAlign.dilatar(
        {
          x: (b.origin.x - frame.patch.recorte.x) * frame.patch.fator,
          y: (b.origin.y - frame.patch.recorte.y) * frame.patch.fator,
          largura: b.size.width * frame.patch.fator,
          altura: b.size.height * frame.patch.fator,
        },
        0.4,
      );
      const tensor = FaceAlign.warp(
        frame.patch.rgba,
        frame.patch.largura,
        frame.patch.altura,
        FaceAlign.transformadaDeRetangulo(noPatch, 256),
        { tamanho: 256, layout: "nhwc", subtrair: 0, dividir: 255 },
      );
      const r = await FaceAntiSpoof.avaliarTensor(tensor);
      return { ...r, indisponivel: false };
    } catch (e) {
      console.warn("[FaceEngine] Anti-spoof indisponível:", e);
      return { real: true, score: 0, indisponivel: true };
    }
  },

  /** Classifica a expressão — vai no campo `expressao` da batida. */
  expressaoDoFrame: async (frame: FrameAnalisado): Promise<string> => {
    try {
      const b = frame.deteccao.bounds;
      const noPatch: Retangulo = FaceAlign.dilatar(
        {
          x: (b.origin.x - frame.patch.recorte.x) * frame.patch.fator,
          y: (b.origin.y - frame.patch.recorte.y) * frame.patch.fator,
          largura: b.size.width * frame.patch.fator,
          altura: b.size.height * frame.patch.fator,
        },
        0.1,
      );
      const tensor = FaceAlign.warp(
        frame.patch.rgba,
        frame.patch.largura,
        frame.patch.altura,
        FaceAlign.transformadaDeRetangulo(noPatch, 48),
        { tamanho: 48, cinza: true, subtrair: 0, dividir: 255 },
      );
      const r = await FaceExpression.classificarTensor(tensor);
      if (r) return r;
    } catch {
      /* cai no heurístico abaixo */
    }
    // Sem modelo, o detector já entrega a probabilidade de sorriso — é pouco, mas é
    // melhor que carimbar "padrão" em todo mundo que estava sorrindo.
    const s = frame.deteccao.sorriso;
    return s != null && s > 0.7 ? "feliz" : "padrão";
  },

  /**
   * Caminho de conveniência para imagens em disco (fotos da galeria, cadastro).
   * Não usar no laço de reconhecimento: lá o frame é analisado uma vez e reaproveitado.
   */
  descritorDeArquivo: async (
    uri: string,
    /**
     * Detecção já feita para ESTA imagem. Passar aqui evita rodar o detector duas
     * vezes no mesmo arquivo — no cadastro, onde a foto já foi validada na prévia,
     * é uma passagem inteira do ML Kit economizada.
     */
    deteccaoConhecida?: DeteccaoFace | null,
  ): Promise<{ descritor: Float32Array; frame: FrameAnalisado } | null> => {
    // `|| undefined` e não `?? undefined`: um `null` aqui significa "o chamador não
    // tem detecção", não "esta imagem não tem rosto". Repassar o null faria o
    // analisarFrame desistir sem nem rodar o detector.
    const frame = await FaceEngine.analisarFrame(uri, deteccaoConhecida || undefined);
    if (!frame) return null;
    const descritor = await FaceEngine.descritorDoFrame(frame);
    return descritor ? { descritor, frame } : null;
  },

  /** Gera o descritor de uma imagem recebida em base64. */
  descritorDeBase64: async (
    base64: string,
  ): Promise<{ descritor: Float32Array; frame: FrameAnalisado } | null> => {
    if (!base64 || base64.length < 100) return null;
    // Aceita data URI ou base64 cru: quem chama pode vir de qualquer um dos dois
    // caminhos, e `writeAsStringAsync` só entende o cru.
    const cru = base64.startsWith("data:")
      ? base64.slice(base64.indexOf(",") + 1)
      : base64;
    const tempUri = `${(FileSystem as any).cacheDirectory}face_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 8)}.jpg`;
    try {
      await FileSystem.writeAsStringAsync(tempUri, cru, {
        encoding: "base64" as any,
      });
      return await FaceEngine.descritorDeArquivo(tempUri);
    } catch (e) {
      console.warn("[FaceEngine] Falha ao materializar a foto:", e);
      return null;
    } finally {
      FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
    }
  },

  /**
   * JPEG reduzido, como **data URI** (`data:image/jpeg;base64,…`).
   *
   * ⚠️ O prefixo NÃO é enfeite: é o formato que o tab web envia, e o web é a
   * referência de interoperabilidade deste projeto. Lá a foto sai de
   * `canvas.toDataURL("image/jpeg", q)`, que já devolve o data URI completo; aqui
   * o `expo-image-manipulator` devolve o base64 CRU, sem prefixo.
   *
   * Enquanto o app mandava cru, a mesma biometria ficava gravada num formato
   * diferente do que o web grava — e no painel do TirvuAdm as miniaturas das fotos
   * cadastradas pelo coletor apareciam quebradas (30/08/2026). Um data URI também
   * é o que o `<Image source={{ uri }}>` do React Native aceita direto, então o
   * mesmo valor serve para exibir sem conversão.
   */
  paraJpegBase64: async (
    uri: string,
    largura = 500,
    qualidade = 0.7,
  ): Promise<string | null> => {
    try {
      const resultado = await ImageManipulator.manipulateAsync(
        uri,
        [{ resize: { width: largura } }],
        {
          base64: true,
          compress: qualidade,
          format: ImageManipulator.SaveFormat.JPEG,
        },
      );
      if (!resultado.base64) return null;
      // Idempotente: se um dia o manipulador passar a devolver com prefixo, não
      // duplica.
      return resultado.base64.startsWith("data:")
        ? resultado.base64
        : `data:image/jpeg;base64,${resultado.base64}`;
    } catch (e) {
      console.warn("[FaceEngine] Falha ao converter para JPEG:", e);
      return null;
    }
  },

  // ── Serialização ──────────────────────────────────────────────────────────
  /**
   * `"v<versao>:<f1,f2,...>"` — **o mesmo formato do tab web**, `v` inicial incluído.
   * É esse detalhe que faz o descritor gravado aqui ser lido lá, e vice-versa.
   */
  serializar: (descritor: Float32Array | number[]): string =>
    `v${VERSAO_DESCRITOR}:${Array.from(descritor)
      .map((n) => n.toFixed(6))
      .join(",")}`,

  /**
   * Lê o formato acima. Devolve `null` quando a versão NÃO é a do motor ativo — é o
   * que impede comparar um descritor do face-api (v3) ou do motor de reserva (v101)
   * com um embedding ArcFace, o que produziria distâncias sem significado.
   *
   * Aceita o formato do web (`v10:`) e, por tolerância, o numérico puro (`10:`) que
   * a primeira versão deste app gravava.
   */
  desserializar: (valor?: string | null): Float32Array | null => {
    const texto = String(valor ?? "").trim();
    if (!texto) return null;
    const sep = texto.indexOf(":");
    if (sep < 1) return null;

    const cabecalho = texto.slice(0, sep);
    const versao = Number(
      cabecalho.charAt(0) === "v" || cabecalho.charAt(0) === "V"
        ? cabecalho.slice(1)
        : cabecalho,
    );
    if (versao !== VERSAO_DESCRITOR) return null;

    const partes = texto.slice(sep + 1).split(",");
    if (partes.length !== PERFIS[motorAtivo].dimensao) return null;

    const saida = new Float32Array(partes.length);
    for (let i = 0; i < partes.length; i++) {
      const n = Number(partes[i]);
      if (!Number.isFinite(n)) return null;
      saida[i] = n;
    }
    return saida;
  },

  // ── Métrica ───────────────────────────────────────────────────────────────
  /**
   * Distância euclidiana entre dois embeddings L2-normalizados. Monotonicamente
   * equivalente ao cosseno: `d² = 2 − 2·cos`. O laço quente do 1:N não passa por
   * aqui — ele vive em `FaceIndice`, sobre memória contígua.
   */
  distancia: (a: Float32Array | number[], b: Float32Array | number[]): number => {
    if (!a || !b || a.length !== b.length) return Number.POSITIVE_INFINITY;
    let soma = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - b[i];
      soma += d * d;
    }
    return Math.sqrt(soma);
  },
};
