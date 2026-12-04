/**
 * ── O carimbo da foto e do vídeo do checklist (regras PURAS) ─────────────────
 *
 * Contrato comum do TirvuAdm, do app do colaborador e do Tab (09/11/2026): a faixa com
 * data/hora, quem executou, GPS, posto... é configurada no CADASTRO do checklist, vale para
 * FOTO e para VÍDEO e sai GRAVADA no arquivo. O t-credentials entrega no checklist:
 *
 *   carimboFoto: boolean, carimboVideo: boolean,
 *   carimbo: { campos: ["DATAHORA","EXECUTOR","COORDENADAS","POSTO","CHECKLIST"], texto, posicao }
 *
 * Linhas, sempre NESTA ordem e só as ligadas (a primeira sai destacada):
 *   1. TEXTO fixo, como digitado (quando houver)
 *   2. DATAHORA  dd/MM/yyyy HH:mm:ss, montado à mão (nunca toLocaleString). No vídeo o
 *                relógio anda junto: cada quadro mostra a hora real dele (ver CarimboCameraHtml)
 *   3. EXECUTOR  NOME EM MAIÚSCULAS · RE 1234 (no Tab: quem acabou de bater o ponto)
 *   4. COORDENADAS  Lat -15.783327, Long -47.899233 | GPS indisponível (0,0 não vale)
 *   5. POSTO     POSTO: NOME (some sem posto; no Tab: o posto do terminal/da batida)
 *   6. CHECKLIST CHECKLIST: NOME DO CHECKLIST
 *
 * Sem React de propósito: testável no node (`services/__testes__`).
 */

export type CampoCarimbo = "DATAHORA" | "EXECUTOR" | "COORDENADAS" | "POSTO" | "CHECKLIST";

/** Ordem FIXA do contrato. O cadastro só liga ou desliga cada linha. */
export const CAMPOS_CARIMBO: CampoCarimbo[] = ["DATAHORA", "EXECUTOR", "COORDENADAS", "POSTO", "CHECKLIST"];
export const CAMPOS_CARIMBO_PADRAO: CampoCarimbo[] = ["DATAHORA", "EXECUTOR", "COORDENADAS", "POSTO"];

export type PosicaoCarimbo = "INFERIOR" | "SUPERIOR";

export type ConfigCarimbo = {
  /** Carimbo ligado na FOTO (só 'N'/false desliga). */
  foto: boolean;
  /** Carimbo ligado no VÍDEO (só 'N'/false desliga). */
  video: boolean;
  campos: CampoCarimbo[];
  texto: string;
  posicao: PosicaoCarimbo;
};

const desligado = (v: unknown) => v === false || String(v ?? "").trim().toUpperCase() === "N";

/**
 * A configuração do carimbo de um checklist como veio do servidor. Ausente ou nula = o
 * padrão (ligado, 4 linhas, rodapé). Aceita também a forma do TirvuAdm
 * (`carimboCampos`, `carimboTexto`, `carimboPosicao` 'I'/'S').
 */
export function configCarimbo(checklist: any): ConfigCarimbo {
  const c = checklist?.carimbo ?? {};
  const brutos: unknown = c?.campos ?? checklist?.carimboCampos;
  const lista = Array.isArray(brutos)
    ? brutos
    : typeof brutos === "string"
      ? brutos.split(",")
      : null;
  const pedidos = (lista ?? []).map((x) => String(x ?? "").trim().toUpperCase()).filter(Boolean);
  const campos =
    lista === null || pedidos.length === 0
      ? CAMPOS_CARIMBO_PADRAO.slice()
      : CAMPOS_CARIMBO.filter((k) => pedidos.includes(k));
  const pos = String(c?.posicao ?? checklist?.carimboPosicao ?? "").trim().toUpperCase();
  return {
    foto: !desligado(checklist?.carimboFoto),
    video: !desligado(checklist?.carimboVideo),
    campos,
    texto: String(c?.texto ?? checklist?.carimboTexto ?? "").trim(),
    posicao: pos === "S" || pos === "SUPERIOR" ? "SUPERIOR" : "INFERIOR",
  };
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** "dd/MM/yyyy HH:mm:ss" montado à mão. */
export function dataHoraCarimbo(d: Date): string {
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

/** Coordenada utilizável? (0,0 é o "GPS zero" de aparelho sem fix, não um lugar.) */
export function coordenadaValida(latitude: unknown, longitude: unknown): boolean {
  if (latitude == null || longitude == null || latitude === "" || longitude === "") return false;
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** "Lat -15.783327, Long -47.899233" (6 casas) ou "GPS indisponível". */
export function coordenadaCarimbo(latitude: unknown, longitude: unknown): string {
  if (!coordenadaValida(latitude, longitude)) return "GPS indisponível";
  return `Lat ${Number(latitude).toFixed(6)}, Long ${Number(longitude).toFixed(6)}`;
}

export type DadosCarimbo = {
  quando: Date;
  nome?: string | null;
  matricula?: string | null;
  latitude?: unknown;
  longitude?: unknown;
  posto?: string | null;
  checklist?: string | null;
};

/**
 * As linhas da faixa e o índice da linha de DATAHORA (-1 sem ela): no vídeo a página troca
 * essa linha a cada quadro pela hora daquele quadro.
 */
export function linhasCarimbo(
  config: Pick<ConfigCarimbo, "campos" | "texto">,
  d: DadosCarimbo,
): { linhas: string[]; relogio: number } {
  const linhas: string[] = [];
  let relogio = -1;
  const texto = String(config.texto ?? "").trim();
  if (texto) linhas.push(texto);
  const ligado = (k: CampoCarimbo) => config.campos.includes(k);

  if (ligado("DATAHORA")) {
    relogio = linhas.length;
    linhas.push(dataHoraCarimbo(d.quando));
  }
  if (ligado("EXECUTOR")) {
    const nome = String(d.nome ?? "").trim().toUpperCase();
    const re = String(d.matricula ?? "").trim();
    if (nome || re) linhas.push([nome || "COLABORADOR", re ? `RE ${re}` : ""].filter(Boolean).join(" · "));
  }
  if (ligado("COORDENADAS")) linhas.push(coordenadaCarimbo(d.latitude, d.longitude));
  if (ligado("POSTO")) {
    const posto = String(d.posto ?? "").trim().toUpperCase();
    if (posto) linhas.push(`POSTO: ${posto}`);
  }
  if (ligado("CHECKLIST")) {
    const nome = String(d.checklist ?? "").trim().toUpperCase();
    if (nome) linhas.push(`CHECKLIST: ${nome}`);
  }
  return { linhas, relogio };
}

// ── Limites da captura (os mesmos do app do colaborador) ─────────────────────

/** Teto da gravação de vídeo. */
export const LIMITE_VIDEO_SEGUNDOS = 30;
/** Teto da gravação de áudio (sem carimbo: áudio não tem imagem). AAC mono 64 kbps ≈ 1,5 MB. */
export const LIMITE_AUDIO_SEGUNDOS = 180;
/** Gravação mais curta que isso é toque acidental: descartada. */
export const DURACAO_MINIMA_VIDEO_SEGUNDOS = 1;
/** Lado MAIOR da foto carimbada (JPEG 0,85). */
export const LADO_MAIOR_FOTO = 1280;
/** Lado MAIOR do vídeo (480p) e o bitrate: 30 s ficam em ~6 MB. */
export const LADO_MAIOR_VIDEO = 854;
export const BITRATE_VIDEO = 1_500_000;

/** 75 → "01:15". */
export function formatarDuracao(segundos: number): string {
  const s = Number.isFinite(segundos) ? Math.max(0, Math.floor(segundos)) : 0;
  return `${p2(Math.floor(s / 60))}:${p2(s % 60)}`;
}
