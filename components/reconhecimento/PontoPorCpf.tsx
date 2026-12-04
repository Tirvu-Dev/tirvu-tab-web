import { useTabAuth } from "@/contexts/TabAuthContext";
import type { PostoPermitido } from "@/services/Api";
import { FaceEngine } from "@/services/FaceEngine";
import {
  FaceGaleria,
  type ColaboradorCadastro,
  type PessoaGaleria,
} from "@/services/FaceGaleria";
import {
  CadastroPorCpf,
  type BuscaCpf,
  type OrigemCpf,
} from "@/services/RosterOffline";
import { Theme, validaCpf } from "@/utils/Utils";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { T, TJ, TM } from "@/utils/i18n";

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

const soDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");

/** 000.000.000-00 conforme digita. A máscara é pintura — a validação usa dígitos. */
const mascararCpf = (v: string) => {
  const d = soDigitos(v).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
};

type Aviso = { tom: "erro" | "alerta"; titulo: string; texto: string };

/**
 * Quantas fotos a captura tenta até achar um rosto nelas.
 *
 * Três: a primeira costuma sair com a pessoa ainda olhando para o teclado; a
 * segunda e a terceira vêm depois do "olhe para a câmera". Mais que isso é
 * câmera tapada ou rosto coberto, e insistir só prende a fila.
 */
const TENTATIVAS_FOTO = 3;

/** Contagem regressiva antes de cada foto, em passos. */
const CONTAGEM = 3;
const PASSO_CONTAGEM_MS = 900;

/** "cpf": digitando · "escolher": mais de um contrato · "foto": contagem e captura. */
type Etapa = "cpf" | "escolher" | "foto";

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const apagar = (uri?: string | null) => {
  if (!uri) return;
  FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
};

/**
 * Registro de ponto por CPF — a saída de emergência do reconhecimento facial.
 *
 * ── O que é, e o que NÃO é ──────────────────────────────────────────────────
 * Aparece só depois que a câmera desistiu de identificar, e só nos coletores em
 * que o fiscal ligou `permite_registro_cpf` no TirvuAdm. É o caminho de quem
 * está com o rosto machucado, de máscara, de boné no contraluz, ou simplesmente
 * de quem o modelo não reconhece naquele dia — gente que existe no cadastro e
 * está no posto certo, mas ficaria sem bater ponto.
 *
 * ── Decisão do dono: SÓ o CPF, com FOTO obrigatória ─────────────────────────
 * O rosto não é conferido aqui: a identificação vale o que vale um número
 * digitado, e qualquer um que saiba o CPF de outra pessoa passa. O que sobra
 * como prova de quem estava na frente do coletor é a FOTO, e por isso ela só
 * conta se tiver um ROSTO detectado — foto de teto, de ombro ou de câmera tapada
 * não é prova de nada. Sem rosto, sem batida. A batida vai marcada como "por
 * CPF" pela tela (`viaCpf`), para o RH separar das faciais.
 *
 * O que este componente confere, sem o rosto:
 *
 *   1. o CPF é válido (dígito verificador, antes de qualquer rede);
 *   2. existe — na GALERIA deste coletor, no servidor ou na lista em disco dos
 *      postos (ver `CadastroPorCpf`): funciona SEM INTERNET;
 *   3. a lotação está entre os postos que ESTE coletor atende — ou a pessoa está
 *      na galeria dele, que é quem o reconhecimento facial também aceitaria;
 *   4. a situação deixa bater: ativo, ou demissão de ontem em diante (a mesma
 *      regra da galeria);
 *   5. `registra_ponto` permite;
 *   6. a foto tem um rosto.
 */
export default function PontoPorCpf({
  visivel,
  aoFechar,
  aoIdentificar,
  hash,
  postos,
  capturar,
}: {
  visivel: boolean;
  aoFechar: () => void;
  /**
   * Passou em tudo: o pai registra.
   *
   * Com `capturar`, a foto vem junto — já com rosto detectado. Sem ela, vem só
   * a pessoa e o pai fotografa (uma tentativa, com a mesma exigência de rosto).
   */
  aoIdentificar: (pessoa: PessoaGaleria, foto?: string | null) => void;
  hash: string;
  postos: PostoPermitido[] | null | undefined;
  /**
   * A captura da câmera da tela (a fila de capturas do pai — duas capturas
   * simultâneas na mesma câmera falham). Com ela este componente faz a contagem
   * 3-2-1, confere o rosto em cada foto e tenta de novo, orientando, até
   * `TENTATIVAS_FOTO` vezes.
   */
  capturar?: () => Promise<string | null>;
}) {
  // O dispositivo sai da sessão, e não de uma prop: é dele que depende a lista
  // em disco dos postos — lista de outro vínculo não pode conferir lotação aqui.
  const { sessao } = useTabAuth();
  const idTab = Number(sessao?.id_adm_cliente_tab) || 0;

  const [cpf, setCpf] = useState("");
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [conferindo, setConferindo] = useState(false);
  const [etapa, setEtapa] = useState<Etapa>("cpf");
  /** Mais de um contrato do CPF que este coletor atende, do preferido ao último. */
  const [escolha, setEscolha] = useState<{
    candidatos: ColaboradorCadastro[];
    origem: OrigemCpf;
  } | null>(null);
  /** Quem está sendo fotografado — nome e posto na tela durante a contagem. */
  const [fotografando, setFotografando] = useState<{
    nome: string;
    posto: string;
  } | null>(null);
  const [contagem, setContagem] = useState(0);
  const [dica, setDica] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);

  /**
   * Cada conferência tem um número; fechar, sumir da tela ou começar outra
   * invalida a anterior. Sem isto, uma busca ou uma contagem em voo terminaria
   * DEPOIS de a pessoa desistir e registraria o ponto de quem já foi embora.
   */
  const execucaoRef = useRef(0);
  /** Desmontado também invalida: toda conferência pergunta pelos dois. */
  const montadoRef = useRef(true);
  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
    };
  }, []);

  /** Volta ao estado de quem acabou de abrir: sem CPF de ninguém na tela. */
  const limpar = useCallback(() => {
    setCpf("");
    setAviso(null);
    setEtapa("cpf");
    setEscolha(null);
    setFotografando(null);
    setContagem(0);
    setDica(null);
    setTentativa(0);
  }, []);

  // Escondido = cancelado. O painel fica na parede: o CPF de quem saiu não pode
  // estar lá para o próximo, e nada do que estava em curso pode continuar.
  useEffect(() => {
    if (visivel) return;
    execucaoRef.current++;
    limpar();
  }, [visivel, limpar]);

  // `Array.isArray` e não `?? []`: a sessão vem do disco, gravada por outra
  // versão do app, e um `postos` com o formato errado já derrubou tela aqui.
  const lista = useMemo(() => (Array.isArray(postos) ? postos : []), [postos]);

  const idsPermitidos = useMemo(
    () => new Set(lista.map((p) => Number(p.id_adm_cliente))),
    [lista],
  );

  // Apelido primeiro: é o nome pelo qual a pessoa reconhece o posto, e é também
  // o que vem em `ColaboradorCadastro.posto`.
  const nomeDoPosto = useCallback(
    (id: number) => {
      const p = lista.find((x) => Number(x.id_adm_cliente) === id);
      const nome = p?.nome_apelido?.trim() || p?.nome_razao?.trim();
      return nome ? nome.toUpperCase() : `posto ${id}`;
    },
    [lista],
  );

  /**
   * O posto de um contrato, para a pessoa conferir. Vazio quando não se sabe:
   * quem vem da galeria pode ser lotado num posto que este coletor não lista, e
   * "posto 1234" na tela não ajuda ninguém a se reconhecer.
   */
  const rotuloDoPosto = useCallback(
    (c: ColaboradorCadastro) => {
      const doCadastro = String(c.posto ?? "").trim();
      if (doCadastro) return doCadastro.toUpperCase();
      const id = Number(c.id_adm_cliente);
      return lista.some((x) => Number(x.id_adm_cliente) === id) ? nomeDoPosto(id) : "";
    },
    [lista, nomeDoPosto],
  );

  const fechar = useCallback(() => {
    Keyboard.dismiss();
    execucaoRef.current++;
    limpar();
    aoFechar();
  }, [aoFechar, limpar]);

  /**
   * A contagem 3-2-1 e a foto — que só conclui com um ROSTO nela.
   *
   * Sem rosto, tenta de novo orientando, até `TENTATIVAS_FOTO`. Devolve o arquivo
   * da foto aprovada, ou null (não conseguiu, ou a conferência deixou de valer).
   * A detecção é a do próprio motor (`FaceEngine.detectar`), a mesma que o
   * reconhecimento usa para achar o rosto dominante no quadro.
   */
  const fotografar = useCallback(
    async (
      tirar: () => Promise<string | null>,
      vigente: () => boolean,
    ): Promise<string | null> => {
      setDica(null);
      for (let t = 1; t <= TENTATIVAS_FOTO; t++) {
        setTentativa(t);
        for (let n = CONTAGEM; n > 0; n--) {
          if (!vigente()) return null;
          setContagem(n);
          await esperar(PASSO_CONTAGEM_MS);
        }
        if (!vigente()) return null;
        setContagem(0);

        const uri = await tirar().catch(() => null);
        if (!vigente()) {
          apagar(uri);
          return null;
        }
        const rosto = uri ? await FaceEngine.detectar(uri).catch(() => null) : null;
        if (!vigente()) {
          apagar(uri);
          return null;
        }
        if (uri && rosto) return uri;

        apagar(uri);
        console.warn(
          `[PontoPorCpf] Foto ${t}/${TENTATIVAS_FOTO} sem rosto ` +
            `(${uri ? "nenhum rosto detectado" : "a captura falhou"}).`,
        );
        setDica(
          uri
            ? T("Não vimos o seu rosto. Olhe para a câmera, sem boné nem máscara.")
            : T("A câmera não respondeu. Olhe para a câmera: vamos tentar de novo."),
        );
      }
      return null;
    },
    [],
  );

  /**
   * Segue com o contrato já escolhido: situação, permissão e foto — e entrega.
   */
  const prosseguir = useCallback(
    async (linha: ColaboradorCadastro, execucao: number) => {
      const vigente = () => montadoRef.current && execucaoRef.current === execucao;
      const idColaborador = Number(linha.id_adm_colaborador);
      const naGaleria = FaceGaleria.porId(idColaborador);
      const nome = String(naGaleria?.nome || linha.nome || "").trim();

      // A regra de situação da GALERIA, e não mais só "ativo": quem foi desligado
      // com data continua batendo até a demissão, e o rosto dele o coletor aceita.
      const situacaoOk = await CadastroPorCpf.situacaoPermite(linha, hash, idTab);
      if (!vigente()) return;
      if (!situacaoOk) {
        setAviso({
          tom: "alerta",
          titulo: T("Cadastro inativo"),
          texto:
            T("Este CPF está inativo no cadastro da empresa e não pode registrar ponto. Procure o seu fiscal imediato."),
        });
        return;
      }

      /* Permissão de bater ponto.
       *
       * A galeria tem prioridade: o `registra_ponto` dela vem da mesma fonte que
       * o caminho biométrico usa — duas vias do coletor decidindo pelo mesmo
       * dado. O do cadastro entra quando a pessoa não está na galeria.
       *
       * A conferência acontece ANTES da câmera de propósito: fotografar alguém
       * para depois dizer que não podia é tempo perdido na frente da fila. */
      const permissao = (naGaleria?.registra_ponto ?? linha.registra_ponto ?? "S")
        .toString()
        .toUpperCase();
      if (permissao === "N") {
        setAviso({
          tom: "alerta",
          titulo: T("{v} não registra ponto", { v: nome || T("Este cadastro") }),
          texto:
            T("Este cadastro está marcado para não registrar ponto neste sistema. Se isso não estiver certo, procure o seu fiscal ou o RH."),
        });
        return;
      }

      /* Monta a pessoa no formato da galeria para reusar o `registrar` do pai —
         com ele vêm, de graça, a lotação correta na batida, a fila offline, o
         aviso falado e a tela de resultado. `fotos`/`biometrias` vão zerados
         porque é literalmente o que se sabe: ninguém foi reconhecido. */
      const pessoa: PessoaGaleria = {
        id_adm_colaborador: idColaborador,
        nome,
        cpf: linha.cpf ?? "",
        id_adm_cliente: Number(linha.id_adm_cliente) || 0,
        id_adm_empresa: Number(linha.id_adm_empresa) || 0,
        registra_ponto: "S",
        registra_almoco: naGaleria?.registra_almoco ?? "S",
        fotos: [],
        biometrias: 0,
      };

      // Sem acesso à câmera daqui, o pai fotografa — com a mesma exigência de
      // rosto, numa tentativa só.
      if (!capturar) {
        aoIdentificar(pessoa);
        limpar();
        return;
      }

      Keyboard.dismiss();
      setAviso(null);
      setFotografando({ nome, posto: rotuloDoPosto(linha) });
      setEtapa("foto");
      const foto = await fotografar(capturar, vigente);
      if (!vigente()) {
        apagar(foto);
        return;
      }
      if (!foto) {
        // O CPF fica digitado: "Continuar" tenta a foto de novo, sem redigitar.
        setEtapa("cpf");
        setFotografando(null);
        setContagem(0);
        setAviso({
          tom: "erro",
          titulo: T("Não encontramos o seu rosto na foto"),
          texto:
            T("No registro por CPF a foto do seu rosto é obrigatória, e o ponto NÃO foi registrado. Tire o boné ou a máscara, olhe para a câmera e toque em Continuar para tentar de novo."),
        });
        return;
      }

      // A foto passa a ser do pai: ele a anexa à batida e apaga a captura.
      aoIdentificar(pessoa, foto);
      limpar();
    },
    [hash, idTab, capturar, aoIdentificar, limpar, fotografar, rotuloDoPosto],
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

    // Sem a lista de postos não existe a checagem de lotação — e sem ela isto
    // vira "qualquer CPF do tenant bate ponto aqui". Melhor não abrir.
    if (idsPermitidos.size === 0) {
      setAviso({
        tom: "erro",
        titulo: T("Postos do coletor não carregados"),
        texto:
          T("Este Tirvu TAB está sem a lista de postos permitidos, então não dá para conferir a sua lotação. Chame o fiscal."),
      });
      return;
    }

    const execucao = ++execucaoRef.current;
    const vigente = () => montadoRef.current && execucaoRef.current === execucao;

    setConferindo(true);
    try {
      /* Galeria deste coletor → servidor (só com rede, timeout curto) → lista em
         disco dos postos. Antes era servidor e mais nada: sem internet, ninguém
         batia ponto por CPF. Ver `CadastroPorCpf.buscar`. */
      let busca: BuscaCpf;
      try {
        busca = await CadastroPorCpf.buscar({
          digitos,
          hash,
          idTab,
          idsPostos: [...idsPermitidos],
          galeriaPrimeiro: true,
        });
      } catch (e: any) {
        if (!vigente()) return;
        setAviso({
          tom: "erro",
          titulo: T("Não foi possível consultar"),
          texto:
            e?.message ||
            T("Falha ao falar com o servidor. Tente novamente em instantes."),
        });
        return;
      }
      if (!vigente()) return;

      const offline = busca.origem === "roster";

      // Sem servidor e sem lista deste aparelho, não há contra o que conferir —
      // e "CPF não cadastrado" aqui seria mentira.
      if (offline && busca.semLista) {
        setAviso({
          tom: "erro",
          titulo: T("Sem conexão com o servidor"),
          texto:
            T("Este coletor ainda não baixou a lista de colaboradores dos postos que atende, então não dá para conferir o seu CPF sem internet. Tente de novo quando a conexão voltar ou procure o seu fiscal."),
        });
        return;
      }

      const { linhas } = busca;
      if (linhas.length === 0) {
        setAviso(
          offline
            ? {
                tom: "alerta",
                titulo: T("CPF não encontrado (sem conexão)"),
                // Offline só há os postos DESTE coletor: "não achei" não separa
                // "não é da empresa" de "é de outro posto".
                texto:
                  T("Sem internet, o coletor confere o CPF pela lista dos postos que atende, baixada na última conexão, e este CPF não está nela. Tente de novo quando a internet voltar ou procure o seu fiscal imediato."),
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
      const candidatos = CadastroPorCpf.permitidos(linhas, idsPermitidos, busca.origem);

      if (candidatos.length === 0) {
        const lotacoes = [
          ...new Set(
            linhas.map(
              (p) =>
                String(p.posto ?? "").toUpperCase() || `posto ${p.id_adm_cliente}`,
            ),
          ),
        ];
        setAviso({
          tom: "alerta",
          titulo: T("Este coletor não atende o seu posto"),
          texto:
            T("{v} está em {lista}, e este Tirvu TAB atende {lista2}.", { v: nome || T("Você"), lista: lotacoes.join(", "), lista2: [...idsPermitidos].map(nomeDoPosto).join(", ") }),
        });
        return;
      }

      // Mais de um contrato: a pessoa diz qual é o dela, vendo nome e posto. É
      // nele que o ponto vai cair.
      if (candidatos.length > 1) {
        setEscolha({ candidatos, origem: busca.origem });
        setEtapa("escolher");
        return;
      }

      await prosseguir(candidatos[0], execucao);
    } finally {
      setConferindo(false);
    }
  }, [conferindo, cpf, idsPermitidos, hash, idTab, nomeDoPosto, prosseguir]);

  /** A pessoa tocou no contrato dela, na etapa de escolha. */
  const escolherContrato = useCallback(
    async (c: ColaboradorCadastro) => {
      if (conferindo) return;
      setEscolha(null);
      setEtapa("cpf");
      const execucao = ++execucaoRef.current;
      setConferindo(true);
      try {
        await prosseguir(c, execucao);
      } finally {
        setConferindo(false);
      }
    },
    [conferindo, prosseguir],
  );

  if (!visivel) return null;

  // ── Contagem e foto ────────────────────────────────────────────────────────
  // O fundo fica quase transparente: a câmera da tela está logo atrás, e quem
  // precisa olhar para ela precisa se ver. O cartão com nome e posto é também a
  // última chance de conferir que o CPF digitado é o seu — e desistir — antes da
  // batida.
  if (etapa === "foto" && fotografando) {
    return (
      <View
        style={{
          ...StyleSheetAbsolute,
          backgroundColor: "rgba(4,20,26,0.25)",
          zIndex: 40,
          justifyContent: "flex-end",
          alignItems: "center",
          padding: 22,
          paddingBottom: 34,
        }}
      >
        <View
          style={{
            width: "100%",
            maxWidth: 460,
            alignItems: "center",
            backgroundColor: "rgba(6,26,33,0.86)",
            borderRadius: 22,
            paddingVertical: 20,
            paddingHorizontal: 18,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              color: "white",
              fontSize: 18,
              fontFamily: Theme.FontFamily.Bold,
            }}
          >
            {fotografando.nome.toUpperCase()}
          </Text>
          {fotografando.posto ? (
            <Text
              numberOfLines={1}
              style={{ color: "rgba(255,255,255,0.7)", fontSize: 12.5, marginTop: 2 }}
            >
              {fotografando.posto}
            </Text>
          ) : null}

          <View
            style={{
              marginTop: 16,
              width: 84,
              height: 84,
              borderRadius: 42,
              borderWidth: 3,
              borderColor: "rgba(255,255,255,0.75)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {contagem > 0 ? (
              <Text
                style={{
                  color: "white",
                  fontSize: 40,
                  lineHeight: 46,
                  fontFamily: Theme.FontFamily.Bold,
                }}
              >
                {contagem}
              </Text>
            ) : (
              <Ionicons name="camera" size={34} color="white" />
            )}
          </View>

          <Text
            style={{
              marginTop: 14,
              color: "white",
              fontSize: 15,
              textAlign: "center",
              fontFamily: Theme.FontFamily.SemiBold,
            }}
          >
            {dica ?? T("Olhe para a câmera para a foto do registro.")}
          </Text>
          {tentativa > 1 ? (
            <Text
              style={{ marginTop: 4, color: "rgba(255,255,255,0.6)", fontSize: 12 }}
            >
              {TJ("Tentativa {0} de {1}", [tentativa, TENTATIVAS_FOTO])}
            </Text>
          ) : null}

          <Pressable
            onPress={fechar}
            hitSlop={8}
            style={{
              marginTop: 16,
              height: 44,
              paddingHorizontal: 22,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.35)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: "white", fontSize: 14 }}>{T("Cancelar")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View
      style={{
        ...StyleSheetAbsolute,
        backgroundColor: "rgba(4,20,26,0.92)",
        zIndex: 40,
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            padding: 22,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 22,
              padding: 20,
              width: "100%",
              maxWidth: 460,
              alignSelf: "center",
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 11 }}
            >
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 21,
                  backgroundColor: "#eef4f7",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <MaterialCommunityIcons
                  name="card-account-details-outline"
                  size={21}
                  color={Theme.Colors.Primary}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    color: TEXTO_ESCURO,
                    fontSize: 17,
                    fontFamily: Theme.FontFamily.Bold,
                  }}
                >
                  {T("Registrar ponto com CPF")}
                </Text>
                <Text style={{ color: TEXTO_SUAVE, fontSize: 12, marginTop: 1 }}>
                  {T("Vamos conferir o seu cadastro e tirar uma foto.")}
                </Text>
              </View>
            </View>

            {etapa === "escolher" && escolha ? (
              /* Mais de um contrato do CPF neste coletor: a pessoa confere nome e
                 posto e toca no dela. O preferido (o que o coletor reconhece,
                 depois ativo e mais recente) vem primeiro e marcado. */
              <View style={{ marginTop: 16 }}>
                <Text style={{ color: "#5b7683", fontSize: 13, lineHeight: 19 }}>
                  {T("Este CPF tem mais de um cadastro neste coletor. Confira o nome e o posto e toque no seu — é nele que o ponto vai ficar.")}
                </Text>
                {escolha.candidatos.map((c, i) => {
                  const preferido = i === 0;
                  const posto = rotuloDoPosto(c);
                  return (
                    <Pressable
                      key={String(c.id_adm_colaborador)}
                      onPress={() => escolherContrato(c)}
                      disabled={conferindo}
                      style={{
                        marginTop: 10,
                        padding: 13,
                        borderRadius: 14,
                        borderWidth: preferido ? 1.5 : 1,
                        borderColor: preferido ? Theme.Colors.Primary : "#e3edf1",
                        backgroundColor: preferido ? "#f1f8fc" : "white",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          numberOfLines={1}
                          style={{
                            color: TEXTO_ESCURO,
                            fontFamily: Theme.FontFamily.SemiBold,
                            fontSize: 14.5,
                          }}
                        >
                          {String(c.nome ?? "").toUpperCase()}
                        </Text>
                        <Text
                          numberOfLines={2}
                          style={{ color: TEXTO_SUAVE, fontSize: 12, marginTop: 2 }}
                        >
                          {[
                            posto,
                            c.ativo_inativo && c.ativo_inativo !== "A" ? T("inativo") : "",
                            preferido ? T("mais provável") : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </View>
                      <Ionicons
                        name="chevron-forward"
                        size={18}
                        color={preferido ? Theme.Colors.Primary : "#b6c8d0"}
                      />
                    </Pressable>
                  );
                })}
              </View>
            ) : (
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
                  name="numeric"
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
                  autoFocus
                  style={{
                    flex: 1,
                    fontSize: 19,
                    letterSpacing: 1,
                    color: TEXTO_ESCURO,
                    fontFamily: Theme.FontFamily.SemiBold,
                  }}
                />
              </View>
            )}

            {aviso ? (
              <View
                style={{
                  flexDirection: "row",
                  gap: 10,
                  marginTop: 16,
                  padding: 14,
                  borderRadius: 16,
                  backgroundColor: aviso.tom === "erro" ? "#fef2f2" : "#fffbeb",
                  borderWidth: 1,
                  borderColor: aviso.tom === "erro" ? "#fecaca" : "#fde68a",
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
                      fontSize: 12.5,
                      lineHeight: 18,
                      marginTop: 3,
                      color: aviso.tom === "erro" ? "#b91c1c" : "#b45309",
                    }}
                  >
                    {TM(aviso.texto)}
                  </Text>
                </View>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 20 }}>
              {/* Cancelar vale também DURANTE a conferência: ela pode levar o teste
                  de conexão mais a consulta, e quem desistiu não pode ficar preso
                  esperando. O que estava em voo morre pelo `execucaoRef`. */}
              <Pressable
                onPress={fechar}
                style={{
                  flex: 1,
                  height: 52,
                  borderRadius: 16,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: 1,
                  borderColor: "#d5e3e9",
                }}
              >
                <Text
                  style={{
                    color: TEXTO_SUAVE,
                    fontFamily: Theme.FontFamily.SemiBold,
                    fontSize: 15,
                  }}
                >
                  {T("Cancelar")}
                </Text>
              </Pressable>

              {etapa === "escolher" ? null : (
                <Pressable
                  onPress={conferir}
                  disabled={conferindo}
                  style={{
                    flex: 1.4,
                    height: 52,
                    borderRadius: 16,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    backgroundColor: Theme.Colors.Primary,
                    opacity: conferindo ? 0.7 : 1,
                  }}
                >
                  {conferindo ? (
                    <ActivityIndicator size="small" color="white" />
                  ) : (
                    <Ionicons name="arrow-forward" size={18} color="white" />
                  )}
                  <Text
                    style={{
                      color: "white",
                      fontFamily: Theme.FontFamily.Bold,
                      fontSize: 15,
                    }}
                  >
                    {conferindo ? T("Conferindo...") : T("Continuar")}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/** `position: absolute` cobrindo o pai — o overlay fica por cima da câmera. */
const StyleSheetAbsolute = {
  position: "absolute" as const,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
};
