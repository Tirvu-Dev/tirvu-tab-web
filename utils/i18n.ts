// i18n do app — mesmo modelo do ADM (TirvuAdm/REGRAS_I18N.md):
// - a chave é o TEXTO EM PORTUGUÊS; T("Salvar") devolve a tradução do idioma ativo;
// - em português, ou sem tradução, T devolve a PRÓPRIA CHAVE (o app em português fica
//   idêntico ao de antes da tradução — é o que scripts/i18n/conferir.js prova);
// - valores dinâmicos: T("Olá {nome}", { nome }); plural: "{n, plural, one {# posto} other {# postos}}";
// - mensagem que vem do servidor (sempre em português): TM(msg), traduz pela própria mensagem;
// - T e TM NUNCA lançam: texto de tela não pode derrubar a tela.
// Dicionário: i18n/traducoes.csv → `node scripts/i18n/gerar-json.js` → i18n/{pt,en,es}.json.
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  cloneElement,
  isValidElement,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { I18nManager } from "react-native";

import en from "@/i18n/en.json";
import es from "@/i18n/es.json";
import pt from "@/i18n/pt.json";

export type Idioma = "pt" | "en" | "es";
export const IDIOMAS: Idioma[] = ["pt", "en", "es"];

// Tirvu Tab (11/11/2026): o coletor abre no idioma do Android do tablet (inglês e espanhol;
// qualquer outro vira português) e o administrador troca no seletor do Acesso restrito.
// A escolha fica só no tablet. Mesmo arquivo do app colaborador (tirvumais-app-colaborador).
const STORAGE_KEY = "@tirvutab:idioma";

type Dicionario = Record<string, string>;
const DICIONARIOS: Record<Idioma, Dicionario> = {
  pt: pt as Dicionario,
  en: en as Dicionario,
  es: es as Dicionario,
};

function ehIdioma(v: unknown): v is Idioma {
  return v === "pt" || v === "en" || v === "es";
}

/** Idioma do celular: inglês e espanhol são reconhecidos, o resto vira português. */
export function idiomaDoAparelho(): Idioma {
  let loc = "";
  try {
    loc = I18nManager.getConstants().localeIdentifier || "";
  } catch {}
  if (!loc) {
    try {
      loc = Intl.DateTimeFormat().resolvedOptions().locale || "";
    } catch {}
  }
  const l = loc.slice(0, 2).toLowerCase();
  return ehIdioma(l) ? l : "pt";
}

let atual: Idioma = idiomaDoAparelho();
const ouvintes = new Set<() => void>();

export const idioma = (): Idioma => atual;

/** Locale para data e número na EXIBIÇÃO (o que vai para o servidor continua em pt-BR). */
export const Loc = (): string =>
  ({ pt: "pt-BR", en: "en-US", es: "es-419" })[atual];

/**
 * Lê a escolha guardada no celular. Chamado uma vez na abertura (app/_layout.tsx),
 * antes da primeira tela. Falha de leitura mantém o idioma do celular.
 */
export async function iniciarIdioma(): Promise<void> {
  try {
    const salvo = await AsyncStorage.getItem(STORAGE_KEY);
    if (ehIdioma(salvo) && salvo !== atual) {
      atual = salvo;
      ouvintes.forEach((f) => f());
    }
  } catch {}
}

/** Troca o idioma (seletor). A navegação é remontada em app/_layout.tsx. */
export async function definirIdioma(novo: Idioma): Promise<void> {
  if (!ehIdioma(novo)) return;
  try {
    await AsyncStorage.setItem(STORAGE_KEY, novo);
  } catch {}
  if (novo === atual) return;
  atual = novo;
  ouvintes.forEach((f) => f());
}

function assinar(f: () => void) {
  ouvintes.add(f);
  return () => {
    ouvintes.delete(f);
  };
}

/** Idioma ativo, re-renderizando quando ele muda. */
export function useIdioma(): Idioma {
  return useSyncExternalStore(assinar, idioma, idioma);
}

type Vars = Record<string, string | number | null | undefined>;

// Português: "one" para 0 e 1 (Intl.PluralRules("pt-BR")); inglês e espanhol: só o 1.
// Feito à mão porque o Hermes não tem Intl.PluralRules.
function categoriaPlural(n: number): "one" | "other" {
  const i = Math.floor(Math.abs(n));
  if (atual === "pt") return i === 0 || i === 1 ? "one" : "other";
  return Math.abs(n) === 1 ? "one" : "other";
}

// Acha o "}" que fecha a chave aberta em `ini` (o texto do ramo pode ter chaves dentro).
function fechaChave(s: string, ini: number): number {
  let prof = 0;
  for (let i = ini; i < s.length; i++) {
    if (s[i] === "{") prof++;
    else if (s[i] === "}" && --prof === 0) return i;
  }
  return -1;
}

// {n, plural, one {# posto} other {# postos}} → ramo da categoria, com # = n.
function aplicarPlural(s: string, vars: Vars): string {
  const re = /\{(\w+),\s*plural,/g;
  let saida = "";
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const fim = fechaChave(s, m.index);
    if (fim < 0) break;
    const n = Number(vars[m[1]]);
    const corpo = s.slice(re.lastIndex, fim);
    const ramos: Record<string, string> = {};
    const reRamo = /\s*(=\d+|\w+)\s*\{/g;
    let r: RegExpExecArray | null;
    while ((r = reRamo.exec(corpo))) {
      const abre = r.index + r[0].length - 1;
      const fecha = fechaChave(corpo, abre);
      if (fecha < 0) break;
      ramos[r[1]] = corpo.slice(abre + 1, fecha);
      reRamo.lastIndex = fecha + 1;
    }
    const ramo =
      ramos["=" + n] ?? ramos[categoriaPlural(n)] ?? ramos.other ?? "";
    saida += s.slice(pos, m.index) + ramo.replace(/#/g, String(vars[m[1]]));
    pos = fim + 1;
    re.lastIndex = fim + 1;
  }
  return saida + s.slice(pos);
}

// String(v) como o `${v}` que a frase usava antes (null vira "null"): em português, o
// resultado é exatamente o de antes.
function aplicarVars(s: string, vars: Vars): string {
  const comPlural = s.includes(", plural,") ? aplicarPlural(s, vars) : s;
  return comPlural.replace(/\{(\w+)\}/g, (inteiro, nome) =>
    Object.prototype.hasOwnProperty.call(vars, nome)
      ? String(vars[nome])
      : inteiro,
  );
}

function procurar(chave: string): string | undefined {
  return (
    (atual !== "pt" ? DICIONARIOS[atual][chave] : undefined) ??
    DICIONARIOS.pt[chave]
  );
}

/** Texto de tela. A chave é o texto em português. */
export function T(chave: string, vars?: Vars): string {
  try {
    let s = procurar(chave);
    // O dicionário guarda a chave sem espaço nas pontas; a frase que começa ou termina em
    // espaço (" Se a hora...", " EXTRA") é traduzida pelo miolo e mantém os espaços.
    if (s === undefined) {
      const miolo = chave.trim();
      const achado = miolo && miolo !== chave ? procurar(miolo) : undefined;
      if (achado !== undefined) {
        const ini = chave.indexOf(miolo);
        s = chave.slice(0, ini) + achado + chave.slice(ini + miolo.length);
      }
    }
    if (s === undefined) s = chave;
    return vars ? aplicarVars(s, vars) : s;
  } catch {
    return chave;
  }
}

/**
 * Marca um texto guardado em constante do arquivo (avaliada na carga, antes de o idioma
 * ser escolhido) como chave do dicionário, SEM traduzir: devolve o próprio texto. Quem
 * exibe traduz na hora: TM(valor). Ex.: const DICAS = { torto: TC("Olhe reto...") }.
 */
export const TC = (chave: string): string => chave;

/**
 * Frase com um trecho em destaque (outro <Text>) no meio: a frase inteira é UMA chave, com
 * {0}, {1}... no lugar de cada trecho, e cada idioma põe o trecho onde a gramática pede.
 *   <Text>{TJ("Ao clicar em {0}, você será levado...", [<Text style={s.b}>{T("Entendi")}</Text>])}</Text>
 * Devolve os pedaços para usar como filhos do <Text> de fora.
 */
export function TJ(chave: string, partes: ReactNode[]): ReactNode[] {
  const s = T(chave);
  const saida: ReactNode[] = [];
  s.split(/\{(\d+)\}/).forEach((pedaco, i) => {
    if (i % 2 === 0) {
      if (pedaco) saida.push(pedaco);
      return;
    }
    const parte = partes[Number(pedaco)];
    saida.push(isValidElement(parte) ? cloneElement(parte, { key: `tj${i}` }) : parte);
  });
  return saida;
}

// Chaves com variável ("Faltam {n} dias") viram expressão regular para casar a mensagem
// que o servidor mandou já preenchida. Montado uma vez por idioma.
// A variável só casa VALOR (número, data, hora: "3", "0.87", "10/11/2026", "19:49"), nunca
// palavra: com "(.+?)" a chave "{dias} dia" transformava "Bom dia" em "Bom day" e "{a} de {b}"
// mexia em qualquer frase com " de " (10/11/2026). Toda chave usada pelo TM tem número no {x}.
const VALOR_DA_VARIAVEL = "(\\d[\\d.,:/]*)";
let padroes: { idioma: Idioma; lista: { re: RegExp; chave: string; nomes: string[] }[] } | null =
  null;

function padroesDoIdioma() {
  if (padroes?.idioma === atual) return padroes.lista;
  const lista: { re: RegExp; chave: string; nomes: string[] }[] = [];
  for (const chave of Object.keys(DICIONARIOS[atual])) {
    if (!/\{\w+\}/.test(chave) || chave.includes(", plural,")) continue;
    const nomes: string[] = [];
    const fonte = chave
      .split(/(\{\w+\})/)
      .map((p) => {
        const v = /^\{(\w+)\}$/.exec(p);
        if (v) {
          nomes.push(v[1]);
          return VALOR_DA_VARIAVEL;
        }
        return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("");
    lista.push({ re: new RegExp("^" + fonte + "$"), chave, nomes });
  }
  padroes = { idioma: atual, lista };
  return lista;
}

// Textos já traduzidos do idioma ativo: TM não traduz de novo o que já passou por T()
// (no ADM, "Set" → "Sep" acontecia por tradução em cima de tradução).
let traduzidos: { idioma: Idioma; valores: Set<string> } | null = null;
function jaTraduzido(s: string): boolean {
  if (traduzidos?.idioma !== atual)
    traduzidos = { idioma: atual, valores: new Set(Object.values(DICIONARIOS[atual])) };
  return traduzidos.valores.has(s);
}

/** Mensagem do servidor (em português): traduz pela própria mensagem; sem tradução, volta como veio. */
export function TM<V>(msg: V): V | string {
  try {
    if (typeof msg !== "string" || atual === "pt" || !msg) return msg;
    if (jaTraduzido(msg)) return msg;
    const exata = DICIONARIOS[atual][msg.trim()];
    if (exata !== undefined) return exata;
    for (const p of padroesDoIdioma()) {
      const m = p.re.exec(msg.trim());
      if (!m) continue;
      const vars: Vars = {};
      p.nomes.forEach((n, i) => (vars[n] = m[i + 1]));
      return T(p.chave, vars);
    }
    return msg;
  } catch {
    return msg;
  }
}
