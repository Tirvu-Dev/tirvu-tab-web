/**
 * ── O formulário do checklist no TERMINAL ────────────────────────────────────
 *
 * Lógica pura (sem React) do checklist que o coletor abre depois da batida: quais perguntas
 * entram, quando uma condicionada aparece, o que é obrigatório e como cada resposta vai para
 * o servidor. A definição vem de `Tab/checklistTerminal`, na MESMA shape do `/iniciar` do
 * app do colaborador — e as respostas saem no mesmo formato que o app grava, para o
 * TirvuAdm ler uma execução do terminal igual a uma do app:
 *
 *   texto → como digitado · número → só dígitos · data → dd/mm/aaaa · hora → HH:MM
 *   lista única → id do item · lista múltipla → "id1, id2" · range → o número
 *   telefone → (00) 00000-0000 · monetário → 1.234,56
 *   foto / vídeo / áudio / assinatura → a URL do arquivo no storage (uma linha por arquivo,
 *   igual ao app)
 *
 * FOTO, VÍDEO, ÁUDIO e ASSINATURA (09/11/2026, PoC da licitação): a câmera, o microfone e a
 * tela de toque do próprio tablet; foto e vídeo com o carimbo do cadastro do checklist GRAVADO
 * no arquivo (ver CameraCarimbo e services/CarimboMidia), áudio em .m4a até 3 min
 * (GravadorAudio), assinatura em PNG (AssinaturaTerminal). A resposta guardada aqui é o
 * arquivo local; ela só vira URL no envio (services/MidiaChecklist).
 *
 * Tipos que dependem de arquivo ou cadastro (pdf, colaborador, veículo, posto, placa…)
 * ficam FORA: num tablet de parede, com a fila
 * esperando, não há como responder. Se uma delas for obrigatória, o checklist sai sem ela —
 * o TirvuAdm mostra a execução com a resposta em branco.
 *
 * Seção de preenchimento posterior também fica fora (quem responde é o TirvuAdm, depois).
 * Seção condicionada (JSON de condições) aparece SEMPRE: a avaliação dessas condições não
 * entrou no terminal. Pergunta condicionada (resposta esperada de outra pergunta) é avaliada.
 */

// Arquivo PURO de propósito: services/__testes__ transpila e roda no Node, sem imports.
// A tradução entra por injeção — app/_layout.tsx chama usarTradutor(T) na abertura. Sem
// tradutor (testes), T devolve a chave com as variáveis aplicadas: o português de sempre.
type VarsTraducao = Record<string, string | number | null | undefined>;
let traduzir = (chave: string, vars?: VarsTraducao): string =>
  vars
    ? chave.replace(/\{(\w+)\}/g, (inteiro, nome) =>
        Object.prototype.hasOwnProperty.call(vars, nome) ? String(vars[nome]) : inteiro,
      )
    : chave;
const T = (chave: string, vars?: VarsTraducao): string => traduzir(chave, vars);
/** O app injeta o T de utils/i18n.ts (app/_layout.tsx). */
export const usarTradutor = (t: (chave: string, vars?: VarsTraducao) => string): void => {
  traduzir = t;
};

export type TipoTerminal =
  | "texto"
  | "numero"
  | "data"
  | "hora"
  | "lista_unica"
  | "lista_multipla"
  | "range"
  | "telefone"
  | "monetario"
  | "foto"
  | "video"
  | "audio"
  | "assinatura";

export type TipoMidiaTerminal = "foto" | "video" | "audio" | "assinatura";

/** Perguntas respondidas com um arquivo (câmera, microfone, quadro de assinar): a resposta local é o caminho dele. */
export const ehMidia = (t: TipoTerminal): t is TipoMidiaTerminal =>
  t === "foto" || t === "video" || t === "audio" || t === "assinatura";

const MAPA_TIPOS: Record<string, TipoTerminal> = {
  texto: "texto",
  t: "texto",
  numero: "numero",
  n: "numero",
  data: "data",
  d: "data",
  hora: "hora",
  h: "hora",
  lista_unica: "lista_unica",
  los: "lista_unica",
  lista_multipla: "lista_multipla",
  lom: "lista_multipla",
  range: "range",
  rng: "range",
  telefone: "telefone",
  tel: "telefone",
  monetario: "monetario",
  m: "monetario",
  foto: "foto",
  f: "foto",
  video: "video",
  vid: "video",
  audio: "audio",
  aud: "audio",
  assinatura: "assinatura",
  a: "assinatura",
};

/** O tipo do t-credentials ("texto", "lista_unica"...) ou o código cru ("T", "LOS"...). */
export const tipoTerminal = (t: unknown): TipoTerminal | null =>
  MAPA_TIPOS[String(t ?? "").trim().toLowerCase()] ?? null;

export type OpcaoTerminal = { id: string; rotulo: string };

export type PerguntaTerminal = {
  id: number;
  pergunta: string;
  tipo: TipoTerminal;
  obrigatorio: boolean;
  opcoes: OpcaoTerminal[];
  /** Só aparece quando a pergunta `id` tem uma das respostas em `valores`. */
  dependeDe: { id: number; valores: string[] } | null;
};

export type SecaoTerminal = { id: number; titulo: string; perguntas: PerguntaTerminal[] };

export type FormularioTerminal = {
  id: number;
  titulo: string;
  secoes: SecaoTerminal[];
  /** Perguntas que existem no checklist e não cabem no terminal. */
  ignoradas: number;
};

export type Respostas = Record<number, string | string[]>;

/** Maiúsculas, sem acento e sem espaço sobrando — para casar "Não" com "NÃO". */
export const normalizar = (v: unknown): string =>
  String(v ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toUpperCase();

const verdadeiro = (v: unknown) => v === true || v === "S" || v === 1 || v === "1";

/** A definição do servidor → o formulário do terminal. null se não houver o que perguntar. */
export function montarFormulario(checklist: any): FormularioTerminal | null {
  if (!checklist) return null;
  let ignoradas = 0;
  const todas = new Map<number, PerguntaTerminal>();
  const brutas: { p: any; secao: number }[] = [];

  const secoes: SecaoTerminal[] = [];
  for (const s of Array.isArray(checklist.secoes) ? checklist.secoes : []) {
    if (verdadeiro(s?.preenchimentoPosterior)) continue;
    const secao: SecaoTerminal = {
      id: Number(s?.id) || 0,
      titulo: String(s?.descricao ?? "").trim(),
      perguntas: [],
    };
    for (const p of Array.isArray(s?.perguntas) ? s.perguntas : []) {
      const tipo = tipoTerminal(p?.tipo);
      const id = Number(p?.id) || 0;
      if (!tipo || !id) {
        ignoradas += 1;
        continue;
      }
      const pergunta: PerguntaTerminal = {
        id,
        pergunta: String(p?.pergunta ?? "").trim(),
        tipo,
        obrigatorio: verdadeiro(p?.obrigatorio),
        opcoes: Array.isArray(p?.lista?.itens)
          ? p.lista.itens.map((i: any) => ({
              id: String(i?.id ?? ""),
              rotulo: String(i?.descricao ?? "").trim(),
            }))
          : [],
        dependeDe: null,
      };
      secao.perguntas.push(pergunta);
      todas.set(id, pergunta);
      brutas.push({ p, secao: secao.id });
    }
    if (secao.perguntas.length) secoes.push(secao);
  }

  // Condicionais: a resposta esperada vem como TEXTO da alternativa ("Sim"), e a resposta
  // guardada é o ID do item — resolve aqui, uma vez, contra as opções da pergunta-referência.
  for (const { p } of brutas) {
    const ref = Number(p?.idCondicionadaRef) || 0;
    if (!verdadeiro(p?.condicionada) || !ref) continue;
    const pergunta = todas.get(Number(p.id))!;
    const alvo = todas.get(ref);
    const esperadas = String(p?.condicionadaRespostaEsperada ?? "")
      .split(/[,;|]/)
      .map((v) => v.trim())
      .filter(Boolean);
    const valores = esperadas.map((e) => {
      const opcao = alvo?.opcoes.find(
        (o) => normalizar(o.id) === normalizar(e) || normalizar(o.rotulo) === normalizar(e),
      );
      return normalizar(opcao ? opcao.id : e);
    });
    // Referência fora do terminal (áudio, assinatura...) nunca vai ter resposta aqui: a
    // condicionada nunca aparece, em vez de aparecer sempre e cobrar o que não se aplica.
    pergunta.dependeDe = { id: ref, valores: alvo ? valores : ["\u0000"] };
  }

  if (!secoes.length) return null;
  return {
    id: Number(checklist.id) || 0,
    titulo: String(checklist.descricao ?? "Checklist").trim(),
    secoes,
    ignoradas,
  };
}

const vazio = (v: string | string[] | undefined): boolean =>
  v === undefined || (Array.isArray(v) ? v.length === 0 : String(v).trim() === "");

/** A pergunta está à vista com estas respostas? (cadeia de condicionais incluída) */
export function visivel(
  form: FormularioTerminal,
  pergunta: PerguntaTerminal,
  respostas: Respostas,
  profundidade = 0,
): boolean {
  if (!pergunta.dependeDe) return true;
  if (profundidade > 20) return false; // ciclo no cadastro: esconde em vez de travar
  const ref = form.secoes.flatMap((s) => s.perguntas).find((q) => q.id === pergunta.dependeDe!.id);
  if (!ref || !visivel(form, ref, respostas, profundidade + 1)) return false;
  const r = respostas[ref.id];
  if (vazio(r)) return false;
  const dadas = (Array.isArray(r) ? r : [r]).map(normalizar);
  return dadas.some((d) => pergunta.dependeDe!.valores.includes(d));
}

const DATA = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const dataValida = (v: string): boolean => {
  const m = DATA.exec(v.trim());
  if (!m) return false;
  const [d, me, a] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(a, me - 1, d);
  return dt.getFullYear() === a && dt.getMonth() === me - 1 && dt.getDate() === d;
};

/** Erro de cada pergunta VISÍVEL (id → mensagem). Vazio = pode enviar. */
export function validar(form: FormularioTerminal, respostas: Respostas): Record<number, string> {
  const erros: Record<number, string> = {};
  for (const s of form.secoes) {
    for (const p of s.perguntas) {
      if (!visivel(form, p, respostas)) continue;
      const r = respostas[p.id];
      if (vazio(r)) {
        if (p.obrigatorio) erros[p.id] = T("Resposta obrigatória");
        continue;
      }
      const t = String(r).trim();
      if (p.tipo === "numero" && !/^\d+([.,]\d+)?$/.test(t)) erros[p.id] = T("Informe um número");
      if (p.tipo === "data" && !dataValida(t)) erros[p.id] = T("Data inválida (dd/mm/aaaa)");
      if (p.tipo === "hora" && !HORA.test(t)) erros[p.id] = T("Hora inválida (HH:MM)");
      if (p.tipo === "telefone" && t.replace(/\D/g, "").length < 10) erros[p.id] = T("Telefone incompleto");
    }
  }
  return erros;
}

/**
 * As respostas de TEXTO que vão para o servidor: só perguntas visíveis e respondidas.
 * Foto e vídeo saem por `midiasParaEnvio` (o arquivo sobe antes e a URL vira a resposta).
 */
export function respostasParaEnvio(
  form: FormularioTerminal,
  respostas: Respostas,
): { perguntaId: number; resposta: string }[] {
  const saida: { perguntaId: number; resposta: string }[] = [];
  for (const s of form.secoes) {
    for (const p of s.perguntas) {
      if (ehMidia(p.tipo)) continue;
      if (!visivel(form, p, respostas)) continue;
      const r = respostas[p.id];
      if (vazio(r)) continue;
      saida.push({
        perguntaId: p.id,
        resposta: Array.isArray(r) ? r.join(", ") : String(r).trim(),
      });
    }
  }
  return saida;
}

/** Os arquivos (foto/vídeo/áudio) das perguntas visíveis e respondidas, um por pergunta. */
export function midiasParaEnvio(
  form: FormularioTerminal,
  respostas: Respostas,
): { perguntaId: number; tipo: TipoMidiaTerminal; uri: string }[] {
  const saida: { perguntaId: number; tipo: TipoMidiaTerminal; uri: string }[] = [];
  for (const s of form.secoes) {
    for (const p of s.perguntas) {
      if (!ehMidia(p.tipo) || !visivel(form, p, respostas)) continue;
      const r = respostas[p.id];
      const uri = Array.isArray(r) ? r[0] : r;
      if (!uri || !String(uri).trim()) continue;
      saida.push({ perguntaId: p.id, tipo: p.tipo, uri: String(uri).trim() });
    }
  }
  return saida;
}

// ── Máscaras (as mesmas saídas do app do colaborador) ─────────────────────────
const digitos = (v: string) => String(v ?? "").replace(/\D/g, "");

export const mascaraData = (v: string): string => {
  const d = digitos(v).slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
};

export const mascaraHora = (v: string): string => {
  const d = digitos(v).slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
};

export const mascaraTelefone = (v: string): string => {
  const d = digitos(v).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
};

/** 123456 → "1.234,56" (formatado à mão: o Intl do Hermes não é confiável em todo Android). */
export const mascaraMonetario = (v: string): string => {
  const d = digitos(v).replace(/^0+(?=\d)/, "").slice(0, 13);
  if (!d) return "";
  const centavos = d.padStart(3, "0");
  const inteiro = centavos.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${inteiro},${centavos.slice(-2)}`;
};

export const mascaraNumero = (v: string): string => String(v ?? "").replace(/[^\d.,]/g, "").slice(0, 15);

export const hojeBr = (d = new Date()): string =>
  `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;

export const agoraHora = (d = new Date()): string =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
