import Api, { type PostoPermitido } from "@/services/Api";
import { FaceGaleria, type ColaboradorCadastro } from "@/services/FaceGaleria";
import { CadastroPorCpf, type BuscaCpf } from "@/services/RosterOffline";
import { Theme, validaCpf } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import CapturaBiometria from "../biometria/CapturaBiometria";
import { T, TJ, TM } from "@/utils/i18n";

/**
 * Autocadastro no coletor — a pessoa digita o próprio CPF e cadastra a biometria
 * sem passar pelo painel administrativo.
 *
 * O caminho antigo era o oposto: só o fiscal cadastrava, logado no "Acesso
 * restrito", escolhendo o nome numa lista com a empresa inteira. Isso serve para
 * cadastrar em lote, e não para quem chegou hoje no posto e precisa bater o ponto
 * agora — não dá para depender de um fiscal por pessoa.
 *
 * Abrir o cadastro para qualquer um exigiu duas portas, e é por elas que este
 * arquivo existe:
 *
 * 1. **o CPF tem que existir no tenant** (`Tab/listarColaboradores` filtrando por
 *    CPF), o que já barra quem não é da empresa;
 * 2. **a lotação da pessoa tem que estar entre os postos deste TAB.** Sem esta,
 *    um colaborador de outro posto se cadastraria no coletor errado e passaria a
 *    bater ponto num lugar onde não trabalha — o mesmo estrago do TAB roubado que
 *    a tela de vínculo já evita, só que pessoa a pessoa.
 *
 * A escolha da pessoa NÃO aparece aqui (`pessoaFixa` no `CapturaBiometria`):
 * quem se identifica pelo próprio CPF não pode ganhar de brinde a lista de
 * colaboradores da empresa inteira.
 */

const DURACAO_ANIMACAO = 220;
const FUNDO = "#f2f7f9";
const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

type Fase = "cpf" | "escolher" | "existente" | "camera" | "sucesso";

/** Bloqueio de negócio: a pessoa existe, mas não pode se cadastrar AQUI. */
type Aviso = {
  titulo: string;
  texto: string;
  tom: "erro" | "alerta";
  /**
   * Saída oferecida pelo próprio aviso.
   *
   * Alguns bloqueios são becos sem saída de verdade (CPF fora da empresa, posto
   * não atendido) e o texto é tudo que dá para fazer. Outros têm conserto ali
   * mesmo — e explicar o problema sem oferecer o conserto é obrigar a pessoa a
   * sair e voltar sabendo o que fazer.
   */
  acao?: {
    rotulo: string;
    icone: React.ComponentProps<typeof Ionicons>["name"];
    onPress: () => void;
  };
};

const soDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");

/**
 * A pessoa tem, NESTE coletor, uma foto conferida (âncora) contra a qual a
 * verificação 1:1 da troca de foto possa comparar o rosto novo?
 *
 * É só a pré-checagem, para não fazer ninguém passar 15 segundos na câmera por
 * uma troca que será recusada de qualquer jeito. Quem decide é o
 * `FaceGaleria.conferir1a1`, no salvar da captura (CapturaBiometria).
 */
const temFotoConferidaAqui = (idColaborador: number) =>
  FaceGaleria.indice.temAncora(FaceGaleria.posicaoDe(idColaborador));

/** 000.000.000-00 conforme digita. A máscara é só pintura — a validação usa dígitos. */
const mascararCpf = (v: string) => {
  const d = soDigitos(v).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
};

export default function AutoCadastro({
  visivel,
  aoFechar,
  aoCadastrar,
  aoRecalcular,
  hash,
  idCliente,
  idTab,
  idEmpresa,
  postos,
}: {
  visivel: boolean;
  aoFechar: () => void;
  /** A galeria do posto mudou — a Home reflete o contador sem esperar a sync. */
  aoCadastrar: () => void;
  /**
   * Recarrega a galeria do coletor. É a sincronização normal da Home, não o
   * "recalcular" pesado: aquele descarta os descritores do banco e refaz tudo a
   * partir das fotos, o que deixaria o posto sem reconhecer ninguém por minutos
   * — logo depois de alguém se cadastrar, que é o pior momento possível.
   */
  aoRecalcular: () => Promise<void>;
  hash: string;
  /** Posto do coletor — contexto de exibição. */
  idCliente: number;
  /** Dispositivo ao qual a face será vinculada (`id_adm_cliente_tab`). */
  idTab: number;
  idEmpresa: number;
  /** Postos que este TAB atende. Vazio = não dá para conferir lotação nenhuma. */
  postos: PostoPermitido[];
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  const [fase, setFase] = useState<Fase>("cpf");
  const [cpf, setCpf] = useState("");
  const [conferindo, setConferindo] = useState(false);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [pessoa, setPessoa] = useState<ColaboradorCadastro | null>(null);
  /** O CPF foi conferido pela lista em disco: não havia conexão com o servidor. */
  const [offline, setOffline] = useState(false);
  /** O cadastro ficou só neste aparelho, com o envio ao servidor pendente. */
  const [pendente, setPendente] = useState(false);
  /**
   * Em quantos coletores a biometria vale agora, este incluído. É o que diz à
   * pessoa que não precisa repetir o cadastro nas outras portarias.
   */
  const [coletores, setColetores] = useState(0);
  /** A face já existia de outro coletor — só o vínculo foi criado aqui. */
  const [reaproveitada, setReaproveitada] = useState(false);
  /** A face existente foi reescrita com a foto tirada agora. */
  const [atualizada, setAtualizada] = useState(false);
  const [recalculando, setRecalculando] = useState(false);
  /**
   * A captura vai REESCREVER a face que já existe.
   *
   * É o caminho de quem está cadastrado e não é reconhecido: o problema é a foto
   * do cadastro, e o que resolve é trocá-la. Sem isso o servidor reaproveitaria a
   * antiga e descartaria a nova — que é o certo no caso comum, e inútil neste.
   */
  const [substituindo, setSubstituindo] = useState(false);
  /**
   * O CPF tem mais de um contrato nos postos deste coletor e a pessoa precisa
   * dizer qual é o dela. `candidatos` vem do preferido para o último.
   */
  const [escolha, setEscolha] = useState<{
    candidatos: ColaboradorCadastro[];
    viaRoster: boolean;
    nome: string;
  } | null>(null);
  /** Recarregando a galeria para ter contra o que conferir a troca de foto. */
  const [preparandoTroca, setPreparandoTroca] = useState(false);
  /** A troca de foto foi recusada na tela "existente" — o porquê, para mostrar lá. */
  const [avisoTroca, setAvisoTroca] = useState<string | null>(null);
  /**
   * A galeria já foi recarregada para ESTE cadastro.
   *
   * Guardado em ref, e não em estado: quem lê é o "Concluir", que precisa do
   * valor do INSTANTE do toque. Com estado, o callback carregaria o valor do
   * render em que foi criado e mandaria recarregar de novo uma galeria que
   * acabou de ser recarregada.
   */
  const recalculouRef = useRef(false);

  const deslocamento = useSharedValue(height);

  useEffect(() => {
    deslocamento.value = withTiming(visivel ? 0 : height, {
      duration: DURACAO_ANIMACAO,
      easing: Easing.out(Easing.cubic),
    });
  }, [visivel, height, deslocamento]);

  const estiloPainel = useAnimatedStyle(() => ({
    transform: [{ translateY: deslocamento.value }],
  }));

  // Cada abertura começa do zero. O painel fica na parede: deixar o CPF da pessoa
  // anterior na tela é vazar o dado dela para quem chegar depois.
  useEffect(() => {
    if (visivel) return;
    setFase("cpf");
    setCpf("");
    setAviso(null);
    setPessoa(null);
    setReaproveitada(false);
    setAtualizada(false);
    setConferindo(false);
    setRecalculando(false);
    setSubstituindo(false);
    setOffline(false);
    setPendente(false);
    setColetores(0);
    setEscolha(null);
    setPreparandoTroca(false);
    setAvisoTroca(null);
    recalculouRef.current = false;
  }, [visivel]);

  // `Array.isArray` e não `postos ?? []`: o valor vem de uma sessão gravada em
  // disco por outra versão do app, e `??` não protege de um campo que existe com
  // o formato errado — foi assim que um `postos` objeto derrubou a tela inteira.
  const lista = useMemo(() => (Array.isArray(postos) ? postos : []), [postos]);

  const idsPermitidos = useMemo(
    () => new Set(lista.map((p) => Number(p.id_adm_cliente))),
    [lista],
  );

  // Apelido primeiro: é o nome pelo qual a pessoa reconhece o posto, e é também o
  // que vem em `ColaboradorCadastro.posto` — usar razão social de um lado e
  // apelido do outro faria a mensagem comparar dois nomes do MESMO posto.
  const nomeDoPosto = useCallback(
    (id: number) => {
      const p = lista.find((x) => Number(x.id_adm_cliente) === id);
      const nome = p?.nome_apelido?.trim() || p?.nome_razao?.trim();
      return nome ? nome.toUpperCase() : `posto ${id}`;
    },
    [lista],
  );

  /**
   * Abre a câmera para TROCAR a foto — se houver contra o que conferir.
   *
   * Sem login de fiscal a troca só vale com 1:1 contra a face ATUAL (regra do
   * dono), e a conferência é local. Quem chegou pela sondagem ("existente") tem a
   * face em outro coletor e o vínculo recém-criado aqui, mas a galeria deste
   * aparelho ainda não a trouxe: recarrega antes de conferir. Não havendo foto
   * conferida nem depois disso, a troca não abre — e a resposta é a troca pelo
   * TirvuAdm (o painel do fiscal no coletor cadastra, mas não troca face).
   *
   * Devolve a mensagem de recusa, ou null quando a câmera abriu.
   */
  const iniciarTroca = useCallback(
    async (alvo: ColaboradorCadastro, viaRoster: boolean): Promise<string | null> => {
      const id = Number(alvo.id_adm_colaborador);
      if (!temFotoConferidaAqui(id) && !viaRoster) {
        setPreparandoTroca(true);
        try {
          // `recalculouRef` NÃO é marcado aqui: depois da troca a galeria precisa
          // recarregar de novo, para trazer a foto nova.
          await aoRecalcular();
        } catch {
          // Sem a recarga, a conferência abaixo diz o que der para dizer.
        } finally {
          setPreparandoTroca(false);
        }
      }
      if (!temFotoConferidaAqui(id)) {
        return (
          T("Para trocar a foto aqui, o coletor confere que o rosto novo é o mesmo da foto atual do cadastro — e este coletor não tem uma foto sua conferida para comparar. Nada foi alterado. Peça ao seu fiscal ou ao RH para trocar a sua foto no TirvuAdm.")
        );
      }
      setPessoa(alvo);
      setSubstituindo(true);
      setOffline(viaRoster);
      setFase("camera");
      return null;
    },
    [aoRecalcular],
  );

  /**
   * Recarrega a galeria assim que o cadastro entra em cena.
   *
   * Sem isto, a pessoa recém-cadastrada só é reconhecida pelo descritor que o
   * `cadastrar` colocou no índice EM MEMÓRIA — que some se o app reiniciar antes
   * do próximo tique, e esse tique vai de 10 a 60 minutos conforme o tamanho da
   * galeria. Recarregar aqui materializa a biometria com o id real do banco.
   */
  const concluirCadastro = useCallback(async () => {
    if (recalculouRef.current || recalculando) return;
    setRecalculando(true);
    try {
      await aoRecalcular();
      recalculouRef.current = true;
    } catch {
      // Falhou: `recalculouRef` fica falso e o "Concluir" tenta de novo. A
      // biometria já está no índice em memória, então ninguém deixa de bater
      // ponto por causa disto.
    } finally {
      setRecalculando(false);
    }
  }, [aoRecalcular, recalculando]);

  /**
   * Segue com o contrato já escolhido: situação, biometria neste coletor,
   * sondagem e câmera — TUDO com o id desse contrato.
   */
  const prosseguir = useCallback(
    async (permitida: ColaboradorCadastro, viaRoster: boolean, nome: string) => {
      // A mesma regra de situação da galeria: ativo, ou demissão de ontem em
      // diante. Antes só 'A' passava, e quem foi desligado com data — e continua
      // batendo até ela — não conseguia se cadastrar.
      if (!(await CadastroPorCpf.situacaoPermite(permitida, hash, idTab))) {
        setAviso({
          tom: "alerta",
          titulo: T("Cadastro inativo"),
          texto:
            T("Este CPF está inativo no cadastro da empresa e não pode registrar ponto. Procure o seu fiscal imediato."),
        });
        return;
      }

      const idColaborador = Number(permitida.id_adm_colaborador);
      const alvo = { ...permitida, nome: permitida.nome || nome };

      /* Já está na galeria DESTE coletor.
       *
       * Não é erro: no caso comum a pessoa só não sabia que já estava cadastrada.
       * Mas é TAMBÉM o estado de quem veio até aqui porque o rosto dela não é
       * reconhecido — e para essa o aviso oferece a troca da foto. A troca sem
       * fiscal só grava com 1:1 contra a foto atual (ver `iniciarTroca`): quem
       * digitou o CPF de outra pessoa não consegue trocar a face dela. */
      if (FaceGaleria.biometriasDe(idColaborador) > 0) {
        setAviso({
          tom: "alerta",
          titulo: T("Você já está cadastrado neste coletor"),
          texto:
            T("Toque em 'Registrar ponto' na tela inicial. Se o coletor não estiver reconhecendo você, atualize a sua foto abaixo: o coletor confere que o rosto novo é o mesmo da foto atual antes de trocar."),
          acao: {
            rotulo: T("Atualizar minha biometria"),
            icone: "camera-reverse-outline",
            onPress: () => {
              iniciarTroca(alvo, viaRoster).then((recusa) => {
                if (!recusa) {
                  setAviso(null);
                  return;
                }
                setAviso({
                  tom: "alerta",
                  titulo: T("Troca de foto pelo TirvuAdm"),
                  texto: recusa,
                });
              });
            },
          },
        });
        return;
      }

      /* SEM internet, o "primeiro cadastro livre" só vale com a galeria deste
       * coletor CONFERIDA — é ela que diz que a pessoa ainda não tem face.
       *
       * Com o cache descartado (atualização do app, par recusado) e sem rede, a
       * galeria está vazia: todo mundo "não tem biometria" e a conferência de
       * colisão compara contra o nada. Quem digitasse o CPF de um colega que a
       * lista em disco confirma ganhava a biometria dele NESTE aparelho na hora
       * (a linha provisória já reconhece) e batia ponto no nome dele até a rede
       * voltar. Mesma regra, conferida de novo no `FaceGaleria.cadastrar` para o
       * caso de a rede cair no meio do cadastro online.
       *
       * E quem aparece na galeria COM foto, mas sem descritor utilizável aqui
       * (a foto ainda espera o reprocessamento), não está se cadastrando pela
       * primeira vez: sem servidor e sem âncora não há 1:1 possível. */
      if (viaRoster) {
        const naGaleria = FaceGaleria.porId(idColaborador);
        if (!FaceGaleria.galeriaValidaPara(idTab, hash)) {
          setAviso({
            tom: "alerta",
            titulo: T("Sem conexão com o servidor"),
            texto:
              T("Este coletor ainda não tem as biometrias do posto carregadas, então não dá para conferir o seu cadastro sem internet. Nada foi gravado: o cadastro volta a funcionar quando a conexão voltar."),
          });
          return;
        }
        if (naGaleria && naGaleria.fotos.length > 0) {
          setAviso({
            tom: "alerta",
            titulo: T("Sua foto ainda está sendo preparada"),
            texto:
              T("Você já tem foto cadastrada, mas este coletor ainda não terminou de prepará-la para o reconhecimento. Sem internet não dá para conferir que é você. Tente de novo quando a conexão voltar."),
          });
          return;
        }
      }

      // Sondagem antes da câmera: a face é ÚNICA e global agora. Quem já se
      // cadastrou noutro coletor precisa só do VÍNCULO — abrir a câmera aqui
      // custaria 15 segundos de captura para uma foto que o servidor descartaria.
      //
      // Offline ela não roda: a pergunta é ao servidor, e já se sabe que ele não
      // responde. A pessoa segue para a câmera; se a face dela já existia, o
      // servidor reaproveita a existente quando o envio pendente drenar.
      if (!viaRoster) {
        const sonda = await Api.tab.cadastrarFace(
          {
            hash,
            idTab,
            idColaborador,
            cpf: alvo.cpf,
          },
          { timeoutMs: 10000 },
        );

        if (sonda.success && sonda.done?.jaExistia) {
          // NÃO conclui direto: o vínculo já foi criado pela sondagem, mas quem
          // chegou aqui pode estar justamente porque não é reconhecido. Quem sabe
          // se a foto do cadastro presta é a pessoa, não o app.
          setColetores(Number(sonda.done.coletores) || 0);
          setAvisoTroca(null);
          setPessoa(alvo);
          setFase("existente");
          return;
        }

        // Falha de rede na sondagem NÃO barra o cadastro: seguir para a câmera é o
        // caminho de quem não tem face, que é o caso comum. No pior cenário o
        // servidor descarta a foto e responde `jaExistia` no fim.
        if (!sonda.success) {
          console.warn("[AutoCadastro] Sondagem da face falhou:", sonda.erros);
        }
      }

      setOffline(viaRoster);
      setPessoa(alvo);
      setFase("camera");
    },
    [hash, idTab, iniciarTroca],
  );

  const conferir = useCallback(async () => {
    if (conferindo) return;
    Keyboard.dismiss();
    setAviso(null);

    const digitos = soDigitos(cpf);
    if (!validaCpf(digitos)) {
      setAviso({
        tom: "erro",
        titulo: T("CPF inválido"),
        texto: T("Confira os números digitados e tente de novo."),
      });
      return;
    }

    // Sem a lista de postos não existe a checagem de lotação, e sem ela o
    // autocadastro é uma porta aberta. Melhor não abrir do que abrir sem a trava.
    if (idsPermitidos.size === 0) {
      setAviso({
        tom: "erro",
        titulo: T("Postos do coletor não carregados"),
        texto:
          T("Este Tirvu TAB está sem a lista de postos permitidos, então não dá para conferir a sua lotação. Abra 'Postos permitidos' no menu e atualize a lista."),
      });
      return;
    }

    setConferindo(true);
    try {
      /* A busca é a comum do coletor (services/RosterOffline.ts, `CadastroPorCpf`):
         servidor se o teste de conexão disser que há rede — o MESMO teste da
         batida, então o aparelho não acha que está online para uma coisa e
         offline para a outra —, e a lista em disco dos postos se não houver.

         Sem a galeria primeiro, de propósito: o autocadastro confere LOTAÇÃO e
         situação no cadastro da empresa, que é o que decide se a pessoa pode se
         cadastrar aqui. A galeria entra depois, na escolha do contrato. */
      let consulta: BuscaCpf;
      try {
        consulta = await CadastroPorCpf.buscar({
          digitos,
          hash,
          idTab,
          idsPostos: [...idsPermitidos],
          galeriaPrimeiro: false,
        });
      } catch (e: any) {
        setAviso({
          tom: "erro",
          titulo: T("Não foi possível consultar"),
          texto:
            e?.message ||
            T("Falha ao falar com o servidor. Tente novamente em instantes."),
        });
        return;
      }

      const { linhas } = consulta;
      const viaRoster = consulta.origem === "roster";

      // Sem servidor e sem lista deste aparelho, não há contra o que conferir.
      // Liberar assim seria abrir o cadastro para qualquer CPF válido.
      if (viaRoster && consulta.semLista) {
        setAviso({
          tom: "erro",
          titulo: T("Sem conexão com o servidor"),
          texto:
            T("Este coletor ainda não baixou a lista de colaboradores dos postos que atende, então não dá para conferir o seu CPF sem internet. Tente de novo quando a conexão voltar."),
        });
        return;
      }

      if (linhas.length === 0) {
        setAviso(
          viaRoster
            ? {
                tom: "alerta",
                titulo: T("CPF não encontrado (sem conexão)"),
                // Offline a lista só tem os postos DESTE coletor, então "não achei"
                // não distingue "não é da empresa" de "é de outro posto" — e dizer
                // uma das duas seria chutar.
                texto:
                  T("Sem internet, o coletor confere o CPF pela lista dos postos que atende, baixada na última conexão. Este CPF não está nela: pode não ser da empresa, ser de outro posto ou ter sido cadastrado depois. Tente de novo quando a internet voltar ou procure o seu fiscal imediato."),
              }
            : {
                tom: "alerta",
                titulo: T("CPF não cadastrado no Tirvu+"),
                texto:
                  T("Este CPF não está no cadastro da empresa. Procure o seu fiscal imediato."),
              },
        );
        return;
      }

      const nome = String(
        linhas.find((p) => String(p.nome ?? "").trim())?.nome ?? "",
      ).trim();

      /* O contrato que ESTE coletor atende — nunca `linhas[0]`.

         `linhas[0]` era o 1º contrato do CPF em qualquer posto (o servidor ordena
         por ativo e nome), e era ele que ia para a contagem de biometrias e para
         a SONDAGEM, que cria vínculo e propaga. O contrato do posto só entrava na
         câmera. Resultado: o coletor vinculava um contrato e fotografava para
         outro, e a pessoa passava a bater no cadastro de outro posto. */
      const candidatos = CadastroPorCpf.permitidos(
        linhas,
        idsPermitidos,
        consulta.origem,
      );

      if (candidatos.length === 0) {
        const lotacoes = [
          ...new Set(
            linhas.map(
              (p) => String(p.posto ?? "").toUpperCase() || `posto ${p.id_adm_cliente}`,
            ),
          ),
        ];
        setAviso({
          tom: "alerta",
          titulo: T("Este coletor não atende o seu posto"),
          texto:
            T("{v} está em {lista}, e este Tirvu TAB atende {lista2}. Cadastre-se no coletor do seu posto ou peça ao fiscal para vincular este posto no TirvuAdm.", { v: nome || T("Você"), lista: lotacoes.join(", "), lista2: [...idsPermitidos].map(nomeDoPosto).join(", ") }),
        });
        return;
      }

      // Mais de um contrato nos postos deste coletor: a pessoa CONFIRMA qual é o
      // dela, vendo nome e posto. É nele que a face e o ponto vão cair, e
      // escolher calado foi o que mandou gente para o cadastro de outro posto.
      if (candidatos.length > 1) {
        setEscolha({ candidatos, viaRoster, nome });
        setFase("escolher");
        return;
      }

      await prosseguir(candidatos[0], viaRoster, nome);
    } finally {
      setConferindo(false);
    }
  }, [conferindo, cpf, idsPermitidos, nomeDoPosto, hash, idTab, prosseguir]);

  /** A pessoa tocou no contrato dela, na tela de escolha. */
  const escolherContrato = useCallback(
    async (permitida: ColaboradorCadastro) => {
      if (!escolha || conferindo) return;
      const { viaRoster, nome } = escolha;
      setEscolha(null);
      // Volta à tela do CPF: é nela que os avisos (inativo, já cadastrado) moram.
      setFase("cpf");
      setConferindo(true);
      try {
        await prosseguir(permitida, viaRoster, nome);
      } finally {
        setConferindo(false);
      }
    },
    [escolha, conferindo, prosseguir],
  );

  return (
    <Modal
      visible={visivel}
      transparent
      animationType="none"
      onRequestClose={aoFechar}
      supportedOrientations={["portrait", "landscape"]}
    >
      <Animated.View
        style={[estiloPainel, { flex: 1, backgroundColor: FUNDO }]}
      >
        {fase === "camera" && pessoa ? (
          <CapturaBiometria
            hash={hash}
            idCliente={idCliente}
            idTab={idTab}
            idEmpresa={idEmpresa}
            pessoaFixa={pessoa}
            substituir={substituindo}
            offline={offline}
            aoFechar={() => {
              // Voltar de uma ATUALIZAÇÃO devolve à escolha, não ao CPF: a pessoa
              // já se identificou, e mandá-la digitar tudo de novo por ter
              // desistido da foto seria castigo.
              if (substituindo) {
                setSubstituindo(false);
                setFase("existente");
                return;
              }
              setPessoa(null);
              setFase("cpf");
              setCpf("");
            }}
            aoCadastrar={(info) => {
              aoCadastrar();
              setAtualizada(!!info?.atualizada);
              // Foto trocada NÃO é "reaproveitada": a conclusão tem de dizer que a
              // biometria mudou, senão a pessoa sai achando que nada aconteceu e
              // volta amanhã com o mesmo problema.
              setReaproveitada(!!info?.jaExistia && !info?.atualizada);
              setPendente(!!info?.pendente);
              setColetores(info?.coletores ?? 0);
              setFase("sucesso");
              // Cadastro PENDENTE não recalcula: a face já está no índice local e em
              // disco, e sincronizar agora só tentaria o servidor que acabou de não
              // responder — deixando "Recalculando biometrias..." girando na tela
              // durante o timeout, para nada.
              if (!info?.pendente) concluirCadastro();
            }}
          />
        ) : fase === "escolher" && escolha ? (
          <EscolherContrato
            candidatos={escolha.candidatos}
            nomeReserva={escolha.nome}
            nomeDoPosto={nomeDoPosto}
            aoEscolher={escolherContrato}
            aoCancelar={() => {
              setEscolha(null);
              setCpf("");
              setFase("cpf");
            }}
          />
        ) : fase === "existente" && pessoa ? (
          <JaCadastrado
            nome={pessoa.nome}
            preparando={preparandoTroca}
            avisoTroca={avisoTroca}
            aoUsarExistente={() => {
              setReaproveitada(true);
              setFase("sucesso");
              concluirCadastro();
            }}
            aoAtualizar={() => {
              if (preparandoTroca) return;
              setAvisoTroca(null);
              iniciarTroca(pessoa, offline).then((recusa) => {
                if (recusa) setAvisoTroca(recusa);
              });
            }}
            aoCancelar={() => {
              setPessoa(null);
              setCpf("");
              setAvisoTroca(null);
              setFase("cpf");
            }}
          />
        ) : fase === "sucesso" ? (
          <Sucesso
            nome={pessoa?.nome ?? ""}
            reaproveitada={reaproveitada}
            atualizada={atualizada}
            pendente={pendente}
            coletores={coletores}
            recalculando={recalculando}
            aoConcluir={() => {
              // Saiu antes de a galeria recarregar (ou ela falhou): dispara sem
              // esperar. A Home mostra o próprio indicador de "Preparando
              // biometrias" e ninguém fica olhando para uma tela travada.
              if (!pendente && !recalculouRef.current && !recalculando) {
                aoRecalcular().catch(() => {});
              }
              setPessoa(null);
              setCpf("");
              setFase("cpf");
              aoFechar();
            }}
          />
        ) : (
          <LinearGradient
            colors={["#dbeaf0", "#f3f8fb"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ flex: 1 }}
          >
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={{
                  flexGrow: 1,
                  paddingBottom: insets.bottom + 24,
                }}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <View
                  style={{
                    backgroundColor: Theme.Colors.Primary,
                    paddingHorizontal: 18,
                    paddingTop: insets.top + 14,
                    paddingBottom: 54,
                    borderBottomLeftRadius: 26,
                    borderBottomRightRadius: 26,
                  }}
                >
                  <View
                    style={{ flexDirection: "row", justifyContent: "flex-end" }}
                  >
                    <Pressable
                      onPress={aoFechar}
                      hitSlop={10}
                      style={{ padding: 6 }}
                    >
                      <Ionicons name="close" size={24} color="white" />
                    </Pressable>
                  </View>

                  <View
                    style={{ flexDirection: "row", alignItems: "center", gap: 12 }}
                  >
                    <Ionicons name="person-add" size={26} color="white" />
                    <View style={{ flex: 1 }}>
                      <Text
                        style={{
                          color: "white",
                          fontSize: 23,
                          fontFamily: Theme.FontFamily.Bold,
                        }}
                      >
                        {T("Cadastro")}
                      </Text>
                      <Text
                        style={{
                          color: "rgba(255,255,255,0.7)",
                          fontSize: 13,
                          marginTop: 1,
                        }}
                      >
                        {T("Cadastre a sua biometria facial")}
                      </Text>
                    </View>
                  </View>
                </View>

                <View
                  style={{
                    marginHorizontal: 18,
                    marginTop: -30,
                    backgroundColor: "white",
                    borderRadius: 20,
                    padding: 22,
                    shadowColor: "#254550",
                    shadowOpacity: 0.1,
                    shadowRadius: 12,
                    shadowOffset: { width: 0, height: 4 },
                    elevation: 3,
                  }}
                >
                  <Text
                    style={{ fontSize: 14, lineHeight: 20, color: "#5b7683" }}
                  >
                    {T("Informe o seu CPF. Vamos conferir o seu cadastro e se este coletor atende o seu posto de serviço.")}
                  </Text>

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      marginTop: 18,
                      borderWidth: 1,
                      borderColor: "#d5e3e9",
                      borderRadius: 14,
                      paddingHorizontal: 14,
                      height: 56,
                      backgroundColor: "#f8fbfc",
                    }}
                  >
                    <MaterialCommunityIcons
                      name="card-account-details-outline"
                      size={20}
                      color={TEXTO_SUAVE}
                    />
                    <TextInput
                      value={cpf}
                      onChangeText={(v) => {
                        setCpf(mascararCpf(v));
                        if (aviso) setAviso(null);
                      }}
                      onSubmitEditing={conferir}
                      placeholder="000.000.000-00"
                      placeholderTextColor="#a8bcc5"
                      keyboardType="number-pad"
                      returnKeyType="done"
                      maxLength={14}
                      style={{
                        flex: 1,
                        fontSize: 19,
                        letterSpacing: 1,
                        color: TEXTO_ESCURO,
                        fontFamily: Theme.FontFamily.SemiBold,
                      }}
                    />
                  </View>

                  {aviso ? (
                    <View
                      style={{
                        flexDirection: "row",
                        gap: 10,
                        marginTop: 16,
                        padding: 14,
                        borderRadius: 16,
                        backgroundColor:
                          aviso.tom === "erro" ? "#fef2f2" : "#fffbeb",
                        borderWidth: 1,
                        borderColor:
                          aviso.tom === "erro" ? "#fecaca" : "#fde68a",
                      }}
                    >
                      <MaterialCommunityIcons
                        name={
                          aviso.tom === "erro"
                            ? "close-circle-outline"
                            : "alert-outline"
                        }
                        size={19}
                        color={aviso.tom === "erro" ? "#b91c1c" : "#b45309"}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            fontFamily: Theme.FontFamily.SemiBold,
                            fontSize: 13,
                            color: aviso.tom === "erro" ? "#991b1b" : "#92400e",
                          }}
                        >
                          {TM(aviso.titulo)}
                        </Text>
                        <Text
                          style={{
                            fontSize: 12,
                            lineHeight: 17,
                            marginTop: 2,
                            color: aviso.tom === "erro" ? "#991b1b" : "#92400e",
                          }}
                        >
                          {TM(aviso.texto)}
                        </Text>

                        {aviso.acao ? (
                          <Pressable
                            onPress={aviso.acao.onPress}
                            disabled={preparandoTroca}
                            style={{
                              marginTop: 12,
                              height: 44,
                              borderRadius: 12,
                              alignItems: "center",
                              justifyContent: "center",
                              flexDirection: "row",
                              gap: 7,
                              // Sólido sobre o card do aviso: contorno sobre o
                              // amarelo claro some, e um botão que não parece
                              // botão não é tocado.
                              backgroundColor:
                                aviso.tom === "erro" ? "#b91c1c" : "#b45309",
                              opacity: preparandoTroca ? 0.7 : 1,
                            }}
                          >
                            {preparandoTroca ? (
                              <ActivityIndicator size="small" color="white" />
                            ) : (
                              <Ionicons
                                name={aviso.acao.icone}
                                size={17}
                                color="white"
                              />
                            )}
                            <Text
                              style={{
                                color: "white",
                                fontFamily: Theme.FontFamily.Bold,
                                fontSize: 14,
                              }}
                            >
                              {preparandoTroca
                                ? T("Preparando a conferência...")
                                : TM(aviso.acao.rotulo)}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  ) : null}

                  <Pressable
                    onPress={conferir}
                    disabled={conferindo || soDigitos(cpf).length !== 11}
                    style={{
                      marginTop: 20,
                      height: 56,
                      borderRadius: 16,
                      alignItems: "center",
                      justifyContent: "center",
                      flexDirection: "row",
                      gap: 10,
                      backgroundColor: Theme.Colors.Primary,
                      opacity:
                        conferindo || soDigitos(cpf).length !== 11 ? 0.5 : 1,
                    }}
                  >
                    {conferindo ? (
                      <ActivityIndicator size="small" color="white" />
                    ) : (
                      <Ionicons name="arrow-forward" size={19} color="white" />
                    )}
                    <Text
                      style={{
                        color: "white",
                        fontFamily: Theme.FontFamily.Bold,
                        fontSize: 16,
                      }}
                    >
                      {conferindo ? T("Conferindo...") : T("Continuar")}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            </KeyboardAvoidingView>
          </LinearGradient>
        )}
      </Animated.View>
    </Modal>
  );
}

/** Confirmação depois de salvar. Fecha no toque — o coletor tem fila atrás. */
/** "Registrar ponto" em destaque no meio das frases de sucesso (parte do TJ). */
function RegistrarPontoDestaque() {
  return <Text style={{ fontFamily: Theme.FontFamily.SemiBold }}>{T("Registrar ponto")}</Text>;
}

function Sucesso({
  nome,
  reaproveitada,
  atualizada,
  pendente,
  coletores,
  recalculando,
  aoConcluir,
}: {
  nome: string;
  /** A face já existia: nada de novo foi fotografado, só o vínculo. */
  reaproveitada: boolean;
  /** A face existente foi REESCRITA com a foto tirada agora. */
  atualizada: boolean;
  /**
   * Gravado só neste aparelho, sem conexão. A pessoa JÁ bate ponto aqui; o que
   * falta é o servidor receber a biometria, que acontece sozinho quando a rede
   * voltar. A tela não pode dizer "substituída em todos os coletores" — ainda
   * não é verdade.
   */
  pendente: boolean;
  /** Em quantos coletores a biometria vale, este incluído (0 = não se sabe). */
  coletores: number;
  /** A galeria está sendo recarregada com a biometria nova. */
  recalculando: boolean;
  aoConcluir: () => void;
}) {
  const insets = useSafeAreaInsets();

  return (
    <LinearGradient
      colors={["#dbeaf0", "#f3f8fb"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 28,
        paddingBottom: insets.bottom,
      }}
    >
      <View
        style={{
          width: 92,
          height: 92,
          borderRadius: 46,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#dcfce7",
        }}
      >
        <Ionicons
          name="checkmark-circle"
          size={56}
          color={Theme.Colors.Success}
        />
      </View>

      <Text
        style={{
          marginTop: 20,
          fontSize: 22,
          fontFamily: Theme.FontFamily.Bold,
          color: TEXTO_ESCURO,
          textAlign: "center",
        }}
      >
        {pendente
          ? atualizada
            ? T("Biometria atualizada neste coletor")
            : T("Biometria cadastrada neste coletor")
          : atualizada
            ? T("Biometria atualizada")
            : reaproveitada
              ? T("Coletor liberado")
              : T("Biometria cadastrada")}
      </Text>
      <Text
        style={{
          marginTop: 8,
          fontSize: 14,
          lineHeight: 20,
          color: "#5b7683",
          textAlign: "center",
        }}
      >
        {/* Uma chave inteira por mensagem, com e sem o nome (cada idioma monta a sua
            frase); o "Registrar ponto" em destaque é a parte {n} do TJ. */}
        {pendente
          ? nome
            ? TJ("{0}, você já pode tocar em {1} neste coletor. Estamos sem conexão agora: a sua biometria ficou guardada aqui e é enviada ao servidor sozinha quando a internet voltar — e aí passa a valer também nos outros coletores do seu posto.", [nome.toUpperCase(), <RegistrarPontoDestaque key="rp" />])
            : TJ("Você já pode tocar em {0} neste coletor. Estamos sem conexão agora: a sua biometria ficou guardada aqui e é enviada ao servidor sozinha quando a internet voltar — e aí passa a valer também nos outros coletores do seu posto.", [<RegistrarPontoDestaque key="rp" />])
          : atualizada
            ? nome
              ? TJ("{0}, sua foto foi substituída em todos os coletores. Toque em {1} e confira se o reconhecimento melhorou.", [nome.toUpperCase(), <RegistrarPontoDestaque key="rp" />])
              : TJ("Sua foto foi substituída em todos os coletores. Toque em {0} e confira se o reconhecimento melhorou.", [<RegistrarPontoDestaque key="rp" />])
            : reaproveitada
              ? nome
                ? TJ("{0}, você já tinha biometria cadastrada, então aproveitamos a que já existe — nenhuma foto nova foi guardada. Este coletor já reconhece você: toque em {1} na tela inicial.", [nome.toUpperCase(), <RegistrarPontoDestaque key="rp" />])
                : TJ("Você já tinha biometria cadastrada, então aproveitamos a que já existe — nenhuma foto nova foi guardada. Este coletor já reconhece você: toque em {0} na tela inicial.", [<RegistrarPontoDestaque key="rp" />])
              : nome
                ? TJ("{0}, a partir de agora você já pode tocar em {1} na tela inicial.", [nome.toUpperCase(), <RegistrarPontoDestaque key="rp" />])
                : TJ("A partir de agora você já pode tocar em {0} na tela inicial.", [<RegistrarPontoDestaque key="rp" />])}
      </Text>

      {/* Propagação. Sem este aviso a pessoa não tem como saber que as outras
          portarias já a reconhecem, e repete o cadastro em cada uma — justamente
          o trabalho que a propagação existe para poupar. */}
      {!pendente && coletores > 1 ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            marginTop: 18,
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderRadius: 14,
            alignSelf: "stretch",
            backgroundColor: "#e7f6ec",
          }}
        >
          <Ionicons
            name="tablet-portrait-outline"
            size={20}
            color={Theme.Colors.Success}
          />
          <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: "#2f5b40" }}>
            {TJ("Também vale em {0}, sem precisar se cadastrar de novo neles.", [<Text style={{ fontFamily: Theme.FontFamily.SemiBold }}>
              {coletores - 1 === 1
                ? T("mais 1 coletor")
                : T("mais {v} coletores", { v: coletores - 1 })}
            </Text>])}</Text>
        </View>
      ) : null}

      {/* Recálculo da galeria em curso.
          Ocupa o lugar ANTES do botão e não o bloqueia: a pessoa já está
          cadastrada e reconhecível pelo descritor em memória — segurar o
          "Concluir" até a rede responder prenderia quem tem uma fila atrás. */}
      {recalculando ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginTop: 20,
          }}
        >
          <ActivityIndicator size="small" color={Theme.Colors.Primary} />
          <Text style={{ color: "#5b7683", fontSize: 13 }}>
            {T("Recalculando biometrias do coletor...")}
          </Text>
        </View>
      ) : null}

      <Pressable
        onPress={aoConcluir}
        style={{
          marginTop: recalculando ? 16 : 28,
          height: 54,
          alignSelf: "stretch",
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: Theme.Colors.Primary,
        }}
      >
        <Text
          style={{
            color: "white",
            fontFamily: Theme.FontFamily.Bold,
            fontSize: 16,
          }}
        >
          {T("Concluir")}
        </Text>
      </Pressable>
    </LinearGradient>
  );
}

/**
 * A pessoa já tem biometria — o que fazer com ela.
 *
 * Duas saídas legítimas e o app não tem como escolher entre elas: quem chegou
 * aqui pode estar só se vinculando a mais um coletor (a face serve, e tirar foto
 * nova seria trabalho jogado fora) ou pode ter vindo justamente porque o
 * reconhecimento falha nela — e aí o problema É a foto do cadastro.
 *
 * "Continuar" vem primeiro e em destaque porque é o caso comum. A atualização
 * fica ao lado, explicada, para quem sabe que não está sendo reconhecido — e ela
 * só troca a foto se o rosto novo conferir 1:1 com a foto atual. Recusada, o
 * botão sai e fica o motivo: insistir não muda nada, o caminho é a troca pelo
 * TirvuAdm.
 */
function JaCadastrado({
  nome,
  preparando,
  avisoTroca,
  aoUsarExistente,
  aoAtualizar,
  aoCancelar,
}: {
  nome: string;
  /** Recarregando a galeria para ter contra o que conferir a troca. */
  preparando: boolean;
  /** A troca foi recusada: o porquê. */
  avisoTroca: string | null;
  aoUsarExistente: () => void;
  aoAtualizar: () => void;
  aoCancelar: () => void;
}) {
  const insets = useSafeAreaInsets();

  return (
    <LinearGradient
      colors={["#dbeaf0", "#f3f8fb"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        paddingBottom: insets.bottom,
      }}
    >
      <View
        style={{
          backgroundColor: "white",
          borderRadius: 20,
          padding: 22,
          width: "100%",
          maxWidth: 460,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Ionicons
            name="shield-checkmark"
            size={24}
            color={Theme.Colors.Success}
          />
          <Text
            style={{
              flex: 1,
              color: TEXTO_ESCURO,
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 18,
            }}
          >
            {T("Você já tem biometria")}
          </Text>
        </View>

        <Text
          style={{
            color: "#5b7683",
            fontSize: 13.5,
            lineHeight: 20,
            marginTop: 10,
          }}
        >
          {nome
            ? T("{nome}, sua biometria já está cadastrada e vale em todos os coletores. Este aparelho já foi liberado para você.", { nome: nome.toUpperCase() })
            : T("Sua biometria já está cadastrada e vale em todos os coletores. Este aparelho já foi liberado para você.")}
        </Text>

        <Pressable
          onPress={aoUsarExistente}
          style={{
            marginTop: 20,
            height: 54,
            borderRadius: 16,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: 8,
            backgroundColor: Theme.Colors.Primary,
          }}
        >
          <Ionicons name="checkmark" size={19} color="white" />
          <Text
            style={{
              color: "white",
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 16,
            }}
          >
            {T("Continuar assim")}
          </Text>
        </Pressable>

        <View
          style={{
            marginTop: 18,
            borderTopWidth: 1,
            borderTopColor: "#eef3f5",
            paddingTop: 16,
          }}
        >
          {avisoTroca ? (
            <View
              style={{
                flexDirection: "row",
                gap: 9,
                padding: 12,
                borderRadius: 14,
                backgroundColor: "#fffbeb",
                borderWidth: 1,
                borderColor: "#fde68a",
              }}
            >
              <MaterialCommunityIcons
                name="shield-alert-outline"
                size={19}
                color="#b45309"
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontFamily: Theme.FontFamily.SemiBold,
                    fontSize: 13,
                    color: "#92400e",
                  }}
                >
                  {T("Troca de foto pelo TirvuAdm")}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    lineHeight: 17,
                    marginTop: 2,
                    color: "#92400e",
                  }}
                >
                  {avisoTroca}
                </Text>
              </View>
            </View>
          ) : (
            <>
              <Text style={{ color: TEXTO_SUAVE, fontSize: 12.5, lineHeight: 18 }}>
                {T("O coletor não está reconhecendo você? Tire uma foto nova para substituir a do cadastro. Antes de trocar, o coletor confere que o rosto novo é o mesmo da foto atual.")}
              </Text>

              <Pressable
                onPress={aoAtualizar}
                disabled={preparando}
                style={{
                  marginTop: 12,
                  height: 50,
                  borderRadius: 14,
                  borderWidth: 1.5,
                  borderColor: Theme.Colors.Primary,
                  alignItems: "center",
                  justifyContent: "center",
                  flexDirection: "row",
                  gap: 8,
                  opacity: preparando ? 0.6 : 1,
                }}
              >
                {preparando ? (
                  <ActivityIndicator size="small" color={Theme.Colors.Primary} />
                ) : (
                  <Ionicons
                    name="camera-reverse-outline"
                    size={19}
                    color={Theme.Colors.Primary}
                  />
                )}
                <Text
                  style={{
                    color: Theme.Colors.Primary,
                    fontFamily: Theme.FontFamily.Bold,
                    fontSize: 15,
                  }}
                >
                  {preparando ? T("Preparando a conferência...") : T("Atualizar minha foto")}
                </Text>
              </Pressable>
            </>
          )}
        </View>

        <Pressable
          onPress={aoCancelar}
          style={{
            marginTop: 12,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: "#526f7b", fontSize: 13 }}>{T("Cancelar")}</Text>
        </Pressable>
      </View>
    </LinearGradient>
  );
}

/**
 * O CPF tem mais de um contrato nos postos deste coletor: a pessoa diz qual é o
 * dela.
 *
 * Não é detalhe de tela. É nesse contrato que a face vai ser vinculada e o ponto
 * vai cair, e o app escolhia calado o 1º da lista do servidor — que podia ser o
 * de outro posto ou um cadastro antigo. O preferido (o que este coletor já
 * reconhece, depois ativo e mais recente) vem primeiro e marcado; a pessoa
 * confere nome e posto e toca.
 */
function EscolherContrato({
  candidatos,
  nomeReserva,
  nomeDoPosto,
  aoEscolher,
  aoCancelar,
}: {
  candidatos: ColaboradorCadastro[];
  /** Nome a mostrar quando a linha vier sem nome. */
  nomeReserva: string;
  nomeDoPosto: (id: number) => string;
  aoEscolher: (c: ColaboradorCadastro) => void;
  aoCancelar: () => void;
}) {
  const insets = useSafeAreaInsets();

  return (
    <LinearGradient
      colors={["#dbeaf0", "#f3f8fb"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        paddingBottom: insets.bottom,
      }}
    >
      <View
        style={{
          backgroundColor: "white",
          borderRadius: 20,
          padding: 22,
          width: "100%",
          maxWidth: 460,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <MaterialCommunityIcons
            name="card-account-details-outline"
            size={24}
            color={Theme.Colors.Primary}
          />
          <Text
            style={{
              flex: 1,
              color: TEXTO_ESCURO,
              fontFamily: Theme.FontFamily.Bold,
              fontSize: 18,
            }}
          >
            {T("Qual é o seu cadastro?")}
          </Text>
        </View>

        <Text
          style={{
            color: "#5b7683",
            fontSize: 13.5,
            lineHeight: 20,
            marginTop: 10,
          }}
        >
          {T("Este CPF tem mais de um cadastro nos postos deste coletor. Confira o nome e o posto e toque no seu — é nele que a biometria e o ponto vão ficar.")}
        </Text>

        <ScrollView style={{ maxHeight: 320, marginTop: 14 }}>
          {candidatos.map((c, i) => {
            const preferido = i === 0;
            const inativo = !!c.ativo_inativo && c.ativo_inativo !== "A";
            const posto =
              String(c.posto ?? "").trim().toUpperCase() ||
              nomeDoPosto(Number(c.id_adm_cliente));
            return (
              <Pressable
                key={String(c.id_adm_colaborador)}
                onPress={() => aoEscolher(c)}
                style={{
                  marginBottom: 10,
                  padding: 14,
                  borderRadius: 14,
                  borderWidth: preferido ? 1.5 : 1,
                  borderColor: preferido ? Theme.Colors.Primary : "#e3edf1",
                  backgroundColor: preferido ? "#f1f8fc" : "white",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: TEXTO_ESCURO,
                      fontFamily: Theme.FontFamily.SemiBold,
                      fontSize: 15,
                    }}
                  >
                    {String(c.nome || nomeReserva).toUpperCase()}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={{ color: TEXTO_SUAVE, fontSize: 12.5, marginTop: 3 }}
                  >
                    {posto}
                    {inativo ? T(" · inativo") : ""}
                    {preferido ? T(" · mais provável") : ""}
                  </Text>
                </View>
                <Ionicons
                  name="chevron-forward"
                  size={19}
                  color={preferido ? Theme.Colors.Primary : "#b6c8d0"}
                />
              </Pressable>
            );
          })}
        </ScrollView>

        <Pressable
          onPress={aoCancelar}
          style={{
            marginTop: 4,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: "#526f7b", fontSize: 13 }}>{T("Cancelar")}</Text>
        </Pressable>
      </View>
    </LinearGradient>
  );
}
