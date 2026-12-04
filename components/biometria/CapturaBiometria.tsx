import {
  FaceEngine,
  FaceLimiares,
  type DeteccaoFace,
  type FrameAnalisado,
  type MotivoQualidade,
} from "@/services/FaceEngine";
import {
  FaceGaleria,
  type ColaboradorCadastro,
} from "@/services/FaceGaleria";
import { FaceMatcher } from "@/services/FaceMatcher";
import { Theme } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { CameraView } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { T, TC, TM } from "@/utils/i18n";

/**
 * Cadastro de biometria em dois passos: **escolher a pessoa** e **capturar o rosto**.
 *
 * Desenhado para cadastrar uma FILA de gente: ao salvar, volta direto para a lista
 * de nomes com a busca limpa, pronto para o próximo. Quem cadastra não precisa
 * fechar e reabrir nada.
 *
 * A captura é AUTOMÁTICA e por acúmulo, como no reconhecimento: a câmera fica
 * rodando, os frames que passam nas portas de qualidade vão sendo guardados, e no
 * fim vence o de maior nitidez. Não há botão de disparo.
 *
 * Era manual e de disparo único até 30/08/2026. O problema não era a espera: era
 * exigir que UMA foto passasse por todas as portas ao mesmo tempo (tamanho do
 * rosto, inclinação, nitidez, luz e os 5 pontos do ML Kit). Quando qualquer uma
 * falhava, o fiscal via "não foi possível ler o rosto" — sem saber qual — e
 * tentava de novo às cegas. Acumulando, basta que ALGUM instante seja bom.
 */

/**
 * Quantos frames BONS o cadastro junta antes de escolher um.
 */
const FRAMES_CADASTRO = 3;

/** Teto de tentativas: ~15 s a 220 ms. Passado isso, a tela explica o motivo real. */
const MAX_CICLOS = 70;

/** Intervalo entre capturas. */
const INTERVALO_CICLO_MS = 220;

/**
 * Tradução das portas de qualidade para o que precisa mudar AGORA.
 *
 * Vale para as portas DURAS também (`rosto-torto`, `rosto-pequeno`,
 * `sem-landmarks`), que fazem o `analisarFrame` devolver null: sem isto todas
 * caíam num "enquadre o rosto no círculo" que não resolvia nenhuma delas.
 */
const DICA_QUALIDADE: Record<string, string> = {
  "olhos-fechados": TC("Abra os olhos e olhe para a câmera"),
  borrado: TC("Segure firme por um instante"),
  iluminacao: TC("Procure um lugar com luz mais uniforme"),
  "rosto-torto": TC("Olhe reto para a câmera, sem inclinar a cabeça"),
  "rosto-pequeno": TC("Aproxime-se da câmera"),
  "sem-landmarks": TC("Tire boné, óculos escuros ou máscara"),
};

/**
 * Mensagem de desistência, nomeando a causa REAL vinda do motor.
 *
 * O texto genérico anterior ("a foto ficou com qualidade baixa, procure um lugar
 * mais iluminado") mandava caçar iluminação em quatro dos seis casos possíveis.
 */
const MENSAGEM_FALHA = (
  motivo: MotivoQualidade | null,
): { titulo: string; texto: string } => {
  switch (motivo) {
    case "rosto-torto":
      return {
        titulo: T("Rosto inclinado"),
        texto:
          T("Olhe reto para a câmera, sem virar nem inclinar a cabeça."),
      };
    case "sem-landmarks":
      return {
        titulo: T("Rosto parcialmente encoberto"),
        texto:
          T("Não foi possível localizar olhos, nariz e boca. Tire boné, óculos escuros ou máscara e tente de novo."),
      };
    case "rosto-pequeno":
      return {
        titulo: T("Rosto muito distante"),
        texto: T("Aproxime-se até o rosto preencher boa parte do círculo."),
      };
    case "olhos-fechados":
      return {
        titulo: T("Olhos fechados"),
        texto:
          T("Todas as capturas pegaram os olhos fechados. Olhe para a câmera e tente de novo."),
      };
    case "borrado":
      return {
        titulo: T("Imagem tremida"),
        texto:
          T("Apoie o aparelho ou segure firme: as capturas saíram borradas demais para virar biometria."),
      };
    case "iluminacao":
      return {
        titulo: T("Iluminação ruim"),
        texto:
          T("Muito escuro ou muito claro. Procure um lugar com luz uniforme, sem contraluz."),
      };
    default:
      return {
        titulo: T("Não foi possível ler o rosto"),
        texto:
          T("Nenhuma captura serviu como biometria. Verifique o enquadramento e a luz, e tente de novo."),
      };
  }
};

type Fase = "pessoa" | "camera" | "salvando";

type Aviso = {
  tipo: "erro" | "colisao";
  titulo: string;
  texto: string;
  /**
   * Preenchido na colisão: confirma e cadastra assim mesmo. SÓ com login de
   * fiscal — ver `semFiscal`.
   */
  aoConfirmar?: () => void;
};

/**
 * Texto da recusa da troca de foto sem fiscal, pelo motivo do 1:1.
 *
 * Dois casos que pedem ações diferentes: não haver foto conferida AQUI para
 * comparar (não adianta tentar de novo) e o rosto não conferir (a própria pessoa
 * pode tentar com luz melhor; um impostor não passa por mais que tente).
 *
 * O caminho indicado é o que EXISTE: a troca da foto de quem já tem face é feita
 * pelo TirvuAdm. Mandar "procurar o fiscal" era um beco sem saída — no painel do
 * coletor o fiscal cadastra, mas não troca face (cadastrar quem já tem face só
 * cria o vínculo, e o servidor descarta a foto nova).
 */
const MENSAGEM_1A1 = (motivo?: string): { titulo: string; texto: string } =>
  motivo === "sem-ancora" || motivo === "fora-do-coletor"
    ? {
        titulo: T("Troca de foto pelo TirvuAdm"),
        texto:
          T("Este coletor não tem uma foto conferida do seu cadastro para comparar com a nova, então a troca não pode ser feita aqui. Nada foi alterado. Peça ao seu fiscal ou ao RH para trocar a sua foto no TirvuAdm."),
      }
    : {
        titulo: T("Não conferimos que é você"),
        texto:
          T("O rosto desta captura não confere com a foto atual deste cadastro, e nada foi alterado. Se é você, toque em Refazer e tente de novo olhando reto para a câmera, com boa luz. Se continuar sem conferir, peça ao seu fiscal ou ao RH para trocar a sua foto no TirvuAdm."),
      };

// Os mesmos tokens do BiometriaOffcanvas: as duas telas são o mesmo fluxo e
// não podem ter cor de fundo ligeiramente diferente uma da outra.
const FUNDO = "#f2f7f9";
const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

const soDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");

const DIACRITICOS_COMBINANTES = new RegExp("[\u0300-\u036f]", "g");

/**
 * Minúsculas e sem acento — busca por "jose" tem que achar "JOSÉ".
 * O NFD separa a letra do acento; a constante acima varre a faixa dos
 * diacríticos combinantes. Escrita como escape porque, literais, esses
 * caracteres ficam invisíveis no arquivo.
 */
const normalizar = (v: string) =>
  v
    .toLowerCase()
    .normalize("NFD")
    .replace(DIACRITICOS_COMBINANTES, "");

export default function CapturaBiometria({
  hash,
  idCliente,
  idTab,
  idEmpresa,
  aoFechar,
  aoCadastrar,
  pessoaFixa,
  substituir = false,
  offline = false,
}: {
  /** Hash do tenant, para buscar o cadastro da empresa. */
  hash: string;
  /** Posto do coletor — usado só para exibição/contexto. */
  idCliente: number;
  /** Dispositivo ao qual a face será vinculada (`id_adm_cliente_tab`). */
  idTab: number;
  idEmpresa: number;
  aoFechar: () => void;
  /**
   * Avisa o pai para re-renderizar a lista.
   *
   * `jaExistia` diz que a pessoa já tinha face de outro coletor: o servidor
   * reaproveitou a dela e DESCARTOU a foto tirada aqui. Quem mostra a tela de
   * conclusão precisa disso para não afirmar que a foto virou o cadastro.
   */
  aoCadastrar: (info?: {
    jaExistia?: boolean;
    atualizada?: boolean;
    /** Gravado só neste aparelho; o envio ao servidor ficou pendente. */
    pendente?: boolean;
    /** Em quantos coletores a pessoa vale agora, este incluído (0 = não se sabe). */
    coletores?: number;
  }) => void;
  /**
   * Pula a escolha da pessoa e vai direto para a câmera.
   *
   * É o caminho do AUTOCADASTRO: lá quem identifica é o CPF digitado, e mostrar a
   * lista da empresa depois disso seria abrir o cadastro inteiro para quem só
   * devia ver o próprio nome. Com ela, o "voltar" da câmera fecha a tela em vez
   * de cair numa lista que não existe neste fluxo.
   */
  pessoaFixa?: ColaboradorCadastro | null;
  /**
   * Reescrever a face que já existe, em vez de criar/reaproveitar.
   *
   * Sem login de fiscal (`pessoaFixa`), a troca só grava se o rosto capturado
   * passar na verificação 1:1 contra a face ATUAL da pessoa — ver `salvar`.
   */
  substituir?: boolean;
  /**
   * Já se sabe que não há conexão: grava direto no aparelho e deixa o envio
   * pendente, sem gastar o timeout de uma requisição que não vai responder.
   *
   * Mesmo sem esta flag o cadastro cai para o modo local quando a rede falha no
   * meio — ela só evita a espera quando quem abriu a câmera já sabia.
   */
  offline?: boolean;
}) {
  const [fase, setFase] = useState<Fase>(pessoaFixa ? "camera" : "pessoa");
  const [busca, setBusca] = useState("");
  const [pessoa, setPessoa] = useState<ColaboradorCadastro | null>(
    pessoaFixa ?? null,
  );
  const [carregandoLista, setCarregandoLista] = useState(false);
  // Edge-to-edge: a barra de navegacao do sistema fica POR CIMA do app. Sem
  // descontar insets.bottom, o painel de instrucao some embaixo dela nos
  // aparelhos com navegacao de 3 botoes (inset alto), e some so neles.
  const insets = useSafeAreaInsets();
  const [versaoLista, setVersaoLista] = useState(0);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [previa, setPrevia] = useState<string | null>(null);
  const [cameraPronta, setCameraPronta] = useState(false);
  /** Detecção da foto em prévia. Guardada para o salvar não detectar de novo. */
  const [deteccaoPrevia, setDeteccaoPrevia] = useState<DeteccaoFace | null>(
    null,
  );
  /** 0..1 — quantos frames bons já entraram. Vira a barra na tela. */
  const [progresso, setProgresso] = useState(0);
  /** O que precisa MUDAR agora (aproximar, endireitar, tirar o boné). */
  const [dica, setDica] = useState<string | null>(null);
  /**
   * Descritor do frame escolhido. Guardado aqui para o `salvar` NÃO recalcular:
   * recalcular seria rodar de novo as mesmas portas que já foram vencidas e poder
   * falhar sobre uma foto que o laço já aprovou.
   */
  const [descritorPrevia, setDescritorPrevia] = useState<Float32Array | null>(
    null,
  );
  /**
   * Os descritores de TODOS os frames aprovados da captura (são 3, do mesmo
   * rosto), não só o do escolhido. É o que a verificação 1:1 da troca de foto
   * confere: um frame só pode passar por sorte; os três, no pior caso, não.
   */
  const [descritoresPrevia, setDescritoresPrevia] = useState<Float32Array[]>([]);

  /**
   * Não há fiscal logado nesta captura: é o AUTOCADASTRO, aberto a quem estiver
   * na frente do coletor.
   *
   * Derivado de `pessoaFixa` porque é ela que define o fluxo — o painel do fiscal
   * (com login do TirvuAdm) nunca a passa, e o autocadastro sempre passa. Derivar
   * aqui, e não receber como outra prop, é o que impede alguém de abrir a câmera
   * do autocadastro esquecendo a trava. Duas regras dependem disto:
   *
   *  1. **troca de foto só com 1:1**: sem ela, qualquer pessoa digitava o CPF de
   *     um colega, tocava em "Atualizar minha biometria" e passava a ser
   *     reconhecida com o nome dele em TODOS os coletores do posto — e o dono
   *     deixava de ser reconhecido (achados RG-1/A4 de 27/09/2026);
   *  2. **colisão é recusa**, sem "Cadastrar assim mesmo": o botão foi pensado
   *     para o fiscal, que sabe quem está cadastrando; no autocadastro ele era a
   *     própria pessoa autorizando a si mesma a entrar com o rosto de outra.
   */
  const semFiscal = !!pessoaFixa;

  const camRef = useRef<any>(null);

  // O cadastro da EMPRESA, não a galeria do posto. Quem vai ser cadastrado
  // normalmente ainda não tem biometria neste posto e por isso não aparece na
  // galeria: buscar de lá deixava a lista vazia justamente para quem interessa.
  useEffect(() => {
    if (pessoaFixa) return; // autocadastro: a pessoa já veio pronta, não há lista
    let vivo = true;
    (async () => {
      if (FaceGaleria.cadastro.length > 0) return; // já veio numa abertura anterior
      setCarregandoLista(true);
      await FaceGaleria.carregarCadastro(hash, idEmpresa).catch(() => {});
      if (!vivo) return;
      setCarregandoLista(false);
      setVersaoLista((v) => v + 1);
    })();
    return () => {
      vivo = false;
    };
  }, [hash, idEmpresa, pessoaFixa]);

  const lista = useMemo(() => {
    const termo = normalizar(busca.trim());
    const digitos = soDigitos(busca);
    // Ativos primeiro; o servidor já ordena assim, mas a lista pode vir do cache
    // de uma abertura anterior.
    const todos = [...FaceGaleria.cadastro].sort((a, b) => {
      const d =
        (a.ativo_inativo === "A" ? 0 : 1) - (b.ativo_inativo === "A" ? 0 : 1);
      return d !== 0 ? d : a.nome.localeCompare(b.nome, "pt-BR");
    });
    if (!termo) return todos;
    return todos.filter(
      (p) =>
        normalizar(p.nome).includes(termo) ||
        (digitos.length >= 3 && soDigitos(p.cpf).includes(digitos)),
    );
  }, [busca, versaoLista]); // eslint-disable-line react-hooks/exhaustive-deps

  /** O laço é assíncrono e sobrevive à desmontagem; sem isto ele chamaria setState
   *  numa tela que já saiu. */
  const montadoRef = useRef(true);
  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
    };
  }, []);

  /**
   * Uma captura do laço. Diferente do `capturar` manual, esta NÃO mexe na tela e
   * não tenta duas vezes: no laço, um frame perdido é só o próximo tique.
   *
   * As opções de captura vêm do motor (`FaceEngine.opcoesCaptura`), as MESMAS do
   * reconhecimento. Aqui já se usou `skipProcessing` pelo caminho barato; ele saiu
   * porque entregava o frame com a rotação só no EXIF, e o recorte que vira
   * biometria saía deitado em celular. Ver o bloco "Frame girado" no FaceEngine.
   */
  const capturarFrame = useCallback(async (): Promise<string | null> => {
    const cam = camRef.current;
    if (!cam?.takePictureAsync) return null;
    try {
      const foto: any = await cam.takePictureAsync({
        base64: false,
        mirror: false,
        shutterSound: false,
        // Mesma fonte do reconhecimento — a orientação tem de ser idêntica —,
        // mas com qualidade maior: esta foto vai para o banco e vira a âncora de
        // todo mundo, enquanto a do reconhecimento é descartada no ciclo seguinte.
        ...FaceEngine.opcoesCaptura(0.85),
      });
      return foto?.uri ?? null;
    } catch {
      return null;
    }
  }, []);

  const apagar = (uri?: string | null) => {
    if (!uri) return;
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  };

  const escolher = useCallback((p: ColaboradorCadastro) => {
    setPessoa(p);
    setPrevia(null);
    setDeteccaoPrevia(null);
    setDescritorPrevia(null);
    setDescritoresPrevia([]);
    setCameraPronta(false);
    setFase("camera");
  }, []);

  const voltarParaLista = useCallback(() => {
    apagar(previa);
    setPrevia(null);
    setDeteccaoPrevia(null);
    setDescritorPrevia(null);
    setDescritoresPrevia([]);
    // No autocadastro não existe lista para onde voltar: a etapa anterior é o CPF,
    // que é do pai. Zerar a pessoa aqui deixaria a câmera sem nome no cabeçalho e
    // o salvar sem destino.
    if (pessoaFixa) {
      aoFechar();
      return;
    }
    setPessoa(null);
    setBusca("");
    setFase("pessoa");
  }, [previa, pessoaFixa, aoFechar]);


  // ── Laço automático: junta os melhores frames ─────────────────────────────
  //
  // Mesmo desenho do app do colaborador: captura contínua,
  // acumula os frames que passam, e no fim escolhe UM. O que muda é quem segura o
  // tablet — aqui é o fiscal, então as dicas falam na terceira pessoa.
  useEffect(() => {
    if (fase !== "camera" || !cameraPronta || previa) return;

    let cancelado = false;
    let timer: any = null;
    let ciclos = 0;

    /** Frames aprovados desta tentativa. No cadastro queremos os melhores, não os primeiros. */
    const bons: { frame: FrameAnalisado; descritor: Float32Array; uri: string }[] = [];

    const encerrar = () => {
      cancelado = true;
      if (timer) clearTimeout(timer);
    };

    /**
     * Fecha a captura escolhendo o frame de maior NITIDEZ.
     *
     * Nitidez e não "o último": o último frame é o do momento em que a contagem
     * fechou, que não tem nada de especial. A referência permanente da pessoa
     * merece o melhor instante dos que foram vistos.
     */
    const concluir = async () => {
      encerrar();
      let melhor = bons[0];
      for (const b of bons) if (b.frame.nitidez > melhor.frame.nitidez) melhor = b;

      console.log(
        `[CapturaBiometria] ${bons.length} frames bons em ${ciclos} ciclos · ` +
          `escolhido nitidez=${melhor.frame.nitidez.toFixed(5)} · ` +
          `enquadramento=${melhor.frame.enquadramento}`,
      );

      bons.forEach((b) => b.uri !== melhor.uri && apagar(b.uri));
      if (!montadoRef.current) return;
      setDescritorPrevia(melhor.descritor);
      setDescritoresPrevia(bons.map((b) => b.descritor));
      setDeteccaoPrevia(melhor.frame.deteccao);
      setPrevia(melhor.uri);
      setProgresso(0);
      setDica(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => {},
      );
    };

    const desistir = async () => {
      encerrar();
      bons.forEach((b) => apagar(b.uri));
      if (!montadoRef.current) return;
      setProgresso(0);
      setDica(null);
      // A queixa vem do MOTOR, não de um palpite: sem isto a tela dizia sempre
      // "qualidade baixa" e mandava procurar luz mesmo quando o problema era
      // rosto torto ou olho fechado.
      const d = FaceEngine.diagnostico();
      // O diagnóstico INTEIRO no log: a mensagem na tela diz a causa dominante, mas
      // quem for consertar precisa dos números. Um roll perto de ±90° aqui não é
      // pessoa inclinada — é frame chegando girado, que é outro conserto.
      console.warn(
        `[CapturaBiometria] Desistiu após ${ciclos} ciclos · motivo=${d.ultimoMotivo} · ` +
          `roll=${d.ultimoRoll.toFixed(1)}° yaw=${d.ultimoYaw.toFixed(1)}° ` +
          `proporção=${d.ultimaProporcao.toFixed(3)} nitidez=${d.nitidezUltima.toFixed(5)} ` +
          `brilho=${d.brilhoUltimo.toFixed(3)} · descartados=${JSON.stringify(d.descartados)}`,
      );
      setAviso({ tipo: "erro", ...MENSAGEM_FALHA(d.ultimoMotivo) });
    };

    const ciclo = async () => {
      if (cancelado || !montadoRef.current) return;
      ciclos++;

      let uri: string | null = null;
      let guardado = false;
      try {
        uri = await capturarFrame();
        if (!uri || cancelado) return;

        const frame = await FaceEngine.analisarFrame(uri);

        // A cada 10 voltas, um retrato do que o detector está vendo. O laço rodava
        // até 70 ciclos sem dizer nada — quem acompanha por log via só o veredito.
        if (ciclos % 10 === 0) {
          const d = FaceEngine.diagnostico();
          console.warn(
            `[CapturaBiometria] ciclo ${ciclos} · bons=${bons.length} · ` +
              `roll=${d.ultimoRoll.toFixed(1)}° yaw=${d.ultimoYaw.toFixed(1)}° ` +
              `proporção=${d.ultimaProporcao.toFixed(3)} · motivo=${d.ultimoMotivo}`,
          );
        }

        if (!frame) {
          // Sem rosto utilizável NESTE frame — normal, o laço continua.
          //
          // A dica vem do MOTIVO real, não de uma frase única. As portas DURAS
          // (`rosto-torto`, `rosto-pequeno`, `sem-landmarks`) fazem o
          // `analisarFrame` devolver null, e antes disto todas caíam no mesmo
          // "enquadre o rosto no círculo": quem estava com a cabeça inclinada lia
          // uma instrução que não resolvia, e só descobria a causa 15 s depois,
          // quando o laço desistia. A barra parada em zero, do lado, completava a
          // impressão de tela quebrada.
          //
          // Espera algumas voltas para não piscar a cada captura, e só enquanto
          // nada foi aprovado.
          if (ciclos > 4 && bons.length === 0) {
            const motivo = FaceEngine.diagnostico().ultimoMotivo;
            setDica(
              (motivo && DICA_QUALIDADE[motivo]) ?? T("Posicione o rosto no círculo"),
            );
          }
          return;
        }

        if (!frame.qualidade.ok) {
          setDica(DICA_QUALIDADE[frame.qualidade.motivo ?? ""] ?? null);
          return;
        }

        // Enquadramento padronizado vale 0,087 de distância e corta as recusas pela
        // metade (medido em 30/08/2026) — e o ganho vem de cadastro e batida usarem a
        // MESMA faixa. Passada a metade das tentativas a exigência cai: melhor uma
        // referência de enquadramento imperfeito que nenhum cadastro.
        if (frame.enquadramento !== "ideal" && ciclos < MAX_CICLOS / 2) {
          setDica(
            frame.enquadramento === "longe"
              ? T("Aproxime-se até o rosto preencher o círculo")
              : T("Afaste-se um pouco: o rosto está passando do círculo"),
          );
          return;
        }

        const descritor = await FaceEngine.descritorDoFrame(frame);
        if (!descritor) return;

        // Todos os frames têm que ser do MESMO rosto: num posto há gente passando,
        // e a captura não pode começar numa pessoa e terminar em outra.
        if (bons.length > 0) {
          const d = FaceEngine.distancia(bons[0].descritor, descritor);
          if (d > FaceLimiares.DIST_MAXIMA_1A1) {
            console.warn(
              `[CapturaBiometria] Frames de rostos diferentes (d=${d.toFixed(3)}); recomeçando.`,
            );
            bons.forEach((b) => apagar(b.uri));
            bons.length = 0;
            setProgresso(0);
            setDica(T("Recomeçando: mantenha o mesmo rosto no quadro"));
            return;
          }
        }

        setDica(null);
        bons.push({ frame, descritor, uri });
        guardado = true;
        setProgresso(bons.length / FRAMES_CADASTRO);
        if (bons.length >= FRAMES_CADASTRO) await concluir();
      } catch (e) {
        console.warn("[CapturaBiometria] Erro no ciclo:", e);
      } finally {
        if (!guardado && uri) apagar(uri);
        if (!cancelado) {
          if (ciclos >= MAX_CICLOS) await desistir();
          else timer = setTimeout(ciclo, INTERVALO_CICLO_MS);
        }
      }
    };

    setAviso(null);
    timer = setTimeout(ciclo, INTERVALO_CICLO_MS);
    return encerrar;
  }, [fase, cameraPronta, previa, capturarFrame]);

  const salvar = useCallback(
    async (ignorarColisao = false) => {
      if (!pessoa || !previa) return;
      setFase("salvando");
      setAviso(null);

      try {
        // Sem os módulos nativos não há descritor, e gravar a foto assim criaria
        // no banco exatamente o caso que este painel existe para caçar: cadastro
        // presente e pessoa que não bate ponto. Melhor não deixar cadastrar.
        if (!FaceEngine.suporteNativo().tflite) {
          setAviso({
            tipo: "erro",
            titulo: T("Cadastro indisponível neste app"),
            texto:
              T("O Expo Go não embarca os módulos nativos do reconhecimento. Cadastrar aqui gravaria uma foto sem biometria utilizável. Use um dev build (expo run:android)."),
          });
          return;
        }

        // Rosto e enquadramento já foram conferidos no `capturar` — foto sem rosto
        // nem chega a virar prévia. Aqui a detecção só é REAPROVEITADA, poupando uma
        // passagem do detector no mesmo arquivo. Ela já traz os LANDMARKS, que são
        // obrigatórios para o alinhamento: sem os 5 pontos não existe descritor
        // (ver services/FaceAlign.ts).
        // O laço automático já gerou o descritor do frame escolhido. Recalcular
        // aqui seria rodar de novo as mesmas portas que ele já venceu — e poder
        // falhar sobre uma foto que acabou de ser aprovada. O caminho antigo fica
        // como reserva, para a foto vinda do disparo manual.
        const descritor =
          descritorPrevia ??
          (await FaceEngine.descritorDeArquivo(previa, deteccaoPrevia))?.descritor;
        if (!descritor) {
          setAviso({
            tipo: "erro",
            ...MENSAGEM_FALHA(FaceEngine.diagnostico().ultimoMotivo),
          });
          return;
        }
        const gerado = { descritor };

        /* Troca de foto sem fiscal: 1:1 ANTES de qualquer gravação.

           O rosto capturado tem de ser o da pessoa do CPF: perto das ÂNCORAS dela
           (foto conferida) em TODOS os frames da captura, e sem outra pessoa da
           galeria tão perto quanto (`FaceGaleria.conferir1a1`). É local, então
           vale igual com e sem internet. Reprovado, nada é gravado — nem no
           servidor, nem neste aparelho — e a saída é a troca pelo TirvuAdm.

           Primeiro cadastro (sem `substituir`) não passa por aqui: não há face
           atual contra a qual conferir, e ele continua livre (regra do dono). */
        if (semFiscal && substituir) {
          const amostra =
            descritoresPrevia.length > 0 ? descritoresPrevia : [gerado.descritor];
          const conferencia = FaceGaleria.conferir1a1(
            pessoa.id_adm_colaborador,
            amostra,
          );
          const fmt = (d: number) => (Number.isFinite(d) ? d.toFixed(3) : "—");
          console.log(
            `[CapturaBiometria] 1:1 da troca de foto (${pessoa.id_adm_colaborador}): ` +
              `${conferencia.ok ? "CONFERE" : `NÃO CONFERE (${conferencia.motivo})`} · ` +
              `${amostra.length} frame(s) · melhor=${fmt(conferencia.melhorDistancia)} ` +
              `pior=${fmt(conferencia.piorDistancia)} · limiar=${FaceLimiares.DIST_MAXIMA_1A1.toFixed(3)} · ` +
              `vizinho=${
                conferencia.vizinho
                  ? `${conferencia.vizinho.idColaborador}@${fmt(conferencia.vizinho.distancia)}`
                  : "—"
              }`,
          );
          if (!conferencia.ok) {
            setAviso({ tipo: "erro", ...MENSAGEM_1A1(conferencia.motivo) });
            return;
          }
        }

        if (!ignorarColisao) {
          const colisao = FaceMatcher.checarColisaoCadastro(
            gerado.descritor,
            pessoa.id_adm_colaborador,
          );
          if (colisao.colide) {
            setAviso(
              semFiscal
                ? {
                    // Recusa DURA, sem o botão de confirmar e sem o NOME da outra
                    // pessoa: no autocadastro quem lê é quem está na frente do
                    // coletor, e dizer de quem é o rosto parecido é entregar a um
                    // impostor o nome que ele procura.
                    tipo: "erro",
                    titulo: T("Este rosto já está cadastrado"),
                    texto:
                      T("A foto ficou parecida demais com a biometria de outra pessoa deste coletor, e nada foi gravado. Se o cadastro estiver errado, procure o fiscal."),
                  }
                : {
                    tipo: "colisao",
                    titulo: T("Esse rosto parece ser de outra pessoa"),
                    texto: T("A foto ficou muito parecida com a biometria de {nome}. Confira se o nome selecionado está certo. Cadastrar trocado faz o ponto sair no nome errado.", { nome: colisao.nome }),
                    aoConfirmar: () => salvar(true),
                  },
            );
            return;
          }
        }

        const base64 = await FaceEngine.paraJpegBase64(previa, 640, 0.85);
        if (!base64) {
          setAviso({
            tipo: "erro",
            titulo: T("Falha ao preparar a foto"),
            texto: T("Tente novamente."),
          });
          return;
        }

        // `semFiscal` vai junto: se o servidor não responder, o primeiro cadastro
        // sem fiscal só fica neste aparelho com a galeria dele conferida (ver
        // `recusaOfflineSemFiscal` em services/FaceGaleria.ts).
        const resultado = await FaceGaleria.cadastrar(
          pessoa,
          base64,
          gerado.descritor,
          idTab,
          hash,
          substituir,
          { offline, semFiscal },
        );

        // A face já existia noutro coletor: o servidor reaproveitou e só criou o
        // vínculo. A foto que a pessoa acabou de tirar foi descartada, e quem
        // cadastrou precisa saber disso para não achar que a atualizou.
        if (resultado.ok && resultado.jaExistia) {
          console.log(
            `[CapturaBiometria] ${pessoa.nome} já tinha face cadastrada — só o ` +
              `vínculo com este coletor foi criado.`,
          );
        }

        // Sem conexão: a biometria já vale neste coletor e sobe sozinha depois.
        if (resultado.ok && resultado.pendente) {
          console.log(
            `[CapturaBiometria] ${pessoa.nome} cadastrado SEM conexão — vale neste ` +
              `coletor agora; o envio ao servidor ficou pendente.`,
          );
        }

        if (!resultado.ok) {
          setAviso({
            tipo: "erro",
            titulo: T("Não foi possível salvar"),
            texto: resultado.erro ?? T("Tente novamente."),
          });
          return;
        }

        // A lista sai de `FaceGaleria`, que muda por fora do React. Sem bumpar a
        // versão, o useMemo não recalcula e a pessoa recém-cadastrada continua
        // aparecendo como "sem biometria" na volta.
        setVersaoLista((v) => v + 1);
        aoCadastrar({
          jaExistia: resultado.jaExistia,
          atualizada: resultado.atualizada,
          pendente: resultado.pendente,
          coletores: resultado.coletores,
        });
        // No autocadastro quem manda na próxima tela é o pai (ele mostra a
        // confirmação para a pessoa). Voltar aqui fecharia a captura por baixo
        // dele, no mesmo quadro em que ele decide para onde ir.
        if (!pessoaFixa) voltarParaLista();
      } catch (e) {
        console.error("[CapturaBiometria] Erro ao salvar:", e);
        setAviso({
          tipo: "erro",
          titulo: T("Erro inesperado"),
          texto: T("Tente novamente."),
        });
      } finally {
        setFase((f) => (f === "salvando" ? "camera" : f));
      }
    },
    // `idCliente` PRECISA estar aqui: é prop, e o app é multi-tenant. Fora da
    // lista, o callback congela o cliente do render em que foi criado e a
    // biometria vai para a base errada — sem erro, sem log.
    //
    // `descritorPrevia` pelo mesmo motivo: o laço o preenche DEPOIS deste render,
    // e um callback congelado voltaria a recalcular o descritor — justamente o
    // caminho que pode reprovar uma foto que o laço já aprovou.
    //
    // `descritoresPrevia` e `semFiscal` pelo mesmo motivo: congelados, o 1:1
    // conferiria a captura anterior — ou nenhuma.
    [
      pessoa,
      previa,
      deteccaoPrevia,
      descritorPrevia,
      descritoresPrevia,
      aoCadastrar,
      voltarParaLista,
      idTab,
      hash,
      pessoaFixa,
      semFiscal,
      substituir,
      offline,
    ],
  );

  // ── Passo 1: escolher a pessoa ───────────────────────────────────────────
  if (fase === "pessoa") {
    return (
      <View style={{ flex: 1, backgroundColor: FUNDO }}>
        <Cabecalho
          titulo={T("Selecione a pessoa")}
          subtitulo={
            carregandoLista
              ? T("Carregando o cadastro...")
              : `${lista.length} ${lista.length === 1 ? T("pessoa") : T("pessoas")}${
                  busca ? T(" encontrada(s)") : T(" no cadastro")
                }`
          }
          aoVoltar={aoFechar}
          folgaInferior={40}
        />

        {/* Busca sobreposta ao cabeçalho, igual à do painel. */}
        <View style={{ paddingHorizontal: 18, marginTop: -26 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: "white",
              borderRadius: 16,
              height: 54,
              paddingHorizontal: 16,
              shadowColor: "#254550",
              shadowOpacity: 0.1,
              shadowRadius: 12,
              shadowOffset: { width: 0, height: 4 },
              elevation: 3,
            }}
          >
            <Ionicons name="search" size={20} color={TEXTO_SUAVE} />
            <TextInput
              value={busca}
              onChangeText={setBusca}
              placeholder={T("Buscar por nome ou CPF...")}
              placeholderTextColor="#9db4bf"
              autoCorrect={false}
              style={{
                flex: 1,
                marginLeft: 10,
                fontSize: 15,
                color: TEXTO_ESCURO,
              }}
            />
            {busca ? (
              <Pressable onPress={() => setBusca("")} hitSlop={10}>
                <Ionicons name="close-circle" size={19} color="#9db4bf" />
              </Pressable>
            ) : null}
          </View>
        </View>

        <FlatList
          data={lista}
          keyExtractor={(p) => String(p.id_adm_colaborador)}
          contentContainerStyle={{
            paddingHorizontal: 18,
            paddingTop: 16,
            paddingBottom: 24 + insets.bottom,
          }}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <View style={{ alignItems: "center", paddingVertical: 40 }}>
              {carregandoLista ? (
                <ActivityIndicator color={Theme.Colors.Primary} />
              ) : (
                <Ionicons name="people-outline" size={32} color="#c3d4db" />
              )}
              <Text
                style={{
                  color: TEXTO_SUAVE,
                  fontSize: 13,
                  marginTop: 8,
                  textAlign: "center",
                }}
              >
                {carregandoLista
                  ? T("Carregando o cadastro da empresa...")
                  : busca
                    ? T("Ninguém encontrado com esse nome ou CPF.")
                    : T("Nenhum colaborador carregado.")}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <LinhaCadastro pessoa={item} aoEscolher={escolher} />
          )}
          ListFooterComponent={
            // O teto do servidor cortou a lista. Sem este aviso ela tem cara de
            // completa e vira "fulano não está cadastrado".
            FaceGaleria.cadastroTruncado && !busca ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderRadius: 16,
                  backgroundColor: "#fffbeb",
                  borderWidth: 1,
                  borderColor: "#fde68a",
                }}
              >
                <MaterialCommunityIcons
                  name="alert-outline"
                  size={18}
                  color="#b45309"
                />
                <Text style={{ flex: 1, fontSize: 12, color: "#92400e" }}>
                  {T("A lista foi cortada no limite do servidor. Use a busca para achar quem não aparece aqui.")}
                </Text>
              </View>
            ) : null
          }        />
      </View>
    );
  }

  // ── Passo 2: câmera ──────────────────────────────────────────────────────
  return (
    <View style={{ flex: 1, backgroundColor: "#08181f" }}>
      <Cabecalho
        titulo={pessoa?.nome ?? ""}
        subtitulo={T("Posicione o rosto e aguarde")}
        aoVoltar={voltarParaLista}
      />

      <View style={{ flex: 1 }}>
        {previa ? (
          <Image
            source={{ uri: previa }}
            style={{ flex: 1, resizeMode: "contain" }}
          />
        ) : (
          <CameraView
            ref={(r: any) => (camRef.current = r)}
            style={{ flex: 1 }}
            active
            facing="front"
            mirror={false}
            animateShutter={false}
            {...(Platform.OS === "ios"
              ? ({ pictureSize: "Photo" } as any)
              : null)}
            onCameraReady={() => setCameraPronta(true)}
          />
        )}

        {!previa ? (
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
                width: 240,
                height: 300,
                borderRadius: 240,
                borderWidth: 3,
                // O círculo VERDE é o retorno de que algum frame já entrou. Sem
                // isso o laço é invisível e a tela parece a mesma de antes.
                borderColor:
                  progresso > 0
                    ? "rgba(126,226,184,0.95)"
                    : "rgba(255,255,255,0.5)",
              }}
            />

            {/* Progresso + dica. A dica tem prioridade: é a única coisa na tela
                que diz o que precisa MUDAR agora.

                A barra só existe DEPOIS do primeiro frame aprovado. Renderizada
                sempre, ela ficava parada em zero durante toda a captura sempre que
                nada passava — e barra vazia sem explicação lê como tela quebrada,
                não como "ainda não juntei nada". Quem carrega a informação até lá
                é a dica, que nomeia o motivo. */}
            <View style={{ marginTop: 26, alignItems: "center", gap: 12 }}>
              {progresso > 0 ? (
                <View
                  style={{
                    width: 190,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: "rgba(255,255,255,0.22)",
                    overflow: "hidden",
                  }}
                >
                  <View
                    style={{
                      width: `${Math.min(100, progresso * 100)}%`,
                      height: "100%",
                      backgroundColor: "rgba(126,226,184,0.95)",
                    }}
                  />
                </View>
              ) : null}
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 9,
                  borderRadius: 14,
                  backgroundColor: "rgba(0,0,0,0.5)",
                  maxWidth: 320,
                }}
              >
                <Text
                  style={{ color: "white", fontSize: 14, textAlign: "center" }}
                >
                  {TM(dica) ??
                    (progresso > 0
                      ? T("Segure assim...")
                      : T("Posicione o rosto no círculo"))}
                </Text>
              </View>
            </View>
          </View>
        ) : null}

      </View>

      <View
        style={{
          flexDirection: "row",
          gap: 12,
          padding: 16,
          paddingBottom: 16 + insets.bottom,
          backgroundColor: "#08181f",
        }}
      >
        {previa ? (
          <>
            <Pressable
              onPress={() => {
                apagar(previa);
                setPrevia(null);
                setDeteccaoPrevia(null);
                setDescritorPrevia(null);
                setDescritoresPrevia([]);
                // A CameraView desmonta enquanto a prévia está na tela, e o
                // "Refazer" monta uma nova. Sem zerar aqui, o botão de capturar
                // já nasce habilitado por causa do `onCameraReady` da câmera
                // ANTERIOR, e um toque rápido chama a câmera antes dela abrir.
                setCameraPronta(false);
              }}
              disabled={fase === "salvando"}
              style={{
                flex: 1,
                height: 54,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.3)",
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 8,
              }}
            >
              <Ionicons name="refresh" size={18} color="white" />
              <Text style={{ color: "white", fontSize: 15 }}>{T("Refazer")}</Text>
            </Pressable>
            <Pressable
              onPress={() => salvar()}
              disabled={fase === "salvando"}
              style={{
                flex: 1.4,
                height: 54,
                borderRadius: 14,
                backgroundColor: Theme.Colors.Success,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 8,
                opacity: fase === "salvando" ? 0.6 : 1,
              }}
            >
              {fase === "salvando" ? (
                <ActivityIndicator color="white" />
              ) : (
                <>
                  <Ionicons name="save-outline" size={18} color="white" />
                  <Text
                    style={{
                      color: "white",
                      fontSize: 15,
                      fontFamily: Theme.FontFamily.Bold,
                    }}
                  >
                    {T("Salvar biometria")}
                  </Text>
                </>
              )}
            </Pressable>
          </>
        ) : (
          /* Sem botão: a captura é automática, e um botão de "Capturar" ao lado de
             um laço que já está capturando só convida a atrapalhar. O lugar dele é
             ocupado pela INSTRUÇÃO — que é o que a pessoa de fato precisa para o
             frame sair bom. O texto vem do motivo real medido pelo motor. */
          <View
            style={{
              flex: 1,
              minHeight: 54,
              borderRadius: 14,
              backgroundColor: "rgba(255,255,255,0.08)",
              borderWidth: 1,
              borderColor: progresso > 0
                ? "rgba(126,226,184,0.55)"
                : "rgba(255,255,255,0.16)",
              alignItems: "center",
              justifyContent: "center",
              flexDirection: "row",
              gap: 10,
              paddingHorizontal: 16,
              paddingVertical: 12,
            }}
          >
            {cameraPronta ? (
              <Ionicons
                name={progresso > 0 ? "checkmark-circle" : "scan-outline"}
                size={20}
                color={progresso > 0 ? "#7ee2b8" : "rgba(255,255,255,0.8)"}
              />
            ) : (
              <ActivityIndicator color="white" />
            )}
            <Text
              style={{
                color: "white",
                fontSize: 15,
                flexShrink: 1,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {!cameraPronta
                ? T("Preparando a câmera...")
                : (TM(dica) ??
                  (progresso > 0
                    ? T("Ótimo, segure assim ({round}/{FRAMES_CADASTRO})", { round: Math.round(progresso * FRAMES_CADASTRO), FRAMES_CADASTRO })
                    : T("Posicione o rosto no círculo")))}
            </Text>
          </View>
        )}
      </View>

      {aviso ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: "rgba(6,26,33,0.9)",
            alignItems: "center",
            justifyContent: "center",
            padding: 26,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 460,
              backgroundColor: "white",
              borderRadius: 20,
              padding: 24,
            }}
          >
            <Ionicons
              name={aviso.tipo === "colisao" ? "warning" : "alert-circle"}
              size={40}
              color={
                aviso.tipo === "colisao"
                  ? Theme.Colors.Warning
                  : Theme.Colors.Danger
              }
            />
            <Text
              style={{
                marginTop: 12,
                fontFamily: Theme.FontFamily.Bold,
                fontSize: 18,
                color: "#0f2b35",
              }}
            >
              {TM(aviso.titulo)}
            </Text>
            <Text
              style={{
                marginTop: 8,
                fontSize: 14,
                lineHeight: 20,
                color: "#5b7683",
              }}
            >
              {TM(aviso.texto)}
            </Text>

            <View style={{ flexDirection: "row", gap: 10, marginTop: 20 }}>
              <Pressable
                onPress={() => setAviso(null)}
                style={{
                  flex: 1,
                  height: 48,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "#dbe7ec",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: "#5b7683", fontSize: 15 }}>
                  {aviso.tipo === "colisao" ? T("Revisar") : T("Entendi")}
                </Text>
              </Pressable>
              {/* `!semFiscal` de novo aqui, e não só na montagem do aviso: é a
                  última porta antes de alguém confirmar sozinho uma colisão, e
                  ela não pode depender de todo aviso futuro lembrar da regra. */}
              {aviso.aoConfirmar && !semFiscal ? (
                <Pressable
                  onPress={() => {
                    const acao = aviso.aoConfirmar;
                    setAviso(null);
                    acao?.();
                  }}
                  style={{
                    flex: 1,
                    height: 48,
                    borderRadius: 12,
                    backgroundColor: Theme.Colors.Warning,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      color: "white",
                      fontSize: 15,
                      fontFamily: Theme.FontFamily.Bold,
                    }}
                  >
                    {T("Cadastrar assim mesmo")}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Uma pessoa na lista de escolha. É o gêmeo do `LinhaPessoa` do painel: mesmo
 * card, mesmo chip de ícone, mesmo selo em pílula. Quem cadastra alterna entre
 * as duas telas o tempo todo, e duas listas parecidas-mas-não-iguais fazem
 * parecer que uma delas está errada.
 */
function LinhaCadastro({
  pessoa,
  aoEscolher,
}: {
  pessoa: ColaboradorCadastro;
  aoEscolher: (p: ColaboradorCadastro) => void;
}) {
  const fotos = FaceGaleria.biometriasDe(pessoa.id_adm_colaborador);
  const inativo = pessoa.ativo_inativo !== "A";
  const temBiometria = fotos > 0;

  return (
    <Pressable
      onPress={() => aoEscolher(pessoa)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 13,
        padding: 14,
        backgroundColor: "white",
        borderRadius: 16,
        marginBottom: 10,
        borderWidth: 1,
        borderColor: "#eaf1f4",
      }}
    >
      <View
        style={{
          width: 46,
          height: 46,
          borderRadius: 14,
          backgroundColor: temBiometria ? "#e8f3fb" : "#eef3f5",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MaterialCommunityIcons
          name={temBiometria ? "account-check-outline" : "account-plus-outline"}
          size={23}
          color={temBiometria ? Theme.Colors.Primary : TEXTO_SUAVE}
        />
      </View>

      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            fontSize: 15,
            color: TEXTO_ESCURO,
            fontFamily: Theme.FontFamily.SemiBold,
          }}
        >
          {pessoa.nome}
        </Text>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            marginTop: 4,
          }}
        >
          <Selo
            cor={temBiometria ? "#16a34a" : TEXTO_SUAVE}
            fundo={temBiometria ? "#f0fdf4" : "#eef3f5"}
            texto={
              temBiometria
                ? T("{fotos} foto(s) OK", { fotos })
                : T("sem biometria")
            }
          />
          {inativo ? (
            <Selo cor={Theme.Colors.Danger} fundo="#fef2f2" texto={T("INATIVO")} />
          ) : null}
          {pessoa.posto ? (
            <Text
              numberOfLines={1}
              style={{ flex: 1, fontSize: 11, color: TEXTO_SUAVE }}
            >
              {pessoa.posto}
            </Text>
          ) : null}
        </View>
      </View>

      <Ionicons name="chevron-forward" size={19} color="#b6c8d0" />
    </Pressable>
  );
}

/** Pílula de status, com as mesmas medidas das do painel. */
function Selo({
  cor,
  fundo,
  texto,
}: {
  cor: string;
  fundo: string;
  texto: string;
}) {
  return (
    <View
      style={{
        backgroundColor: fundo,
        paddingHorizontal: 9,
        paddingVertical: 3,
        borderRadius: 999,
      }}
    >
      <Text style={{ color: cor, fontSize: 11 }}>{texto}</Text>
    </View>
  );
}
/**
 * Cabeçalho da captura. Sempre ESCURO e sempre cobrindo a inset da barra de
 * status: a variante clara que existia aqui deixava a barra clara, e os ícones
 * brancos do sistema sumiam em cima dela.
 */
function Cabecalho({
  titulo,
  subtitulo,
  aoVoltar,
  folgaInferior = 0,
}: {
  titulo: string;
  subtitulo?: string;
  aoVoltar: () => void;
  /** Espaço extra embaixo para a busca poder sobrepor sem cobrir o título. */
  folgaInferior?: number;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingTop: insets.top + 12,
        paddingBottom: 12 + folgaInferior,
        backgroundColor: Theme.Colors.Primary,
      }}
    >
      <Pressable
        onPress={aoVoltar}
        hitSlop={12}
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "rgba(255,255,255,0.12)",
        }}
      >
        <Ionicons
          name="arrow-back"
          size={20}
          color="white"
        />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            fontSize: 16,
            fontFamily: Theme.FontFamily.Bold,
            color: "white",
          }}
        >
          {titulo}
        </Text>
        {subtitulo ? (
          <Text
            style={{
              fontSize: 12,
              color: "rgba(255,255,255,0.65)",
              marginTop: 1,
            }}
          >
            {subtitulo}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
