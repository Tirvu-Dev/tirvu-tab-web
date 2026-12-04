/**
 * ── Alinhamento facial (ArcFace 5 pontos) ────────────────────────────────────
 *
 * O passo que faltava. Até aqui o app recortava a *bounding box* do detector com
 * 25% de folga e jogava direto no modelo (o `expandBounds` de `FaceRecognition.ts`).
 * Modelo de reconhecimento não foi treinado assim: o ArcFace — e o MobileFaceNet,
 * e qualquer descendente do InsightFace — é treinado sobre um recorte **canônico**,
 * onde olhos, nariz e cantos da boca caem sempre nas MESMAS coordenadas de um
 * quadro 112×112.
 *
 * Sem esse alinhamento, a rotação da cabeça, a distância da câmera e o
 * enquadramento do detector entram no embedding como se fossem identidade. É por
 * isso que duas fotos da mesma pessoa podiam ficar mais distantes que fotos de
 * pessoas diferentes (a medição de 22/08/2026 citada em `FaceEngine.ts`): o vetor
 * estava descrevendo o enquadramento, não o rosto.
 *
 * A matemática aqui é **porte literal** de `assets/face/arcface/arcface.js` do tab
 * web (`_transformada` / `Alinhar`). Isso não é preferência de estilo: é o que faz
 * um descritor gerado no tablet cair no MESMO ponto do espaço que um descritor
 * gerado no navegador. Toda a economia da galeria de 6 mil pessoas depende dessa
 * igualdade — ver `FaceGaleria.sincronizar`.
 *
 * ⚠️ Uma diferença conhecida em relação ao web: o face-api entrega 68 landmarks e
 * o web usa a PONTA do nariz (ponto 30); o ML Kit entrega `noseBasePosition`, que
 * é a BASE (subnasal), ~1–2 px mais abaixo no quadro canônico. Como a transformada
 * é um ajuste de mínimos quadrados sobre 5 pontos e o nariz fica praticamente no
 * centroide, o efeito é de fração de pixel — mas quem confirma isso é a medição,
 * não este comentário: `FaceGaleria.aferirCompatibilidade()` compara, na base real,
 * o descritor que o app gera com o que o web gravou para a MESMA foto.
 */

/** Ponto 2-D em coordenadas de imagem. */
export type Ponto = { x: number; y: number };

/**
 * Transformada de similaridade (escala + rotação + translação):
 *
 *   X = a·x − b·y + tx
 *   Y = b·x + a·y + ty
 */
export type Similaridade = { a: number; b: number; tx: number; ty: number };

/** Retângulo alinhado aos eixos, em coordenadas de imagem. */
export type Retangulo = { x: number; y: number; largura: number; altura: number };

/** Lado do quadro canônico que o modelo espera. */
export const TAMANHO_ALINHADO = 112;

/**
 * Pontos de referência canônicos do ArcFace para 112×112, na ordem
 * [olho esq., olho dir., nariz, canto esq. da boca, canto dir. da boca].
 *
 * São os valores do InsightFace (`src/common/face_align.py`), idênticos aos do
 * `arcface.js` do web. Não são ajustáveis: mudar um deles muda o espaço de
 * embedding inteiro e invalida todo descritor já gravado no banco.
 */
export const REFERENCIA_ARCFACE: readonly (readonly [number, number])[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
] as const;

/** As cinco posições do ML Kit que compõem o alinhamento, se todas vierem. */
/**
 * O rosto cru do detector, nas DUAS convenções de nome que aparecem em campo.
 *
 * ⚠️ Medido em aparelho em 30/08/2026 (Galaxy S22 / Android 16): o detector devolve
 * os landmarks em MAIÚSCULAS — `LEFT_EYE`, `NOSE_BASE`, `LEFT_MOUTH` —, e não nos
 * `leftEyePosition`/`noseBasePosition` que a API legada do `expo-face-detector`
 * documenta. Objeto real colhido do log:
 *
 *     ["LEFT_EAR","rollAngle","LEFT_EYE","RIGHT_MOUTH","bounds","RIGHT_EAR",
 *      "rightEyeOpenProbability","NOSE_BASE","LEFT_CHEEK","LEFT_MOUTH",
 *      "RIGHT_CHEEK","yawAngle","leftEyeOpenProbability","RIGHT_EYE",
 *      "BOTTOM_MOUTH","smilingProbability"]
 *
 * Enquanto só os nomes minúsculos eram lidos, `cincoPontos` devolvia `null` em
 * TODO frame — e sem os 5 pontos não há alinhamento, logo não há descritor. O
 * aparelho ficava eternamente em "rosto encoberto: tire boné, óculos ou máscara"
 * com o rosto limpo e bem enquadrado na tela, e o reconhecimento nunca teria
 * funcionado nele.
 *
 * Aceitar as duas convenções (em vez de trocar de uma para a outra) é de
 * propósito: não há garantia de que toda versão/aparelho use a mesma, e cair para
 * `null` é uma falha total, não uma degradação.
 */
export type LandmarksFace = {
  leftEyePosition?: Ponto;
  rightEyePosition?: Ponto;
  noseBasePosition?: Ponto;
  leftMouthPosition?: Ponto;
  rightMouthPosition?: Ponto;
  LEFT_EYE?: Ponto;
  RIGHT_EYE?: Ponto;
  NOSE_BASE?: Ponto;
  LEFT_MOUTH?: Ponto;
  RIGHT_MOUTH?: Ponto;
};

/**
 * Os 5 pontos do ArcFace a partir dos landmarks do ML Kit.
 *
 * Devolve `null` quando faltam pontos DEMAIS para alinhar. Faltar é comum: rosto
 * muito de perfil, óculos escuros ou máscara fazem o detector omitir landmarks
 * individuais. Sem alinhamento **não se gera descritor** — um embedding
 * desalinhado não é um embedding pior, é um embedding de outra coisa.
 *
 * ── Por que devolve o PAR, e não só a origem ────────────────────────────────
 *
 * O nariz é opcional, e é o único que é. Quem sabe quais landmarks existem é esta
 * função; deixar o chamador emparelhar com `REFERENCIA_ARCFACE` inteira faria a
 * `transformada` receber 4 pontos de origem contra 5 de destino e devolver `null`
 * — o mesmo sintoma de "sem landmarks", por outra causa. Devolvendo o par casado,
 * não existe como desalinhar os dois lados.
 *
 * ⚠️ POR QUE O NARIZ É OPCIONAL (30/08/2026). No iOS quem detecta é o Vision da
 * Apple, e ele **não define a base do nariz** como o ML Kit: o `nose` dele é uma
 * região de contorno, cujo centroide cai em outro lugar. Emitir esse ponto como se
 * fosse `NOSE_BASE` alinharia contra uma referência que ele não representa —
 * degradando o recorte em vez de melhorá-lo, e sem nenhum sinal de erro.
 *
 * Olhos e cantos da boca são definidos igual nos dois detectores. Quatro pontos
 * bastam para uma transformada de similaridade (4 graus de liberdade), e é
 * exatamente a escolha do `modules/tirvu-face` do App Colaborador, que já roda
 * assim nas duas plataformas.
 */
export const cincoPontos = (
  face: LandmarksFace | null | undefined,
): { origem: [number, number][]; destino: [number, number][] } | null => {
  // A ordem espelha REFERENCIA_ARCFACE: olho esq., olho dir., nariz, boca esq.,
  // boca dir. `opcional` marca quem pode faltar sem inviabilizar o alinhamento.
  const mapa: { ponto: Ponto | undefined; opcional?: boolean }[] = [
    { ponto: face?.leftEyePosition ?? face?.LEFT_EYE },
    { ponto: face?.rightEyePosition ?? face?.RIGHT_EYE },
    { ponto: face?.noseBasePosition ?? face?.NOSE_BASE, opcional: true },
    { ponto: face?.leftMouthPosition ?? face?.LEFT_MOUTH },
    { ponto: face?.rightMouthPosition ?? face?.RIGHT_MOUTH },
  ];

  const origem: [number, number][] = [];
  const destino: [number, number][] = [];

  for (let i = 0; i < mapa.length; i++) {
    const { ponto, opcional } = mapa[i];
    const x = Number(ponto?.x);
    const y = Number(ponto?.y);

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (opcional) continue;
      return null;
    }

    origem.push([x, y]);
    destino.push([...REFERENCIA_ARCFACE[i]] as [number, number]);
  }

  return { origem, destino };
};

/**
 * Transformada de similaridade por mínimos quadrados (solução fechada, 4 graus de
 * liberdade). Porte literal do `_transformada` do tab web — não trocar por SVD
 * "porque é mais geral": SVD daria uma AFIM, que corrige o aspecto do rosto e
 * apaga exatamente a informação de formato que o modelo usa para separar pessoas.
 */
export const transformada = (
  origem: readonly (readonly [number, number])[],
  destino: readonly (readonly [number, number])[],
): Similaridade | null => {
  const n = origem.length;
  if (n < 2 || destino.length !== n) return null;

  let sx = 0;
  let sy = 0;
  let sX = 0;
  let sY = 0;
  let sxx_yy = 0;
  let sxX_yY = 0;
  let sxY_yX = 0;

  for (let i = 0; i < n; i++) {
    const [x, y] = origem[i];
    const [X, Y] = destino[i];

    sx += x;
    sy += y;
    sX += X;
    sY += Y;
    sxx_yy += x * x + y * y;
    sxX_yY += x * X + y * Y;
    sxY_yX += x * Y - y * X;
  }

  const denominador = sxx_yy - (sx * sx + sy * sy) / n;
  // Pontos coincidentes (detector devolveu tudo no mesmo lugar): indefinida.
  if (Math.abs(denominador) < 1e-9) return null;

  const a = (sxX_yY - (sx * sX + sy * sY) / n) / denominador;
  const b = (sxY_yX - (sx * sY - sy * sX) / n) / denominador;
  const tx = (sX - a * sx + b * sy) / n;
  const ty = (sY - b * sx - a * sy) / n;

  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty)
  ) {
    return null;
  }
  return { a, b, tx, ty };
};

/** Fator de escala da transformada (quanto a origem encolhe para virar canônica). */
export const escalaDe = (t: Similaridade): number => Math.hypot(t.a, t.b);

/** Rotação da transformada, em graus. */
export const rotacaoGrausDe = (t: Similaridade): number =>
  (Math.atan2(t.b, t.a) * 180) / Math.PI;

/**
 * Inverte a transformada num ponto: dado (X,Y) no quadro canônico, devolve onde
 * ele cai na imagem de origem. É o que o warp usa (mapeamento inverso — para cada
 * pixel de SAÍDA, buscar de onde ele vem; o mapeamento direto deixaria buracos).
 */
export const inversa = (
  t: Similaridade,
  X: number,
  Y: number,
): { x: number; y: number } => {
  const det = t.a * t.a + t.b * t.b;
  const dx = X - t.tx;
  const dy = Y - t.ty;
  return {
    x: (t.a * dx + t.b * dy) / det,
    y: (-t.b * dx + t.a * dy) / det,
  };
};

/**
 * Retângulo da imagem de origem que contém TODO o quadro canônico.
 *
 * É daqui que sai o recorte nativo: em vez de chutar "a caixa do rosto vezes 2",
 * mapeamos os quatro cantos do quadro 112×112 de volta para a origem e pegamos a
 * caixa envolvente. Recorta-se exatamente o necessário — nem sobra (JPEG grande
 * para decodificar) nem falta (borda replicada dentro do rosto alinhado).
 */
export const janelaNaOrigem = (
  t: Similaridade,
  tamanho = TAMANHO_ALINHADO,
): Retangulo => {
  const cantos = [
    inversa(t, 0, 0),
    inversa(t, tamanho, 0),
    inversa(t, 0, tamanho),
    inversa(t, tamanho, tamanho),
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of cantos) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }

  return { x: minX, y: minY, largura: maxX - minX, altura: maxY - minY };
};

/** União de dois retângulos — um recorte só para servir a vários modelos. */
export const unir = (a: Retangulo, b: Retangulo): Retangulo => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.largura, b.x + b.largura);
  const maxY = Math.max(a.y + a.altura, b.y + b.altura);
  return { x, y, largura: maxX - x, altura: maxY - y };
};

/** Cresce um retângulo por um fator relativo ao seu próprio tamanho. */
export const dilatar = (r: Retangulo, fator: number): Retangulo => {
  const px = r.largura * fator;
  const py = r.altura * fator;
  return {
    x: r.x - px,
    y: r.y - py,
    largura: r.largura + px * 2,
    altura: r.altura + py * 2,
  };
};

/**
 * Encaixa o retângulo dentro da imagem, mantendo-o QUADRADO.
 *
 * Quadrado porque o recorte vai ser reescalado para um patch quadrado; um recorte
 * retangular esticado mudaria o aspecto do rosto e, aí sim, estragaria o embedding.
 * Quando não cabe (rosto colado na borda), reduz o lado em vez de deslocar para
 * fora — deslocar tiraria o rosto do centro e o warp acabaria replicando borda.
 */
export const quadradoDentro = (
  r: Retangulo,
  largura: number,
  altura: number,
): Retangulo | null => {
  const cx = r.x + r.largura / 2;
  const cy = r.y + r.altura / 2;

  const lado = Math.min(Math.max(r.largura, r.altura), largura, altura);
  if (!(lado > 1)) return null;

  const x = Math.max(0, Math.min(largura - lado, cx - lado / 2));
  const y = Math.max(0, Math.min(altura - lado, cy - lado / 2));

  return { x, y, largura: lado, altura: lado };
};

/**
 * Compõe a transformada com o recorte + reescala que o `ImageManipulator` aplicou.
 *
 * O detector devolve landmarks em coordenadas da imagem ORIGINAL; o warp roda sobre
 * o PATCH recortado e reduzido. Em vez de reprojetar os cinco pontos e refazer o
 * ajuste (que daria resultado ligeiramente diferente por causa do arredondamento do
 * recorte), aplica-se a mudança de coordenadas direto na transformada:
 *
 *   patch = (origem − recorte) · fator   ⟹   origem = patch / fator + recorte
 */
export const comporComRecorte = (
  t: Similaridade,
  recorteX: number,
  recorteY: number,
  fator: number,
): Similaridade => ({
  a: t.a / fator,
  b: t.b / fator,
  tx: t.tx + t.a * recorteX - t.b * recorteY,
  ty: t.ty + t.b * recorteX + t.a * recorteY,
});

/** Layout do tensor de saída. NCHW é o do ArcFace/InsightFace; NHWC o do TFLite. */
export type Layout = "nchw" | "nhwc";

export type OpcoesWarp = {
  /** Lado do quadro de saída. */
  tamanho?: number;
  layout?: Layout;
  /** `(v − subtrair) / dividir` aplicado a cada canal. */
  subtrair?: number;
  dividir?: number;
  /** 1 canal (luminância BT.601) em vez de 3. Para o modelo de expressão. */
  cinza?: boolean;
  /** Buffer reaproveitado — evita alocar 150 KB por frame no laço de captura. */
  destino?: Float32Array;
};

/**
 * Warp bilinear do patch RGBA para o tensor do modelo.
 *
 * Custa ~340 mil operações para 112×112×3 (poucos milissegundos no Hermes). É de
 * longe o passo mais barato do pipeline — o caro é decodificar JPEG, e por isso
 * este módulo trabalha sobre pixels já decodificados UMA vez, compartilhados por
 * reconhecimento, prova de vida e expressão.
 *
 * A amostragem usa centro de pixel (`+0.5` na saída, `−0.5` na origem), que é a
 * convenção do `drawImage` do canvas — de novo, para bater com o web.
 */
export const warp = (
  rgba: Uint8Array | Uint8ClampedArray,
  larguraPatch: number,
  alturaPatch: number,
  t: Similaridade,
  opcoes?: OpcoesWarp,
): Float32Array => {
  const lado = opcoes?.tamanho ?? TAMANHO_ALINHADO;
  const layout = opcoes?.layout ?? "nchw";
  const subtrair = opcoes?.subtrair ?? 127.5;
  const dividir = opcoes?.dividir ?? 127.5;
  const cinza = !!opcoes?.cinza;
  const canais = cinza ? 1 : 3;
  const plano = lado * lado;

  const saida =
    opcoes?.destino && opcoes.destino.length === plano * canais
      ? opcoes.destino
      : new Float32Array(plano * canais);

  const det = t.a * t.a + t.b * t.b;
  const ia = t.a / det;
  const ib = t.b / det;
  const maxX = larguraPatch - 1;
  const maxY = alturaPatch - 1;

  for (let Y = 0; Y < lado; Y++) {
    const dy = Y + 0.5 - t.ty;
    for (let X = 0; X < lado; X++) {
      const dx = X + 0.5 - t.tx;

      // Mapeamento inverso, já com o −0.5 de centro de pixel embutido.
      let sx = ia * dx + ib * dy - 0.5;
      let sy = -ib * dx + ia * dy - 0.5;

      // Clamp na borda: o recorte é calculado para conter a janela inteira, mas
      // arredondamento e rosto colado na borda podem tirar meio pixel para fora.
      if (sx < 0) sx = 0;
      else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0;
      else if (sy > maxY) sy = maxY;

      const x0 = sx | 0;
      const y0 = sy | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = sx - x0;
      const fy = sy - y0;

      const linha0 = y0 * larguraPatch;
      const linha1 = y1 * larguraPatch;
      const p00 = (linha0 + x0) << 2;
      const p10 = (linha0 + x1) << 2;
      const p01 = (linha1 + x0) << 2;
      const p11 = (linha1 + x1) << 2;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const r =
        rgba[p00] * w00 + rgba[p10] * w10 + rgba[p01] * w01 + rgba[p11] * w11;
      const g =
        rgba[p00 + 1] * w00 +
        rgba[p10 + 1] * w10 +
        rgba[p01 + 1] * w01 +
        rgba[p11 + 1] * w11;
      const b =
        rgba[p00 + 2] * w00 +
        rgba[p10 + 2] * w10 +
        rgba[p01 + 2] * w01 +
        rgba[p11 + 2] * w11;

      const i = Y * lado + X;

      if (cinza) {
        saida[i] = (0.299 * r + 0.587 * g + 0.114 * b - subtrair) / dividir;
      } else if (layout === "nchw") {
        saida[i] = (r - subtrair) / dividir;
        saida[plano + i] = (g - subtrair) / dividir;
        saida[2 * plano + i] = (b - subtrair) / dividir;
      } else {
        const j = i * 3;
        saida[j] = (r - subtrair) / dividir;
        saida[j + 1] = (g - subtrair) / dividir;
        saida[j + 2] = (b - subtrair) / dividir;
      }
    }
  }

  return saida;
};

/**
 * Transformada que leva um retângulo do patch para um quadro `lado × lado`, sem
 * rotação. É o que a prova de vida e a expressão usam — elas querem a caixa do
 * rosto com folga (bordas, moiré, fundo), não o quadro canônico do ArcFace.
 */
export const transformadaDeRetangulo = (
  r: Retangulo,
  lado: number,
): Similaridade => {
  const s = lado / Math.max(r.largura, r.altura);
  return { a: s, b: 0, tx: -r.x * s, ty: -r.y * s };
};

/**
 * Nitidez pela variância do laplaciano, sobre o recorte JÁ ALINHADO.
 *
 * Medir no quadro canônico (e não na foto inteira) é o que torna o número
 * comparável entre uma pessoa perto e outra longe da câmera: as duas viram o mesmo
 * 112×112, então a mesma variância significa a mesma nitidez DO ROSTO.
 *
 * Serve para descartar o frame borrado ANTES de gastar inferência com ele — num
 * coletor de parede o borrado é a regra, não a exceção: a pessoa chega andando.
 */
export const nitidez = (
  tensor: Float32Array,
  lado: number,
  layout: Layout = "nchw",
): number => {
  const plano = lado * lado;
  // Canal verde: é o que mais carrega luminância nos sensores Bayer.
  const off = layout === "nchw" ? plano : 1;
  const passo = layout === "nchw" ? 1 : 3;

  const em = (x: number, y: number) => tensor[off + (y * lado + x) * passo];

  let soma = 0;
  let somaQuadrados = 0;
  let n = 0;

  for (let y = 1; y < lado - 1; y++) {
    for (let x = 1; x < lado - 1; x++) {
      const l =
        em(x - 1, y) + em(x + 1, y) + em(x, y - 1) + em(x, y + 1) - 4 * em(x, y);
      soma += l;
      somaQuadrados += l * l;
      n++;
    }
  }

  if (!n) return 0;
  const media = soma / n;
  return somaQuadrados / n - media * media;
};

export const FaceAlign = {
  TAMANHO: TAMANHO_ALINHADO,
  REFERENCIA: REFERENCIA_ARCFACE,
  cincoPontos,
  transformada,
  escalaDe,
  rotacaoGrausDe,
  inversa,
  janelaNaOrigem,
  unir,
  dilatar,
  quadradoDentro,
  comporComRecorte,
  transformadaDeRetangulo,
  warp,
  nitidez,
};
