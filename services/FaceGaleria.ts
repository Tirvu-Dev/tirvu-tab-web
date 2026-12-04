import { Environment } from "@/utils/Environment";
import * as FileSystem from "expo-file-system/legacy";
import Api from "./Api";
import { FaceConfig, FaceEngine, FaceLimiares, VERSAO_DESCRITOR } from "./FaceEngine";
import { IndiceFacial } from "./FaceIndice";
import { dataFilePath, readJSONFile, writeFileAtomic, writeJSONFile } from "./FileStorage";
import { Platform } from "react-native";
import { TC } from "@/utils/i18n";

/**
 * ── Galeria de biometrias do POSTO ───────────────────────────────────────────
 *
 * É a base do 1:N. O coletor precisa responder "quem é essa pessoa?" entre TODOS os
 * colaboradores do posto, então a galeria inteira tem que estar em memória e,
 * principalmente, **em disco** — o app funciona offline e a batida não pode depender
 * de rede para identificar quem está na frente da câmera.
 *
 * ── O que mudou, e por que era obrigatório mudar ──
 *
 * A versão anterior IGNORAVA o campo `descritor` de `Facial/listaBiometrias` e
 * reconstruía tudo localmente: para cada biometria, baixar o JPEG, detectar o rosto,
 * rodar o modelo. Fazia sentido enquanto o app usava um motor diferente do web — os
 * espaços eram incomparáveis, e o descritor do banco não servia para nada.
 *
 * Só que essa carga é **linear no tamanho do posto**, com uma constante grande
 * (download + detecção + inferência por foto). Num posto de dezenas de pessoas são
 * segundos. Em 6 mil, é da ordem de horas antes do primeiro reconhecimento — e o
 * tablet ainda teria de guardar 6 mil JPEGs de passagem.
 *
 * Agora o app roda o MESMO motor do web (ver `FaceEngine`), então o `descritor` do
 * banco é diretamente utilizável. A carga vira **uma requisição e um `parse`**: a
 * galeria de 6 mil sobe em segundos, sem baixar uma única foto.
 *
 * Fotos só são baixadas para quem AINDA não tem descritor no espaço atual — e mesmo
 * isso acontece em segundo plano, depois de a galeria já estar operante, e o
 * resultado é devolvido ao servidor (`Facial/atualizarDescritor`). Cada biometria
 * legada é reprocessada **uma vez pela frota inteira**, não uma vez por tablet.
 *
 * ── Um retrato só, uma trava só (27/09/2026) ──
 *
 * A galeria é um PAR — `pessoas` (lista ordenada por NOME) e o índice — e o dono de
 * cada linha do índice era só a POSIÇÃO nessa lista. O par era trocado, gravado e
 * lido por caminhos concorrentes sem amarra nenhuma: o reprocessamento gravava a
 * foto de A com a posição de uma galeria que uma sincronização já tinha trocado; a
 * carga do disco, a cada batida, trocava `pessoas` antes de ler o índice; JSON e
 * binário eram gravados em passos separados; e o `semMudanca` mantinha o par torto
 * por dias. Cada descompasso punha o rosto de uma pessoa no nome do VIZINHO
 * ALFABÉTICO — a reclamação "aparece o nome de outra pessoa" —, e a trava da
 * âncora não pegava, porque a "âncora de B" era a foto de A.
 *
 * As regras desde então, e cada uma fecha um desses caminhos:
 *
 *   1. Toda mutação de `pessoas`/índice/`pendentes` passa por UMA trava
 *      (`sobTrava`), inclusive a carga do disco.
 *   2. Trocar de galeria é publicar um retrato inteiro de uma vez (`publicar`,
 *      síncrono) e somar 1 em `geracao`. Quem esperou rede ou disco e vai gravar
 *      confere a geração antes — mudou, não grava nada.
 *   3. Cada linha do índice guarda o `id_adm_colaborador` do dono, e linha que
 *      não bate com a posição não vale para nada (ver `IndiceFacial`). Um
 *      desalinhamento que escape vira RECUSA, nunca nome errado.
 *   4. Em disco, JSON e binário levam o MESMO carimbo e são gravados com rename.
 *      Carimbos diferentes, ou qualquer linha que não confira, e o par inteiro é
 *      descartado — a próxima sincronização é cheia.
 *   5. Calibração e gravação saem do caminho da batida: esperam a ociosidade
 *      (`definirEmUso`) e a calibração roda em fatias que cedem o processador.
 *      A MONTAGEM de uma galeria nova também espera a câmera fechar (com teto).
 *   6. A galeria é de um VÍNCULO (dispositivo + tenant). O cache em disco diz de
 *      qual; a carga confere com a sessão, e desvincular ou trocar o TAB limpa
 *      tudo. Sem isto o rosto de alguém do tenant anterior batia ponto com o id
 *      de outra pessoa no tenant novo.
 */

const ARQUIVO_GALERIA = "face_galeria.json";

/**
 * Formato do cache em disco (o JSON da galeria + o binário do índice).
 *
 * 2 (27/09/2026): índice com dono por identidade e o par amarrado por carimbo.
 * Subir este número faz TODO tablet descartar o cache antigo na primeira abertura
 * depois da atualização e pedir a lista cheia ao servidor na primeira
 * sincronização — é isso que cura os tablets que HOJE estão com o par desalinhado
 * em disco, e que o `semMudanca` manteria assim indefinidamente.
 *
 * O que acontece em campo, na ordem:
 *   • abre o app atualizado: o cache do formato 1 NÃO é usado como está. Dele
 *     sobram só as ÂNCORAS que dá para provar — foto que a lista de pessoas do
 *     próprio cache diz ser de quem está naquela posição (`migrarFormato1`) —,
 *     e só se o cache for deste dispositivo. O deslocamento que punha o rosto de
 *     A no nome de B é justamente o que reprova essa prova: a foto de A não está
 *     na lista de B. Templates aprendidos e linhas locais saem (não provam nada);
 *     os cadastros offline voltam pela fila deles;
 *   • essa galeria migrada serve para o posto SEM INTERNET não parar no dia da
 *     atualização, e nada além disso: ela nasce marcada para CURA — a primeira
 *     sincronização que falar com o servidor pede tudo de novo, sem versão (não
 *     há `semMudanca` possível) e sem resgatar nada dela;
 *   • com rede: a cura pede o MANIFESTO e baixa os descritores em lotes de 250,
 *     guardando o que já chegou. Num link fraco cada tentativa continua de onde a
 *     anterior parou — um pedido único de dezenas de MB estourava o timeout de
 *     60 s todas as vezes, e o posto ficava sem a galeria nova para sempre;
 *   • enquanto a galeria não estiver curada, a Home tenta de novo a cada 2
 *     minutos (e não no tique de 10 a 60), e o registro por CPF continua aberto
 *     onde o fiscal o liberou, mesmo sem nenhuma biometria carregada;
 *   • par recusado pela conferência na abertura (carimbos diferentes, dono que
 *     não bate, cache de outro vínculo): esse não é migrado — o posto fica sem
 *     galeria até a primeira sincronização com rede, com o CPF como saída.
 */
const FORMATO_CACHE = 2;

/**
 * Impressão digital da galeria que este coletor já tem, devolvida pelo servidor.
 *
 * Vai junto no próximo `listaBiometrias`: se nada mudou lá, a resposta vem vazia
 * em vez de trazer todos os descritores de novo. Numa galeria de 1.200 pessoas
 * são 5,9 MB por sincronização — e a galeria só muda quando alguém cadastra ou
 * troca uma biometria, que é evento de dias, não de meia hora.
 *
 * Vazio = "não sei": pede a lista cheia, que é o que se quer no primeiro boot.
 */
let versaoGaleria = "";

/**
 * De qual dispositivo é a `versaoGaleria` acima.
 *
 * A impressão digital descreve o conteúdo da galeria de UM coletor. Usá-la numa
 * consulta de outro pediria ao servidor para comparar peras com maçãs — e o
 * desfecho ruim não é teórico: desvincular e revincular o MESMO TAB esvazia a
 * galeria local mas não muda nada no servidor, então a versão continuaria
 * batendo, a resposta viria "sem mudanças" e o coletor ficaria com a galeria
 * VAZIA achando que estava em dia. Ninguém bateria ponto, e a tela não teria do
 * que reclamar.
 */
let versaoDoDispositivo = 0;

/**
 * `id_adm_colaborador_facial` → hash de 8 caracteres do descritor que ESTE
 * aparelho tem.
 *
 * É a memória que torna o delta possível: com ela, o coletor compara o manifesto
 * do servidor face a face e descobre quais mudaram, em vez de rebaixar todas.
 * Vem preenchida tanto do manifesto quanto da carga cheia — se só o manifesto a
 * preenchesse, toda carga cheia deixaria o aparelho sem base de comparação e o
 * delta seguinte concluiria que tudo mudou.
 */
let hashPorFoto: Record<number, string> = {};

/** Teto por chamada de `descritoresFaciais` — o servidor recusa acima disso. */
const DESCRITORES_POR_LOTE = 250;

/**
 * Descritores já baixados por uma sincronização que NÃO terminou, por id de face.
 *
 * É o que torna a carga retomável: num link fraco, a carga que baixou 8 dos 12
 * lotes e caiu no 9º não joga os 8 fora — a próxima tentativa pede só o resto.
 * Cada vetor vale só com o MESMO hash que o manifesto traz para a face e o MESMO
 * dono (face trocada ou movida é baixada de novo), e só no vínculo em que foi
 * baixado. Esvazia quando a galeria é publicada ou limpa.
 */
let baixadosParciais = new Map<
  number,
  { hash: string; idColaborador: number; vetor: Float32Array }
>();
let vinculoDosParciais = "";

/** Quando a última carga COMPLETA (descritores do servidor, sem delta) chegou (epoch ms). */
let ultimaCargaCompleta = 0;

/**
 * De quanto em quanto tempo a lista cheia é rebaixada mesmo com a versão batendo.
 *
 * Rede de segurança, não otimização — e SEMANAL, não diária, desde que o delta
 * existe. A diferença é o que cada uma cobre:
 *
 *   • dado velho vindo do servidor  → o delta já pega. Toda vez que a versão
 *     muda, o manifesto reconfere as faces UMA A UMA contra os hashes locais.
 *   • índice local corrompido       → só uma carga cheia pega, porque o hash
 *     guardado descreve o que o SERVIDOR mandou, não o que ficou gravado aqui.
 *
 * Sobrou só o segundo caso para justificar a carga cheia, e ele não acontece
 * sozinho. Diária, ela custava 57 dos 58 MB do mês — mais que tudo o resto
 * somado. Semanal custa 7,6 MB e continua limitando o estrago a alguns dias.
 *
 * ⚠️ Até 27/09/2026 o relógio desta rede de segurança era zerado a cada
 * remontagem por DELTA, então num posto com cadastro frequente a carga cheia
 * semanal nunca chegava. Agora só a carga cheia de verdade o reinicia.
 */
const INTERVALO_CARGA_COMPLETA_MS = 7 * 24 * 60 * 60 * 1000;
const ARQUIVO_INDICE = "face_indice.bin";

export type PessoaGaleria = {
  id_adm_colaborador: number;
  nome: string;
  cpf: string;
  id_adm_cliente: number;
  id_adm_empresa: number;
  /**
   * 'N' = não tem permissão para registrar ponto.
   *
   * Quem é 'N' continua NA GALERIA e continua sendo reconhecido — é o que
   * permite ao coletor recusar dizendo o porquê. Tirar da galeria daria "não
   * identificamos você", e a pessoa insistiria na frente da câmera sem nunca
   * descobrir que o problema não é o rosto dela.
   */
  registra_ponto: string | null;
  registra_almoco: string | null;
  /** Ids das biometrias (linhas de `adm_colaborador_facial`). */
  fotos: number[];
  /** Quantos descritores desta pessoa estão no índice. */
  biometrias: number;
};

/**
 * Uma pessoa do CADASTRO DA EMPRESA, para o painel escolher quem cadastrar.
 *
 * Não confundir com {@link PessoaGaleria}: aquela é do POSTO e participa do
 * reconhecimento. Esta é só identificação, e existe porque quem vai ser cadastrado
 * normalmente ainda não aparece na galeria do posto.
 */
export type ColaboradorCadastro = {
  id_adm_colaborador: number;
  id_adm_cliente: number;
  id_adm_empresa: number;
  nome: string;
  cpf: string;
  matricula: string;
  cargo: string;
  /** 'A' | 'I'. Inativo aparece na lista, sinalizado. */
  ativo_inativo: string;
  /**
   * 'N' = não tem permissão para registrar ponto.
   *
   * Existe aqui, e não só em {@link PessoaGaleria}, por causa do registro por
   * CPF: naquele caminho a pessoa pode nem estar na galeria — foi identificada
   * pelo documento, não pelo rosto —, então a permissão tem de vir junto do
   * cadastro. Sem isto o coletor liberaria por CPF exatamente quem a via
   * biométrica recusa.
   */
  registra_ponto?: string | null;
  posto: string;
};

/** Quem está sendo cadastrado — o que o cadastro precisa saber da pessoa. */
export type PessoaParaCadastro = {
  id_adm_colaborador: number;
  id_adm_cliente: number;
  cpf: string;
  nome: string;
  id_adm_empresa?: number;
  /** Só o cadastro offline usa: sem servidor, é a única fonte da permissão. */
  registra_ponto?: string | null;
};

export type ResultadoCadastro = {
  ok: boolean;
  erro?: string;
  idFacial?: number;
  jaExistia?: boolean;
  atualizada?: boolean;
  /** Gravado só neste aparelho; o envio ao servidor ficou pendente. */
  pendente?: boolean;
  /**
   * Em quantos coletores a pessoa vale agora, este incluído — o servidor
   * propaga o vínculo aos outros tablets do posto dela. 0 = não se sabe.
   */
  coletores?: number;
};

/** Resultado da verificação 1:1 — ver `FaceGaleria.conferir1a1`. */
export type Resultado1a1 = {
  ok: boolean;
  /** Menor distância, entre os descritores recebidos, até as ÂNCORAS da pessoa. */
  melhorDistancia: number;
  /** Maior delas — é a que decide (pior caso, como no 1:N). */
  piorDistancia: number;
  /** A OUTRA pessoa mais próxima de qualquer dos descritores, se houver. */
  vizinho: { idColaborador: number; distancia: number } | null;
  /**
   * Por que não passou:
   *  - `sem-descritor`            nenhum descritor utilizável
   *  - `fora-do-coletor`          a pessoa não está na galeria deste aparelho
   *  - `sem-ancora`               ela não tem foto conferida aqui para comparar
   *  - `distante-da-ancora`       o rosto não bate com a foto conferida
   *  - `outra-pessoa-mais-perto`  outra pessoa está tão perto quanto (ou mais)
   */
  motivo?: string;
};

export type EstadoGaleria = {
  pronta: boolean;
  carregando: boolean;
  /** Total de biometrias a resolver. */
  total: number;
  processados: number;
  /** Pessoas cadastradas cuja foto não gerou descritor (rosto ilegível etc.). */
  pessoasSemDescritor: { id_adm_colaborador: number; nome: string }[];
  /** Pares de PESSOAS DIFERENTES perto demais — provável cadastro trocado. */
  conflitos: { a: string; b: string; distancia: number }[];
  /** Pessoas cujas PRÓPRIAS fotos não casam entre si. */
  fotosDiscordantes: { nome: string; distancia: number }[];
  calibracao: Calibracao | null;
  /** Última carga concluída (ms). */
  atualizadoEm: number | null;
  /** Carregou só do cache local (sem rede). */
  somenteLocal: boolean;
  /** Biometrias legadas ainda esperando reprocessamento em segundo plano. */
  pendentesDeDescritor: number;
  reprocessando: boolean;
  /**
   * Cadastros feitos SEM INTERNET que ainda não subiram. Já reconhecem neste
   * aparelho; o que falta é o servidor receber (ver `CadastroOffline`).
   */
  cadastrosPendentes: number;
};

export type Calibracao = {
  pessoas: number;
  biometrias: number;
  /** Distâncias entre fotos da MESMA pessoa. */
  intraAmostras: number;
  intraP50: number;
  intraP90: number;
  /**
   * Distâncias até o IMPOSTOR MAIS PRÓXIMO, por amostragem.
   *
   * A versão anterior comparava todos os pares de pessoas — O(n²). Para 6 mil
   * pessoas são 18 milhões de pares, o que trava o app. E era medida demais para a
   * pergunta: o que decide um 1:N não é a distância média entre pessoas quaisquer, é
   * a distância até o VIZINHO mais próximo. Sortear pessoas e perguntar ao índice
   * "quem é o mais parecido que não é você" estima exatamente isso, com algumas
   * centenas de consultas.
   */
  interAmostras: number;
  interP1: number;
  interP5: number;
  interP50: number;
  /** Fração das amostras cujo impostor mais próximo cai dentro do limiar de aceite. */
  riscoTroca: number;
  /**
   * Fração das amostras em que o impostor mais próximo cai na faixa de "mesma
   * pessoa" (P90 intra). `null` quando há amostras intra de menos para a conta
   * significar alguma coisa — ver MIN_AMOSTRAS_INTRA.
   */
  sobreposicao: number | null;
};

type ResultadoCalibracao = {
  calibracao: Calibracao;
  conflitos: EstadoGaleria["conflitos"];
  fotosDiscordantes: EstadoGaleria["fotosDiscordantes"];
};

/**
 * Mínimo de pares intra-pessoa para a `sobreposicao` valer alguma coisa.
 *
 * Medido em campo (22/08/2026): um posto com 6 pessoas e 7 fotos tinha UMA única
 * pessoa com 2 fotos — 1 amostra intra. O P90 dessa amostra é ela mesma, e como
 * aquele par era justamente um provável cadastro trocado (distância 1,167), 10 dos
 * 15 pares inter ficaram "abaixo do P90" e o app gritou SEPARAÇÃO INSUFICIENTE de
 * 66,7%. Alarme falso puro, nascido de n=1.
 */
const MIN_AMOSTRAS_INTRA = 5;

/** Teto de pessoas sorteadas para estimar a distribuição de impostores. */
const AMOSTRAS_INTER = 200;
/** Abaixo disto o P5 não vale e o teto adaptativo não é aplicado (ver `adotarTetoAdaptativo`). */
const MIN_AMOSTRAS_INTER = 20;
/**
 * Orçamento TOTAL da amostragem de impostores, em multiplicações.
 *
 * Cada amostra é uma varredura inteira do índice (linhas × 512). Com 200 amostras
 * fixas, o custo crescia com o tamanho da galeria sem teto: num posto de alguns
 * milhares de biometrias eram centenas de milhões de operações num Hermes sem JIT,
 * segundos a dezenas de segundos de JS parado — e isso rodava DENTRO da
 * sincronização, logo depois da batida, com a tela "Ponto registrado em…" na frente
 * de quem estava na fila (a queixa "o app trava e só volta fechando").
 *
 * Agora as amostras são proporcionais à galeria: todas as pessoas enquanto são
 * poucas, até 200, e menos que isso quando o orçamento não comporta — sem nunca
 * cair abaixo do mínimo que o teto adaptativo exige.
 */
const ORCAMENTO_INTER = 3e8;
/** Linhas por fatia da calibração: ~1 milhão de multiplicações a 512-d, uns 10–20 ms. */
const LINHAS_POR_FATIA = 2000;

const percentil = (valores: number[], p: number): number => {
  if (!valores.length) return 0;
  const ordenado = [...valores].sort((a, b) => a - b);
  const idx = Math.min(
    ordenado.length - 1,
    Math.max(0, Math.floor(p * (ordenado.length - 1))),
  );
  return ordenado[idx];
};

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Persistência binária do índice ────────────────────────────────────────────

/**
 * `btoa` sobre um array grande em fatias.
 *
 * `String.fromCharCode(...bytes)` estoura a pilha acima de ~100 mil argumentos, e o
 * índice de um posto grande tem dezenas de milhões de bytes. Fatiar em 32 KB resolve
 * sem alocar a string inteira de uma vez.
 */
const bytesParaBase64 = (bytes: Uint8Array): string => {
  const PEDACO = 0x8000;
  const partes: string[] = [];
  for (let i = 0; i < bytes.length; i += PEDACO) {
    partes.push(
      String.fromCharCode.apply(
        null,
        bytes.subarray(i, i + PEDACO) as unknown as number[],
      ),
    );
  }
  const binario = partes.join("");
  return global.btoa
    ? global.btoa(binario)
    : Buffer.from(binario, "binary").toString("base64");
};

const base64ParaBytes = (base64: string): Uint8Array => {
  const binario = global.atob
    ? global.atob(base64)
    : Buffer.from(base64, "base64").toString("binary");
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return bytes;
};

const caminhoIndice = () => `${(FileSystem as any).documentDirectory}${ARQUIVO_INDICE}`;

/**
 * Baixa a foto de uma biometria para um arquivo local. Devolve a URI, ou null.
 *
 * ⚠️ `Facial/foto` responde a **imagem binária**, não base64 — o tab web faz
 * `await resposta.blob()`. A primeira versão daqui usava `resposta.text()` e gravava
 * o resultado como JPEG: os bytes vinham corrompidos pela decodificação em texto e
 * TODA foto do posto morria com "Loading bitmap failed". `downloadAsync` grava o
 * corpo byte a byte e ainda aceita o header `Hash` que a rota exige.
 */
const baixarFotoParaArquivo = async (
  codigoFacial: number,
  hash: string,
): Promise<string | null> => {
  const destino = `${(FileSystem as any).cacheDirectory}bio_${codigoFacial}.jpg`;
  try {
    const resultado = await FileSystem.downloadAsync(
      Api.facial.urlFoto(codigoFacial),
      destino,
      { headers: { Hash: hash } },
    );
    if (resultado.status !== 200) {
      FileSystem.deleteAsync(destino, { idempotent: true }).catch(() => {});
      return null;
    }
    return resultado.uri;
  } catch (e) {
    console.warn(`[FaceGaleria] Falha ao baixar a foto ${codigoFacial}:`, e);
    return null;
  }
};

// ── A trava e a geração ───────────────────────────────────────────────────────

/**
 * Fila única das mutações da galeria (promessa encadeada).
 *
 * Cada operação que mexe em `pessoas`, no índice ou em `pendentes` entra aqui e
 * roda sozinha, do começo ao fim, na ordem em que chegou. Era a falta disto que
 * deixava a carga do disco de uma Home trocar `pessoas` no meio da sincronização
 * de outra, ou o reprocessamento gravar numa galeria que já tinha sido trocada.
 *
 * ⚠️ Uma operação sob a trava NUNCA pode esperar outra `sobTrava`: a segunda fica
 * na fila atrás da primeira, que está esperando por ela, e as duas param para
 * sempre. Por isso cada operação pública tem o miolo numa função `...SemTrava`, e
 * é o miolo que as outras chamam por dentro.
 *
 * Rede fica FORA da trava sempre que dá (download de foto, `cadastrarFace`,
 * `listaBiometrias`): o que precisa de exclusão é a mutação, que é rápida, e não a
 * espera por um servidor que pode levar o timeout inteiro para responder.
 */
let trava: Promise<unknown> = Promise.resolve();
const sobTrava = <T>(operacao: () => Promise<T> | T): Promise<T> => {
  const vez = trava.then(operacao);
  // A falha de uma operação não pode travar as seguintes: a fila segue, e quem
  // chamou recebe o erro pela própria promessa.
  trava = vez.catch(() => undefined);
  return vez;
};

/**
 * Quantas vezes a galeria foi TROCADA (`publicar`) neste processo.
 *
 * Posição em `pessoas` só significa alguma coisa dentro de uma geração. Quem
 * guarda posição, ou dados derivados dela, através de um `await` confere este
 * número antes de usar: mudou, o que estava guardado é de outra galeria.
 */
let geracao = 0;

/**
 * A próxima sincronização tem de ser uma carga CHEIA de cura: sem versão (não
 * vale `semMudanca`) e sem resgatar templates aprendidos da galeria atual.
 *
 * Liga quando alguma conferência de identidade falha — linha resolvida para quem
 * não é o dono dela, par do disco que não confere, montagem que não passou na
 * sanidade. O reconhecimento continua recusando a linha ruim enquanto isso; a
 * carga cheia é o que a elimina.
 */
let exigirCargaCheia = false;
let motivoCargaCheia = "";

const pedirCargaDeCura = (motivo: string, desalinhada = true) => {
  if (!exigirCargaCheia) {
    console.warn(
      desalinhada
        ? `[FaceGaleria] ⚠️ GALERIA DESALINHADA: ${motivo}. A linha foi IGNORADA (vira ` +
            "recusa, nunca nome errado) e a próxima sincronização será uma carga CHEIA " +
            "do servidor, sem resgatar templates aprendidos."
        : `[FaceGaleria] Carga de CURA pedida: ${motivo}. A próxima sincronização ` +
            "será uma carga CHEIA do servidor, sem resgatar nada da galeria atual.",
    );
    motivoCargaCheia = motivo;
  }
  exigirCargaCheia = true;
};

/**
 * Sobe a cada `limpar()` (desvínculo, troca de TAB). Uma sincronização que saiu
 * para a rede antes da limpeza não pode, ao voltar, republicar a galeria do
 * vínculo antigo por cima da limpa.
 */
let epocaDaGaleria = 0;

/** Carga do disco deste processo — uma só (ver `carregarDoDisco`). */
let cargaDoDisco: Promise<boolean> | null = null;

let carregando = false;
/**
 * Contador dos templates adaptativos. DECRESCENTE e negativo: o `IndiceFacial` usa
 * o sinal do id para separar âncora (foto do banco, id > 0) de aprendido (id < 0), e
 * usa a ordem para saber qual é o mais antigo na hora de renovar.
 */
let proximoIdAdaptativo = 0;

/**
 * Uma biometria sem descritor utilizável, à espera do reprocessamento.
 *
 * Guarda QUEM (colaborador) e QUAL foto — nunca a posição. A posição é resolvida
 * na hora de gravar, na galeria que estiver valendo. Guardar a posição foi o que
 * pôs a foto de A no nome de B: a fila era montada numa galeria e gravada noutra.
 */
type Pendente = { idFoto: number; idColaborador: number };
let pendentes: Pendente[] = [];
let reprocessando = false;
/** Cada execução do reprocessamento tem um número; a mais nova cancela as outras. */
let execucaoReprocesso = 0;
/** De qual geração é a fila que a execução ativa está processando. */
let geracaoDoReprocesso = -1;
/** Dispositivo que a última sincronização carregou. Só para diagnóstico. */
let dispositivoCarregado = 0;

// ── O vínculo ─────────────────────────────────────────────────────────────────

/**
 * Impressão curta (FNV-1a, 32 bits) — para o cache dizer de qual tenant é sem
 * guardar o hash do tenant, que é credencial das rotas `Tab/*`, num segundo
 * arquivo do aparelho.
 */
const impressao = (texto: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
};

/**
 * O vínculo de uma galeria: dispositivo + tenant.
 *
 * Só o dispositivo não basta: `id_adm_cliente_tab` é numerado por tenant, e o
 * TAB 12 de uma empresa não é o TAB 12 de outra. Um tablet revinculado de uma
 * empresa para outra carregava do disco a galeria da anterior, e até a primeira
 * lista nova chegar alguém da empresa nova era aceito como o colaborador 123 da
 * antiga — e a batida ia com o id 123, que na base nova é OUTRA pessoa.
 */
const vinculoDe = (idTab: number, hash: string): string =>
  `${Number(idTab) || 0}:${impressao(String(hash ?? ""))}`;

/** De qual vínculo é a galeria publicada ("" = nenhum: vazia ou limpa). */
let vinculoDaGaleria = "";

/**
 * De onde veio a galeria publicada:
 *   • `vazia`    — nada carregado ainda (ou `limpar`);
 *   • `disco`    — cache do formato atual, par conferido;
 *   • `migrada`  — só as âncoras provadas de um cache do formato 1, à espera da
 *                  carga de cura (ver FORMATO_CACHE);
 *   • `servidor` — montada a partir de uma lista do servidor.
 */
let origemDaGaleria: "vazia" | "disco" | "migrada" | "servidor" = "vazia";

// ── Trabalho pesado FORA do caminho da batida ─────────────────────────────────

/**
 * ── Gravação e calibração adiadas ────────────────────────────────────────────
 *
 * Gravar a galeria (JSON de milhares de pessoas + base64 de megabytes) e calibrar
 * (centenas de varreduras do índice) são trabalho de JS puro, e JS é um fio só: o
 * mesmo que desenha a tela e dispara os timers. Rodavam no fim de CADA
 * sincronização — e cada batida montava uma Home nova que sincronizava na hora.
 * Numa galeria grande isso congelava o app por segundos a dezenas de segundos
 * justamente com "Ponto registrado em…" na frente do próximo da fila, e nem o
 * timer que volta para a Home conseguia disparar.
 *
 * Agora quem muda a galeria só MARCA o que falta (`agendarGravacao`,
 * `agendarCalibracao`), e a manutenção roda alguns segundos depois da última
 * mudança, só com a tela de reconhecimento fechada (`definirEmUso`), e a
 * calibração em fatias que cedem o processador entre si.
 *
 * O aprendizado adaptativo continua coberto: o template entra em memória na hora
 * e vai para o disco na próxima janela ociosa. Perder o último lote num crash
 * custa alguns templates, que o uso repõe.
 */
const ATRASO_MANUTENCAO_MS = 8000;
/** Depois que a tela de reconhecimento fecha, espera a Home assentar. */
const ATRASO_APOS_USO_MS = 5000;
/** Com a tela em uso, de quanto em quanto tempo a manutenção reconfere. */
const REVER_EM_USO_MS = 20000;
/**
 * Teto do "em uso". Uma tela que sai sem avisar (erro, desmontagem abrupta) não
 * pode segurar a gravação da galeria para sempre.
 */
const TETO_EM_USO_MS = 5 * 60 * 1000;

let emUso = false;
let emUsoDesde = 0;
let gravacaoPendente = false;
let calibracaoPendente = false;
let clienteDaGravacao = 0;
let timerManutencao: ReturnType<typeof setTimeout> | null = null;
let gravando = false;
/**
 * Uma calibração em curso. Ela corre À PARTE da gravação: com a câmera aberta
 * ela PAUSA (não desiste), e pausada pode ficar minutos num posto movimentado —
 * a gravação da galeria não pode ficar presa atrás dela esse tempo todo.
 */
let calibrando = false;

const ocupado = (): boolean =>
  emUso && Date.now() - emUsoDesde < TETO_EM_USO_MS;

/**
 * Espera a tela de reconhecimento fechar, com teto. Para trabalho que PRECISA
 * acontecer (a montagem de uma galeria nova), mas não com alguém na frente da
 * câmera: passado o teto, segue mesmo assim.
 */
const esperarOciosidade = async (tetoMs: number) => {
  const inicio = Date.now();
  while (ocupado() && Date.now() - inicio < tetoMs) await esperar(500);
};

/**
 * Teto TOTAL que uma sincronização espera a câmera fechar antes de fazer JS
 * pesado (transformar descritores, montar e trocar a galeria). A lista baixada
 * fica em memória e a galeria atual continua valendo enquanto isso; passado o
 * teto, a troca acontece mesmo com a câmera aberta — um posto que nunca fica
 * ocioso não pode ficar para sempre sem a galeria nova.
 */
const ESPERA_OCIOSIDADE_SYNC_MS = 2 * 60 * 1000;

/**
 * A vez da sincronização, até `prazo` (epoch ms). Com a galeria VAZIA não
 * espera: ninguém está sendo reconhecido, e a pressa é ter o que reconhecer.
 */
const esperarVezDaGaleria = async (prazo: number) => {
  if (FaceGaleria.indice.linhas === 0) return;
  const resto = prazo - Date.now();
  if (resto > 0) await esperarOciosidade(resto);
};

const agendarManutencao = (atrasoMs = ATRASO_MANUTENCAO_MS) => {
  if (timerManutencao) clearTimeout(timerManutencao);
  timerManutencao = setTimeout(() => {
    timerManutencao = null;
    executarManutencao().catch((e) =>
      console.warn("[FaceGaleria] Falha na manutenção da galeria:", e),
    );
  }, atrasoMs);
};

const agendarGravacao = (idCliente?: number) => {
  if (idCliente) clienteDaGravacao = idCliente;
  gravacaoPendente = true;
  agendarManutencao();
};

const agendarCalibracao = () => {
  calibracaoPendente = true;
  agendarManutencao();
};

const executarManutencao = async () => {
  if (ocupado()) {
    agendarManutencao(REVER_EM_USO_MS);
    return;
  }

  if (gravacaoPendente && !gravando) {
    gravacaoPendente = false;
    gravando = true;
    try {
      await sobTrava(() => {
        // A trava pode ter demorado (uma sincronização na frente): se a tela abriu
        // nesse meio tempo, a gravação volta para a fila em vez de pesar agora.
        if (ocupado()) {
          gravacaoPendente = true;
          return;
        }
        return gravarNoDiscoSemTrava(clienteDaGravacao);
      }).catch((e) => console.warn("[FaceGaleria] Falha ao gravar a galeria:", e));
    } finally {
      gravando = false;
    }
  }

  // Sem `await`: a calibração pausa com a câmera aberta e pode levar muito mais
  // que a gravação; quem a espera é o `finally` dela, que reagenda o que sobrar.
  // Interrompida (`null`) é porque a galeria foi trocada — e quem trocou já
  // agendou a calibração da nova (menos o `limpar`, que não tem o que medir).
  if (calibracaoPendente && !calibrando && !ocupado()) {
    calibracaoPendente = false;
    calibrando = true;
    calibrarEmFatias()
      .catch((e) => {
        console.warn("[FaceGaleria] Falha na calibração:", e);
        return null;
      })
      .finally(() => {
        calibrando = false;
        if ((gravacaoPendente || calibracaoPendente) && !timerManutencao) {
          agendarManutencao(ocupado() ? REVER_EM_USO_MS : ATRASO_MANUTENCAO_MS);
        }
      });
  }

  if ((gravacaoPendente || (calibracaoPendente && !calibrando)) && !timerManutencao) {
    agendarManutencao(ocupado() ? REVER_EM_USO_MS : ATRASO_MANUTENCAO_MS);
  }
};

/**
 * Aplica o teto de aceite que uma calibração pede (`FaceEngine.adotarTetoAdaptativo`).
 * `null` volta ao teto do perfil. Chamado no fim da calibração E na carga do
 * disco, com a última calibração gravada — ver `calibrarEmFatias`.
 */
const adotarTetoDe = (c: Calibracao | null) =>
  FaceEngine.adotarTetoAdaptativo(
    c && c.interAmostras >= MIN_AMOSTRAS_INTER ? c.interP5 : null,
    c && c.intraAmostras >= MIN_AMOSTRAS_INTRA ? c.intraP90 : null,
  );

// ── Cadastros feitos SEM INTERNET ─────────────────────────────────────────────

/**
 * Um cadastro facial feito com o servidor fora de alcance.
 *
 * O cadastro normal é servidor-primeiro: a face só entra na galeria depois de
 * `Tab/cadastrarFace` responder. Sem rede isso nunca acontecia, e quem chegava
 * num posto sem internet não conseguia se cadastrar — logo, não conseguia bater
 * ponto, coisa que o coletor faz offline sem problema nenhum.
 *
 * O cadastro agora se divide entre o que dá para fazer na hora e o que depende
 * do servidor:
 *
 *   • NA HORA  — o descritor entra no índice deste aparelho (id 0, "ainda não
 *                está no banco"): a pessoa já é reconhecida e já bate ponto;
 *   • PENDENTE — foto e descritor ficam guardados em disco e sobem pelo mesmo
 *                `cadastrarFace` na primeira sincronização com rede
 *                (`FaceGaleria.enviarCadastrosOffline`). Só então a face vira
 *                global e passa a valer nos outros coletores.
 *
 * Arquivo PRÓPRIO, fora de `face_galeria.json`: a galeria é regravada a cada
 * template aprendido e descartada inteira quando o motor muda, e um cadastro
 * que o servidor ainda não recebeu não pode sumir junto com um cache.
 */
type CadastroOffline = {
  /** Dispositivo e tenant do MOMENTO do cadastro — é com eles que ele sobe. */
  idTab: number;
  hash: string;
  pessoa: {
    id_adm_colaborador: number;
    id_adm_cliente: number;
    id_adm_empresa: number;
    nome: string;
    cpf: string;
    registra_ponto: string;
  };
  /** Descritor serializado — o mesmo texto que vai ao servidor. */
  descritor: string;
  /** Nome do JPEG dentro de `diretorioCadastrosOffline()`. */
  arquivoFoto: string;
  substituir: boolean;
  criadoEm: number;
};

const ARQUIVO_CADASTROS_OFFLINE = "cadastros_offline.json";

let cadastrosOffline: CadastroOffline[] = [];
let carregandoCadastrosOffline: Promise<void> | null = null;
let enviandoCadastrosOffline = false;

const diretorioCadastrosOffline = () =>
  `${(FileSystem as any).documentDirectory}cadastros_offline/`;

/** Mesma pessoa no mesmo dispositivo: o cadastro novo substitui o anterior. */
const mesmoCadastro = (a: CadastroOffline, b: CadastroOffline) =>
  a.idTab === b.idTab &&
  a.pessoa.id_adm_colaborador === b.pessoa.id_adm_colaborador;

/**
 * Sobe a fila do disco, uma vez só.
 *
 * Guarda a PROMESSA, e não um booleano: com booleano, a segunda chamada — um
 * cadastro offline feito enquanto a primeira ainda lia o arquivo — enxergaria a
 * fila vazia, e a leitura, ao terminar, sobrescreveria o cadastro recém-feito.
 */
const carregarCadastrosOffline = (): Promise<void> => {
  if (!carregandoCadastrosOffline) {
    carregandoCadastrosOffline = (async () => {
      const salvo = await readJSONFile(ARQUIVO_CADASTROS_OFFLINE).catch(() => null);
      const lidos: CadastroOffline[] = Array.isArray(salvo?.cadastros)
        ? salvo.cadastros.filter(
            (c: any) =>
              Number(c?.pessoa?.id_adm_colaborador) > 0 &&
              Number(c?.idTab) > 0 &&
              typeof c?.descritor === "string" &&
              typeof c?.arquivoFoto === "string",
          )
        : [];
      cadastrosOffline = [
        ...lidos.filter((l) => !cadastrosOffline.some((m) => mesmoCadastro(l, m))),
        ...cadastrosOffline,
      ];
    })();
  }
  return carregandoCadastrosOffline;
};

const gravarCadastrosOffline = () =>
  writeJSONFile(ARQUIVO_CADASTROS_OFFLINE, { cadastros: cadastrosOffline }).catch(
    (e) => console.warn("[FaceGaleria] Falha ao gravar os cadastros offline:", e),
  );

const apagarFotoOffline = (arquivo: string) =>
  FileSystem.deleteAsync(diretorioCadastrosOffline() + arquivo, {
    idempotent: true,
  }).catch(() => {});

/** `id_adm_colaborador` de cada posição — o que o índice confere em cada linha. */
const idsDe = (pessoas: PessoaGaleria[]): Int32Array => {
  const ids = new Int32Array(pessoas.length);
  for (let i = 0; i < pessoas.length; i++) {
    ids[i] = Number(pessoas[i].id_adm_colaborador) || 0;
  }
  return ids;
};

/**
 * Põe um cadastro offline em `pessoas` + `indice` e diz se a biometria entrou.
 *
 * Recebe a galeria por parâmetro porque serve a dois momentos: o cadastro em si
 * (galeria viva) e a remontagem da sincronização (galeria nova, antes da troca)
 * — que é o que impede um tique com rede de apagar quem se cadastrou offline
 * antes de o envio drenar. Quem chama segura a trava.
 */
const aplicarCadastroOffline = (
  c: CadastroOffline,
  pessoas: PessoaGaleria[],
  indice: IndiceFacial,
): { posicao: number; entrou: boolean } => {
  const vetor = FaceEngine.desserializar(c.descritor);
  if (!vetor) return { posicao: -1, entrou: false };

  const idColaborador = Number(c.pessoa.id_adm_colaborador) || 0;
  let posicao = pessoas.findIndex((p) => p.id_adm_colaborador === idColaborador);
  if (posicao < 0) {
    posicao = pessoas.length;
    pessoas.push({
      ...c.pessoa,
      id_adm_colaborador: idColaborador,
      registra_almoco: null,
      fotos: [],
      biometrias: 0,
    });
    // A lista cresceu: o índice precisa saber de quem é a posição nova, senão
    // recusa a linha (ver `IndiceFacial.adicionar`).
    indice.vincularDonos(idsDe(pessoas));
  }
  const alvo = pessoas[posicao];

  // Uma linha local por pessoa: recadastrar sem rede troca a anterior, não soma.
  indice.removerLocaisDe(posicao);

  /* Troca de foto ("substituir"): as ÂNCORAS do servidor FICAM.
     Até 27/09/2026 elas eram apagadas aqui, na hora, sem servidor nenhum ter
     conferido nada: qualquer pessoa na frente do coletor, com o CPF de outra,
     apagava as fotos conferidas do dono NESTE aparelho e passava a ser
     reconhecida no lugar dele. A linha nova entra como PROVISÓRIA (id 0) e só vira
     âncora quando o servidor aceitar a troca (`enviarCadastrosOffline`). O preço é
     conhecido: se a âncora for tão ruim que o rosto de hoje não bate com ela, a
     trava da âncora recusa até a troca subir — é a regra do dono (troca de foto só
     com verificação 1:1), e ela vale também sem internet. */

  if (
    indice.contarDe(posicao) >= FaceConfig.MAX_DESCRITORES_POR_PESSOA &&
    !indice.removerAdaptativoMaisAntigo(posicao)
  ) {
    alvo.biometrias = indice.contarDe(posicao);
    return { posicao, entrou: false };
  }

  const entrou = indice.adicionar(vetor, posicao, 0, idColaborador);
  alvo.biometrias = indice.contarDe(posicao);
  return { posicao, entrou };
};

/**
 * A conferência que faltava entre `pessoas` e o índice.
 *
 * Duas perguntas, linha a linha:
 *   • o dono gravado na linha é quem está na posição dela? (`vincularDonos`)
 *   • toda ÂNCORA (id > 0) é uma foto que a lista diz ser daquela pessoa?
 *
 * A segunda pega o par desalinhado mesmo sem o id por linha: uma inserção no meio
 * da ordem por nome desloca as posições, e a foto 812 deixa de estar em
 * `pessoas[dono].fotos`. Ela é conferida na carga do disco e antes de toda troca
 * de galeria; falhou, o par NÃO é usado.
 */
const conferirSanidade = (
  pessoas: PessoaGaleria[],
  indice: IndiceFacial,
): { ok: boolean; divergentes: number; ancorasAlheias: number } => {
  const divergentes = indice.vincularDonos(idsDe(pessoas));
  let ancorasAlheias = 0;
  for (let linha = 0; linha < indice.linhas; linha++) {
    const idFoto = indice.fotoDaLinha(linha);
    if (idFoto <= 0) continue;
    const dono = pessoas[indice.donoDaLinha(linha)];
    if (!dono || !dono.fotos.includes(idFoto)) ancorasAlheias++;
  }
  return { ok: divergentes === 0 && ancorasAlheias === 0, divergentes, ancorasAlheias };
};

/**
 * Troca a galeria inteira de uma vez: `pessoas`, índice e fila de pendentes.
 *
 * SÍNCRONO de propósito, do primeiro ao último campo: não existe instante em que
 * alguém veja `pessoas` de uma galeria e o índice de outra. E a geração sobe,
 * para quem guardou posição através de um `await` saber que ela não vale mais.
 */
const publicar = (
  pessoas: PessoaGaleria[],
  indice: IndiceFacial,
  novosPendentes: Pendente[],
) => {
  indice.vincularDonos(idsDe(pessoas));
  const contagem = indice.contagemPorDono(pessoas.length);
  for (let i = 0; i < pessoas.length; i++) pessoas[i].biometrias = contagem[i];
  FaceGaleria.pessoas = pessoas;
  FaceGaleria.indice = indice;
  pendentes = novosPendentes;
  geracao++;
};

// ── Disco ─────────────────────────────────────────────────────────────────────

type CacheGaleria = {
  formato?: number;
  versao: number;
  carimbo?: number;
  /** `vinculoDe(idTab, hash)` de quem montou esta galeria. */
  vinculo?: string;
  versaoGaleria?: string;
  versaoDoDispositivo?: number;
  hashPorFoto?: Record<number, string>;
  ultimaCargaCompleta?: number;
  id_adm_cliente: number;
  /** Formato 1: dispositivo da última sincronização do processo que gravou. */
  id_adm_cliente_tab?: number;
  atualizadoEm: number;
  pessoas: PessoaGaleria[];
  pendentes?: Pendente[];
  /** A última calibração concluída — o teto adaptativo vale desde a abertura. */
  calibracao?: Calibracao | null;
  /** Motivo da carga de cura que ficou pedida (vazio = nenhuma). */
  curaPendente?: string;
};

let ultimoCarimbo = 0;
/** Carimbo de uma gravação: único e crescente, vai no JSON e no binário. */
const novoCarimbo = () => {
  ultimoCarimbo = Math.max(Date.now(), ultimoCarimbo + 1);
  return ultimoCarimbo;
};

/**
 * Grava o par (JSON + índice) como UM retrato. Quem chama segura a trava.
 *
 * Três cuidados, cada um fechando um caminho do par desalinhado:
 *   • o retrato (JSON serializado e bytes do índice) é tirado ANTES do primeiro
 *     `await`. A versão anterior gravava o JSON, esperava, e só então exportava o
 *     índice — que a carga do disco de outra Home podia ter trocado nesse meio;
 *   • os dois levam o MESMO carimbo, e a carga só aceita o par se eles baterem;
 *   • cada arquivo vai por temporário + rename, e o binário primeiro: o JSON é o
 *     "commit". Morrer entre os dois deixa carimbos diferentes — detectado.
 */
const gravarNoDiscoSemTrava = async (idCliente: number) => {
  const carimbo = novoCarimbo();
  const bytes = FaceGaleria.indice.exportar(carimbo);
  const texto = JSON.stringify({
    formato: FORMATO_CACHE,
    versao: VERSAO_DESCRITOR,
    carimbo,
    vinculo: vinculoDaGaleria,
    // O teto adaptativo só era aplicado quando uma calibração TERMINAVA, e num
    // posto movimentado ela pode levar horas para achar a janela ociosa: até lá o
    // matcher ficava no teto base, mais frouxo. Gravada aqui, a última calibração
    // vale desde a abertura do app.
    calibracao: FaceGaleria.estado.calibracao,
    // Uma cura pedida (linha desalinhada, cache migrado) sobrevive ao reinício:
    // sem isto, reabrir o app antes da rede voltar esquecia que a galeria em
    // disco não é de confiança.
    curaPendente: exigirCargaCheia ? motivoCargaCheia || "pedida" : "",
    // A do SERVIDOR, para o coletor religar sem rebaixar a galeria inteira.
    // Nome diferente do `versao` acima de propósito: aquele é o do MOTOR, e
    // confundir os dois faria um cache de outro motor passar pela validação.
    versaoGaleria,
    versaoDoDispositivo,
    hashPorFoto,
    ultimaCargaCompleta,
    id_adm_cliente: idCliente,
    // Diagnóstico: com o tablet atendendo N postos, `id_adm_cliente` sozinho não
    // diz de onde veio o cache — ele é só o posto de quem disparou esta gravação
    // (a batida que aprendeu um template, por exemplo).
    id_adm_cliente_tab: dispositivoCarregado,
    atualizadoEm: Date.now(),
    pessoas: FaceGaleria.pessoas,
    pendentes,
  });
  const base64 = bytesParaBase64(bytes);

  await writeFileAtomic(caminhoIndice(), base64, "base64");
  await writeFileAtomic(dataFilePath(ARQUIVO_GALERIA), texto);
};

/** `pessoas` do JSON do cache, com os tipos que o resto do código assume. */
const pessoasDoCache = (salvo: CacheGaleria): PessoaGaleria[] =>
  (Array.isArray(salvo.pessoas) ? salvo.pessoas : []).map((p) => ({
    ...p,
    id_adm_colaborador: Number(p.id_adm_colaborador) || 0,
    fotos: Array.isArray(p.fotos) ? p.fotos.map((f) => Number(f) || 0) : [],
    biometrias: 0,
  }));

/** Uma calibração lida do disco, se tiver a forma de uma. */
const calibracaoDoCache = (c: unknown): Calibracao | null => {
  const x = c as Calibracao | null | undefined;
  return x &&
    typeof x === "object" &&
    Number.isFinite(x.interP5) &&
    Number.isFinite(x.intraP90) &&
    Number.isFinite(x.interAmostras) &&
    Number.isFinite(x.intraAmostras)
    ? x
    : null;
};

/**
 * Cache do formato 1 — ver FORMATO_CACHE e `IndiceFacial.migrarFormato1`. Quem
 * chama segura a trava.
 *
 * Só as ÂNCORAS provadas passam, só para o dispositivo que gravou o cache, e a
 * galeria nasce pedindo a carga de cura. É uma ponte para o posto sem internet
 * no dia da atualização — não um cache em que se confia.
 */
const migrarFormato1SemTrava = async (
  salvo: CacheGaleria,
  idTab: number,
  vinculoAtual: string,
): Promise<boolean> => {
  // O formato 1 não guardava o tenant; o dispositivo é o que dá para conferir.
  const dispositivoAntigo =
    Number(salvo.id_adm_cliente_tab) || Number(salvo.versaoDoDispositivo) || 0;
  if (dispositivoAntigo !== idTab) {
    console.warn(
      `[FaceGaleria] Cache do formato ANTERIOR de outro dispositivo (` +
        `${dispositivoAntigo || "desconhecido"}; a sessão é o ${idTab}) — descartado. ` +
        "A galeria vem do servidor na primeira sincronização com rede.",
    );
    return false;
  }

  const pessoas = pessoasDoCache(salvo);
  let migrado: ReturnType<typeof IndiceFacial.migrarFormato1> = null;
  try {
    const info = await FileSystem.getInfoAsync(caminhoIndice());
    if (info.exists) {
      const base64 = await FileSystem.readAsStringAsync(caminhoIndice(), {
        encoding: "base64" as any,
      });
      migrado = IndiceFacial.migrarFormato1(
        base64ParaBytes(base64),
        FaceEngine.dimensao(),
        (dono, idFoto) => {
          // Aprendido (id < 0) ou local (id 0): nada prova de quem é.
          if (idFoto <= 0) return 0;
          const p = pessoas[dono];
          return p && p.id_adm_colaborador > 0 && p.fotos.includes(idFoto)
            ? p.id_adm_colaborador
            : 0;
        },
      );
    }
  } catch (e) {
    console.warn("[FaceGaleria] Índice do formato anterior ilegível:", e);
  }
  if (!migrado) {
    console.warn(
      "[FaceGaleria] Cache do formato ANTERIOR sem índice legível — descartado. A " +
        "galeria vem do servidor na primeira sincronização com rede.",
    );
    return false;
  }

  const indice = migrado.indice;
  // Por construção confere. Conferido mesmo assim: é a mesma porta de todo par.
  if (!conferirSanidade(pessoas, indice).ok) {
    console.warn("[FaceGaleria] Migração do formato anterior não conferiu — descartada.");
    return false;
  }

  // Linhas locais saíram (não provam nada); os cadastros offline voltam pela
  // fila deles, que é o registro durável.
  await carregarCadastrosOffline();
  for (const c of cadastrosOffline) {
    if (c.idTab === idTab) aplicarCadastroOffline(c, pessoas, indice);
  }

  // ── Publica: síncrono daqui até o fim ──
  publicar(pessoas, indice, []);
  vinculoDaGaleria = vinculoAtual;
  origemDaGaleria = "migrada";
  // Sem versão e sem hashes: a próxima conversa com o servidor não pode aceitar
  // "sem mudanças" nem reaproveitar vetor nenhum desta galeria.
  versaoGaleria = "";
  versaoDoDispositivo = 0;
  hashPorFoto = {};
  ultimaCargaCompleta = 0;
  pedirCargaDeCura("cache do formato anterior migrado (só as âncoras provadas)", false);
  FaceGaleria._retomarContadorAdaptativo();

  FaceGaleria.estado = {
    ...FaceGaleria.estado,
    pronta: FaceGaleria.comBiometria().length > 0,
    carregando: carregando,
    total: indice.linhas,
    processados: indice.linhas,
    atualizadoEm: salvo.atualizadoEm ?? null,
    somenteLocal: true,
    pendentesDeDescritor: 0,
    cadastrosPendentes: cadastrosOffline.length,
  };
  FaceGaleria._notificar();
  console.warn(
    `[FaceGaleria] Cache do formato ANTERIOR migrado: ${indice.linhas} de ` +
      `${migrado.lidas} linhas mantidas (só âncoras cuja foto está na lista da ` +
      `pessoa daquela posição), ${pessoas.length} pessoas. Vale só até a primeira ` +
      "sincronização com rede, que refaz a galeria inteira.",
  );

  // Grava no formato novo (com a cura pedida junto) e calibra, na ociosidade.
  agendarGravacao();
  agendarCalibracao();
  return FaceGaleria.estado.pronta;
};

/**
 * O miolo de `carregarDoDisco` — ver lá. Quem chama segura a trava.
 */
const carregarDoDiscoSemTrava = async (vinculo: {
  idTab: number;
  hash: string;
}): Promise<boolean> => {
  // Uma sincronização já publicou uma galeria neste processo: ela é mais nova que
  // qualquer coisa no disco, e trocá-la pelo disco seria voltar no tempo.
  if (geracao > 0) return FaceGaleria.estado.pronta;

  const idTab = Number(vinculo?.idTab) || 0;
  if (idTab <= 0) {
    console.warn("[FaceGaleria] Carga do disco sem dispositivo na sessão — cache não usado.");
    return false;
  }
  const vinculoAtual = vinculoDe(idTab, vinculo?.hash ?? "");

  const salvo = (await readJSONFile(ARQUIVO_GALERIA)) as CacheGaleria | null;

  // Versão diferente = outro motor gerou este cache. Comparar espaços diferentes
  // produz distância sem significado, então o cache inteiro é descartado.
  if (!salvo || salvo.versao !== VERSAO_DESCRITOR) return false;

  // Formato 1 (não tinha o campo): só as âncoras provadas, e pedindo a cura.
  if (salvo.formato === undefined) {
    return migrarFormato1SemTrava(salvo, idTab, vinculoAtual);
  }
  if (salvo.formato !== FORMATO_CACHE) {
    console.warn(
      `[FaceGaleria] Cache em disco de formato desconhecido (${salvo.formato}) — ` +
        "descartado. A galeria vem do servidor na primeira sincronização com rede.",
    );
    return false;
  }

  if (salvo.vinculo !== vinculoAtual) {
    console.warn(
      "[FaceGaleria] ⚠️ Cache em disco de OUTRO vínculo (dispositivo ou empresa " +
        "diferente da sessão) — descartado. Usá-lo reconheceria gente de outra " +
        "base e mandaria a batida com o id de outra pessoa.",
    );
    return false;
  }

  let lido: ReturnType<typeof IndiceFacial.importar> = null;
  try {
    const info = await FileSystem.getInfoAsync(caminhoIndice());
    if (info.exists) {
      const base64 = await FileSystem.readAsStringAsync(caminhoIndice(), {
        encoding: "base64" as any,
      });
      lido = IndiceFacial.importar(base64ParaBytes(base64), FaceEngine.dimensao());
    }
  } catch (e) {
    console.warn("[FaceGaleria] Índice em disco ilegível:", e);
  }

  if (!lido) {
    // `importar` devolve `null` SEM lançar (magic errado, versão de formato
    // diferente, arquivo truncado, dimensão de outro motor). Sem este aviso a
    // metade que faltava do cache sumia em silêncio, e num build de produção não
    // sobra `console.log` para contar a história: o `warn` é o que resta.
    console.warn(
      "[FaceGaleria] Índice em disco ausente ou RECUSADO pelo importador — o par " +
        "é descartado e a galeria será remontada pelo servidor.",
    );
    return false;
  }

  if (lido.carimbo !== salvo.carimbo) {
    console.warn(
      `[FaceGaleria] ⚠️ JSON (carimbo ${salvo.carimbo}) e índice (carimbo ` +
        `${lido.carimbo}) são de gravações DIFERENTES — o app morreu entre as duas, ` +
        "ou algo gravou um sem o outro. O par é descartado: usá-lo poria rostos no " +
        "nome de outras pessoas. Carga cheia na próxima sincronização.",
    );
    return false;
  }

  const pessoas = pessoasDoCache(salvo);
  const indice = lido.indice;

  const sanidade = conferirSanidade(pessoas, indice);
  if (!sanidade.ok) {
    console.warn(
      `[FaceGaleria] ⚠️ Galeria em disco NÃO CONFERE: ${sanidade.divergentes} ` +
        `linha(s) com dono diferente da posição, ${sanidade.ancorasAlheias} foto(s) ` +
        "sob a pessoa errada. O par é descartado — não se confia no 'sem mudanças' " +
        "do servidor para mantê-lo. Carga cheia na próxima sincronização.",
    );
    return false;
  }

  // A fila de reprocessamento sobrevive ao reinício, mas só o que ainda confere:
  // colaborador presente E foto dele na lista.
  const porId = new Map<number, number>();
  pessoas.forEach((p, i) => porId.set(p.id_adm_colaborador, i));
  const pendentesLidos: Pendente[] = (Array.isArray(salvo.pendentes) ? salvo.pendentes : [])
    .map((p) => ({
      idFoto: Number(p?.idFoto) || 0,
      idColaborador: Number(p?.idColaborador) || 0,
    }))
    .filter((p) => {
      const posicao = porId.get(p.idColaborador);
      return p.idFoto > 0 && posicao != null && pessoas[posicao].fotos.includes(p.idFoto);
    });

  const dispositivoSalvo = Number(salvo.versaoDoDispositivo) || 0;

  /* Cadastros feitos sem internet que o índice em disco NÃO tem.
     O normal é já estarem lá — o cadastro offline marca a gravação na hora. Mas a
     gravação do índice pode se perder (app morto antes da janela ociosa, disco
     cheio), e aí quem se cadastrou ontem sem rede amanheceria sem bater ponto,
     com o registro pendente intacto ao lado. Reaplicar a partir dele fecha esse
     buraco. Só os deste dispositivo — o vínculo do cache já foi conferido. */
  await carregarCadastrosOffline();
  for (const c of cadastrosOffline) {
    if (c.idTab !== idTab) continue;
    const posicao = porId.get(Number(c.pessoa.id_adm_colaborador) || 0);
    if (posicao != null && indice.contarLocaisDe(posicao) > 0) continue;
    aplicarCadastroOffline(c, pessoas, indice);
  }

  // ── Publica: síncrono daqui até o fim ──
  publicar(pessoas, indice, pendentesLidos);
  vinculoDaGaleria = vinculoAtual;
  origemDaGaleria = "disco";

  // Retoma a conversa com o servidor de onde parou: sem isto o primeiro tique
  // depois de cada reinício rebaixaria a galeria inteira de novo. Só aqui, com o
  // par conferido — um par recusado deixa a versão vazia e força a lista cheia.
  versaoGaleria = typeof salvo.versaoGaleria === "string" ? salvo.versaoGaleria : "";
  versaoDoDispositivo = dispositivoSalvo;
  hashPorFoto =
    salvo.hashPorFoto && typeof salvo.hashPorFoto === "object" ? salvo.hashPorFoto : {};
  ultimaCargaCompleta = Number(salvo.ultimaCargaCompleta) || 0;
  if (salvo.curaPendente) {
    pedirCargaDeCura(`${salvo.curaPendente} (pedida antes do reinício)`, false);
  }

  // Retoma o contador a partir do que veio do disco. Sem isso, o próximo template
  // aprendido reusaria um id que já existe, e a renovação removeria a linha errada
  // — trocando o template de uma pessoa pelo de outra.
  FaceGaleria._retomarContadorAdaptativo();

  // O teto adaptativo da última calibração vale JÁ, e não só quando a próxima
  // calibração conseguir terminar (ver `calibrarEmFatias`).
  const calibracao = calibracaoDoCache(salvo.calibracao);
  adotarTetoDe(calibracao);

  FaceGaleria.estado = {
    ...FaceGaleria.estado,
    calibracao,
    pronta: FaceGaleria.comBiometria().length > 0,
    carregando: carregando,
    total: indice.linhas,
    processados: indice.linhas,
    atualizadoEm: salvo.atualizadoEm ?? null,
    somenteLocal: true,
    pendentesDeDescritor: pendentes.length,
    cadastrosPendentes: cadastrosOffline.length,
  };
  FaceGaleria._notificar();
  console.log(
    `[FaceGaleria] Do disco: ${pessoas.length} pessoas, ${indice.linhas} ` +
      `biometrias (${(indice.bytes / 1048576).toFixed(1)} MB), par conferido ` +
      `(carimbo ${lido.carimbo}).`,
  );

  // O teto adaptativo reflete a galeria medida — mas na ociosidade, não agora.
  agendarCalibracao();
  return FaceGaleria.estado.pronta;
};

// ── Sincronização ─────────────────────────────────────────────────────────────

/** O que a fase de REDE da sincronização entrega à montagem. */
type ListaDoServidor = {
  lista: any[];
  corpo: any;
  manifesto: boolean;
  /** Vetores já em mãos, por id de face (baixados no delta ou do aparelho). */
  baixados: Map<number, Float32Array>;
  pedirCompleta: boolean;
  cargaDeCura: boolean;
  msRede: number;
};

/**
 * A MONTAGEM da galeria nova a partir da lista, e a troca. Quem chama segura a
 * trava; nada aqui espera rede.
 *
 * Tudo é montado em variáveis LOCAIS e só vira galeria no `publicar` do fim, e só
 * se passar na sanidade.
 */
const montarEPublicarSemTrava = (
  dispositivo: number,
  vinculo: string,
  opcoes: { forcarRecalculo?: boolean } | undefined,
  r: ListaDoServidor,
  t0: number,
): boolean => {
  const { lista, corpo, baixados, pedirCompleta } = r;
  // Um desalinhamento visto DURANTE a rede também tira o resgate desta carga. E
  // uma galeria de OUTRO vínculo (TAB trocado, outra empresa) não empresta nada:
  // o `id_adm_colaborador` gravado nas linhas dela é numeração de outra base.
  const semResgate = r.cargaDeCura || exigirCargaCheia || vinculoDaGaleria !== vinculo;
  const hashes: Record<number, string> = { ...hashPorFoto };

  /**
   * `id_adm_colaborador` → posição em `pessoas`.
   *
   * O modelo prevê UMA face por pessoa, mas o mapa fica: uma linha duplicada
   * no banco viraria duas entradas iguais na galeria, e o 1:N passaria a ter
   * dois "donos" para o mesmo rosto — a checagem de 2º colocado leria isso
   * como rosto ambíguo e recusaria a batida de quem está cadastrado certo.
   */
  const porColaborador = new Map<number, number>();
  const pessoas: PessoaGaleria[] = [];

  // 1ª passada: as PESSOAS, na ordem da lista. As posições ficam fixas daqui em
  // diante e o índice novo fica sabendo de quem é cada uma antes da 1ª linha.
  for (const registro of lista) {
    const id = Number(registro?.id_adm_colaborador) || 0;
    if (id <= 0 || porColaborador.has(id)) continue;
    porColaborador.set(id, pessoas.length);
    // Todos entram em `pessoas` — é quem está VINCULADO a este aparelho.
    // Quem pode ser reconhecido é quem tem `biometrias > 0`.
    pessoas.push({
      id_adm_colaborador: id,
      nome: String(registro.nome ?? ""),
      cpf: String(registro.cpf ?? ""),
      id_adm_cliente: Number(registro.id_adm_cliente ?? 0),
      id_adm_empresa: Number(registro.id_adm_empresa ?? 0),
      registra_ponto: registro.registra_ponto ?? "S",
      registra_almoco: registro.registra_almoco ?? null,
      fotos: [],
      biometrias: 0,
    });
  }

  const indice = new IndiceFacial(FaceEngine.dimensao());
  indice.vincularDonos(idsDe(pessoas));
  const novosPendentes: Pendente[] = [];
  const semDescritor: EstadoGaleria["pessoasSemDescritor"] = [];
  let doBanco = 0;

  FaceGaleria.estado.total = lista.reduce(
    (soma: number, p: any) =>
      soma + Math.min(p?.fotos?.length ?? 0, FaceConfig.MAX_DESCRITORES_POR_PESSOA),
    0,
  );

  // 2ª passada: as FOTOS de cada pessoa.
  for (const registro of lista) {
    const idColaborador = Number(registro?.id_adm_colaborador) || 0;
    const posicao = porColaborador.get(idColaborador);
    if (posicao == null) continue;
    const pessoa = pessoas[posicao];

    for (const foto of (registro.fotos ?? []) as {
      id_adm_colaborador_facial: number;
      descritor?: string;
      hash?: string;
    }[]) {
      const idFoto = Number(foto.id_adm_colaborador_facial) || 0;
      if (idFoto <= 0) continue;
      const cheia = pessoa.fotos.length >= FaceConfig.MAX_DESCRITORES_POR_PESSOA;
      const repetida = pessoa.fotos.includes(idFoto);

      // Guarda o hash mesmo da face descartada aqui (repetida, ou além do
      // teto por pessoa): ele descreve o que o SERVIDOR tem, e é com ele que
      // a próxima sincronização vai comparar.
      if (foto.hash) hashes[idFoto] = foto.hash;

      /* Três procedências, nesta ordem: o texto que veio na resposta cheia,
         o vetor do delta (baixado agora ou reaproveitado do índice), ou
         nada — e aí a face vai para a fila que reprocessa a partir da foto. */
      const descritor =
        cheia || repetida || opcoes?.forcarRecalculo
          ? null
          : foto.descritor
            ? FaceEngine.desserializar(foto.descritor)
            : (baixados.get(idFoto) ?? null);

      // Solta a string assim que ela virou vetor.
      //
      // Cada descritor serializado tem ~4,8 KB de texto; numa galeria de 6 mil
      // pessoas são 29 MB só de string, e sem isto os 29 MB ficam vivos até o
      // fim do laço porque o objeto do `JSON.parse` continua referenciando
      // todos. Medido: o pico de carga é ~87 MB para um índice final de 2,9 MB.
      // Num tablet de 2016, com heap de algumas centenas de MB dividido com a
      // sessão ONNX e o Hermes, essa diferença é o que separa carregar de
      // morrer por falta de memória.
      (foto as { descritor?: string }).descritor = undefined;

      if (cheia || repetida) continue;
      pessoa.fotos.push(idFoto);

      if (descritor && indice.adicionar(descritor, posicao, idFoto, idColaborador)) {
        pessoa.biometrias++;
        doBanco++;
      } else {
        // Descritor ausente, de outro motor, ou recálculo forçado. Vai para a
        // fila de segundo plano — a galeria NÃO espera por isto.
        novosPendentes.push({ idFoto, idColaborador });
      }
    }
  }

  // Quem tem FOTO cadastrada mas nenhum descritor é o caso grave: o cadastro
  // existe, a pessoa acha que está apta, e ela NÃO bate ponto. Vai para o
  // relatório com destaque.
  for (const p of pessoas) {
    if (p.biometrias === 0 && p.fotos.length > 0) {
      semDescritor.push({ id_adm_colaborador: p.id_adm_colaborador, nome: p.nome });
    }
  }

  // ── Os templates aprendidos SOBREVIVEM à sincronização ────────────────
  //
  // O índice novo vem inteiro do servidor, e o servidor só conhece as âncoras.
  // Sem este resgate, a sincronização (que roda a cada 10 minutos) apagaria
  // todo template adaptativo — e o aprendizado, que é justamente o que faz o
  // reconhecimento melhorar com o uso, nunca duraria mais que um tique.
  //
  // O resgate é pelo `id_adm_colaborador` GRAVADO NA PRÓPRIA LINHA. Até
  // 27/09/2026 ele era deduzido de `FaceGaleria.pessoas[donoAntigo]` — a posição
  // antiga lida numa lista que podia não ser mais a daquele índice, e o template
  // (ou a foto) de A seguia para B a cada sincronização, perpetuando o erro.
  //
  // ── E as ÂNCORAS que o servidor devolveu SEM descritor ────────────────
  //
  // Medido em 30/08/2026: o `cadastraFace` recebe o campo `descritor` mas o
  // `listaBiometrias` seguinte pode devolver a foto SEM ele. Sem resgatar a âncora
  // que já estava no índice, a biometria recém-cadastrada SUMIA no tique seguinte
  // até o reprocessamento refazê-la. Só vale para a foto que voltou PENDENTE, e
  // só se a lista NOVA disser que ela é daquele mesmo colaborador — uma âncora
  // velha nunca é reaproveitada sem essa conferência.
  //
  // Carga de CURA (galeria desalinhada) não resgata nada: é ela que tem de sair.
  let resgatados = 0;
  const antigo = FaceGaleria.indice;
  const pendentePorFoto = new Map<number, Pendente>();
  if (!opcoes?.forcarRecalculo) {
    for (const p of novosPendentes) pendentePorFoto.set(p.idFoto, p);
  }
  const ancorasResgatadas = new Set<number>();

  if (!semResgate && antigo.linhas > 0) {
    for (let linha = 0; linha < antigo.linhas; linha++) {
      // Linha que já não conferia na galeria antiga não vai para a nova.
      if (!antigo.linhaValida(linha)) continue;
      const idFoto = antigo.fotoDaLinha(linha);
      const idColaborador = antigo.colaboradorDaLinha(linha);
      // Id 0 = cadastro offline: volta pela fila deles, logo abaixo.
      if (idFoto === 0) continue;
      if (idFoto > 0) {
        const pendente = pendentePorFoto.get(idFoto);
        // Âncora que o servidor mandou resolvida: a versão dele manda.
        if (!pendente || pendente.idColaborador !== idColaborador) continue;
      }
      const novaPosicao = porColaborador.get(idColaborador);
      if (novaPosicao == null) continue; // saiu do posto
      if (idFoto > 0 && !pessoas[novaPosicao].fotos.includes(idFoto)) continue;
      if (pessoas[novaPosicao].biometrias >= FaceConfig.MAX_DESCRITORES_POR_PESSOA) {
        continue;
      }
      const vetor = antigo.vetorDaLinha(linha);
      if (!vetor) continue;
      if (indice.adicionar(vetor, novaPosicao, idFoto, idColaborador)) {
        pessoas[novaPosicao].biometrias++;
        resgatados++;
        // Resolvida em memória: não precisa baixar a foto e refazer.
        if (idFoto > 0) ancorasResgatadas.add(idFoto);
      }
    }
  }

  const pendentesFinais =
    ancorasResgatadas.size > 0
      ? novosPendentes.filter((p) => !ancorasResgatadas.has(p.idFoto))
      : novosPendentes;

  // ── E os cadastros feitos SEM INTERNET ────────────────────────────────
  //
  // O servidor ainda não sabe deles, então a lista acima não os traz — e o
  // resgate acima também não, porque id 0 é exatamente o que ele pula.
  // Sem isto, um tique com rede ANTES de o envio drenar (o envio falhou, a
  // lista não) apagaria da galeria quem se cadastrou offline.
  let cadastrosLocais = 0;
  for (const c of cadastrosOffline) {
    if (c.idTab !== dispositivo) continue;
    if (aplicarCadastroOffline(c, pessoas, indice).entrou) cadastrosLocais++;
  }

  // ── Sanidade ANTES de trocar ──
  // Por construção tem de passar. Se não passar, é defeito — e a galeria que
  // está valendo continua valendo até uma carga cheia limpa.
  const sanidade = conferirSanidade(pessoas, indice);
  if (!sanidade.ok) {
    console.error(
      `[FaceGaleria] ⚠️ Galeria montada NÃO CONFERE (${sanidade.divergentes} linha(s) ` +
        `com dono divergente, ${sanidade.ancorasAlheias} foto(s) sob a pessoa ` +
        "errada). NÃO publicada; a próxima sincronização é uma carga cheia sem resgate.",
    );
    pedirCargaDeCura("a montagem da sincronização não passou na conferência");
    return FaceGaleria.indice.linhas > 0;
  }

  // ── Publica: síncrono daqui até o fim ──
  publicar(pessoas, indice, pendentesFinais);
  vinculoDaGaleria = vinculo;
  origemDaGaleria = "servidor";
  // O que estava guardado de uma carga interrompida já entrou (ou não serve mais).
  baixadosParciais = new Map();
  vinculoDosParciais = "";

  // Só agora, com a galeria trocada: se algo tivesse falhado antes, a versão
  // antiga continuaria valendo e o próximo tique tentaria de novo.
  hashPorFoto = hashes;
  versaoGaleria = !Array.isArray(corpo) && corpo?.versao ? String(corpo.versao) : "";
  versaoDoDispositivo = versaoGaleria ? dispositivo : 0;
  // "Completa" = nenhum vetor do aparelho reaproveitado, tudo do servidor —
  // venha em uma resposta só ou pelo manifesto em lotes.
  if (pedirCompleta) ultimaCargaCompleta = Date.now();
  if (pedirCompleta && exigirCargaCheia) {
    console.log(
      `[FaceGaleria] Carga cheia de cura concluída (${motivoCargaCheia || "pedida"}).`,
    );
  }
  if (pedirCompleta) {
    exigirCargaCheia = false;
    motivoCargaCheia = "";
  }
  dispositivoCarregado = dispositivo;
  FaceGaleria._retomarContadorAdaptativo();

  FaceGaleria.estado.cadastrosPendentes = cadastrosOffline.length;
  FaceGaleria.estado.pessoasSemDescritor = semDescritor;
  FaceGaleria.estado.processados = indice.linhas;
  FaceGaleria.estado.pendentesDeDescritor = pendentes.length;
  FaceGaleria.estado.pronta = indice.linhas > 0;
  FaceGaleria.estado.atualizadoEm = Date.now();

  console.log(
    `[FaceGaleria] ${pessoas.length} pessoas no dispositivo ${dispositivo} · ` +
      `${doBanco} descritores vieram ` +
      `PRONTOS do banco · ${pendentes.length} a reprocessar · ` +
      `${r.msRede} ms de rede · ${Date.now() - t0} ms no total · ` +
      `${resgatados} resgatados${semResgate ? " (cura ou vínculo novo: sem resgate)" : ""} · ` +
      `${cadastrosLocais} cadastros offline mantidos · ` +
      `índice ${(indice.bytes / 1048576).toFixed(1)} MB · geração ${geracao}.`,
  );

  // Disco e calibração ficam para a ociosidade — ver "Gravação e calibração
  // adiadas" lá em cima. Era aqui que o app congelava depois da batida.
  agendarGravacao(dispositivo);
  agendarCalibracao();
  return FaceGaleria.estado.pronta;
};

/**
 * A fase de REDE da sincronização, fora da trava: sobe os cadastros offline, pede
 * a lista e, no delta, baixa os descritores que mudaram. Devolve `null` quando
 * não há nada a montar (sem mudança, ou sem rede).
 */
const buscarListaDoServidor = async (
  dispositivo: number,
  hash: string,
  vinculo: string,
  opcoes: { forcarRecalculo?: boolean } | undefined,
  prazoOcioso: number,
): Promise<ListaDoServidor | { semLista: boolean }> => {
  /* Primeiro sobe o que foi cadastrado sem internet.
     ANTES da lista, de propósito: o que subir agora volta na resposta logo
     abaixo, com o id do banco, e a galeria remonta certa neste mesmo tique em
     vez de no próximo. Sem rede o envio falha, a fila fica para depois — e a
     lista abaixo falha junto, sem remontar nada. */
  await FaceGaleria.enviarCadastrosOffline(dispositivo).catch(() => 0);

  const tRede = Date.now();

  /* ── Cache INCOERENTE: gente sem vetor e sem fila ───────────────────────
   *
   * Se a galeria tem gente e NENHUM vetor, e nada explica isso (fila de
   * reprocessamento vazia), o `semMudanca` a manteria vazia tique após tique
   * até a carga semanal — com o posto inteiro sem reconhecer. A condição é a
   * mesma que faz a Home mostrar "N pessoas vinculadas, nenhuma biometria
   * utilizável":
   *
   *   • `pessoas > 0`   — há cache; galeria vazia de verdade não é incoerência
   *   • `linhas === 0`  — nenhum vetor utilizável
   *   • `pendentes 0`   — e NADA explica isso. Este é o termo que protege a
   *                       banda: um posto cujas fotos não viram descritor tem
   *                       `pendentes > 0`, então NÃO cai aqui e não fica
   *                       pedindo a lista cheia a cada tique.
   */
  const cacheIncoerente =
    FaceGaleria.pessoas.length > 0 &&
    FaceGaleria.indice.linhas === 0 &&
    pendentes.length === 0;

  if (cacheIncoerente) {
    console.warn(
      `[FaceGaleria] Cache incoerente: ${FaceGaleria.pessoas.length} pessoas, ` +
        `nenhum vetor no índice e nada a reprocessar. Pedindo a lista cheia ` +
        `para remontar a galeria.`,
    );
  }

  /* Manda a versão que já temos — menos no recálculo forçado, na carga
     completa periódica, no cache incoerente acima, na carga de CURA e na
     galeria de outro vínculo, que precisam dos descritores de verdade na mão e
     não podem aceitar "sem mudanças" como resposta.
     String vazia (e não `undefined`) mantém o formato NOVO de resposta:
     `undefined` pediria o array do contrato antigo. */
  const cargaDeCura = exigirCargaCheia;
  const pedirCompleta =
    !!opcoes?.forcarRecalculo ||
    cacheIncoerente ||
    cargaDeCura ||
    versaoDoDispositivo !== dispositivo ||
    vinculoDaGaleria !== vinculo ||
    Date.now() - ultimaCargaCompleta >= INTERVALO_CARGA_COMPLETA_MS;
  const resposta = await Api.tab.listarBiometrias(
    hash,
    dispositivo,
    pedirCompleta ? "" : versaoGaleria,
    /* SEMPRE o manifesto, inclusive na carga completa: os descritores vêm
       depois, em lotes de 250. Até 27/09/2026 a completa era UM pedido com
       todos eles — 5,9 MB para 1.200 pessoas, dezenas de MB num posto grande —,
       e num link fraco ele estourava o timeout de 60 s em toda tentativa.
       Justo a carga de cura, que o tablet desalinhado precisa, nunca chegava.
       Um servidor que ainda devolva a lista cheia continua atendido: o
       `manifesto` abaixo sai falso e os descritores vêm no próprio corpo. */
    true,
  );
  const msRede = Date.now() - tRede;

  /* Nada mudou no servidor: a galeria em memória continua exata, e não há
     nada para reconstruir. Sai por aqui ANTES de tocar no índice — refazê-lo
     a partir de uma lista que não veio zeraria a galeria do posto.

     Este é o caminho da esmagadora maioria dos tiques. É por ele que a conta
     de dados cai de gigabytes por mês para praticamente nada. Só vale quando a
     versão foi MANDADA: pedindo a lista cheia, "sem mudanças" não é resposta. */
  const corpo: any = resposta.done;
  if (
    !pedirCompleta &&
    resposta.success &&
    corpo &&
    !Array.isArray(corpo) &&
    corpo.semMudanca
  ) {
    versaoGaleria = String(corpo.versao ?? "");
    console.log(
      `[FaceGaleria] Sem mudanças no servidor (${msRede}ms). ` +
        `${FaceGaleria.indice.linhas} biometrias mantidas.`,
    );
    return { semLista: false };
  }

  // Lista cheia: array (servidor antigo) ou dentro do objeto (novo).
  const listaBruta = Array.isArray(corpo) ? corpo : corpo?.biometrias;

  if (!resposta.success || !Array.isArray(listaBruta)) {
    // Sem rede: a galeria em memória (vinda do disco) continua valendo. Um
    // coletor não pode parar de reconhecer porque o backend caiu.
    console.warn(
      `[FaceGaleria] Falha ao listar biometrias do dispositivo ${dispositivo}:`,
      resposta.erros,
    );
    return { semLista: true };
  }

  /* ── O DELTA ───────────────────────────────────────────────────────
   *
   * Chegou o manifesto: a lista completa das pessoas, mas com um hash de 8
   * caracteres no lugar de cada descritor. Falta decidir quais descritores
   * buscar — e a resposta certa é quase sempre "nenhum ou poucos".
   *
   * Duas fontes respondem por tudo que já está no aparelho:
   *   • `hashPorFoto`, para saber se a face MUDOU;
   *   • o índice atual, de onde os vetores saem prontos, sem rede.
   *
   * Sem isto, cadastrar UMA biometria custava a galeria inteira de novo. */
  const manifesto = !Array.isArray(corpo) && corpo?.manifesto === true;
  const baixados = new Map<number, Float32Array>();

  if (manifesto && !opcoes?.forcarRecalculo) {
    /* Os vetores que já estão no índice, por id de face — e DE QUEM são.
     *
     * Só ids POSITIVOS e só linhas que conferem. E o vetor só é reaproveitado se
     * a lista nova disser que a face é do MESMO colaborador que a linha diz:
     * um vetor gravado sob a pessoa errada (o defeito que isto corrige) não pode
     * ser herdado pela galeria nova só porque o id da foto bate.
     *
     * Na carga COMPLETA (cura, semanal, outro vínculo) nada do índice é
     * reaproveitado: é justamente o que ela existe para refazer. */
    const vetoresLocais = new Map<number, { vetor: Float32Array; idColaborador: number }>();
    const atual = FaceGaleria.indice;
    for (let linha = 0; !pedirCompleta && linha < atual.linhas; linha++) {
      const idFoto = atual.fotoDaLinha(linha);
      if (idFoto <= 0 || vetoresLocais.has(idFoto) || !atual.linhaValida(linha)) continue;
      const vetor = atual.vetorDaLinha(linha);
      if (vetor) {
        vetoresLocais.set(idFoto, { vetor, idColaborador: atual.colaboradorDaLinha(linha) });
      }
    }

    // O que uma tentativa anterior JÁ baixou (ver `baixadosParciais`) — só no
    // mesmo vínculo.
    if (vinculoDosParciais !== vinculo) {
      baixadosParciais = new Map();
      vinculoDosParciais = vinculo;
    }

    const precisa: number[] = [];
    const facePorId = new Map<number, { hash: string; idColaborador: number }>();
    let totalFaces = 0;
    let retomadas = 0;
    for (const registro of listaBruta) {
      const dono = Number(registro?.id_adm_colaborador) || 0;
      for (const foto of (registro?.fotos ?? []) as {
        id_adm_colaborador_facial: number;
        hash?: string;
      }[]) {
        const id = Number(foto.id_adm_colaborador_facial) || 0;
        totalFaces++;
        facePorId.set(id, { hash: foto.hash ?? "", idColaborador: dono });
        const local = vetoresLocais.get(id);
        const parcial = baixadosParciais.get(id);
        // Sem vetor local, de outro dono, ou com hash diferente = tem que vir do
        // servidor. Manifesto sem hash (servidor mais antigo) também cai aqui:
        // melhor baixar à toa do que montar a galeria com descritor velho.
        if (
          local &&
          local.idColaborador === dono &&
          foto.hash &&
          hashPorFoto[id] === foto.hash
        ) {
          baixados.set(id, local.vetor);
        } else if (
          parcial &&
          foto.hash &&
          parcial.hash === foto.hash &&
          parcial.idColaborador === dono
        ) {
          baixados.set(id, parcial.vetor);
          retomadas++;
        } else {
          precisa.push(id);
        }
      }
    }

    /* Sem atalho para o caso de "mudou quase tudo": mesmo com 100% das faces
       mudadas o delta baixa exatamente os mesmos descritores, só repartidos em
       lotes, e o atalho abria uma janela com a galeria velha esperando o
       próximo tique. */
    for (let i = 0; i < precisa.length; i += DESCRITORES_POR_LOTE) {
      const lote = precisa.slice(i, i + DESCRITORES_POR_LOTE);
      const rLote = await Api.tab.descritoresFaciais(hash, dispositivo, lote);
      if (!rLote.success || !rLote.done?.descritores) {
        // Falhou no meio: a galeria em memória continua valendo e a versão não
        // é gravada. Os lotes que JÁ chegaram ficam em `baixadosParciais`, e a
        // próxima tentativa pede só o que falta.
        console.warn(
          `[FaceGaleria] Falha ao baixar descritores (lote ${i / DESCRITORES_POR_LOTE + 1} ` +
            `de ${Math.ceil(precisa.length / DESCRITORES_POR_LOTE)}; ${i} já guardados ` +
            "para a próxima tentativa):",
          rLote.erros,
        );
        return { semLista: true };
      }
      // Transformar o texto em vetor é JS puro: com alguém na câmera, espera a
      // vez (com teto) em vez de disputar o fio com o reconhecimento.
      await esperarVezDaGaleria(prazoOcioso);
      for (const [idTexto, texto] of Object.entries(rLote.done.descritores)) {
        const id = Number(idTexto);
        const vetor = FaceEngine.desserializar(String(texto ?? ""));
        if (!vetor) continue;
        baixados.set(id, vetor);
        const face = facePorId.get(id);
        if (face?.hash) baixadosParciais.set(id, { ...face, vetor });
      }
    }

    console.log(
      `[FaceGaleria] ${pedirCompleta ? "Carga completa em lotes" : "Delta"}: ` +
        `${precisa.length} de ${totalFaces} faces baixadas agora · ` +
        `${retomadas} de uma tentativa anterior · ` +
        `${totalFaces - precisa.length - retomadas} reaproveitadas do aparelho.`,
    );
  }

  return {
    lista: listaBruta,
    corpo,
    manifesto,
    baixados,
    pedirCompleta,
    cargaDeCura,
    msRede,
  };
};

// ── Reprocessamento ───────────────────────────────────────────────────────────

/**
 * O miolo do reprocessamento — ver `FaceGaleria.reprocessarPendentes`.
 *
 * Cada volta espera rede (a foto) e o motor (o descritor), e é nessas esperas que
 * uma sincronização troca a galeria. Por isso, depois de CADA `await`, a volta
 * confere se ainda é a execução vigente e se a geração é a mesma; não sendo, sai
 * sem gravar nada. E a gravação em si resolve a posição NA HORA, pelo id, sob a
 * trava, e só grava se a foto ainda for daquela pessoa na galeria que vale.
 */
const reprocessar = async (idCliente: number, hash: string): Promise<void> => {
  const minha = ++execucaoReprocesso;
  const geracaoInicial = geracao;
  geracaoDoReprocesso = geracaoInicial;
  const abortada = () => minha !== execucaoReprocesso || geracao !== geracaoInicial;

  reprocessando = true;
  FaceGaleria.estado.reprocessando = true;
  FaceGaleria._notificar();

  const t0 = Date.now();
  let ok = 0;
  let semRosto = 0;
  let semDownload = 0;
  let interrompida = false;
  /**
   * Quem ficou de fora, COM NOME. Contar não resolve o problema de ninguém: o
   * fiscal precisa saber de QUEM é a foto que não vira biometria para trocá-la
   * no administrativo. Sem isto, o log dizia "1 sem rosto detectável" e a pessoa
   * seguia cadastrada e sem bater ponto, sem ninguém saber quem era.
   */
  const reprovadas: string[] = [];
  const nomeDe = (item: Pendente) =>
    FaceGaleria.porId(item.idColaborador)?.nome ?? `colaborador ${item.idColaborador}`;

  try {
    // Cópia: a fila de verdade pode ser trocada por uma sincronização no meio disto.
    const fila = [...pendentes];
    const resolvidas = new Set<number>();
    for (const item of fila) {
      // Quem está na frente da câmera tem prioridade: a volta espera a tela liberar.
      while (ocupado() && !abortada()) await esperar(1000);
      if (abortada()) {
        interrompida = true;
        break;
      }

      const arquivo = await baixarFotoParaArquivo(item.idFoto, hash);
      if (abortada()) {
        if (arquivo) FileSystem.deleteAsync(arquivo, { idempotent: true }).catch(() => {});
        interrompida = true;
        break;
      }
      if (!arquivo) {
        semDownload++;
        reprovadas.push(`${nomeDe(item)} (foto ${item.idFoto}, não baixou)`);
        continue;
      }

      const gerado = await FaceEngine.descritorDeArquivo(arquivo);
      FileSystem.deleteAsync(arquivo, { idempotent: true }).catch(() => {});
      if (abortada()) {
        interrompida = true;
        break;
      }

      // Tamanho da foto do cadastro e quanto dela é rosto.
      //
      // Foto pequena vira recorte pequeno reescalado para 112×112, e embedding de
      // imagem borrada aproxima TODO mundo — é a explicação candidata quando a
      // galeria não separa pessoas. Sem este número, "as fotos são ruins" é
      // palpite.
      if (gerado?.frame?.deteccao) {
        const d = gerado.frame.deteccao;
        console.log(
          `[FaceGaleria] foto ${item.idFoto}: ${d.imagemLargura}x${d.imagemAltura}` +
            ` · rosto ${Math.round(d.bounds.size?.width ?? 0)}px` +
            ` (${(d.proporcao * 100).toFixed(0)}% da largura)`,
        );
      }

      if (!gerado?.descritor) {
        semRosto++;
        reprovadas.push(`${nomeDe(item)} (foto ${item.idFoto})`);
        continue;
      }
      const descritor = gerado.descritor;

      // Devolve ao banco para a frota inteira aproveitar. Não depende de posição
      // nenhuma: é o descritor DESTA foto, amarrado ao id dela.
      Api.facial
        .atualizarDescritor(item.idFoto, FaceEngine.serializar(descritor))
        .catch(() => {});

      const entrou = await sobTrava(() => {
        if (abortada()) return false;
        const posicao = FaceGaleria.posicaoDe(item.idColaborador);
        const pessoa = FaceGaleria.pessoas[posicao];
        if (!pessoa || !pessoa.fotos.includes(item.idFoto)) {
          console.warn(
            `[FaceGaleria] Reprocessamento: a foto ${item.idFoto} não é mais do ` +
              `colaborador ${item.idColaborador} nesta galeria — nada gravado.`,
          );
          return false;
        }
        if (
          !FaceGaleria.indice.adicionar(descritor, posicao, item.idFoto, item.idColaborador)
        ) {
          return false;
        }
        pessoa.biometrias++;
        // Marca como resolvida num Set e só reconstrói a lista no fim. Refiltrar
        // o array a cada foto era O(n²): num posto com milhares de biometrias
        // legadas isso é dezenas de milhões de comparações dentro do laço que
        // deveria estar cedendo o processador para quem está na frente do coletor.
        resolvidas.add(item.idFoto);
        FaceGaleria.estado.pendentesDeDescritor = pendentes.length - resolvidas.size;
        FaceGaleria.estado.pronta = FaceGaleria.indice.linhas > 0;
        FaceGaleria._notificar();
        return true;
      });
      if (entrou) ok++;
      if (abortada()) {
        interrompida = true;
        break;
      }

      // Cede o processador entre fotos: a batida de quem está na frente do
      // coletor não pode esperar a manutenção terminar.
      await esperar(40);
    }

    if (interrompida) {
      console.log(
        `[FaceGaleria] Reprocessamento INTERROMPIDO: a galeria foi trocada ` +
          `(geração ${geracaoInicial} → ${geracao}) ou outra execução assumiu. O que ` +
          "ainda era da fila velha não foi gravado; a fila nova recomeça do zero.",
      );
      return;
    }

    console.log(
      `[FaceGaleria] Reprocessamento: ${ok} descritores gerados e devolvidos ao ` +
        `banco · ${semRosto} sem rosto detectável · ${semDownload} não baixaram · ` +
        `${((Date.now() - t0) / 1000).toFixed(1)}s.`,
    );
    if (reprovadas.length > 0) {
      console.warn(
        `[FaceGaleria] FOTOS QUE NÃO VIRARAM BIOMETRIA (a pessoa aparece ` +
          `cadastrada e NÃO bate ponto — troque a foto no administrativo): ` +
          reprovadas.join(" · "),
      );
    }

    // Reconstrói a lista de pendências UMA vez, no fim — e só se a fila ainda é
    // a desta geração. Filtrar a fila de OUTRA galeria apagava dela, em silêncio,
    // as entradas certas das mesmas fotos.
    await sobTrava(() => {
      if (abortada() || resolvidas.size === 0) return;
      pendentes = pendentes.filter((p) => !resolvidas.has(p.idFoto));
      FaceGaleria.estado.pendentesDeDescritor = pendentes.length;
    });

    if (ok > 0 && !abortada()) {
      agendarGravacao(idCliente);
      agendarCalibracao();
    }
  } finally {
    // Só a execução vigente fala pelo estado: uma velha que termina depois da
    // nova não pode apagar o "reprocessando" dela.
    if (minha === execucaoReprocesso) {
      reprocessando = false;
      FaceGaleria.estado.reprocessando = false;
      FaceGaleria._notificar();
    }
  }
};

// ── Calibração ────────────────────────────────────────────────────────────────

/**
 * Mede a SEPARAÇÃO real da galeria: distâncias intra-pessoa (fotos da mesma
 * pessoa) × distância até o impostor mais próximo — em FATIAS.
 *
 * Desiste (devolve `null`) só quando a galeria é TROCADA no meio — aí a medida
 * seria de uma galeria que não existe mais, e quem trocou já agendou outra.
 *
 * ⚠️ Até 27/09/2026 ela desistia também a cada mutação do índice e sempre que a
 * câmera abria, e recomeçava do zero na janela ociosa seguinte. Num posto
 * movimentado cada batida aprende um template (mutação) e abre a câmera: a
 * calibração não terminava por horas, e o teto adaptativo — que APERTA o aceite
 * conforme o impostor mais próximo medido — nunca era aplicado. O matcher
 * ficava no teto base, mais frouxo, justamente no posto grande. Agora:
 *   • com a câmera aberta ela PAUSA e continua de onde parou quando fecha;
 *   • mutação do índice não a invalida: entre dois `await` o JS é um fio só,
 *     então cada fatia lê um índice consistente, e o mapa de linhas por pessoa é
 *     remontado quando o índice mudou desde a fatia anterior. Um template a mais
 *     ou a menos no meio da amostragem mexe na estatística, não na verdade dela;
 *   • o resultado vai para o disco com a galeria (ver `gravarNoDiscoSemTrava`), e
 *     vale desde a abertura do app seguinte.
 */
const calibrarEmFatias = async (): Promise<ResultadoCalibracao | null> => {
  const g = geracao;
  const indice = FaceGaleria.indice;
  const pessoas = FaceGaleria.pessoas;
  const trocada = () => g !== geracao;
  const t0 = Date.now();
  let fatias = 0;
  /** Cede o processador; com a câmera aberta, espera ela fechar. false = trocada. */
  const ceder = async (): Promise<boolean> => {
    await esperar(0);
    while (ocupado() && !trocada()) await esperar(1000);
    fatias++;
    return !trocada();
  };

  const intra: number[] = [];
  const inter: number[] = [];
  const conflitos: EstadoGaleria["conflitos"] = [];
  const fotosDiscordantes: EstadoGaleria["fotosDiscordantes"] = [];
  const nomeDe = (dono: number, id: number) => {
    const p = pessoas[dono];
    return p && p.id_adm_colaborador === id ? p.nome : `#${id || dono}`;
  };

  // Linhas por pessoa (só linhas que conferem), remontado quando o índice mudou.
  let linhasPorPessoa = new Map<number, number[]>();
  let mutacoesVistas = -1;
  const mapear = () => {
    if (indice.mutacoes === mutacoesVistas) return;
    mutacoesVistas = indice.mutacoes;
    linhasPorPessoa = new Map();
    for (let linha = 0; linha < indice.linhas; linha++) {
      if (!indice.linhaValida(linha)) continue;
      const dono = indice.donoDaLinha(linha);
      const lista = linhasPorPessoa.get(dono);
      if (lista) lista.push(linha);
      else linhasPorPessoa.set(dono, [linha]);
    }
  };
  mapear();

  // ── Intra: fotos da mesma pessoa ─────────────────────────────────────────
  let vistas = 0;
  for (const dono of [...linhasPorPessoa.keys()]) {
    if (++vistas % 200 === 0) {
      if (!(await ceder())) return null;
      mapear();
    }
    const linhas = linhasPorPessoa.get(dono);
    if (!linhas || linhas.length < 2) continue;
    const vetores = linhas.map((l) => indice.vetorDaLinha(l)!);
    let piorIntra = 0;
    for (let i = 0; i < vetores.length; i++) {
      for (let j = i + 1; j < vetores.length; j++) {
        const d = FaceEngine.distancia(vetores[i], vetores[j]);
        intra.push(d);
        if (d > piorIntra) piorIntra = d;
      }
    }
    // Duas fotos DA MESMA PESSOA mais distantes que o limiar de aceite: pelo
    // critério do próprio matcher elas são pessoas diferentes. Ou uma delas é de
    // outra pessoa, ou está ilegível a ponto de não representar ninguém. Em
    // qualquer dos casos, só uma vai reconhecer — e ninguém descobre isso sem
    // alguém comparar as fotos.
    if (piorIntra > FaceLimiares.DIST_MAXIMA) {
      fotosDiscordantes.push({
        nome: nomeDe(dono, indice.colaboradorDaLinha(linhas[0])),
        distancia: piorIntra,
      });
    }
  }

  // ── Inter: impostor mais próximo, por amostragem ─────────────────────────
  mapear();
  const donos = [...linhasPorPessoa.keys()];
  const custoPorAmostra = Math.max(1, indice.linhas * indice.dimensao);
  const amostras = Math.min(
    donos.length,
    AMOSTRAS_INTER,
    Math.max(MIN_AMOSTRAS_INTER, Math.floor(ORCAMENTO_INTER / custoPorAmostra)),
  );
  const passo = amostras > 0 ? donos.length / amostras : 1;
  for (let s = 0; s < amostras; s++) {
    const dono = donos[Math.floor(s * passo)];
    mapear();
    // A pessoa pode ter saído do índice entre uma amostra e outra (desvínculo).
    const primeira = linhasPorPessoa.get(dono)?.[0];
    if (primeira == null) continue;
    // Vetor e identidade lidos AGORA, no mesmo trecho síncrono: são desta linha.
    const vetor = indice.vetorDaLinha(primeira);
    const idPrimeira = indice.colaboradorDaLinha(primeira);
    if (!vetor) continue;

    let vizinho = { dono: -1, idColaborador: 0, distancia: Number.POSITIVE_INFINITY };
    for (let inicio = 0; inicio < indice.linhas; inicio += LINHAS_POR_FATIA) {
      const parcial = indice.vizinhoMaisProximoExceto(
        vetor,
        dono,
        inicio,
        inicio + LINHAS_POR_FATIA,
      );
      if (parcial.distancia < vizinho.distancia) vizinho = parcial;
      if (!(await ceder())) return null;
    }
    if (!Number.isFinite(vizinho.distancia)) continue;

    inter.push(vizinho.distancia);
    if (vizinho.distancia < FaceLimiares.LIMITE_CONFLITO_GALERIA) {
      conflitos.push({
        a: nomeDe(dono, idPrimeira),
        b: nomeDe(vizinho.dono, vizinho.idColaborador),
        distancia: vizinho.distancia,
      });
    }
  }

  if (trocada()) return null;

  const intraP90 = percentil(intra, 0.9);
  const calibracao: Calibracao = {
    pessoas: linhasPorPessoa.size,
    biometrias: indice.linhas,
    intraAmostras: intra.length,
    intraP50: percentil(intra, 0.5),
    intraP90,
    interAmostras: inter.length,
    interP1: percentil(inter, 0.01),
    interP5: percentil(inter, 0.05),
    interP50: percentil(inter, 0.5),
    riscoTroca: inter.length
      ? inter.filter((d) => d < FaceLimiares.DIST_MAXIMA).length / inter.length
      : 0,
    // Só reporta com amostra intra suficiente — abaixo disso o P90 é um ponto
    // isolado e a fração vira ruído (ver MIN_AMOSTRAS_INTRA).
    sobreposicao:
      inter.length && intra.length >= MIN_AMOSTRAS_INTRA
        ? inter.filter((d) => d <= intraP90).length / inter.length
        : null,
  };

  // Números crus junto do alerta: sem eles não dá para saber se 66% de
  // sobreposição são um problema real ou só uma galeria de 3 pessoas, onde cada
  // par vale 33 pontos percentuais.
  console.log(
    `[FaceGaleria] Calibração: ${calibracao.pessoas} pessoas / ${calibracao.biometrias} biometrias · ` +
      `intra ${calibracao.intraAmostras} amostras (P50 ${calibracao.intraP50.toFixed(3)}, P90 ${calibracao.intraP90.toFixed(3)}) · ` +
      `impostor mais próximo, ${calibracao.interAmostras} amostras (P1 ${calibracao.interP1.toFixed(3)}, P5 ${calibracao.interP5.toFixed(3)}, P50 ${calibracao.interP50.toFixed(3)}) · ` +
      `${((Date.now() - t0) / 1000).toFixed(1)}s em ${fatias} fatias, fora da batida.`,
  );

  if (calibracao.riscoTroca > 0) {
    console.warn(
      `[FaceGaleria] RISCO DE TROCA: ${(calibracao.riscoTroca * 100).toFixed(2)}% ` +
        `das pessoas amostradas têm um impostor dentro do limiar de aceite ` +
        `(${FaceLimiares.DIST_MAXIMA.toFixed(3)}). São os casos em que o ponto pode ir para a pessoa errada.`,
    );
  }
  if (calibracao.sobreposicao != null && calibracao.sobreposicao > 0.01) {
    console.warn(
      `[FaceGaleria] SEPARAÇÃO INSUFICIENTE: ${(calibracao.sobreposicao * 100).toFixed(1)}% ` +
        `dos impostores caem na faixa de "mesma pessoa". Nenhum limiar resolve: é ` +
        `cadastro trocado ou o modelo não separa esta galeria.`,
    );
  } else if (calibracao.sobreposicao == null && calibracao.interAmostras > 0) {
    console.log(
      `[FaceGaleria] Separação não medida: só ${calibracao.intraAmostras} par(es) de ` +
        `fotos da mesma pessoa (mínimo ${MIN_AMOSTRAS_INTRA}). Cadastre uma 2ª foto ` +
        `para mais gente e a medição passa a valer.`,
    );
  }

  if (fotosDiscordantes.length > 0) {
    console.warn(
      `[FaceGaleria] FOTOS QUE NÃO CASAM ENTRE SI (provável cadastro trocado): ` +
        fotosDiscordantes
          .slice(0, 20)
          .map((f) => `${f.nome} (${f.distancia.toFixed(3)})`)
          .join(", ") +
        (fotosDiscordantes.length > 20 ? ` … +${fotosDiscordantes.length - 20}` : "") +
        `. Acima de ${FaceLimiares.DIST_MAXIMA.toFixed(3)} o próprio matcher trataria como pessoas diferentes.`,
    );
  }

  // O teto de aceite passa a refletir a galeria medida, não a suposição do perfil.
  adotarTetoDe(calibracao);

  FaceGaleria.estado.calibracao = calibracao;
  FaceGaleria.estado.conflitos = conflitos;
  FaceGaleria.estado.fotosDiscordantes = fotosDiscordantes;
  FaceGaleria._notificar();
  // Para o teto valer já na próxima abertura do app (vai junto com a galeria).
  agendarGravacao();
  return { calibracao, conflitos, fotosDiscordantes };
};

// ── Cadastro (miolos, sob a trava) ────────────────────────────────────────────

/**
 * Um cadastro SEM fiscal e SEM servidor pode valer neste aparelho? `null` = pode;
 * senão, o texto da recusa.
 *
 * O primeiro cadastro é livre (regra do dono) porque a galeria diz quem ainda
 * não tem face. Só que ela só diz isso quando foi CARREGADA e conferida: com o
 * cache descartado (troca de formato, par recusado) e sem rede, todo mundo
 * parece "sem biometria", a conferência de colisão compara contra o vazio, e a
 * linha provisória já reconhece. Quem digitasse o CPF de um colega que o roster
 * confirma ganhava a biometria dele, e batia ponto no nome dele até a rede voltar.
 *
 * E quem tem FOTO na galeria mas nenhum descritor utilizável aqui (a foto ainda
 * espera o reprocessamento) não está fazendo primeiro cadastro: é troca, e troca
 * exige 1:1 contra uma âncora que este aparelho não tem.
 *
 * A troca (`substituir`) não passa por aqui: quem chama já a conferiu 1:1.
 */
const recusaOfflineSemFiscal = (
  pessoa: PessoaParaCadastro,
  idTab: number,
  hash: string,
  substituir: boolean,
): string | null => {
  if (substituir) return null;
  if (!FaceGaleria.galeriaValidaPara(idTab, hash)) {
    return (
      TC("Sem conexão com o servidor, e este coletor ainda não tem as biometrias do posto carregadas para conferir o seu cadastro. Nada foi gravado: o cadastro volta a funcionar quando a internet voltar.")
    );
  }
  const naGaleria = FaceGaleria.porId(Number(pessoa.id_adm_colaborador) || 0);
  if (naGaleria && naGaleria.fotos.length > 0) {
    return (
      TC("Você já tem foto cadastrada, mas este coletor ainda não terminou de prepará-la. Sem internet não dá para conferir que é você, e nada foi gravado. Tente de novo quando a conexão voltar.")
    );
  }
  return null;
};

/** O cadastro sem servidor — ver {@link CadastroOffline}. Quem chama segura a trava. */
const cadastrarOfflineSemTrava = async (
  pessoa: PessoaParaCadastro,
  fotoBase64: string,
  descritor: Float32Array,
  idTab: number,
  hash: string,
  substituir: boolean,
): Promise<ResultadoCadastro> => {
  const idColaborador = Number(pessoa.id_adm_colaborador) || 0;
  const dispositivo = Number(idTab) || 0;
  const texto = FaceEngine.serializar(descritor);
  if (idColaborador <= 0 || dispositivo <= 0 || !hash || !fotoBase64) {
    return { ok: false, erro: TC("Dados incompletos para cadastrar sem conexão.") };
  }
  // Conferido antes de qualquer gravação: um descritor que não volta do texto
  // guardado nunca entraria no índice, nem aqui nem na remontagem.
  if (!FaceEngine.desserializar(texto)) {
    return { ok: false, erro: TC("Não foi possível usar esta foto. Tente de novo.") };
  }

  await carregarCadastrosOffline();

  const criadoEm = Date.now();
  const novo: CadastroOffline = {
    idTab: dispositivo,
    hash,
    pessoa: {
      id_adm_colaborador: idColaborador,
      id_adm_cliente: Number(pessoa.id_adm_cliente) || 0,
      id_adm_empresa: Number(pessoa.id_adm_empresa) || 0,
      nome: String(pessoa.nome ?? ""),
      cpf: String(pessoa.cpf ?? ""),
      registra_ponto: pessoa.registra_ponto === "N" ? "N" : "S",
    },
    descritor: texto,
    arquivoFoto: `${dispositivo}_${idColaborador}_${criadoEm}.jpg`,
    substituir,
    criadoEm,
  };

  // A foto vai para o disco ANTES de a fila mudar: cadastro na fila sem foto
  // não teria como subir, porque o servidor não cria face sem ela.
  try {
    const pasta = diretorioCadastrosOffline();
    const info = await FileSystem.getInfoAsync(pasta);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(pasta, { intermediates: true });
    }
    await FileSystem.writeAsStringAsync(pasta + novo.arquivoFoto, fotoBase64, {
      encoding: "base64" as any,
    });
  } catch (e) {
    console.warn("[FaceGaleria] Falha ao guardar a foto do cadastro offline:", e);
    return {
      ok: false,
      erro:
        TC("Sem conexão com o servidor, e não foi possível guardar a foto neste aparelho. Tente de novo."),
    };
  }

  // Recadastro da mesma pessoa antes de o anterior subir: vale o último. A troca
  // de foto se mantém — se o anterior substituía a face do servidor, o novo, que
  // toma o lugar dele, também tem de substituir.
  const anterior = cadastrosOffline.find((c) => mesmoCadastro(c, novo));
  if (anterior) novo.substituir = novo.substituir || anterior.substituir;

  // Síncrono da fila até a galeria (e sob a trava): uma sincronização nunca
  // enxerga uma das duas mudanças sem a outra.
  cadastrosOffline = [...cadastrosOffline.filter((c) => !mesmoCadastro(c, novo)), novo];
  aplicarCadastroOffline(novo, FaceGaleria.pessoas, FaceGaleria.indice);

  if (anterior) apagarFotoOffline(anterior.arquivoFoto);

  FaceGaleria.estado.cadastrosPendentes = cadastrosOffline.length;
  // A fila vai para o disco NA HORA: é o registro durável do cadastro. O índice
  // pode esperar a ociosidade — se ele se perder, a carga do disco reaplica
  // a partir desta fila.
  await gravarCadastrosOffline();
  agendarGravacao(dispositivoCarregado);
  agendarCalibracao();

  FaceGaleria.estado.pronta = FaceGaleria.indice.linhas > 0;
  FaceGaleria._notificar();

  console.log(
    `[FaceGaleria] Cadastro OFFLINE de ${novo.pessoa.nome} (colaborador ` +
      `${idColaborador}${novo.substituir ? ", troca de foto" : ""}): já reconhece ` +
      `neste aparelho (linha provisória) · ${cadastrosOffline.length} aguardando envio.`,
  );

  return {
    ok: true,
    idFacial: 0,
    jaExistia: false,
    atualizada: novo.substituir,
    pendente: true,
  };
};

/**
 * O envio dos cadastros offline — ver `FaceGaleria.enviarCadastrosOffline`.
 *
 * NÃO é chamado sob a trava: ele a pega sozinho, a cada resposta, para refletir o
 * resultado na galeria. A rede de cada envio fica de fora.
 */
const enviarCadastrosOfflineAgora = async (idTabAtual: number): Promise<number> => {
  await carregarCadastrosOffline();
  if (enviandoCadastrosOffline || cadastrosOffline.length === 0) return 0;
  enviandoCadastrosOffline = true;

  let enviados = 0;
  let filaMudou = false;
  let galeriaMudou = false;

  try {
    for (const c of [...cadastrosOffline]) {
      const foto = await FileSystem.readAsStringAsync(
        diretorioCadastrosOffline() + c.arquivoFoto,
        { encoding: "base64" as any },
      ).catch(() => "");

      if (!foto) {
        // Sem a foto o servidor não cria a face, e ela não volta a existir.
        console.warn(
          `[FaceGaleria] A foto do cadastro offline de ${c.pessoa.nome} sumiu ` +
            "do disco — cadastro descartado.",
        );
        await sobTrava(() => {
          cadastrosOffline = cadastrosOffline.filter((x) => x !== c);
        });
        filaMudou = true;
        continue;
      }

      // A rede fica FORA da trava: o cadastro online e o aprendizado não podem
      // esperar o timeout de um servidor que não responde.
      const r = await Api.tab.cadastrarFace(
        {
          hash: c.hash,
          idTab: c.idTab,
          idColaborador: c.pessoa.id_adm_colaborador,
          cpf: c.pessoa.cpf,
          foto,
          descritor: c.descritor,
          substituir: c.substituir,
        },
        // Mais curto que o padrão: isto roda na frente da sincronização da
        // galeria, e uma rede pendurada não pode segurá-la pelo timeout cheio.
        { timeoutMs: 20000 },
      );

      if (!r.success && r.offline) break;

      const idNovo = r.success ? Number(r.done?.id_adm_colaborador_facial ?? 0) : 0;
      const jaExistia = r.success && !!r.done?.jaExistia;
      const atualizada = r.success && !!r.done?.atualizada;

      // Mesma regra do cadastro online: o descritor só vai ao banco quando a
      // face é nova ou foi reescrita. AGUARDADO aqui, ao contrário de lá: a
      // lista da sincronização vem logo em seguida e já deve trazê-lo pronto.
      if (idNovo > 0 && (!jaExistia || atualizada)) {
        await Api.facial.atualizarDescritor(idNovo, c.descritor).catch(() => {});
      }

      await sobTrava(() => {
        // A galeria só é tocada se o cadastro ainda for o VIGENTE: um recadastro
        // da mesma pessoa feito durante o envio já o substituiu na fila e no
        // índice, e mexer na linha local agora apagaria a foto nova.
        const idColaborador = Number(c.pessoa.id_adm_colaborador) || 0;
        const posicao =
          c.idTab === idTabAtual && cadastrosOffline.includes(c)
            ? FaceGaleria.posicaoDe(idColaborador)
            : -1;

        if (!r.success) {
          console.warn(
            `[FaceGaleria] O servidor RECUSOU o cadastro offline de ${c.pessoa.nome}: ` +
              `${r.erros?.[0] ?? "sem motivo informado"} — descartado.`,
          );
          if (posicao >= 0) {
            FaceGaleria.indice.removerLocaisDe(posicao);
            FaceGaleria.pessoas[posicao].biometrias = FaceGaleria.indice.contarDe(posicao);
            galeriaMudou = true;
          }
        } else if (posicao >= 0) {
          const alvo = FaceGaleria.pessoas[posicao];
          // A linha PROVISÓRIA sai em todos os casos: o servidor respondeu.
          FaceGaleria.indice.removerLocaisDe(posicao);

          if (idNovo > 0 && (!jaExistia || atualizada)) {
            // O servidor ficou com ESTA foto como a face: o descritor dela vira
            // a âncora, com o id do banco. Na troca (`atualizada`) o id da face
            // é o mesmo de antes, então a âncora antiga sai por ele.
            const vetor = FaceEngine.desserializar(c.descritor);
            while (FaceGaleria.indice.removerFoto(idNovo)) {
              // `removerFoto` tira UMA linha, e o mesmo id pode repetir.
            }
            if (
              vetor &&
              FaceGaleria.indice.adicionar(vetor, posicao, idNovo, idColaborador)
            ) {
              if (!alvo.fotos.includes(idNovo)) alvo.fotos.push(idNovo);
            }
          } else if (jaExistia) {
            /* A face JÁ EXISTIA e o servidor descartou a foto tirada aqui. O
               descritor capturado NÃO vira âncora: até 27/09/2026 ele entrava com
               o id da face existente, sem rastro no servidor — e quem estava na
               frente do coletor passava a ser reconhecido como o dono do CPF
               neste aparelho, com a trava da âncora aprovando (a "âncora" era o
               rosto dele). A face verdadeira chega na lista desta sincronização. */
            console.log(
              `[FaceGaleria] ${c.pessoa.nome} já tinha face no servidor: a foto ` +
                "do cadastro offline foi descartada lá e não vira âncora aqui.",
            );
          }
          alvo.biometrias = FaceGaleria.indice.contarDe(posicao);
          galeriaMudou = true;
        }

        if (r.success) enviados++;
        cadastrosOffline = cadastrosOffline.filter((x) => x !== c);
      });
      apagarFotoOffline(c.arquivoFoto);
      filaMudou = true;
    }
  } finally {
    enviandoCadastrosOffline = false;
    FaceGaleria.estado.cadastrosPendentes = cadastrosOffline.length;
    if (filaMudou) await gravarCadastrosOffline();
    if (galeriaMudou) {
      agendarGravacao(dispositivoCarregado);
      agendarCalibracao();
    }
    if (filaMudou || galeriaMudou) FaceGaleria._notificar();
  }

  if (enviados > 0) {
    console.log(
      `[FaceGaleria] ${enviados} cadastro(s) offline enviado(s) ao servidor · ` +
        `${cadastrosOffline.length} ainda na fila.`,
    );
  }
  return enviados;
};

/** O aprendizado — ver `FaceGaleria.registrarTemplateAdaptativo`. Quem chama segura a trava. */
const registrarTemplateAdaptativoSemTrava = (
  idColaborador: number,
  descritor: Float32Array,
  distanciaDoMatch: number,
  distanciaSegundo: number,
): boolean => {
  const posicao = FaceGaleria.posicaoDe(idColaborador);
  if (posicao < 0) return false;

  // Confiança medida pela FOLGA, não pela distância absoluta.
  //
  // A primeira versão exigia `distancia <= 0,85 × DIST_ACEITE_DIRETO` (0,765). A
  // medição de 30/08/2026 sobre 646 rostos reais mostrou que a distância mediana
  // entre duas fotos da mesma pessoa é 0,894 — ou seja, o limite ficava ABAIXO do
  // caso típico e o aprendizado praticamente nunca acontecia (6 de 48 casos
  // legítimos passavam). Uma trava que desliga a funcionalidade não é uma trava
  // conservadora, é uma funcionalidade que não existe.
  //
  // A folga para o 2º colocado é a medida certa de "não havia dúvida": ela diz o
  // quanto o vencedor se destacou de TODO o resto da galeria, e é justamente o que
  // não pode ser pequeno quando se vai gravar uma referência nova. Exigir o dobro
  // da margem mínima de aceite mantém o rigor sem brigar com a distribuição real.
  const folga = distanciaSegundo - distanciaDoMatch;
  if (!Number.isFinite(folga) || folga < FaceConfig.MARGEM_TEMPLATE_ADAPTATIVO) {
    return false;
  }
  // O teto absoluto continua valendo: por maior que seja a folga, um match no
  // limite do aceite não vira referência permanente.
  if (distanciaDoMatch > FaceLimiares.DIST_MAXIMA * 0.95) return false;

  const pessoa = FaceGaleria.pessoas[posicao];

  // Já é praticamente igual a um template existente: não acrescenta nada e só
  // aumenta o custo da varredura.
  const proprio = FaceGaleria.indice.distanciaAte(descritor, posicao);
  if (proprio < 0.45) return false;

  // Nenhuma outra pessoa pode estar mais perto deste rosto do que ele mesmo.
  const vizinho = FaceGaleria.indice.vizinhoMaisProximoExceto(descritor, posicao);
  if (vizinho.distancia <= proprio + FaceLimiares.MARGEM_2O_LUGAR) return false;

  // ── A TRAVA CONTRA DERIVA ───────────────────────────────────────────────
  //
  // Todas as travas acima comparam o rosto novo com o conjunto ATUAL de
  // templates. Isso basta contra um erro isolado e NÃO basta contra o erro que
  // importa: a identidade caminhando passo a passo. Cada template novo fica perto
  // do anterior, o anterior ficou perto do de antes, e depois de alguns saltos o
  // cadastro não é mais da mesma pessoa — sem que nenhum passo isolado pareça
  // errado. É por esse caminho que um sósia aceito algumas vezes assume o
  // cadastro de outro.
  //
  // Medido em 30/08/2026, renovando 311 pessoas ao longo do histórico de fotos
  // delas: com renovação livre, **1,3% terminaram sem conseguir ser reconhecidas
  // pela própria foto de cadastro**. Com a âncora presa, 0%.
  //
  // ⚠️ O limiar aqui é o de ACEITE (DIST_MAXIMA), não o do 1:1 (DIST_MAXIMA_1A1).
  // O limiar do 1:1 é generoso de propósito, e generosidade é justamente o que se
  // ACUMULA numa caminhada. Um template que o próprio matcher não aceitaria como
  // esta pessoa não tem por que virar referência dela.
  const aoAncora = FaceGaleria.indice.distanciaAteAncoras(descritor, posicao);
  if (Number.isFinite(aoAncora) && aoAncora > FaceLimiares.DIST_MAXIMA) {
    console.warn(
      `[FaceGaleria] Template adaptativo recusado para ${pessoa.nome}: ` +
        `distância ${aoAncora.toFixed(3)} da foto de CADASTRO (limite ` +
        `${FaceLimiares.DIST_MAXIMA.toFixed(3)}). O rosto se afastou demais da referência ` +
        "conferida — se for mudança real da pessoa, o cadastro é que precisa ser refeito.",
    );
    return false;
  }

  // ── Renovação: abre espaço trocando o adaptativo MAIS ANTIGO ────────────
  //
  // Chegando ao teto, o mais antigo sai e o de hoje entra, então os templates
  // acompanham barba, óculos e a luz daquele horário. A âncora NUNCA entra nessa
  // fila: `removerAdaptativoMaisAntigo` devolve `false` quando só restam âncoras,
  // e aí o aprendizado desiste em vez de abrir espaço à força.
  //
  // Vale +4 pontos de identificação na medição (86,8% → 90,8%).
  if (pessoa.biometrias >= FaceConfig.MAX_DESCRITORES_POR_PESSOA) {
    if (!FaceGaleria.indice.removerAdaptativoMaisAntigo(posicao)) return false;
    pessoa.biometrias--;
  }

  // Id negativo e decrescente: é o que dá ORDEM aos adaptativos (mais negativo =
  // mais novo) sem precisar de outro vetor no índice. Ver `IndiceFacial.ehAncora`.
  const id = --proximoIdAdaptativo;
  if (!FaceGaleria.indice.adicionar(descritor, posicao, id, idColaborador)) return false;
  pessoa.biometrias++;
  // Sem isto o template vivia só em memória até a próxima sincronização, e um
  // reinício do tablet apagava o aprendizado da janela inteira.
  agendarGravacao(pessoa.id_adm_cliente);
  console.log(
    `[FaceGaleria] Template adaptativo para ${pessoa.nome} ` +
      `(match ${distanciaDoMatch.toFixed(3)}, folga ${folga.toFixed(3)}, ` +
      `ao próprio ${proprio.toFixed(3)}, à âncora ${
        Number.isFinite(aoAncora) ? aoAncora.toFixed(3) : "—"
      } · ${pessoa.biometrias}/${FaceConfig.MAX_DESCRITORES_POR_PESSOA}).`,
  );
  return true;
};

// ── Uma sincronização por vez, e a seguinte encadeada ────────────────────────

/** A rodada em curso (ver `FaceGaleria.sincronizar`). */
let sincronizacaoEmCurso: Promise<boolean> | null = null;
/** A rodada pedida enquanto outra corria — uma só, por mais pedidos que cheguem. */
let rodadaSeguinte: Promise<boolean> | null = null;
let pedidoDaSeguinte: { idTab: number; hash: string; forcarRecalculo: boolean } | null =
  null;

/** Uma rodada de sincronização — ver `FaceGaleria.sincronizar`. */
const sincronizarAgora = async (
  dispositivo: number,
  hash: string,
  opcoes?: { forcarRecalculo?: boolean },
): Promise<boolean> => {
  carregando = true;
  const vinculo = vinculoDe(dispositivo, hash);

  FaceGaleria.estado = {
    ...FaceGaleria.estado,
    carregando: true,
    pronta: FaceGaleria.indice.linhas > 0, // segue utilizável durante a recarga
    processados: 0,
    somenteLocal: false,
  };
  FaceGaleria._notificar();

  try {
    const t0 = Date.now();
    const epoca = epocaDaGaleria;
    const prazoOcioso = Date.now() + ESPERA_OCIOSIDADE_SYNC_MS;
    const r = await buscarListaDoServidor(dispositivo, hash, vinculo, opcoes, prazoOcioso);
    if ("semLista" in r) {
      FaceGaleria.estado.somenteLocal = r.semLista;
      FaceGaleria.estado.pronta = FaceGaleria.indice.linhas > 0;
      if (!r.semLista) FaceGaleria.estado.atualizadoEm = Date.now();
      return FaceGaleria.estado.pronta;
    }

    /* A lista já está em memória; a MONTAGEM (reconstruir o índice, resgatar,
       conferir) é JS síncrono e, numa galeria grande, leva centenas de ms a
       segundos. Com alguém na frente da câmera ela espera a tela fechar — a
       galeria atual continua valendo enquanto isso. Era aqui que a volta da
       câmera (que sincroniza) congelava a batida da pessoa seguinte. */
    await esperarVezDaGaleria(prazoOcioso);

    return await sobTrava(() => {
      if (epoca !== epocaDaGaleria) {
        console.log(
          "[FaceGaleria] A galeria foi limpa durante a sincronização — a lista " +
            "que chegou é do vínculo anterior e foi descartada.",
        );
        return false;
      }
      return montarEPublicarSemTrava(dispositivo, vinculo, opcoes, r, t0);
    });
  } catch (e) {
    console.error("[FaceGaleria] Erro ao sincronizar:", e);
    return FaceGaleria.indice.linhas > 0;
  } finally {
    carregando = false;
    FaceGaleria.estado.carregando = false;
    FaceGaleria._notificar();

    // ── Reprocessamento das legadas, em segundo plano ────────────────────
    //
    // Aqui, depois de `carregando = false` e FORA da trava — o reprocessamento
    // pega a trava a cada foto. Se a galeria foi trocada, a execução em curso
    // (da fila velha) é cancelada e esta começa com a fila nova; se não foi
    // (sem mudanças), a execução em curso segue.
    //
    // É este caminho que baixa a FOTO do servidor e gera o descritor de toda
    // biometria cadastrada pelo TirvuAdm/web sem descritor no espaço atual. Sem
    // ele, a pessoa aparecia cadastrada e não batia ponto.
    if (pendentes.length > 0) {
      FaceGaleria.reprocessarPendentes(dispositivo, hash).catch(() => {});
    }
  }
};

export const FaceGaleria = {
  pessoas: [] as PessoaGaleria[],
  /**
   * O índice de busca. `dono` de cada linha é a POSIÇÃO em `pessoas`, conferida
   * contra o `id_adm_colaborador` gravado na linha (ver `IndiceFacial`).
   */
  indice: new IndiceFacial(FaceEngine.dimensao()),

  estado: {
    pronta: false,
    carregando: false,
    total: 0,
    processados: 0,
    pessoasSemDescritor: [],
    conflitos: [],
    fotosDiscordantes: [],
    calibracao: null,
    atualizadoEm: null,
    somenteLocal: false,
    pendentesDeDescritor: 0,
    reprocessando: false,
    cadastrosPendentes: 0,
  } as EstadoGaleria,

  aoProgredir: null as ((estado: EstadoGaleria) => void) | null,

  _notificar() {
    FaceGaleria.aoProgredir?.({ ...FaceGaleria.estado });
  },

  /** Posição de um colaborador em `pessoas` (é o `dono` das linhas do índice). */
  posicaoDe: (idColaborador: number): number =>
    FaceGaleria.pessoas.findIndex(
      (p) => p.id_adm_colaborador === idColaborador,
    ),

  porId: (idColaborador: number): PessoaGaleria | null =>
    FaceGaleria.pessoas.find((p) => p.id_adm_colaborador === idColaborador) ?? null,

  /** Quantas biometrias válidas a pessoa tem hoje (0 = ainda não cadastrada). */
  biometriasDe: (idColaborador: number): number =>
    FaceGaleria.porId(idColaborador)?.biometrias ?? 0,

  /** Quem tem ao menos um descritor válido — os que podem ser reconhecidos. */
  comBiometria: (): PessoaGaleria[] =>
    FaceGaleria.pessoas.filter((p) => p.biometrias > 0),

  /** Quem ainda não tem nenhuma foto cadastrada. */
  semCadastro: (): PessoaGaleria[] =>
    FaceGaleria.pessoas.filter((p) => p.fotos.length === 0),

  /**
   * Quantas vezes a galeria foi trocada neste processo. Quem guarda POSIÇÕES de
   * `pessoas` entre um momento e outro (o acumulador de evidência do matcher)
   * confere isto: mudou, as posições guardadas são de outra galeria.
   */
  geracaoAtual: (): number => geracao,

  /**
   * A pessoa de uma posição, SE ela for quem a linha do índice diz que é.
   *
   * É a conferência que fecha o caso "aparece o nome de outra pessoa": o índice
   * devolve a posição do vencedor e o id gravado nas linhas dele; se
   * `pessoas[posicao]` não for esse id, a galeria está desalinhada. Aí a resposta
   * é `null` — quem chamou trata como "não reconhecido" —, um aviso alto vai para
   * o log e a próxima sincronização vira carga cheia de cura.
   */
  resolverDono: (posicao: number, idColaborador: number): PessoaGaleria | null => {
    if (posicao < 0) return null;
    const pessoa = FaceGaleria.pessoas[posicao];
    if (pessoa && idColaborador > 0 && pessoa.id_adm_colaborador === idColaborador) {
      return pessoa;
    }
    pedirCargaDeCura(
      `o índice aponta o colaborador ${idColaborador} na posição ${posicao}, que hoje é de ${pessoa ? `${pessoa.nome} (${pessoa.id_adm_colaborador})` : "ninguém"}`,
    );
    return null;
  },

  /**
   * A tela de reconhecimento avisa quando está em uso (câmera aberta, alguém na
   * frente) e quando sai. Enquanto em uso, a gravação da galeria, a calibração e o
   * reprocessamento de fotos ESPERAM: é JS pesado no mesmo fio que desenha a tela
   * e dispara os timers da batida. Ao sair, o que ficou pendente roda alguns
   * segundos depois. Um "em uso" esquecido perde o efeito sozinho depois de
   * alguns minutos (TETO_EM_USO_MS).
   */
  definirEmUso: (valor: boolean): void => {
    emUso = !!valor;
    if (emUso) {
      emUsoDesde = Date.now();
      return;
    }
    if (gravacaoPendente || calibracaoPendente) agendarManutencao(ATRASO_APOS_USO_MS);
  },

  /**
   * Verificação 1:1: os descritores capturados são MESMO de `idColaborador`?
   *
   * É a regra do dono para trocar ou acrescentar foto sem login (autocadastro):
   * quem está na frente do coletor precisa provar que é a pessoa do CPF antes de
   * mexer na face dela. Duas condições, as duas obrigatórias, em TODOS os
   * descritores (pior caso — um só frame bom não salva uma captura misturada):
   *
   *   1. perto das ÂNCORAS da pessoa (foto conferida), no limiar do 1:1
   *      (`DIST_MAXIMA_1A1`) — só âncora: templates aprendidos podem ter
   *      derivado, e não provam identidade;
   *   2. nenhuma OUTRA pessoa da galeria tão perto quanto: o vizinho mais próximo
   *      tem de ficar pelo menos `MARGEM_2O_LUGAR` mais longe que o dono. Sem isso,
   *      o sósia (ou o colega com o CPF do outro) que passa no 1:1 folgado
   *      trocaria a foto de alguém que ele mesmo "é" melhor que o dono.
   *
   * Quem não tem âncora neste aparelho não tem como provar nada: `ok = false`,
   * motivo `sem-ancora`, e quem chamou decide (fila de revisão do fiscal).
   */
  conferir1a1: (idColaborador: number, descritores: Float32Array[]): Resultado1a1 => {
    const indice = FaceGaleria.indice;
    const validos = (descritores ?? []).filter(
      (d) => !!d && d.length === indice.dimensao,
    );
    const recusa = (
      motivo: string,
      melhorDistancia = Number.POSITIVE_INFINITY,
      piorDistancia = Number.POSITIVE_INFINITY,
      vizinho: Resultado1a1["vizinho"] = null,
    ): Resultado1a1 => ({ ok: false, melhorDistancia, piorDistancia, vizinho, motivo });

    if (validos.length === 0) return recusa("sem-descritor");
    const posicao = FaceGaleria.posicaoDe(idColaborador);
    if (posicao < 0) return recusa("fora-do-coletor");
    if (!indice.temAncora(posicao)) return recusa("sem-ancora");

    let melhor = Number.POSITIVE_INFINITY;
    let pior = 0;
    let folgaMinima = Number.POSITIVE_INFINITY;
    let vizinho: Resultado1a1["vizinho"] = null;
    for (const d of validos) {
      const aoDono = indice.distanciaAteAncoras(d, posicao);
      const outro = indice.vizinhoMaisProximoExceto(d, posicao);
      if (aoDono < melhor) melhor = aoDono;
      // Distância que não é número (descritor corrompido) reprova a captura
      // inteira: vira infinito e fica, em vez de sumir numa comparação com NaN.
      if (!Number.isFinite(aoDono)) pior = Number.POSITIVE_INFINITY;
      else if (aoDono > pior) pior = aoDono;
      if (outro.dono >= 0 && (!vizinho || outro.distancia < vizinho.distancia)) {
        vizinho = { idColaborador: outro.idColaborador, distancia: outro.distancia };
      }
      // Sem vizinho nenhum a folga é infinita (passa); NaN reprova e fica.
      const folga = outro.distancia - aoDono;
      if (Number.isNaN(folga)) folgaMinima = Number.NEGATIVE_INFINITY;
      else if (folga < folgaMinima) folgaMinima = folga;
    }

    if (!(pior <= FaceLimiares.DIST_MAXIMA_1A1)) {
      return recusa("distante-da-ancora", melhor, pior, vizinho);
    }
    if (!(folgaMinima >= FaceLimiares.MARGEM_2O_LUGAR)) {
      return recusa("outra-pessoa-mais-perto", melhor, pior, vizinho);
    }
    return { ok: true, melhorDistancia: melhor, piorDistancia: pior, vizinho };
  },

  // ── Disco ───────────────────────────────────────────────────────────────────

  /**
   * Recarrega a galeria do disco (abertura do app, antes mesmo de ter rede).
   *
   * A estrutura (pessoas + ids das fotos + fila de pendentes) vai em JSON; os
   * vetores vão num arquivo BINÁRIO separado. Guardar os vetores em JSON custaria
   * centenas de megabytes de texto decimal e um `JSON.parse` que o app não
   * sobrevive — ver `IndiceFacial.exportar`.
   *
   * UMA vez por processo, sob a trava. A Home chamava isto a cada montagem — e
   * cada batida montava uma Home nova —, trocando `pessoas` pelo disco no meio da
   * sincronização de outra instância; era um dos caminhos do par desalinhado. A
   * segunda chamada devolve a primeira. E se uma sincronização já publicou uma
   * galeria, o disco não a substitui.
   *
   * O par só é aceito inteiro e conferido: mesmo formato, mesmo carimbo no JSON e
   * no binário, MESMO VÍNCULO da sessão (`vinculo`: o dispositivo e o hash do
   * tenant de agora), toda linha com o dono da posição e toda âncora na lista de
   * fotos da pessoa. Qualquer falha descarta os dois, e a próxima sincronização
   * pede a lista cheia (sem versão, o servidor não tem como responder "sem
   * mudanças"). O cache do formato 1 é a exceção documentada em FORMATO_CACHE.
   */
  carregarDoDisco: (vinculo: { idTab: number; hash: string }): Promise<boolean> => {
    if (!cargaDoDisco) {
      cargaDoDisco = sobTrava(() => carregarDoDiscoSemTrava(vinculo)).catch((e) => {
        console.warn("[FaceGaleria] Falha ao carregar a galeria do disco:", e);
        return false;
      });
    }
    return cargaDoDisco.then(() => FaceGaleria.estado.pronta);
  },

  /**
   * Retoma o contador de ids adaptativos a partir do índice em memória.
   *
   * Os ids são negativos e decrescentes (ver `IndiceFacial.ehAncora`). Depois de
   * carregar do disco ou de sincronizar, o contador precisa continuar de onde parou
   * — senão o próximo aprendizado reusa um id existente e a renovação remove a
   * linha errada.
   */
  _retomarContadorAdaptativo: () => {
    let menor = Math.min(0, proximoIdAdaptativo);
    for (let linha = 0; linha < FaceGaleria.indice.linhas; linha++) {
      const id = FaceGaleria.indice.fotoDaLinha(linha);
      if (id < menor) menor = id;
    }
    proximoIdAdaptativo = menor;
  },

  /**
   * Grava a galeria AGORA (sob a trava). O caminho normal é a gravação adiada
   * (`agendarGravacao`), que espera a ociosidade; isto fica para diagnóstico.
   */
  _gravarNoDisco: (idCliente: number): Promise<void> =>
    sobTrava(() => gravarNoDiscoSemTrava(idCliente)),

  // ── Sincronização ───────────────────────────────────────────────────────────

  /**
   * Sincroniza a galeria com o servidor.
   *
   * `idTab` é o DISPOSITIVO (`tab_adm_clientes_tab.id_adm_cliente_tab`), não o
   * posto. A face virou única por colaborador e o que varia é onde ela vale
   * (`tab_adm_colaboradores_facial_locais`): a galeria do coletor é "quem está
   * vinculado a este aparelho".
   *
   * `forcarRecalculo` descarta os descritores do banco e reprocessa tudo a partir das
   * fotos (o "Recalcular biometrias" do tab web): usado quando alguém não está sendo
   * reconhecido e se suspeita de descritor ruim.
   *
   * Duas fases: a de REDE (cadastros offline, lista, delta) fora da trava, e a
   * MONTAGEM + troca sob a trava, sem rede nenhuma dentro. Entre as duas, com a
   * câmera aberta, a montagem espera a vez (com teto): é JS síncrono pesado, e
   * rodava por baixo de quem estava batendo ponto.
   *
   * Uma sincronização por vez. A que chega com outra em curso NÃO volta `false`
   * na hora, como até 27/09/2026: ela agenda UMA rodada seguinte (as chamadas
   * que chegarem no meio se juntam a ela) e devolve o resultado dela. Voltar
   * `false` fazia quem acabou de criar um vínculo — o cadastro, a sondagem do
   * autocadastro — esperar à toa por uma lista pedida ANTES do vínculo existir,
   * e a pessoa ficava fora da galeria até o tique seguinte (10 a 60 min).
   */
  sincronizar: (
    idTab: number,
    hash: string,
    opcoes?: { forcarRecalculo?: boolean },
  ): Promise<boolean> => {
    const dispositivo = Number(idTab) || 0;
    if (dispositivo <= 0) return Promise.resolve(FaceGaleria.indice.linhas > 0);

    if (sincronizacaoEmCurso) {
      pedidoDaSeguinte = {
        idTab: dispositivo,
        hash,
        forcarRecalculo:
          !!opcoes?.forcarRecalculo || !!pedidoDaSeguinte?.forcarRecalculo,
      };
      if (!rodadaSeguinte) {
        rodadaSeguinte = sincronizacaoEmCurso
          .catch(() => false)
          .then(() => {
            const pedido = pedidoDaSeguinte!;
            pedidoDaSeguinte = null;
            rodadaSeguinte = null;
            return FaceGaleria.sincronizar(pedido.idTab, pedido.hash, {
              forcarRecalculo: pedido.forcarRecalculo,
            });
          });
      }
      return rodadaSeguinte;
    }

    const rodada = sincronizarAgora(dispositivo, hash, opcoes).finally(() => {
      if (sincronizacaoEmCurso === rodada) sincronizacaoEmCurso = null;
    });
    sincronizacaoEmCurso = rodada;
    return rodada;
  },

  /**
   * Resolve quando a sincronização em curso — e a rodada seguinte, se houver
   * uma pedida — terminar. Para quem precisa da lista nova na tela (o painel,
   * depois de um cadastro que só criou vínculo) sem disparar mais uma rodada.
   */
  aguardarSincronizacao: async (): Promise<void> => {
    for (;;) {
      const pendente = rodadaSeguinte ?? sincronizacaoEmCurso;
      if (!pendente) return;
      await pendente.catch(() => false);
    }
  },

  /**
   * A galeria em memória é a deste vínculo (dispositivo + empresa), carregada de
   * uma fonte conferida — disco com o par conferido, cache antigo migrado, ou o
   * servidor?
   *
   * `false` = galeria vazia (primeira abertura, cache descartado, `limpar`) ou de
   * outro vínculo. Nesse estado a galeria não diz nada sobre quem já tem face:
   * todo mundo "parece" sem biometria e a conferência de colisão compara contra
   * o vazio. O cadastro SEM fiscal e SEM servidor não pode se apoiar nela.
   */
  galeriaValidaPara: (idTab: number, hash: string): boolean =>
    origemDaGaleria !== "vazia" && vinculoDaGaleria === vinculoDe(idTab, hash),

  /**
   * A galeria ainda precisa de uma carga do servidor para valer: vazia, de outro
   * vínculo, ou marcada para cura. A Home tenta de novo em intervalo curto
   * enquanto isto for verdade, em vez de esperar o tique normal.
   */
  aguardandoCarga: (idTab: number, hash: string): boolean =>
    exigirCargaCheia || !FaceGaleria.galeriaValidaPara(idTab, hash),

  /**
   * Reprocessa, em segundo plano, as biometrias sem descritor no espaço atual.
   *
   * São as legadas (gravadas por um motor antigo) e as que nunca tiveram descritor.
   * Para cada uma: baixa a foto, gera o descritor, coloca no índice **e devolve ao
   * servidor** (`Facial/atualizarDescritor`). Esse último passo é o que importa —
   * ele faz cada foto ser reprocessada UMA VEZ pela frota inteira, em vez de uma vez
   * por tablet, e faz o próximo coletor a sincronizar já receber tudo pronto.
   *
   * Roda devagar de propósito: quem está na fila do coletor tem prioridade absoluta
   * sobre a manutenção da galeria.
   *
   * Já existindo uma execução sobre a fila DESTA geração, não faz nada. Sobre a
   * fila de outra geração, cancela-a e recomeça com a atual — antes, a chamada
   * nova voltava na hora ("já estou reprocessando") e a execução velha seguia
   * gravando posições de uma galeria que não existia mais.
   */
  reprocessarPendentes: async (idCliente: number, hash: string): Promise<void> => {
    if (pendentes.length === 0) return;
    if (!FaceEngine.suporteNativo().reconhecimento) return;
    if (reprocessando && geracaoDoReprocesso === geracao) return;
    await reprocessar(idCliente, hash);
  },

  // ── Calibração ──────────────────────────────────────────────────────────────

  /**
   * Mede a SEPARAÇÃO real da galeria: distâncias intra-pessoa (fotos da mesma
   * pessoa) × distância até o impostor mais próximo.
   *
   * É o instrumento para afinar os limiares em campo e o alarme de cadastro trocado.
   * Dois números importam:
   *
   * - `riscoTroca` > 0: existem pessoas cujo impostor mais próximo cai dentro do
   *   limiar de aceite. São exatamente os casos em que o ponto pode sair no nome
   *   errado.
   * - `sobreposicao` > 0: impostores caindo dentro da faixa de "mesma pessoa" (P90
   *   intra). Aí nenhum limiar resolve — ou o cadastro está trocado, ou o modelo não
   *   separa esta galeria.
   *
   * A saída alimenta `FaceEngine.adotarTetoAdaptativo`: o teto de aceite passa a ser
   * o que a galeria REAL suporta, não o que o perfil do motor supõe.
   *
   * Assíncrona e em fatias (ver `calibrarEmFatias`); `null` = interrompida (a
   * galeria mudou ou a tela de reconhecimento abriu). O caminho normal é
   * `agendarCalibracao`, que espera a ociosidade — isto fica para diagnóstico.
   */
  calibrar: (): Promise<ResultadoCalibracao | null> => calibrarEmFatias(),

  /**
   * Afere se o descritor gerado AQUI cai no mesmo ponto do gerado pelo WEB.
   *
   * Toda a economia da galeria depende de os dois espaços serem o mesmo, e há uma
   * diferença conhecida no alinhamento: o web usa a ponta do nariz (face-api, 68
   * landmarks) e o app usa a base (ML Kit). O raciocínio diz que o efeito é de fração
   * de pixel — mas raciocínio não é medição.
   *
   * Isto baixa algumas fotos que JÁ TÊM descritor do web, recalcula localmente e
   * compara. Distâncias na faixa intra-pessoa (bem abaixo de `DIST_ACEITE_DIRETO`)
   * confirmam a compatibilidade; distâncias altas dizem que os espaços divergiram e
   * que a galeria precisa ser reprocessada localmente.
   *
   * Ferramenta de diagnóstico, chamada pelo painel — não roda sozinha.
   */
  aferirCompatibilidade: async (
    hash: string,
    amostras = 8,
  ): Promise<{
    comparadas: number;
    p50: number;
    p90: number;
    pior: number;
    compativel: boolean;
  }> => {
    const distancias: number[] = [];
    let vistas = 0;
    const indice = FaceGaleria.indice;

    for (let linha = 0; linha < indice.linhas && vistas < amostras; linha++) {
      const idFoto = indice.fotoDaLinha(linha);
      if (idFoto <= 0) continue; // template local ou aprendido, não veio do banco
      const doBanco = indice.vetorDaLinha(linha);
      if (!doBanco) continue;

      vistas++;
      const arquivo = await baixarFotoParaArquivo(idFoto, hash);
      if (!arquivo) continue;
      const gerado = await FaceEngine.descritorDeArquivo(arquivo);
      FileSystem.deleteAsync(arquivo, { idempotent: true }).catch(() => {});
      if (!gerado?.descritor) continue;

      distancias.push(FaceEngine.distancia(doBanco, gerado.descritor));
    }

    const p50 = percentil(distancias, 0.5);
    const p90 = percentil(distancias, 0.9);
    const pior = distancias.length ? Math.max(...distancias) : 0;
    // O critério é duro de propósito: se o app e o web concordam, a distância entre
    // dois descritores da MESMA FOTO tem que ser muito menor que a de duas fotos
    // diferentes da mesma pessoa.
    const compativel = distancias.length > 0 && p90 < FaceLimiares.DIST_ACEITE_DIRETO / 2;

    console.log(
      `[FaceGaleria] Compatibilidade app × web em ${distancias.length} fotos: ` +
        `P50 ${p50.toFixed(4)} · P90 ${p90.toFixed(4)} · pior ${pior.toFixed(4)} → ` +
        (compativel ? "COMPATÍVEL" : "DIVERGENTE (reprocessar a galeria localmente)"),
    );

    return { comparadas: distancias.length, p50, p90, pior, compativel };
  },

  // ── Cadastro ────────────────────────────────────────────────────────────────

  /** Cadastro da EMPRESA. Só é preenchido quando o painel de biometria abre. */
  cadastro: [] as ColaboradorCadastro[],
  cadastroTruncado: false,

  /**
   * Busca todo mundo da empresa para o painel de cadastro.
   *
   * `idEmpresa = 0` (o caso normal, quando o TirvuTab não devolve a empresa) traz o
   * tenant inteiro — que é um superconjunto do que se quer e nunca esconde ninguém.
   * Filtrar de menos aqui é seguro; filtrar de mais faria alguém "não existir" na
   * hora do cadastro.
   */
  carregarCadastro: async (
    hash: string,
    idEmpresa?: number | null,
  ): Promise<boolean> => {
    try {
      const resposta = await Api.tab.listarColaboradores(hash, idEmpresa ?? 0);
      if (!resposta.success || !resposta.done?.colaboradores) {
        console.warn("[FaceGaleria] Falha ao listar colaboradores:", resposta.erros);
        return FaceGaleria.cadastro.length > 0;
      }
      FaceGaleria.cadastro = resposta.done.colaboradores;
      FaceGaleria.cadastroTruncado = !!resposta.done.truncado;
      if (FaceGaleria.cadastroTruncado) {
        console.warn(
          `[FaceGaleria] Cadastro truncado em ${resposta.done.limite} pessoas. Use a busca para achar quem falta.`,
        );
      }
      return true;
    } catch (e) {
      console.warn("[FaceGaleria] Erro ao carregar o cadastro:", e);
      return FaceGaleria.cadastro.length > 0;
    }
  },

  /**
   * Cadastra a face e vincula a pessoa a ESTE aparelho, refletindo localmente sem
   * esperar a próxima sincronização — quem está cadastrando uma fila de gente
   * precisa ver o nome mudar de "sem biometria" para "1 foto OK" na hora.
   *
   * A face é ÚNICA e GLOBAL por colaborador: o servidor só grava a linha em
   * `tab_adm_colaboradores_facial` se ainda não existir nenhuma, e o que sempre
   * acontece é o vínculo em `tab_adm_colaboradores_facial_locais`. Quem já foi
   * cadastrado noutro coletor volta com `jaExistia: true` — a foto tirada aqui é
   * descartada pelo servidor, e a tela precisa dizer isso.
   *
   * A rede fica fora da trava; o reflexo local, dentro.
   */
  cadastrar: async (
    pessoa: PessoaParaCadastro,
    fotoBase64: string,
    descritor: Float32Array,
    /** Dispositivo (`id_adm_cliente_tab`) ao qual a face será vinculada. */
    idTab: number,
    hash: string,
    /** Reescreve a face existente com esta foto (troca a biometria ruim). */
    substituir = false,
    opcoes?: {
      /**
       * Quem chamou já sabe que não há conexão: grava direto neste aparelho, sem
       * esperar o timeout de uma requisição que não vai responder.
       */
      offline?: boolean;
      /**
       * Não há fiscal logado (autocadastro). Sem servidor, o PRIMEIRO cadastro só
       * vale neste aparelho se a galeria dele for conferida — ver
       * `recusaOfflineSemFiscal`.
       */
      semFiscal?: boolean;
    },
  ): Promise<ResultadoCadastro> => {
    const offline = (): Promise<ResultadoCadastro> => {
      const recusa = opcoes?.semFiscal
        ? recusaOfflineSemFiscal(pessoa, idTab, hash, substituir)
        : null;
      if (recusa) return Promise.resolve({ ok: false, erro: recusa });
      return FaceGaleria._cadastrarOffline(
        pessoa,
        fotoBase64,
        descritor,
        idTab,
        hash,
        substituir,
      );
    };

    if (opcoes?.offline) return offline();

    const resposta = await Api.tab.cadastrarFace({
      hash,
      idTab,
      idColaborador: pessoa.id_adm_colaborador,
      cpf: pessoa.cpf,
      foto: fotoBase64,
      descritor: FaceEngine.serializar(descritor),
      substituir,
    });

    if (!resposta.success) {
      /* Servidor fora de alcance (a rede caiu no meio, timeout, réplicas fora): o
         cadastro não se perde — vale neste aparelho e sobe depois.
         Recusa DE NEGÓCIO continua sendo erro: reenviar não muda o veredito, e a
         pessoa precisa ler o motivo. */
      if (resposta.offline) return offline();
      return {
        ok: false,
        erro: resposta.erros?.[0] ?? TC("Falha ao cadastrar a biometria"),
      };
    }

    // O id da linha pode não vir no retorno. Sem ele o descritor entra só no
    // índice em memória (id 0) e a próxima sincronização o materializa pelo id real.
    const idNovo = Number(resposta.done?.id_adm_colaborador_facial ?? 0);
    const jaExistia = !!resposta.done?.jaExistia;
    const atualizada = !!resposta.done?.atualizada;
    /** O servidor ficou com ESTA foto como a face da pessoa. */
    const fotoFicou = !jaExistia || atualizada;
    const idColaborador = Number(pessoa.id_adm_colaborador) || 0;

    // ── Torna o descritor DURÁVEL, fora deste aparelho ────────────────────
    //
    // O `cadastraFace` recebe o campo `descritor`, mas o `listaBiometrias`
    // seguinte devolve a foto sem ele (medido em 30/08/2026). Já o
    // `atualizarDescritor` grava. Deliberadamente sem `await`: o cadastro não pode
    // ficar esperando a rede, e se falhar o resgate em memória + o reprocessamento
    // cobrem.
    //
    // ⚠️ Só quando a face é NOVA (ou foi reescrita). Se ela já existia, o
    // descritor do banco é o da foto do cadastro original, e sobrescrevê-lo com o
    // de uma selfie tirada agora trocaria a âncora de todo mundo que já reconhece
    // essa pessoa — inclusive dos outros coletores.
    if (idNovo > 0 && fotoFicou) {
      Api.facial
        .atualizarDescritor(idNovo, FaceEngine.serializar(descritor))
        .catch(() => {});
    } else if (idNovo <= 0) {
      console.warn(
        "[FaceGaleria] cadastrarFace não devolveu o id da biometria: o descritor " +
          "fica só neste aparelho até a próxima sincronização descobrir o id.",
      );
    }

    await sobTrava(() => {
      // A galeria é a deste APARELHO; o cadastro de onde a pessoa foi escolhida é
      // da EMPRESA. Quem ainda não estava vinculado aqui simplesmente não estava
      // em `pessoas`, e a lista continuaria mostrando "sem biometria".
      let posicao = FaceGaleria.posicaoDe(idColaborador);
      if (posicao < 0) {
        posicao = FaceGaleria.pessoas.length;
        FaceGaleria.pessoas = [
          ...FaceGaleria.pessoas,
          {
            id_adm_colaborador: idColaborador,
            nome: pessoa.nome,
            cpf: pessoa.cpf,
            id_adm_cliente: pessoa.id_adm_cliente,
            id_adm_empresa: pessoa.id_adm_empresa ?? 0,
            // A permissão real chega na próxima sincronização; até lá, o padrão
            // do sistema. Quem acabou de se cadastrar no coletor quase sempre
            // registra.
            registra_ponto: "S",
            registra_almoco: null,
            fotos: [],
            biometrias: 0,
          },
        ];
        // Mesma galeria, uma pessoa a mais no FIM: nenhuma posição existente
        // muda, mas o índice precisa saber de quem é a nova.
        FaceGaleria.indice.vincularDonos(idsDe(FaceGaleria.pessoas));
      }

      const alvo = FaceGaleria.pessoas[posicao];

      if (fotoFicou) {
        if (idNovo > 0) {
          // Foto nova ou TROCADA: a linha do banco é a mesma, então o descritor
          // antigo desse id sai antes do novo entrar — o rosto ruim que motivou
          // a troca não pode ficar competindo com o novo na busca 1:N. Os
          // templates adaptativos aprendidos aqui continuam, e são da mesma pessoa.
          while (FaceGaleria.indice.removerFoto(idNovo)) {
            // `removerFoto` tira UMA linha, e o mesmo id pode repetir.
          }
          if (FaceGaleria.indice.adicionar(descritor, posicao, idNovo, idColaborador)) {
            if (!alvo.fotos.includes(idNovo)) alvo.fotos.push(idNovo);
          }
        } else {
          // Sem o id do banco: linha PROVISÓRIA (id 0), que a próxima
          // sincronização substitui pela face com o id real.
          FaceGaleria.indice.removerLocaisDe(posicao);
          FaceGaleria.indice.adicionar(descritor, posicao, 0, idColaborador);
        }
      } else {
        /* A face JÁ EXISTIA e o servidor descartou a foto tirada aqui (`jaExistia`
           sem `atualizada`). O descritor capturado NÃO entra como âncora: até
           27/09/2026 ele entrava com o id da face existente, sem rastro no
           servidor, e passava a valer como "foto conferida" do dono — quem
           estava na frente do coletor era reconhecido no nome dele, com a trava
           da âncora aprovando. A face verdadeira chega pela sincronização que
           este cadastro dispara logo abaixo. */
        console.log(
          `[FaceGaleria] ${pessoa.nome} já tinha face cadastrada: só o vínculo ` +
            "foi criado, e a foto tirada aqui não vira biometria.",
        );
      }

      alvo.biometrias = FaceGaleria.indice.contarDe(posicao);
      FaceGaleria.estado.pronta = FaceGaleria.indice.linhas > 0;
      agendarGravacao(dispositivoCarregado);
      agendarCalibracao();
      FaceGaleria._notificar();
    });

    /* Só o vínculo foi criado: a face EXISTENTE precisa vir do servidor. Sem
       isto ela chegava no tique seguinte (10 a 60 min) — o painel do fiscal não
       sincroniza sozinho, e a pessoa, que o fiscal via "sem biometria", era
       recadastrada à toa e recusada na câmera nesse meio tempo. Sem `await`: o
       cadastro já terminou; quem quiser a lista nova na tela espera por
       `aguardarSincronizacao`. Fora da trava (a sincronização pega a dela). */
    if (!fotoFicou) {
      FaceGaleria.sincronizar(idTab, hash).catch(() => {});
    }

    return {
      ok: true,
      idFacial: idNovo,
      jaExistia,
      atualizada,
      coletores: Number(resposta.done?.coletores) || 0,
    };
  },

  /**
   * O cadastro sem servidor — ver {@link CadastroOffline}.
   *
   * Vale neste aparelho na hora, como linha PROVISÓRIA: a pessoa sai daqui e já
   * bate ponto. Foto e descritor ficam guardados para `enviarCadastrosOffline`
   * subir na primeira sincronização com rede. Numa troca de foto, as âncoras que
   * vieram do servidor FICAM até ele aceitar a troca.
   */
  _cadastrarOffline: (
    pessoa: PessoaParaCadastro,
    fotoBase64: string,
    descritor: Float32Array,
    idTab: number,
    hash: string,
    substituir: boolean,
  ): Promise<ResultadoCadastro> =>
    sobTrava(() =>
      cadastrarOfflineSemTrava(pessoa, fotoBase64, descritor, idTab, hash, substituir),
    ),

  /** Quantos cadastros feitos sem internet ainda não subiram. */
  cadastrosPendentes: (): number => cadastrosOffline.length,

  /**
   * Sobe os cadastros feitos sem internet. Devolve quantos o servidor aceitou.
   *
   * Roda no começo de cada sincronização. Para na primeira falha de REDE (a fila
   * fica para o próximo tique) e descarta o que o servidor RECUSA — CPF fora dos
   * postos, cadastro inativo: reenviar não muda o veredito, e manter a biometria
   * local deixaria bater ponto quem o servidor não aceita.
   *
   * `idTabAtual` é o dispositivo da galeria em memória, e só os cadastros dele
   * mexem nela. Um cadastro de outro vínculo (o TAB foi trocado com a fila cheia)
   * sobe do mesmo jeito, com o dispositivo e o tenant de quando foi feito.
   *
   * A rede de cada envio fica fora da trava; o reflexo de cada resposta, dentro.
   */
  enviarCadastrosOffline: (idTabAtual: number): Promise<number> =>
    enviarCadastrosOfflineAgora(idTabAtual),

  /**
   * Acrescenta um template LOCAL a partir de uma batida bem-sucedida.
   *
   * É o que faz o reconhecimento melhorar sozinho com o uso, sem ninguém da empresa
   * fazer nada: a cada identificação folgada, o rosto de HOJE — com a barba de hoje,
   * o óculos de hoje, a luz daquele horário, e principalmente a ÓTICA DESTA CÂMERA —
   * entra na galeria ao lado da foto do cadastro.
   *
   * As travas existem porque um template adaptativo errado envenena a galeria de
   * forma silenciosa e permanente:
   *
   *  - só entra depois de uma identificação ACEITA, com folga extra sobre o limiar;
   *  - só entra se acrescentar informação (perto o bastante para ser a pessoa, longe
   *    o bastante para não ser cópia do que já existe);
   *  - só entra se NÃO se aproximar de outra pessoa mais do que da própria;
   *  - respeita o teto de descritores por pessoa, descartando o mais redundante.
   *
   * Sob a trava, então assíncrono: a posição da pessoa é resolvida pelo id na
   * galeria que estiver valendo quando for a vez dele, nunca numa que já saiu.
   */
  registrarTemplateAdaptativo: (
    idColaborador: number,
    descritor: Float32Array,
    distanciaDoMatch: number,
    /** Distância do 2º colocado no match que originou este template. */
    distanciaSegundo: number,
  ): Promise<boolean> =>
    sobTrava(() =>
      registrarTemplateAdaptativoSemTrava(
        idColaborador,
        descritor,
        distanciaDoMatch,
        distanciaSegundo,
      ),
    ).catch((e) => {
      // Quem chama não espera a resposta (a batida já foi): um erro aqui não pode
      // virar rejeição solta.
      console.warn("[FaceGaleria] Falha ao aprender template:", e);
      return false;
    }),

  /**
   * Tira a pessoa dos coletores do LOCAL deste aparelho (o servidor remove os
   * vínculos de todos os tablets que atendem os mesmos postos) e reflete aqui na
   * hora (some da lista).
   *
   * Não apaga a face. Ela é global agora: apagá-la daqui tiraria a pessoa de
   * TODOS os coletores da empresa por causa de um problema num só. O que o painel
   * do coletor pode fazer é desvincular — apagar a face de verdade é decisão do
   * TirvuAdm, que enxerga onde ela está sendo usada.
   *
   * `continuaNoLocal` repassa o que o servidor respondeu: `true` = sobrou um
   * vínculo fora do recorte do local (rodízio, compartilhamento) que a mantém
   * NESTE coletor, e ela volta na próxima sincronização; `null` = o servidor não
   * disse. Até 27/09/2026 a resposta era descartada aqui, e o painel chamava a
   * rota destrutiva uma SEGUNDA vez só para ler esse campo.
   */
  desvincular: async (
    idColaborador: number,
    idTab: number,
    hash: string,
  ): Promise<{ ok: boolean; erro?: string; continuaNoLocal?: boolean | null }> => {
    const resposta = await Api.tab.desvincularFace(hash, idTab, idColaborador);
    if (!resposta.success) {
      return {
        ok: false,
        erro: resposta.erros?.[0] ?? TC("Falha ao desvincular a biometria"),
      };
    }
    // O tipo da rota em Api.tsx ainda é o antigo (`removidos`); o campo é lido
    // com cuidado para um servidor que não o mande.
    const continua = (resposta.done as { continuaNoLocal?: unknown } | null | undefined)
      ?.continuaNoLocal;
    const continuaNoLocal = typeof continua === "boolean" ? continua : null;

    await sobTrava(async () => {
      const posicao = FaceGaleria.posicaoDe(idColaborador);
      if (posicao >= 0) {
        const alvo = FaceGaleria.pessoas[posicao];
        // Some do índice inteiro: cada foto dela E os templates adaptativos
        // aprendidos aqui. Deixar qualquer linha para trás faria a pessoa continuar
        // batendo ponto num coletor de onde acabou de ser removida.
        for (const idFoto of [...alvo.fotos]) {
          FaceGaleria.indice.removerFoto(idFoto);
        }
        FaceGaleria.indice.removerDono(posicao);
        alvo.fotos = [];
        alvo.biometrias = 0;
        // E a foto dela não volta pela fila de reprocessamento.
        pendentes = pendentes.filter((p) => p.idColaborador !== idColaborador);
        FaceGaleria.estado.pendentesDeDescritor = pendentes.length;
        // Gravado NA HORA, não na ociosidade: um reinício logo depois não pode
        // devolver ao coletor quem acabou de sair dele.
        await gravarNoDiscoSemTrava(dispositivoCarregado).catch((e) =>
          console.warn("[FaceGaleria] Falha ao gravar a galeria:", e),
        );
      }
      FaceGaleria.estado.pronta = FaceGaleria.indice.linhas > 0;
      FaceGaleria._notificar();
    });
    agendarCalibracao();

    return { ok: true, continuaNoLocal };
  },

  /**
   * Esvazia a galeria — memória E disco. Chamado ao desvincular o aparelho e ao
   * trocar de TAB (`TabAuthContext`): a galeria é de um VÍNCULO, e a do anterior
   * não pode reconhecer ninguém no seguinte (ver `vinculoDe`). Também invalida a
   * sincronização que estiver em voo (`epocaDaGaleria`).
   */
  limpar: (): Promise<void> =>
    sobTrava(async () => {
      epocaDaGaleria++;
      const indice = new IndiceFacial(FaceEngine.dimensao());
      publicar([], indice, []);
      vinculoDaGaleria = "";
      origemDaGaleria = "vazia";
      baixadosParciais = new Map();
      vinculoDosParciais = "";
      // O teto medido era da galeria que saiu.
      adotarTetoDe(null);
      // A fila de cadastros offline NÃO sai daqui: é dado que o servidor ainda não
      // recebeu, como a fila de batidas — limpar a galeria não pode perdê-lo.
      /* A versão sai JUNTO com a galeria, sempre.

         Se ficasse para trás, revincular o mesmo TAB traria a resposta "sem
         mudanças" — verdade do ponto de vista do servidor, desastre do ponto de
         vista do coletor, que acabou de zerar a galeria e ficaria sem ninguém
         para reconhecer até a carga completa semanal. */
      versaoGaleria = "";
      versaoDoDispositivo = 0;
      hashPorFoto = {};
      ultimaCargaCompleta = 0;
      exigirCargaCheia = false;
      motivoCargaCheia = "";
      gravacaoPendente = false;
      calibracaoPendente = false;
      FaceGaleria.estado = {
        ...FaceGaleria.estado,
        pronta: false,
        total: 0,
        processados: 0,
        pessoasSemDescritor: [],
        conflitos: [],
        fotosDiscordantes: [],
        calibracao: null,
        atualizadoEm: null,
        pendentesDeDescritor: 0,
      };
      await Promise.all([
        writeJSONFile(ARQUIVO_GALERIA, {}),
        FileSystem.deleteAsync(caminhoIndice(), { idempotent: true }),
      ]).catch(() => {});
      FaceGaleria._notificar();
    }),
};

/** Base das imagens do portal (logo da empresa) — reexportado por conveniência. */
export const IMAGES_BASE = Environment.IMAGES_BASE;
