import type { TabSession } from "@/services/Api";
import { normalizarNome, Terminal, type PessoaDoTerminal } from "@/services/Terminal";
import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, TJ } from "@/utils/i18n";

const MAX_TEXTO = 2000;
const MAX_NOME = 150;
/** Nome digitado (quem não está na lista) precisa de pelo menos isto. */
const MIN_NOME = 2;
/** Janela da lista de nomes: quem bateu ponto neste terminal no último dia. */
const HORAS_DA_LISTA = 24;
/** Parado sem mexer em nada por este tempo, fecha sem enviar (o texto não fica na parede). */
const INATIVIDADE_MS = 3 * 60 * 1000;

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#5b7380";
const BORDA = "#c9dae1";
const PLACEHOLDER = "#9fb3bd";

type Fase = "editando" | "enviando" | "enviado" | "pendente";
/** "quem": escolher o nome na lista. "texto": escrever a ocorrência. */
type Etapa = "quem" | "texto";

/** As iniciais do nome (primeira e última palavra), para o círculo da lista. */
const iniciais = (nome: string) => {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  const primeira = partes[0][0] ?? "";
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? "") : "";
  return (primeira + ultima).toUpperCase();
};

/** Todas as palavras da busca aparecem no nome, em qualquer ordem ("silva joao" acha "JOÃO DA SILVA"). */
const casa = (nome: string, termos: string[]) => {
  if (termos.length === 0) return true;
  const alvo = normalizarNome(nome);
  return termos.every((t) => alvo.includes(t));
};

/**
 * Livro de ocorrências do terminal: quem está no posto escreve o que aconteceu e a central
 * recebe (`OCORRENCIA` em `tab_adm_terminal_eventos`).
 *
 * 09/11/2026: a pessoa não digita mais o nome. O livro abre numa lista pesquisável de quem
 * bateu ponto neste terminal nas últimas 24 h (`Terminal.pessoasQueBateramPonto`) e ela toca
 * no próprio nome; a ocorrência vai com o nome e o id do colaborador.
 *
 * A identificação é OBRIGATÓRIA: ocorrência de livro sem autor não vale como registro para a
 * central. Mas ninguém fica sem registrar: quem não está na lista (supervisor de ronda,
 * visitante, quem bateu ponto em outro lugar) toca em "Não estou na lista" e digita o nome;
 * com a lista vazia (coletor novo, ninguém bateu ainda), o livro já abre com o campo de
 * digitar. O nome digitado vai sem id: a central sabe que não veio da lista.
 *
 * Sem rede, a lista sai dos registros guardados no tablet e a ocorrência fica na fila do
 * aparelho; a tela diz isso.
 */
export default function LivroOcorrencia({
  visivel,
  sessao,
  idCliente,
  aoFechar,
}: {
  visivel: boolean;
  sessao: TabSession | null;
  idCliente: number;
  aoFechar: () => void;
}) {
  const insets = useSafeAreaInsets();
  /** null = ainda lendo os registros. */
  const [pessoas, setPessoas] = useState<PessoaDoTerminal[] | null>(null);
  const [etapa, setEtapa] = useState<Etapa>("quem");
  const [busca, setBusca] = useState("");
  const [escolhida, setEscolhida] = useState<PessoaDoTerminal | null>(null);
  /** Nome digitado por quem não está na lista (ou com a lista vazia). */
  const [nomeDigitado, setNomeDigitado] = useState("");
  const [texto, setTexto] = useState("");
  const [fase, setFase] = useState<Fase>("editando");
  const [erro, setErro] = useState<string | null>(null);
  const [erroNome, setErroNome] = useState<string | null>(null);
  const ultimoToque = useRef(Date.now());
  // A sessão por ref: a Home recria o objeto, e isso não pode recarregar a lista no meio
  // da escolha (voltaria para a primeira etapa com a pessoa escrevendo).
  const sessaoRef = useRef(sessao);
  sessaoRef.current = sessao;

  const fechar = useCallback(() => {
    setPessoas(null);
    setEtapa("quem");
    setBusca("");
    setEscolhida(null);
    setNomeDigitado("");
    setTexto("");
    setErro(null);
    setErroNome(null);
    setFase("editando");
    aoFechar();
  }, [aoFechar]);

  const tocar = () => {
    ultimoToque.current = Date.now();
  };

  useEffect(() => {
    if (!visivel) return;
    ultimoToque.current = Date.now();
    const t = setInterval(() => {
      if (Date.now() - ultimoToque.current > INATIVIDADE_MS) fechar();
    }, 5000);
    return () => clearInterval(t);
  }, [visivel, fechar]);

  // A lista: primeiro o que está no aparelho (na hora, sem rede); depois, por trás, o que o
  // servidor tiver de novo. A segunda leitura só troca a lista; não muda a etapa.
  useEffect(() => {
    if (!visivel) return;
    let vivo = true;
    (async () => {
      const local = await Terminal.pessoasQueBateramPonto(sessaoRef.current, {
        horas: HORAS_DA_LISTA,
      }).catch(() => [] as PessoaDoTerminal[]);
      if (!vivo) return;
      setPessoas(local);
      setEtapa(local.length > 0 ? "quem" : "texto");
      const comServidor = await Terminal.pessoasQueBateramPonto(sessaoRef.current, {
        horas: HORAS_DA_LISTA,
        rede: true,
      }).catch(() => null);
      if (vivo && comServidor) setPessoas(comServidor);
    })();
    return () => {
      vivo = false;
    };
  }, [visivel]);

  // Confirmação some sozinha.
  useEffect(() => {
    if (fase !== "enviado" && fase !== "pendente") return;
    const t = setTimeout(fechar, 4500);
    return () => clearTimeout(t);
  }, [fase, fechar]);

  const filtradas = useMemo(() => {
    const termos = normalizarNome(busca).split(" ").filter(Boolean);
    return (pessoas ?? []).filter((p) => casa(p.nome, termos));
  }, [pessoas, busca]);

  const temLista = (pessoas?.length ?? 0) > 0;

  const escolher = (p: PessoaDoTerminal) => {
    tocar();
    Haptics.selectionAsync().catch(() => {});
    setEscolhida(p);
    setNomeDigitado("");
    setErroNome(null);
    setBusca("");
    setEtapa("texto");
  };

  /** "Não estou na lista": vai digitar. O que buscou e não achou já vira o começo do nome. */
  const naoEstouNaLista = () => {
    tocar();
    setEscolhida(null);
    setNomeDigitado(busca.replace(/\s+/g, " ").trim().slice(0, MAX_NOME));
    setErroNome(null);
    setBusca("");
    setEtapa("texto");
  };

  const voltarParaLista = () => {
    tocar();
    setErroNome(null);
    setEtapa("quem");
  };

  const enviar = async () => {
    tocar();
    const nome = (escolhida?.nome ?? nomeDigitado).replace(/\s+/g, " ").trim().slice(0, MAX_NOME);
    const corpo = texto.trim();
    const faltaNome = nome.length < MIN_NOME;
    setErroNome(
      faltaNome
        ? temLista
          ? T("Escolha seu nome na lista ou digite-o.")
          : T("Digite seu nome.")
        : null,
    );
    setErro(corpo ? null : T("Escreva o que aconteceu."));
    if (faltaNome || !corpo) return;
    setFase("enviando");
    const r = await Terminal.enviarEvento(
      "OCORRENCIA",
      {
        texto: corpo,
        nome,
        // Só quem veio da lista vai com id; o nome digitado é o que a pessoa declarou.
        idColaborador: escolhida?.idColaborador || 0,
        idCliente,
      },
      { prioritario: true, sessao },
    );
    if (r.enviado || r.pendente) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setFase(r.enviado ? "enviado" : "pendente");
      return;
    }
    setFase("editando");
    setErro(r.erro || T("Não foi possível registrar. Tente de novo."));
  };

  const nomeFinal = (escolhida?.nome ?? nomeDigitado).trim();

  return (
    <Modal visible={visivel} animationType="slide" onRequestClose={fechar} statusBarTranslucent>
      <View
        style={{ flex: 1, backgroundColor: "#f2f7f9", paddingTop: insets.top }}
        onTouchStart={tocar}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingHorizontal: 20,
            paddingVertical: 16,
            backgroundColor: Theme.Colors.Primary,
          }}
        >
          <Ionicons name="book-outline" size={26} color="white" />
          <Text
            style={{ flex: 1, color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 21 }}
          >
            {T("Registrar ocorrência")}
          </Text>
          <Pressable onPress={fechar} hitSlop={14} accessibilityLabel={T("Fechar")}>
            <Ionicons name="close" size={30} color="white" />
          </Pressable>
        </View>

        {fase === "enviado" || fase === "pendente" ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 30 }}>
            <Ionicons
              name={fase === "enviado" ? "checkmark-circle" : "cloud-offline"}
              size={96}
              color={fase === "enviado" ? Theme.Colors.Success : Theme.Colors.Warning}
            />
            <Text
              style={{
                color: TEXTO_ESCURO,
                fontFamily: Theme.FontFamily.Bold,
                fontSize: 28,
                marginTop: 16,
                textAlign: "center",
              }}
            >
              {T("Ocorrência registrada")}
            </Text>
            {nomeFinal ? (
              <Text
                style={{
                  color: TEXTO_ESCURO,
                  fontFamily: Theme.FontFamily.SemiBold,
                  fontSize: 18,
                  marginTop: 8,
                  textAlign: "center",
                }}
              >
                {TJ("por {0}", [nomeFinal])}
              </Text>
            ) : null}
            <Text
              style={{ color: TEXTO_SUAVE, fontSize: 17, marginTop: 10, textAlign: "center" }}
            >
              {fase === "enviado"
                ? T("A central já recebeu.")
                : T("Sem conexão agora: ficou guardada no coletor e será enviada assim que a internet voltar.")}
            </Text>
          </View>
        ) : pessoas === null ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14 }}>
            <ActivityIndicator size="large" color={Theme.Colors.Primary} />
            <Text style={{ color: TEXTO_SUAVE, fontSize: 17 }}>{T("Carregando os nomes...")}</Text>
          </View>
        ) : etapa === "quem" ? (
          <EscolherNome
            filtradas={filtradas}
            total={pessoas.length}
            busca={busca}
            escolhidaId={escolhida ? chaveDe(escolhida) : null}
            aoBuscar={(v) => {
              tocar();
              setBusca(v.slice(0, MAX_NOME));
            }}
            aoEscolher={escolher}
            aoNaoEstar={naoEstouNaLista}
            rodape={insets.bottom}
          />
        ) : (
          <ScrollView
            contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 30 }}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={{ color: TEXTO_ESCURO, fontFamily: Theme.FontFamily.SemiBold, fontSize: 16 }}>
              {T("Quem está registrando")}
            </Text>
            {escolhida ? (
              <Pressable
                onPress={voltarParaLista}
                accessibilityRole="button"
                accessibilityLabel={T("Registrando como {nome}. Toque para trocar.", { nome: escolhida.nome })}
                style={({ pressed }) => ({
                  marginTop: 8,
                  minHeight: 66,
                  borderRadius: 14,
                  backgroundColor: pressed ? "#e9f1f4" : "white",
                  borderWidth: 1.5,
                  borderColor: Theme.Colors.Primary,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 14,
                })}
              >
                <Avatar nome={escolhida.nome} />
                <Text
                  numberOfLines={2}
                  style={{
                    flex: 1,
                    color: TEXTO_ESCURO,
                    fontFamily: Theme.FontFamily.SemiBold,
                    fontSize: 19,
                  }}
                >
                  {escolhida.nome}
                </Text>
                <Text
                  style={{
                    color: Theme.Colors.Primary,
                    fontFamily: Theme.FontFamily.SemiBold,
                    fontSize: 16,
                  }}
                >
                  {T("Trocar")}
                </Text>
                <Ionicons name="chevron-down" size={22} color={Theme.Colors.Primary} />
              </Pressable>
            ) : (
              <>
                <TextInput
                  value={nomeDigitado}
                  onChangeText={(v) => {
                    tocar();
                    setErroNome(null);
                    setNomeDigitado(v.slice(0, MAX_NOME));
                  }}
                  maxLength={MAX_NOME}
                  placeholder={T("Digite seu nome completo")}
                  placeholderTextColor={PLACEHOLDER}
                  autoCapitalize="words"
                  style={{
                    marginTop: 8,
                    height: 58,
                    borderRadius: 14,
                    backgroundColor: "white",
                    borderWidth: 1.5,
                    borderColor: erroNome ? Theme.Colors.Danger : BORDA,
                    paddingHorizontal: 16,
                    fontSize: 18,
                    color: TEXTO_ESCURO,
                  }}
                />
                {temLista ? (
                  <Pressable
                    onPress={voltarParaLista}
                    hitSlop={10}
                    accessibilityRole="button"
                    style={{
                      marginTop: 10,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      alignSelf: "flex-start",
                    }}
                  >
                    <Ionicons name="list" size={20} color={Theme.Colors.Primary} />
                    <Text
                      style={{
                        color: Theme.Colors.Primary,
                        fontFamily: Theme.FontFamily.SemiBold,
                        fontSize: 16,
                      }}
                    >
                      {T("Escolher meu nome na lista")}
                    </Text>
                  </Pressable>
                ) : (
                  <Text style={{ color: TEXTO_SUAVE, fontSize: 15, marginTop: 8 }}>
                    {T("Ninguém bateu ponto neste coletor nas últimas 24 horas, então não há lista de nomes. Digite o seu.")}
                  </Text>
                )}
              </>
            )}
            {erroNome ? (
              <Text style={{ color: Theme.Colors.Danger, fontSize: 14, marginTop: 6 }}>
                {erroNome}
              </Text>
            ) : null}

            <Text
              style={{
                color: TEXTO_ESCURO,
                fontFamily: Theme.FontFamily.SemiBold,
                fontSize: 16,
                marginTop: 20,
              }}
            >
              {T("O que aconteceu?")}
            </Text>
            <TextInput
              value={texto}
              onChangeText={(v) => {
                tocar();
                setErro(null);
                setTexto(v.slice(0, MAX_TEXTO));
              }}
              maxLength={MAX_TEXTO}
              multiline
              textAlignVertical="top"
              placeholder={T("Descreva a ocorrência com o máximo de detalhes")}
              placeholderTextColor={PLACEHOLDER}
              style={{
                marginTop: 8,
                minHeight: 220,
                borderRadius: 14,
                backgroundColor: "white",
                borderWidth: 1.5,
                borderColor: erro ? Theme.Colors.Danger : BORDA,
                padding: 16,
                fontSize: 18,
                lineHeight: 25,
                color: TEXTO_ESCURO,
              }}
            />
            <View
              style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}
            >
              <Text style={{ color: Theme.Colors.Danger, fontSize: 14 }}>{erro ?? ""}</Text>
              <Text style={{ color: "#7d95a1", fontSize: 14 }}>
                {texto.length}/{MAX_TEXTO}
              </Text>
            </View>

            <Pressable
              onPress={enviar}
              disabled={fase === "enviando"}
              style={({ pressed }) => ({
                marginTop: 22,
                height: 66,
                borderRadius: 18,
                backgroundColor: Theme.Colors.Primary,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 10,
                opacity: pressed || fase === "enviando" ? 0.8 : 1,
              })}
            >
              {fase === "enviando" ? (
                <ActivityIndicator color="white" />
              ) : (
                <Ionicons name="send" size={22} color="white" />
              )}
              <Text style={{ color: "white", fontFamily: Theme.FontFamily.Bold, fontSize: 20 }}>
                {fase === "enviando" ? T("Enviando...") : T("Enviar")}
              </Text>
            </Pressable>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const chaveDe = (p: PessoaDoTerminal) =>
  p.idColaborador > 0 ? `id:${p.idColaborador}` : `nome:${normalizarNome(p.nome)}`;

function Avatar({ nome }: { nome: string }) {
  return (
    <View
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: "#e3edf1",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 16 }}>
        {iniciais(nome)}
      </Text>
    </View>
  );
}

/**
 * A primeira etapa: a lista pesquisável (no jeito do select2: busca em cima, nomes embaixo,
 * toque escolhe). Linhas altas para o dedo, e o "Não estou na lista" fixo no rodapé, sempre à
 * vista, para quem não se acha não ficar preso na tela.
 */
function EscolherNome({
  filtradas,
  total,
  busca,
  escolhidaId,
  aoBuscar,
  aoEscolher,
  aoNaoEstar,
  rodape,
}: {
  filtradas: PessoaDoTerminal[];
  total: number;
  busca: string;
  escolhidaId: string | null;
  aoBuscar: (v: string) => void;
  aoEscolher: (p: PessoaDoTerminal) => void;
  aoNaoEstar: () => void;
  rodape: number;
}) {
  return (
    <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 20 }}>
      <Text style={{ color: TEXTO_ESCURO, fontFamily: Theme.FontFamily.SemiBold, fontSize: 16 }}>
        {T("Quem está registrando?")}
      </Text>
      <Text style={{ color: TEXTO_SUAVE, fontSize: 15, marginTop: 4 }}>
        {T("Toque no seu nome. A lista mostra quem bateu ponto neste coletor nas últimas 24 horas.")}
      </Text>

      <View
        style={{
          marginTop: 12,
          height: 58,
          borderRadius: 14,
          backgroundColor: "white",
          borderWidth: 1.5,
          borderColor: BORDA,
          paddingHorizontal: 14,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
        }}
      >
        <Ionicons name="search" size={22} color="#7d95a1" />
        <TextInput
          value={busca}
          onChangeText={aoBuscar}
          placeholder={T("Buscar pelo nome ({total} {v})", { total, v: total === 1 ? T("pessoa") : T("pessoas") })}
          placeholderTextColor={PLACEHOLDER}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          style={{ flex: 1, fontSize: 18, color: TEXTO_ESCURO, height: "100%" }}
        />
        {busca ? (
          <Pressable onPress={() => aoBuscar("")} hitSlop={12} accessibilityLabel={T("Limpar busca")}>
            <Ionicons name="close-circle" size={24} color={PLACEHOLDER} />
          </Pressable>
        ) : null}
      </View>

      <FlatList
        style={{ flex: 1, marginTop: 12 }}
        contentContainerStyle={{ paddingBottom: 12 }}
        data={filtradas}
        keyExtractor={chaveDe}
        keyboardShouldPersistTaps="handled"
        ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        ListEmptyComponent={
          <View style={{ alignItems: "center", paddingVertical: 30, gap: 8 }}>
            <Ionicons name="search-outline" size={40} color={PLACEHOLDER} />
            <Text style={{ color: TEXTO_SUAVE, fontSize: 17, textAlign: "center" }}>
              {busca.trim()
                ? T("Nenhum nome com “{trim}”.", { trim: busca.trim() })
                : T("Ninguém bateu ponto neste coletor nas últimas 24 horas.")}
            </Text>
            <Text style={{ color: TEXTO_SUAVE, fontSize: 15, textAlign: "center" }}>
              {TJ("{0}“Não estou na lista”.", [busca.trim() ? T("Confira a grafia ou toque em ") : T("Toque em ")])}</Text>
          </View>
        }
        renderItem={({ item }) => {
          const marcada = escolhidaId === chaveDe(item);
          return (
            <Pressable
              onPress={() => aoEscolher(item)}
              accessibilityRole="button"
              accessibilityLabel={item.nome}
              style={({ pressed }) => ({
                minHeight: 66,
                borderRadius: 14,
                backgroundColor: pressed ? "#e9f1f4" : "white",
                borderWidth: 1.5,
                borderColor: marcada ? Theme.Colors.Primary : BORDA,
                paddingHorizontal: 14,
                paddingVertical: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 14,
              })}
            >
              <Avatar nome={item.nome} />
              <Text
                numberOfLines={2}
                style={{
                  flex: 1,
                  color: TEXTO_ESCURO,
                  fontFamily: Theme.FontFamily.SemiBold,
                  fontSize: 18,
                }}
              >
                {item.nome}
              </Text>
              <Ionicons
                name={marcada ? "checkmark-circle" : "chevron-forward"}
                size={marcada ? 26 : 22}
                color={marcada ? Theme.Colors.Primary : PLACEHOLDER}
              />
            </Pressable>
          );
        }}
      />

      <View
        style={{
          paddingTop: 10,
          paddingBottom: rodape + 16,
          borderTopWidth: 1,
          borderTopColor: "#dde8ed",
        }}
      >
        <Pressable
          onPress={aoNaoEstar}
          accessibilityRole="button"
          style={({ pressed }) => ({
            height: 58,
            borderRadius: 16,
            backgroundColor: pressed ? "#e9f1f4" : "white",
            borderWidth: 2,
            borderColor: BORDA,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          })}
        >
          <Ionicons name="person-add-outline" size={22} color={Theme.Colors.Primary} />
          <Text
            style={{ color: Theme.Colors.Primary, fontFamily: Theme.FontFamily.Bold, fontSize: 17 }}
          >
            {T("Não estou na lista")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
