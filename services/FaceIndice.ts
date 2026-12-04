/**
 * ── Índice de busca 1:N ──────────────────────────────────────────────────────
 *
 * A estrutura anterior era `pessoas[].descritores[]` — um `Float32Array` solto por
 * biometria. Para uma dezena de pessoas isso não custa nada. Para SEIS MIL custa
 * duas coisas, as duas ruins:
 *
 *  - **Localidade**: 60 mil objetos espalhados na heap. Cada comparação paga
 *    desreferência, checagem de tipo e um cache miss quase garantido. O trabalho
 *    útil (multiplicar e somar) vira minoria do tempo.
 *  - **Memória**: 60 mil × 512 × 4 bytes = 123 MB só de float, mais o overhead de
 *    cada objeto. Num tablet de posto isso é o processo sendo morto pelo sistema.
 *
 * Aqui os vetores viram **um bloco contíguo quantizado em int8, com escala por
 * linha**. São 4× menos bytes (30 MB no pior caso), varredura linear em memória
 * sequencial, e o erro de quantização é irrelevante perto dos limiares: com escala
 * por linha o passo fica na casa de 0,0016, e o erro resultante na distância é da
 * ordem de 0,003 — duas ordens de grandeza abaixo da margem de 0,12 que o matcher
 * exige do 2º colocado.
 *
 * A consulta continua em float32: quem é quantizado é a GALERIA (escrita uma vez
 * por sincronização), não o rosto que está na frente da câmera.
 *
 * ── Métrica ──
 * Os embeddings são L2-normalizados, então vale `d² = 2 − 2·cos`. Percorrer a
 * galeria calculando PRODUTO INTERNO e converter para distância só no fim tira uma
 * raiz quadrada por biometria do laço quente — e distância é monotonicamente
 * decrescente no produto interno, então o ranking é idêntico.
 *
 * ── Dono por IDENTIDADE, não só por posição (27/09/2026) ──
 *
 * Até aqui o dono de cada linha era só a POSIÇÃO em `FaceGaleria.pessoas`, uma
 * lista que o servidor manda ordenada por NOME. Toda entrada ou saída de alguém
 * desloca em ±1 a posição de quem vem depois — e havia caminhos que gravavam ou
 * liam o índice com a posição de OUTRA geração da galeria: o reprocessamento
 * gravando a foto de A na posição que, depois de uma sincronização, já era de B;
 * a carga do disco trocando `pessoas` antes de ler o índice; JSON e binário
 * gravados em passos separados. O efeito em campo era a queixa mais grave do
 * produto: **aparece o nome de outra pessoa**, quase sempre o vizinho alfabético.
 * E a trava da âncora não pegava, porque a "âncora de B" era a foto de A.
 *
 * Agora cada linha guarda também o `id_adm_colaborador` do dono, e o índice sabe
 * quem está em cada posição (`vincularDonos`). Uma linha só VALE — para busca,
 * contagem, âncora, vizinho — se o id da posição bater com o id gravado nela. Um
 * desalinhamento, venha de onde vier, deixa de ser nome errado e passa a ser
 * recusa ("não identificamos você"): a linha simplesmente não participa.
 */

/** Distância euclidiana a partir do produto interno de vetores normalizados. */
export const distanciaDeProduto = (produto: number): number => {
  const q = 2 - 2 * produto;
  // Ruído numérico pode empurrar `q` para −1e-8 quando os vetores são idênticos.
  return q <= 0 ? 0 : Math.sqrt(q);
};

/** Produto interno a partir da distância (o caminho inverso, para os limiares). */
export const produtoDeDistancia = (distancia: number): number =>
  1 - (distancia * distancia) / 2;

export type LinhaIndice = {
  /** Índice da pessoa em `pessoas`. */
  dono: number;
  /** Id da biometria (`adm_colaborador_facial`), ou 0 para template local. */
  idFoto: number;
  /** `id_adm_colaborador` do dono — é o que confere a posição acima. */
  idColaborador: number;
};

export type ResultadoBusca = {
  /** Índice da pessoa em `pessoas`, ou −1. */
  melhor: number;
  /**
   * `id_adm_colaborador` gravado nas linhas do 1º colocado (0 = ninguém). Quem
   * resolve a pessoa confere `pessoas[melhor].id_adm_colaborador` contra ele.
   */
  idMelhor: number;
  distanciaMelhor: number;
  segundo: number;
  idSegundo: number;
  distanciaSegundo: number;
};

const VAZIO: ResultadoBusca = {
  melhor: -1,
  idMelhor: 0,
  distanciaMelhor: Number.POSITIVE_INFINITY,
  segundo: -1,
  idSegundo: 0,
  distanciaSegundo: Number.POSITIVE_INFINITY,
};

/** "TIXV" — Tirvu IndeX Vetorial. */
const ASSINATURA = 0x54495856;
/**
 * Versão do formato binário.
 *
 * 2 (27/09/2026): cada linha carrega o `id_adm_colaborador` do dono, e o
 * cabeçalho carrega o CARIMBO da gravação — o mesmo que vai no JSON da galeria,
 * para a carga saber se os dois arquivos são da mesma gravação. Um arquivo da
 * versão 1 é RECUSADO pelo `importar` de propósito: ele não tem como provar de
 * quem é cada linha, e é exatamente esse arquivo que está desalinhado nos tablets
 * em campo. O único caminho de leitura dele é o `migrarFormato1`, que só deixa
 * passar as linhas que quem chama consegue provar.
 */
const FORMATO = 2;
/** assinatura, formato, dimensão, linhas (4 × u32) + carimbo (f64). */
const CABECALHO = 24;

/**
 * Índice plano e quantizado. Construído uma vez por sincronização da galeria e
 * consultado a cada frame.
 */
export class IndiceFacial {
  readonly dimensao: number;
  /** `linhas × dimensao` valores int8, contíguos. */
  private dados: Int8Array;
  /** Escala de cada linha (o valor real é `dados[i] * escalas[linha]`). */
  private escalas: Float32Array;
  /** Índice da pessoa dona de cada linha (POSIÇÃO em `pessoas`). */
  private donos: Int32Array;
  /** Id da biometria de cada linha (0 = template local, ainda não no banco). */
  private fotos: Int32Array;
  /** `id_adm_colaborador` do dono de cada linha — a IDENTIDADE, não a posição. */
  private colaboradores: Int32Array;
  /**
   * `id_adm_colaborador` de cada POSIÇÃO de `pessoas`, dado por `vincularDonos`.
   *
   * Vazio = nenhuma linha vale. É de propósito: um índice que não sabe quem está
   * em cada posição não tem como provar que a linha é de quem a posição diz.
   */
  private idsPorDono: Int32Array = new Int32Array(0);
  private _linhas = 0;
  private capacidade = 0;
  private _mutacoes = 0;

  constructor(dimensao: number, capacidadeInicial = 0) {
    this.dimensao = dimensao;
    this.capacidade = Math.max(0, capacidadeInicial);
    this.dados = new Int8Array(this.capacidade * dimensao);
    this.escalas = new Float32Array(this.capacidade);
    this.donos = new Int32Array(this.capacidade);
    this.fotos = new Int32Array(this.capacidade);
    this.colaboradores = new Int32Array(this.capacidade);
  }

  get linhas(): number {
    return this._linhas;
  }

  /** Bytes ocupados pelo índice — vai para o log de diagnóstico da galeria. */
  get bytes(): number {
    return this._linhas * this.dimensao + this._linhas * 16;
  }

  /**
   * Quantas vezes o conteúdo mudou. Quem lê o índice em várias fatias (a
   * calibração, que cede o processador entre blocos) confere este número a cada
   * fatia: mudou, as posições de linha que guardou podem ter andado, e o mapa é
   * remontado antes de seguir.
   */
  get mutacoes(): number {
    return this._mutacoes;
  }

  // ── Vínculo com `pessoas` ───────────────────────────────────────────────────

  /**
   * Diz ao índice quem está em cada posição de `pessoas` (`ids[posicao]` =
   * `id_adm_colaborador`). Devolve quantas linhas NÃO batem com isso.
   *
   * Tem de ser chamado sempre que a lista de pessoas associada muda — troca de
   * galeria, pessoa acrescentada no fim. Uma linha cujo dono gravado não é quem
   * está na posição fica de fora de tudo (busca, contagem, âncora); o número
   * devolvido é o alarme para quem montou o par descartá-lo e recarregar.
   */
  vincularDonos(ids: ArrayLike<number>): number {
    const copia = new Int32Array(ids.length);
    for (let i = 0; i < ids.length; i++) {
      const id = Number(ids[i]) || 0;
      // Id inválido não pode "bater" com linha nenhuma, nem com outra inválida.
      copia[i] = id > 0 ? id : -1;
    }
    this.idsPorDono = copia;
    this._mutacoes++;
    return this.contarDivergentes();
  }

  /** A posição `dono` é, hoje, do colaborador `idColaborador`? */
  donoConfere(dono: number, idColaborador: number): boolean {
    return (
      idColaborador > 0 &&
      dono >= 0 &&
      dono < this.idsPorDono.length &&
      this.idsPorDono[dono] === idColaborador
    );
  }

  /** A linha vale? (O dono gravado nela é quem está na posição dela.) */
  linhaValida(linha: number): boolean {
    return linha >= 0 && linha < this._linhas && this.valida(linha);
  }

  /** Quantas linhas estão com dono divergente da posição (deveria ser sempre 0). */
  contarDivergentes(): number {
    let n = 0;
    for (let i = 0; i < this._linhas; i++) if (!this.valida(i)) n++;
    return n;
  }

  private valida(linha: number): boolean {
    const id = this.colaboradores[linha];
    const dono = this.donos[linha];
    return (
      id > 0 && dono >= 0 && dono < this.idsPorDono.length && this.idsPorDono[dono] === id
    );
  }

  // ── Escrita ─────────────────────────────────────────────────────────────────

  private crescer(minimo: number) {
    if (minimo <= this.capacidade) return;
    // Dobrar amortiza o custo de reconstrução quando a galeria cresce por
    // cadastros avulsos (painel de biometria, template adaptativo) em vez de sincronização.
    const nova = Math.max(minimo, this.capacidade * 2, 64);

    const dados = new Int8Array(nova * this.dimensao);
    dados.set(this.dados.subarray(0, this._linhas * this.dimensao));
    const escalas = new Float32Array(nova);
    escalas.set(this.escalas.subarray(0, this._linhas));
    const donos = new Int32Array(nova);
    donos.set(this.donos.subarray(0, this._linhas));
    const fotos = new Int32Array(nova);
    fotos.set(this.fotos.subarray(0, this._linhas));
    const colaboradores = new Int32Array(nova);
    colaboradores.set(this.colaboradores.subarray(0, this._linhas));

    this.dados = dados;
    this.escalas = escalas;
    this.donos = donos;
    this.fotos = fotos;
    this.colaboradores = colaboradores;
    this.capacidade = nova;
  }

  /** Copia a linha `de` por cima da linha `para` (compactação e troca com a última). */
  private moverLinha(de: number, para: number) {
    const dim = this.dimensao;
    this.dados.copyWithin(para * dim, de * dim, (de + 1) * dim);
    this.escalas[para] = this.escalas[de];
    this.donos[para] = this.donos[de];
    this.fotos[para] = this.fotos[de];
    this.colaboradores[para] = this.colaboradores[de];
  }

  /**
   * Acrescenta um descritor. `vetor` precisa estar L2-normalizado — quem gera é
   * quem normaliza (`FaceArcFace.descritor`), e desserializar do banco preserva.
   *
   * `idColaborador` é obrigatório e precisa ser quem está HOJE na posição `dono`
   * (ver `vincularDonos`). Não bateu, a linha não entra: é o ponto em que uma
   * posição de outra geração da galeria seria gravada como foto de outra pessoa.
   */
  adicionar(
    vetor: Float32Array,
    dono: number,
    idFoto: number,
    idColaborador: number,
  ): boolean {
    if (!vetor || vetor.length !== this.dimensao) return false;
    if (!this.donoConfere(dono, idColaborador)) {
      console.warn(
        `[IndiceFacial] RECUSADA linha do colaborador ${idColaborador} na posição ` +
          `${dono}, que hoje é de ${this.idsPorDono[dono] ?? "ninguém"} (foto ` +
          `${idFoto}). Posição de outra geração da galeria — gravar aqui poria o ` +
          "rosto de uma pessoa no nome de outra.",
      );
      return false;
    }

    let maximo = 0;
    for (let i = 0; i < vetor.length; i++) {
      const abs = vetor[i] < 0 ? -vetor[i] : vetor[i];
      if (abs > maximo) maximo = abs;
    }
    if (!(maximo > 0) || !Number.isFinite(maximo)) return false;

    this.crescer(this._linhas + 1);

    const escala = maximo / 127;
    const base = this._linhas * this.dimensao;
    for (let i = 0; i < vetor.length; i++) {
      // Math.round e não |0: truncar enviesaria todo componente para zero, e um
      // viés sistemático em 512 dimensões desloca o vetor inteiro.
      this.dados[base + i] = Math.round(vetor[i] / escala);
    }
    this.escalas[this._linhas] = escala;
    this.donos[this._linhas] = dono;
    this.fotos[this._linhas] = idFoto;
    this.colaboradores[this._linhas] = idColaborador;
    this._linhas++;
    this._mutacoes++;
    return true;
  }

  // ── Leitura (só linhas VÁLIDAS) ─────────────────────────────────────────────

  /**
   * 1º e 2º colocados — por PESSOA, não por biometria.
   *
   * A distância até uma pessoa é a MENOR entre seus descritores (equivalente: o
   * MAIOR produto interno). O 2º colocado tem que ser uma pessoa DIFERENTE do 1º,
   * senão a "folga para o segundo" compararia a pessoa com ela mesma e passaria
   * sempre — que é exatamente a trava que não pode falhar.
   *
   * Linha cujo dono gravado não é quem está na posição não participa (ver o
   * cabeçalho deste arquivo): o custo é uma comparação de inteiros por linha,
   * contra 512 multiplicações.
   */
  buscar(consulta: Float32Array): ResultadoBusca {
    if (this._linhas === 0 || consulta.length !== this.dimensao) return VAZIO;

    const dim = this.dimensao;
    const dados = this.dados;
    const escalas = this.escalas;
    const donos = this.donos;
    const colaboradores = this.colaboradores;
    const ids = this.idsPorDono;
    const nIds = ids.length;

    let melhorDono = -1;
    let melhorId = 0;
    let melhorProduto = -Infinity;
    let segundoDono = -1;
    let segundoId = 0;
    let segundoProduto = -Infinity;

    for (let linha = 0, base = 0; linha < this._linhas; linha++, base += dim) {
      const dono = donos[linha];
      const id = colaboradores[linha];
      if (id <= 0 || dono < 0 || dono >= nIds || ids[dono] !== id) continue;

      let acumulado = 0;
      // Desenrolado de 4 em 4: o Hermes não vetoriza, mas reduzir o overhead de
      // controle do laço vale uns 20% num vetor de 512.
      let i = 0;
      for (; i + 3 < dim; i += 4) {
        acumulado +=
          consulta[i] * dados[base + i] +
          consulta[i + 1] * dados[base + i + 1] +
          consulta[i + 2] * dados[base + i + 2] +
          consulta[i + 3] * dados[base + i + 3];
      }
      for (; i < dim; i++) acumulado += consulta[i] * dados[base + i];

      const produto = acumulado * escalas[linha];

      if (dono === melhorDono) {
        if (produto > melhorProduto) melhorProduto = produto;
      } else if (produto > melhorProduto) {
        segundoDono = melhorDono;
        segundoId = melhorId;
        segundoProduto = melhorProduto;
        melhorDono = dono;
        melhorId = id;
        melhorProduto = produto;
      } else if (dono === segundoDono) {
        if (produto > segundoProduto) segundoProduto = produto;
      } else if (produto > segundoProduto) {
        segundoDono = dono;
        segundoId = id;
        segundoProduto = produto;
      }
    }

    return {
      melhor: melhorDono,
      idMelhor: melhorDono < 0 ? 0 : melhorId,
      distanciaMelhor:
        melhorDono < 0 ? Number.POSITIVE_INFINITY : distanciaDeProduto(melhorProduto),
      segundo: segundoDono,
      idSegundo: segundoDono < 0 ? 0 : segundoId,
      distanciaSegundo:
        segundoDono < 0
          ? Number.POSITIVE_INFINITY
          : distanciaDeProduto(segundoProduto),
    };
  }

  /** Produto interno de uma linha com a consulta (sem conferir nada). */
  private produtoDaLinha(consulta: Float32Array, linha: number): number {
    const dim = this.dimensao;
    const base = linha * dim;
    let acumulado = 0;
    for (let i = 0; i < dim; i++) acumulado += consulta[i] * this.dados[base + i];
    return acumulado * this.escalas[linha];
  }

  /**
   * Menor distância até uma pessoa específica, ignorando o resto da galeria.
   * É a verificação 1:1 — usada quando o colaborador já se identificou por CPF.
   */
  distanciaAte(consulta: Float32Array, dono: number): number {
    if (consulta.length !== this.dimensao) return Number.POSITIVE_INFINITY;
    let melhorProduto = -Infinity;

    for (let linha = 0; linha < this._linhas; linha++) {
      if (this.donos[linha] !== dono || !this.valida(linha)) continue;
      const produto = this.produtoDaLinha(consulta, linha);
      if (produto > melhorProduto) melhorProduto = produto;
    }

    return melhorProduto === -Infinity
      ? Number.POSITIVE_INFINITY
      : distanciaDeProduto(melhorProduto);
  }

  /**
   * Menor distância até QUALQUER pessoa que não seja `excluir`.
   * É a checagem de colisão do cadastro, na forma que escala: uma varredura.
   *
   * `inicio`/`fim` limitam a varredura a uma faixa de linhas: é o que deixa a
   * calibração dividir o trabalho em fatias e ceder o processador entre elas.
   */
  vizinhoMaisProximoExceto(
    consulta: Float32Array,
    excluir: number,
    inicio = 0,
    fim = this._linhas,
  ): { dono: number; idColaborador: number; distancia: number } {
    if (consulta.length !== this.dimensao) {
      return { dono: -1, idColaborador: 0, distancia: Number.POSITIVE_INFINITY };
    }
    let melhorDono = -1;
    let melhorId = 0;
    let melhorProduto = -Infinity;
    const ate = Math.min(fim, this._linhas);

    for (let linha = Math.max(0, inicio); linha < ate; linha++) {
      const dono = this.donos[linha];
      if (dono === excluir || !this.valida(linha)) continue;
      const produto = this.produtoDaLinha(consulta, linha);
      if (produto > melhorProduto) {
        melhorProduto = produto;
        melhorDono = dono;
        melhorId = this.colaboradores[linha];
      }
    }

    return {
      dono: melhorDono,
      idColaborador: melhorId,
      distancia:
        melhorDono < 0 ? Number.POSITIVE_INFINITY : distanciaDeProduto(melhorProduto),
    };
  }

  /** Quantas biometrias (válidas) uma pessoa tem no índice. */
  contarDe(dono: number): number {
    let n = 0;
    for (let i = 0; i < this._linhas; i++) {
      if (this.donos[i] === dono && this.valida(i)) n++;
    }
    return n;
  }

  /**
   * Biometrias válidas de CADA posição, numa passada só. `contarDe` para todo
   * mundo custaria pessoas × linhas — 6 mil × 30 mil na galeria grande, segundos
   * de JS parado na abertura do app.
   */
  contagemPorDono(pessoas: number): Int32Array {
    const contagem = new Int32Array(Math.max(0, pessoas));
    for (let i = 0; i < this._linhas; i++) {
      if (!this.valida(i)) continue;
      const dono = this.donos[i];
      if (dono < contagem.length) contagem[dono]++;
    }
    return contagem;
  }

  /**
   * ── Âncora × template adaptativo ──────────────────────────────────────────
   *
   * O sinal é o `idFoto`:
   *
   *  - **> 0** → ÂNCORA. É uma linha de `adm_colaborador_facial`, ou seja uma foto
   *    que existe no banco e que alguém (o painel, ou o fiscal na fila de revisão)
   *    conferiu. Nunca é descartada por aprendizado.
   *  - **< 0** → adaptativo, aprendido de uma batida. O contador é decrescente, então
   *    **mais negativo = mais novo** — é isso que dá a ordem para a renovação.
   *  - **= 0** → legado (template local sem ordem conhecida). Tratado como adaptativo
   *    e é o primeiro a sair.
   *
   * A distinção existe por causa da DERIVA. Medido em 30/08/2026: renovando em FIFO
   * puro, 1,3% das pessoas terminaram sem conseguir ser reconhecidas pela própria
   * foto de cadastro — a identidade caminhou passo a passo. Com a âncora presa, 0%.
   * E é por esse mesmo caminho que um sósia aceito algumas vezes assumiria o
   * cadastro de outra pessoa.
   */
  private static ehAncora(idFoto: number): boolean {
    return idFoto > 0;
  }

  /** Menor distância até as ÂNCORAS de uma pessoa (ignora os adaptativos). */
  distanciaAteAncoras(consulta: Float32Array, dono: number): number {
    if (consulta.length !== this.dimensao) return Number.POSITIVE_INFINITY;
    let melhorProduto = -Infinity;

    for (let linha = 0; linha < this._linhas; linha++) {
      if (this.donos[linha] !== dono) continue;
      if (!IndiceFacial.ehAncora(this.fotos[linha]) || !this.valida(linha)) continue;
      const produto = this.produtoDaLinha(consulta, linha);
      if (produto > melhorProduto) melhorProduto = produto;
    }

    return melhorProduto === -Infinity
      ? Number.POSITIVE_INFINITY
      : distanciaDeProduto(melhorProduto);
  }

  /** A pessoa tem ao menos uma âncora (foto conferida no banco)? */
  temAncora(dono: number): boolean {
    for (let i = 0; i < this._linhas; i++) {
      if (
        this.donos[i] === dono &&
        IndiceFacial.ehAncora(this.fotos[i]) &&
        this.valida(i)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Remove o template adaptativo MAIS ANTIGO de uma pessoa e devolve `true`.
   *
   * Nunca toca numa âncora: se a pessoa só tem âncoras, devolve `false` e quem
   * chamou decide (o esperado é desistir do aprendizado, não abrir espaço à força).
   */
  removerAdaptativoMaisAntigo(dono: number): boolean {
    let alvo = -1;
    let maisAntigo = -Infinity; // adaptativos são negativos; o MAIOR é o mais velho
    for (let i = 0; i < this._linhas; i++) {
      if (this.donos[i] !== dono || !this.valida(i)) continue;
      const id = this.fotos[i];
      if (IndiceFacial.ehAncora(id)) continue;
      if (id > maisAntigo) {
        maisAntigo = id;
        alvo = i;
      }
    }
    if (alvo < 0) return false;

    const ultima = this._linhas - 1;
    if (alvo !== ultima) this.moverLinha(ultima, alvo);
    this._linhas--;
    this._mutacoes++;
    return true;
  }

  /** Descritor de uma linha, de volta em float32 (para calibração e diagnóstico). */
  vetorDaLinha(linha: number): Float32Array | null {
    if (linha < 0 || linha >= this._linhas) return null;
    const saida = new Float32Array(this.dimensao);
    const base = linha * this.dimensao;
    const escala = this.escalas[linha];
    for (let i = 0; i < this.dimensao; i++) saida[i] = this.dados[base + i] * escala;
    return saida;
  }

  donoDaLinha(linha: number): number {
    return this.donos[linha];
  }

  fotoDaLinha(linha: number): number {
    return this.fotos[linha];
  }

  /** `id_adm_colaborador` gravado na linha — o dono de verdade, qualquer que seja a posição. */
  colaboradorDaLinha(linha: number): number {
    return this.colaboradores[linha];
  }

  // ── Remoção (por posição, válida ou não: é limpeza) ─────────────────────────

  /**
   * Remove todas as linhas de uma pessoa (exclusão de biometria pelo painel).
   * Compacta no lugar em vez de reconstruir: a galeria de 6 mil não pode ser
   * remontada a cada clique de "excluir" no painel de cadastro.
   */
  removerDono(dono: number): number {
    let escrita = 0;
    for (let leitura = 0; leitura < this._linhas; leitura++) {
      if (this.donos[leitura] === dono) continue;
      if (escrita !== leitura) this.moverLinha(leitura, escrita);
      escrita++;
    }
    const removidas = this._linhas - escrita;
    this._linhas = escrita;
    if (removidas > 0) this._mutacoes++;
    return removidas;
  }

  /** Remove UMA biometria pelo id (`adm_colaborador_facial`). */
  removerFoto(idFoto: number): boolean {
    for (let i = 0; i < this._linhas; i++) {
      if (this.fotos[i] !== idFoto) continue;
      const ultima = this._linhas - 1;
      if (i !== ultima) this.moverLinha(ultima, i);
      this._linhas--;
      this._mutacoes++;
      return true;
    }
    return false;
  }

  /**
   * Remove as linhas LOCAIS (id 0) de uma pessoa e devolve quantas saíram.
   *
   * `removerFoto(0)` não serve para isto: id 0 não identifica biometria nenhuma,
   * quer dizer "ainda não está no banco" — e várias pessoas podem ter linhas
   * assim ao mesmo tempo (cadastros feitos sem internet esperando envio). Remover
   * por id tiraria a primeira que aparecesse, de quem quer que fosse. O recorte
   * aqui é por pessoa E por id, que é o que identifica a linha.
   */
  removerLocaisDe(dono: number): number {
    let escrita = 0;
    for (let leitura = 0; leitura < this._linhas; leitura++) {
      if (this.donos[leitura] === dono && this.fotos[leitura] === 0) continue;
      if (escrita !== leitura) this.moverLinha(leitura, escrita);
      escrita++;
    }
    const removidas = this._linhas - escrita;
    this._linhas = escrita;
    if (removidas > 0) this._mutacoes++;
    return removidas;
  }

  /** Quantas linhas LOCAIS (id 0) e válidas uma pessoa tem. */
  contarLocaisDe(dono: number): number {
    let n = 0;
    for (let i = 0; i < this._linhas; i++) {
      if (this.donos[i] === dono && this.fotos[i] === 0 && this.valida(i)) n++;
    }
    return n;
  }

  // ── Disco ───────────────────────────────────────────────────────────────────

  /**
   * Serializa o índice num único bloco binário.
   *
   * Cabeçalho de 24 bytes (assinatura, versão do formato, dimensão, linhas e o
   * `carimbo` da gravação) seguido dos cinco vetores. Não é JSON de propósito: 48
   * mil vetores de 512 floats em texto decimal passam de 200 MB, e o `JSON.parse`
   * disso derruba o app. Em binário são ~25 MB, e a leitura é uma cópia de memória.
   *
   * O `carimbo` é o mesmo que vai no JSON da galeria: é ele que prova, na carga,
   * que os dois arquivos saíram da MESMA gravação (ver `FaceGaleria.carregarDoDisco`).
   */
  exportar(carimbo: number): Uint8Array {
    const n = this._linhas;
    const dim = this.dimensao;
    const total = CABECALHO + n * dim + n * 4 * 4;
    const saida = new Uint8Array(total);
    const visao = new DataView(saida.buffer);

    visao.setUint32(0, ASSINATURA, true);
    visao.setUint32(4, FORMATO, true);
    visao.setUint32(8, dim, true);
    visao.setUint32(12, n, true);
    visao.setFloat64(16, carimbo, true);

    // Cópia byte a byte das vistas: não depende de o deslocamento estar alinhado
    // a 4 (depende de `n × dim`, que para dimensões ímpares não estaria).
    let off = CABECALHO;
    const escrever = (fonte: ArrayBufferView) => {
      saida.set(new Uint8Array(fonte.buffer, fonte.byteOffset, fonte.byteLength), off);
      off += fonte.byteLength;
    };
    escrever(this.dados.subarray(0, n * dim));
    escrever(this.escalas.subarray(0, n));
    escrever(this.donos.subarray(0, n));
    escrever(this.fotos.subarray(0, n));
    escrever(this.colaboradores.subarray(0, n));

    return saida;
  }

  /**
   * Reconstrói um índice a partir do bloco de `exportar`. `null` se não bater.
   *
   * O índice volta SEM vínculo de posições (`vincularDonos`): quem carrega é que
   * sabe qual lista de pessoas acompanha este arquivo, e é essa conferência que
   * decide se o par serve.
   */
  static importar(
    bytes: Uint8Array,
    dimensaoEsperada: number,
  ): { indice: IndiceFacial; carimbo: number } | null {
    if (!bytes || bytes.byteLength < CABECALHO) return null;
    // O buffer pode vir com offset (subarray); o DataView precisa saber disso.
    const visao = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (visao.getUint32(0, true) !== ASSINATURA) return null;
    if (visao.getUint32(4, true) !== FORMATO) return null;

    const dim = visao.getUint32(8, true);
    const n = visao.getUint32(12, true);
    const carimbo = visao.getFloat64(16, true);
    // Dimensão diferente = o motor mudou desde que isto foi gravado. Descartar é o
    // comportamento certo: comparar espaços diferentes produz distâncias sem sentido.
    if (dim !== dimensaoEsperada) return null;

    const esperado = CABECALHO + n * dim + n * 16;
    if (bytes.byteLength < esperado) return null;

    const indice = new IndiceFacial(dim, n);
    let off = bytes.byteOffset + CABECALHO;
    indice.dados.set(new Int8Array(bytes.buffer, off, n * dim));
    off += n * dim;
    // Alinhamento: Float32Array/Int32Array exigem offset múltiplo de 4. O cabeçalho
    // e o bloco int8 (n*dim) podem deixar o offset desalinhado, então a cópia
    // passa por um buffer próprio quando necessário.
    const lerAlinhado = (destino: Float32Array | Int32Array) => {
      const comprimento = n * 4;
      if (off % 4 === 0) {
        const fonte =
          destino instanceof Float32Array
            ? new Float32Array(bytes.buffer, off, n)
            : new Int32Array(bytes.buffer, off, n);
        destino.set(fonte);
      } else {
        const copia = new Uint8Array(comprimento);
        copia.set(new Uint8Array(bytes.buffer, off, comprimento));
        const fonte =
          destino instanceof Float32Array
            ? new Float32Array(copia.buffer)
            : new Int32Array(copia.buffer);
        destino.set(fonte);
      }
      off += comprimento;
    };

    lerAlinhado(indice.escalas);
    lerAlinhado(indice.donos);
    lerAlinhado(indice.fotos);
    lerAlinhado(indice.colaboradores);

    indice._linhas = n;
    return { indice, carimbo };
  }

  /**
   * Lê um arquivo do formato 1 aproveitando SÓ as linhas que dá para provar.
   *
   * O formato 1 não diz de quem é cada linha — só a posição, que é justamente o
   * que desalinhou em campo. Recusá-lo inteiro (o `importar` acima) é o certo
   * para um cache que vai continuar valendo; mas no dia da atualização isso
   * deixava todo tablet sem galeria até a primeira carga cheia com rede, e um
   * posto sem internet parava de reconhecer quem ele reconhecia na véspera.
   *
   * `provar(dono, idFoto)` devolve o `id_adm_colaborador` da linha quando quem
   * chama consegue provar que ela é daquela pessoa (0 = descartar). A galeria
   * aceita só ÂNCORAS cuja foto está na lista de fotos da pessoa daquela posição
   * — o deslocamento do par desalinhado é exatamente o que reprova isso. Os bytes
   * das linhas aceitas são copiados como estão (sem requantizar).
   */
  static migrarFormato1(
    bytes: Uint8Array,
    dimensaoEsperada: number,
    provar: (dono: number, idFoto: number) => number,
  ): { indice: IndiceFacial; lidas: number } | null {
    const CABECALHO_V1 = 16;
    if (!bytes || bytes.byteLength < CABECALHO_V1) return null;
    const visao = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (visao.getUint32(0, true) !== ASSINATURA) return null;
    if (visao.getUint32(4, true) !== 1) return null;

    const dim = visao.getUint32(8, true);
    const n = visao.getUint32(12, true);
    if (dim !== dimensaoEsperada) return null;
    if (bytes.byteLength < CABECALHO_V1 + n * dim + n * 12) return null;

    // Os três vetores de 32 bits vêm depois do bloco int8, em qualquer
    // alinhamento: lidos pelo DataView, um valor por vez.
    const base = CABECALHO_V1 + n * dim;
    const indice = new IndiceFacial(dim, 0);
    for (let l = 0; l < n; l++) {
      const dono = visao.getInt32(base + n * 4 + l * 4, true);
      const idFoto = visao.getInt32(base + n * 8 + l * 4, true);
      const idColaborador = Number(provar(dono, idFoto)) || 0;
      if (idColaborador <= 0) continue;

      indice.crescer(indice._linhas + 1);
      const destino = indice._linhas;
      indice.dados.set(
        new Int8Array(bytes.buffer, bytes.byteOffset + CABECALHO_V1 + l * dim, dim),
        destino * dim,
      );
      indice.escalas[destino] = visao.getFloat32(base + l * 4, true);
      indice.donos[destino] = dono;
      indice.fotos[destino] = idFoto;
      indice.colaboradores[destino] = idColaborador;
      indice._linhas++;
    }
    indice._mutacoes++;
    return { indice, lidas: n };
  }
}
