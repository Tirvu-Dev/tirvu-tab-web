import { FaceConfig, FaceEngine, FaceLimiares } from "./FaceEngine";
import { FaceGaleria, type PessoaGaleria } from "./FaceGaleria";
import { T } from "@/utils/i18n";

/**
 * ── Identificação 1:N ────────────────────────────────────────────────────────
 *
 * A regra de ouro deste app não mudou: **na dúvida, não registra**. Um "não
 * reconhecemos, tente de novo" custa segundos; uma batida no nome errado é ponto de
 * outra pessoa na folha — e foi exatamente esse o dano do bug de identificação do
 * T-Client (ver a nota "Identificação do Colaborador" no vault).
 *
 * O que mudou foi o RITMO. A versão anterior tirava 3 fotos, processava as 3 e só
 * então decidia — um lote fixo que sempre custava o pior caso, mesmo quando o
 * primeiro frame já bastava. Aqui a decisão é por **acúmulo de evidência**: cada
 * ciclo de câmera entrega um descritor, o descritor é confrontado com a galeria na
 * hora, e a batida sai no instante em que a evidência fecha. Na prática são dois
 * ciclos, e a pessoa vê o nome antes de terminar de parar na frente do coletor.
 *
 * As quatro travas continuam todas de pé, só que aplicadas ao acúmulo:
 *
 *  1. **Teto absoluto** (`DIST_MAXIMA`) — acima disso não é ninguém. Agora com
 *     adaptação à galeria medida (ver `FaceEngine.adotarTetoAdaptativo`): com
 *     milhares de identidades, o impostor mais próximo fica sistematicamente mais
 *     perto, e o teto acompanha.
 *  2. **Folga para o 2º colocado** (`MARGEM_2O_LUGAR` + `RAZAO_MAXIMA`) — segundo
 *     colado no primeiro é empate técnico, e empate técnico é recusa.
 *  3. **Consenso entre ciclos** (`CICLOS_PARA_ACEITAR`) — dois ciclos SEGUIDOS na
 *     mesma pessoa. Discordou, a evidência zera; não é "o mais votado".
 *  4. **Pior caso, não média** — vale a MAIOR distância e o MENOR segundo colocado
 *     entre os ciclos que contaram. Média esconderia o ciclo ruim.
 *
 * E uma trava NOVA, que o lote fixo não tinha como fazer:
 *
 *  5. **Coerência entre os ciclos** — dois ciclos podem votar na mesma pessoa da
 *     galeria vindo de ROSTOS diferentes (fila andando, alguém passando atrás). Um
 *     produto interno entre os descritores dos ciclos custa nada e fecha essa porta.
 *
 * E, por baixo de todas, a trava que nenhuma distância substitui (27/09/2026):
 *
 *  0. **O nome é de quem é o rosto** — o índice devolve a POSIÇÃO do vencedor em
 *     `FaceGaleria.pessoas` e o `id_adm_colaborador` gravado nas linhas dele. A
 *     pessoa só é resolvida se os dois baterem (`FaceGaleria.resolverDono`). Era
 *     aqui que um par pessoas/índice desalinhado virava "o nome de outra pessoa"
 *     — o vizinho alfabético — com todas as outras travas aprovando, porque as
 *     distâncias eram do rosto certo. Agora vira recusa. Pelo mesmo motivo os
 *     ciclos são comparados pelo ID, nunca pela posição, e uma troca de galeria no
 *     meio da tentativa zera a evidência: posição de uma galeria não vale na outra.
 */

export type Consulta = Float32Array;

export type MotivoRecusa =
  | "sem-rosto"
  | "galeria-vazia"
  | "nao-reconhecido"
  | "frames-divergentes"
  | "sem-consenso"
  | "ambiguo";

export type Vencedor = {
  pessoa: PessoaGaleria;
  ciclos: number;
  /**
   * Distância que DECIDE — do descritor fundido dos ciclos (ver `fundida`), ou do
   * pior ciclo quando a fusão não é confiável.
   */
  distancia: number;
  /** MELHOR (menor) distância do 2º colocado considerada. */
  segundo: number;
  /**
   * PIOR distância entre os ciclos, sempre. Continua sujeita ao teto — é ela que
   * impede um frame ruim de passar escondido atrás de um bom.
   */
  piorCiclo: number;
};

export type RankItem = { pessoa: PessoaGaleria | null; distancia: number };

export type ResultadoDecisao =
  | { pessoa: PessoaGaleria; motivo: "ok"; vencedor: Vencedor }
  | {
      pessoa: null;
      motivo: MotivoRecusa;
      vencedor?: Vencedor;
      ranking?: { melhor: RankItem; segundo: RankItem };
    };

export const FaceMatcher = {
  /**
   * Pessoas que podem ser reconhecidas. `FaceGaleria.pessoas` é o CADASTRO do posto
   * (traz todo colaborador, com ou sem biometria — é dele que sai a lista da tela de
   * cadastro); quem entra na comparação é só quem tem descritor no índice.
   */
  elegiveis: (): PessoaGaleria[] =>
    FaceGaleria.pessoas.filter((p) => p.biometrias > 0),

  /** 1º e 2º colocados da galeria inteira para uma consulta. */
  ranking: (consulta: Consulta): { melhor: RankItem; segundo: RankItem } => {
    const r = FaceGaleria.indice.buscar(consulta);
    return {
      melhor: {
        pessoa: FaceGaleria.resolverDono(r.melhor, r.idMelhor),
        distancia: r.distanciaMelhor,
      },
      segundo: {
        pessoa: FaceGaleria.resolverDono(r.segundo, r.idSegundo),
        distancia: r.distanciaSegundo,
      },
    };
  },

  /**
   * A decisão de aceite. Fora do teto → não. Sem 2º colocado (galeria de uma pessoa
   * só) → exige o aceite FORTE, porque não há com quem comparar a folga.
   */
  aceita: (distanciaMelhor: number, distanciaSegundo: number): boolean => {
    if (!Number.isFinite(distanciaMelhor)) return false;
    if (distanciaMelhor > FaceLimiares.DIST_MAXIMA) return false;
    if (!Number.isFinite(distanciaSegundo)) {
      return distanciaMelhor <= FaceLimiares.DIST_ACEITE_DIRETO;
    }
    const okMargem =
      distanciaSegundo - distanciaMelhor >= FaceLimiares.MARGEM_2O_LUGAR;
    const okRazao =
      distanciaMelhor / distanciaSegundo <= FaceLimiares.RAZAO_MAXIMA;
    return okMargem && okRazao;
  },


  /**
   * Checagem de COLISÃO no cadastro: a foto que está sendo cadastrada para
   * `indiceAlvo` parece demais com **outra pessoa** já cadastrada?
   *
   * É a defesa contra o erro mais provável de quem cadastra em série — selecionar o
   * nome errado na lista — e contra o mais provável no cadastro: alguém informar
   * o CPF de um colega. O estrago é silencioso: a partir daí o ponto de um sai no
   * nome do outro, e ninguém percebe até o fechamento da folha.
   *
   * Não é bloqueio automático: gêmeos existem, e o limiar é conservador de propósito.
   * Quem decide é quem cadastra (painel) ou o fiscal (fila de revisão).
   */
  checarColisaoCadastro: (
    descritor: Consulta,
    idColaboradorAlvo: number,
  ): { colide: boolean; nome?: string; distancia: number } => {
    // Recebe o ID do colaborador (é o que quem cadastra tem em mãos) e resolve a
    // posição no índice aqui — a posição é detalhe interno da galeria.
    const vizinho = FaceGaleria.indice.vizinhoMaisProximoExceto(
      descritor,
      FaceGaleria.posicaoDe(idColaboradorAlvo),
    );
    return {
      colide:
        Number.isFinite(vizinho.distancia) &&
        vizinho.distancia < FaceLimiares.CADASTRO_DIST_COLISAO,
      // O nome sai de quem a LINHA diz ser o dono, conferido contra a posição —
      // num aviso de "esse rosto parece ser de X", X errado é pior que nenhum.
      nome: FaceGaleria.resolverDono(vizinho.dono, vizinho.idColaborador)?.nome,
      distancia: vizinho.distancia,
    };
  },

  /**
   * Mensagem de tela para cada recusa.
   *
   * Só existem três mensagens, e é de propósito. Os motivos internos (`ambiguo`,
   * `frames-divergentes`, `sem-consenso`, `nao-reconhecido`) são distinções de
   * ENGENHARIA: servem para o log e para afinar limiar. Para quem está na fila são
   * todas a mesma coisa, "não deu, tenta de novo", e a ação é idêntica.
   *
   * Explicar que "ficou em dúvida entre duas pessoas" é pior que inútil: coloca na
   * cabeça do colaborador uma desconfiança sobre o sistema que ele não tem como
   * resolver, e não muda nada no que ele precisa fazer.
   *
   * As duas mensagens específicas que sobram são as que mudam a AÇÃO: sem rosto no
   * quadro (se posicione) e posto sem biometria (procure o fiscal, não adianta
   * insistir).
   */
  mensagemRecusa: (
    resultado: ResultadoDecisao,
  ): { titulo: string; texto: string } => {
    switch (resultado.motivo) {
      case "sem-rosto":
        return {
          titulo: T("Não conseguimos ver seu rosto"),
          texto:
            T("Fique de frente para a câmera, em um lugar iluminado, sem boné, óculos escuros ou máscara."),
        };
      case "galeria-vazia":
        return {
          titulo: T("Posto sem biometrias"),
          texto:
            T("Este posto ainda não tem biometrias válidas cadastradas. Procure o seu fiscal."),
        };
      default:
        return {
          titulo: T("Não identificamos você"),
          texto: T("Fique de frente para a câmera e tente de novo."),
        };
    }
  },
};

/** O que um ciclo de câmera produziu, do ponto de vista da decisão. */
export type CicloEvidencia = {
  descritor: Float32Array;
  /**
   * Índice da pessoa em `FaceGaleria.pessoas`, ou −1. Só significa alguma coisa
   * na geração da galeria em que o ciclo foi feito — por isso a comparação entre
   * ciclos é pelo `idColaborador`.
   */
  indicePessoa: number;
  /** `id_adm_colaborador` de quem o ciclo apontou (0 = ninguém). */
  idColaborador: number;
  /** A pessoa resolvida e CONFERIDA (`FaceGaleria.resolverDono`), ou null. */
  pessoa: PessoaGaleria | null;
  distancia: number;
  segundo: number;
};

export type VeredictoCiclo =
  | { acao: "aceitar"; decisao: ResultadoDecisao }
  | { acao: "continuar" }
  | { acao: "desistir"; decisao: ResultadoDecisao };

/**
 * Acumulador de evidência de uma tentativa de identificação.
 *
 * Uma instância por tentativa (a pessoa que está na frente da câmera agora). Recebe
 * um descritor por ciclo e responde o que fazer: aceitar, continuar olhando, ou
 * desistir. Toda a política de decisão mora aqui — a tela só obedece.
 */
export class AcumuladorEvidencia {
  /** A sequência CONSECUTIVA que está sustentando o candidato atual. */
  private sequencia: CicloEvidencia[] = [];
  /** Total de ciclos processados, inclusive os que zeraram a sequência. */
  private ciclos = 0;
  /** Houve ao menos um ciclo com candidato dentro do teto? */
  private teveCandidato = false;
  /** A sequência já foi zerada por troca de pessoa/incoerência? */
  private houveDivergencia = false;
  /** Melhor evidência já vista, para a mensagem de recusa e o log. */
  private melhorVista: CicloEvidencia | null = null;
  /** Geração da galeria em que a sequência atual foi montada. */
  private geracao = FaceGaleria.geracaoAtual();

  get totalCiclos(): number {
    return this.ciclos;
  }

  get concordancia(): number {
    return this.sequencia.length;
  }

  /** O candidato da sequência atual, se houver. */
  get candidato(): PessoaGaleria | null {
    return this.sequencia[0]?.pessoa ?? null;
  }

  private zerar(inicial?: CicloEvidencia) {
    if (this.sequencia.length > 0) this.houveDivergencia = true;
    this.sequencia = inicial ? [inicial] : [];
  }

  /**
   * Média renormalizada dos descritores da sequência.
   *
   * Não é média de DISTÂNCIAS (isso esconderia o ciclo ruim, e a trava 4 existe
   * justamente contra isso) — é média dos VETORES. São coisas diferentes: o ruído de
   * captura de cada frame é independente, então a média o cancela em parte e o vetor
   * resultante descreve melhor a pessoa do que qualquer um dos dois isolados.
   *
   * Medido em 30/08/2026 sobre 899 pessoas: o fundido fica **0,128 mais perto** da
   * biometria correta que o pior ciclo (P50 0,119). Numa margem de aceite de 0,16,
   * isso é a diferença entre reconhecer e mandar tentar de novo.
   */
  private fundida(): Float32Array | null {
    if (!this.sequencia.length) return null;
    if (this.sequencia.length === 1) return this.sequencia[0].descritor;

    const dim = this.sequencia[0].descritor.length;
    const media = new Float32Array(dim);
    for (const ciclo of this.sequencia) {
      for (let i = 0; i < dim; i++) media[i] += ciclo.descritor[i];
    }
    let norma = 0;
    for (let i = 0; i < dim; i++) {
      media[i] /= this.sequencia.length;
      norma += media[i] * media[i];
    }
    norma = Math.sqrt(norma);
    if (!Number.isFinite(norma) || norma === 0) return null;
    for (let i = 0; i < dim; i++) media[i] /= norma;
    return media;
  }

  /**
   * A consulta continua parecida com a foto CONFERIDA da pessoa?
   *
   * Limiar do 1:1 (mais folgado que o do 1:N): aqui não há disputa entre milhares —
   * a pergunta é só "ainda é a pessoa do cadastro?", e o rosto envelhece. Quem não
   * tem âncora ainda (cadastro que não voltou do servidor) passa direto.
   */
  private confereComAncora(vencedor: Vencedor): boolean {
    const posicao = FaceGaleria.posicaoDe(vencedor.pessoa.id_adm_colaborador);
    if (posicao < 0) return true;
    const fundida = this.fundida();
    if (!fundida) return true;

    const aoAncora = FaceGaleria.indice.distanciaAteAncoras(fundida, posicao);
    if (!Number.isFinite(aoAncora)) return true; // sem âncora, nada a conferir

    if (aoAncora > FaceLimiares.DIST_MAXIMA_1A1) {
      console.warn(
        `[FaceMatcher] ${vencedor.pessoa.nome} bateu com os templates aprendidos ` +
          `(${vencedor.distancia.toFixed(3)}) mas está a ${aoAncora.toFixed(3)} da ` +
          `foto de CADASTRO (limite ${FaceLimiares.DIST_MAXIMA_1A1}). Recusado: é o ` +
          "sinal de que a galeria dessa pessoa derivou, ou de que não é ela.",
      );
      return false;
    }
    return true;
  }

  /**
   * O candidato da sequência, avaliado sobre o descritor FUNDIDO.
   *
   * As travas por ciclo continuam todas de pé e são aplicadas ANTES de chegar aqui:
   * cada ciclo teve de ficar dentro do teto, apontar a mesma pessoa e ser coerente
   * com o anterior. O que muda é só de qual vetor sai a decisão final de margem —
   * e o fundido é de melhor qualidade que qualquer ciclo isolado.
   *
   * `piorCiclo` continua sendo calculado e continua sujeito ao teto, porque é ele
   * que impede um frame ruim de passar escondido atrás de um bom.
   */
  private vencedorDaSequencia(): Vencedor | undefined {
    if (!this.sequencia.length) return undefined;

    const piorCiclo = Math.max(...this.sequencia.map((c) => c.distancia));
    // MELHOR 2º colocado de propósito: se em algum ciclo o impostor chegou perto,
    // é essa proximidade que entra na conta.
    const melhorSegundo = Math.min(...this.sequencia.map((c) => c.segundo));

    const fundida = this.fundida();
    const r = fundida ? FaceGaleria.indice.buscar(fundida) : null;
    const idDaSequencia = this.sequencia[0].idColaborador;
    const pessoaFundida = r ? FaceGaleria.resolverDono(r.melhor, r.idMelhor) : null;

    // O fundido tem que apontar a MESMA pessoa que os ciclos apontaram — pelo ID,
    // não pela posição. Divergiu, a fusão não é confiável e vale o caminho
    // conservador.
    const usarFundido =
      !!pessoaFundida && pessoaFundida.id_adm_colaborador === idDaSequencia;

    // A pessoa sai do ID que os ciclos sustentaram, na galeria que vale AGORA.
    const pessoa = usarFundido ? pessoaFundida : FaceGaleria.porId(idDaSequencia);
    if (!pessoa) return undefined;

    return {
      pessoa,
      ciclos: this.sequencia.length,
      distancia: usarFundido ? r!.distanciaMelhor : piorCiclo,
      segundo: usarFundido ? Math.min(r!.distanciaSegundo, melhorSegundo) : melhorSegundo,
      piorCiclo,
    };
  }

  /**
   * Processa um descritor novo e decide o que fazer.
   *
   * `desistir` só sai quando os ciclos acabam: enquanto houver orçamento, um ciclo
   * ruim não encerra a tentativa. É a diferença que faz a pessoa não precisar
   * recomeçar por causa de um piscar de olhos.
   */
  registrar(descritor: Float32Array): VeredictoCiclo {
    this.ciclos++;

    if (FaceGaleria.indice.linhas === 0) {
      return { acao: "desistir", decisao: { pessoa: null, motivo: "galeria-vazia" } };
    }

    // A galeria foi TROCADA desde o ciclo anterior (uma sincronização terminou no
    // meio da tentativa). Os ciclos guardados apontam posições de outra lista:
    // a evidência recomeça do zero. Não é divergência de rosto — é só evidência
    // de uma galeria que não existe mais.
    const geracaoAgora = FaceGaleria.geracaoAtual();
    if (geracaoAgora !== this.geracao) {
      this.sequencia = [];
      this.geracao = geracaoAgora;
    }

    const r = FaceGaleria.indice.buscar(descritor);
    // Posição + id da linha → pessoa CONFERIDA. Não bateu, este ciclo não tem
    // candidato (e a galeria já pediu a carga de cura): vira recusa, nunca nome
    // errado.
    const pessoa = FaceGaleria.resolverDono(r.melhor, r.idMelhor);
    const ciclo: CicloEvidencia = {
      descritor,
      indicePessoa: pessoa ? r.melhor : -1,
      idColaborador: pessoa ? pessoa.id_adm_colaborador : 0,
      pessoa,
      distancia: pessoa ? r.distanciaMelhor : Number.POSITIVE_INFINITY,
      segundo: r.distanciaSegundo,
    };

    if (
      !this.melhorVista ||
      ciclo.distancia < this.melhorVista.distancia
    ) {
      this.melhorVista = ciclo;
    }

    // Ninguém dentro do teto: a evidência acumulada não vale mais — se o rosto de
    // agora não casa com ninguém, o casamento do ciclo anterior era de outro rosto.
    if (ciclo.indicePessoa < 0 || ciclo.distancia > FaceLimiares.DIST_MAXIMA) {
      this.zerar();
      return this.esgotou()
        ? {
            acao: "desistir",
            decisao: {
              pessoa: null,
              motivo: this.teveCandidato ? "ambiguo" : "nao-reconhecido",
              ranking: this.rankingDaMelhor(),
            },
          }
        : { acao: "continuar" };
    }

    this.teveCandidato = true;

    const anterior = this.sequencia[this.sequencia.length - 1];
    if (anterior) {
      const mesmaPessoa = anterior.idColaborador === ciclo.idColaborador;
      // Trava 5: mesmo apontando a mesma pessoa, os dois ciclos precisam ser do
      // MESMO rosto. Sem isso, a fila andando pode costurar dois rostos diferentes
      // num acúmulo só.
      const coerente =
        mesmaPessoa &&
        FaceEngine.distancia(anterior.descritor, ciclo.descritor) <=
          FaceConfig.DIST_MAXIMA_ENTRE_CICLOS;

      if (!coerente) {
        this.zerar(ciclo);
        return this.esgotou()
          ? {
              acao: "desistir",
              decisao: {
                pessoa: null,
                motivo: "frames-divergentes",
                ranking: this.rankingDaMelhor(),
              },
            }
          : { acao: "continuar" };
      }
    }

    this.sequencia.push(ciclo);

    const vencedor = this.vencedorDaSequencia();
    if (
      vencedor &&
      vencedor.ciclos >= FaceConfig.CICLOS_PARA_ACEITAR &&
      // ── A trava contra DERIVA fica AQUI, não no aprendizado ───────────────
      //
      // Templates adaptativos deixam a galeria acompanhar barba, óculos e luz — e
      // abrem, junto, a possibilidade de a identidade CAMINHAR: cada template novo
      // é parecido com o anterior, e depois de alguns saltos o cadastro não é mais
      // da mesma pessoa, sem que nenhum passo isolado pareça errado.
      //
      // A tentativa óbvia é limitar quanto um template novo pode se afastar da
      // ÂNCORA (a foto conferida no banco). Medido em 30/08/2026, ela NÃO funciona:
      //
      //   limiar da âncora │ impostor termina a │ dentro do teto?
      //        1,20        │       0,456        │  sim
      //        1,046       │       0,618        │  sim
      //        0,750       │       0,950        │  sim
      //        0,600       │       1,097        │  não — mas 0,60 é ABAIXO do P05
      //                    │                    │  dos pares legítimos (0,654),
      //                    │                    │  ou seja, desliga o aprendizado
      //
      // Nenhum limiar de aprendizado separa as duas coisas. O que separa é exigir a
      // âncora no ACEITE: por mais que os adaptativos tenham caminhado, a pessoa na
      // frente da câmera precisa continuar parecida com a foto que alguém conferiu.
      // Aí um impostor a ~1,41 da âncora não é aceito, não importa o que a galeria
      // aprendeu. Quem não tem âncora (cadastro ainda não sincronizado) passa —
      // `distanciaAteAncoras` devolve infinito e a trava não se aplica.
      this.confereComAncora(vencedor) &&
      // Redundante por construção (um ciclo acima do teto já teria zerado a
      // sequência lá em cima), e explícito de propósito: é a invariante que impede
      // a fusão de esconder um frame ruim atrás de um bom. Se alguém um dia mudar o
      // caminho de cima, esta linha continua valendo.
      vencedor.piorCiclo <= FaceLimiares.DIST_MAXIMA &&
      FaceMatcher.aceita(vencedor.distancia, vencedor.segundo)
    ) {
      return {
        acao: "aceitar",
        decisao: { pessoa: vencedor.pessoa, motivo: "ok", vencedor },
      };
    }

    if (this.esgotou()) {
      return {
        acao: "desistir",
        decisao: {
          pessoa: null,
          motivo: vencedor
            ? vencedor.ciclos < FaceConfig.CICLOS_PARA_ACEITAR
              ? "sem-consenso"
              : "ambiguo"
            : this.houveDivergencia
              ? "frames-divergentes"
              : "nao-reconhecido",
          vencedor,
          ranking: this.rankingDaMelhor(),
        },
      };
    }

    return { acao: "continuar" };
  }

  /** Encerra a tentativa por tempo/ciclos, devolvendo a recusa apropriada. */
  encerrar(): ResultadoDecisao {
    if (FaceGaleria.indice.linhas === 0) {
      return { pessoa: null, motivo: "galeria-vazia" };
    }
    if (!this.teveCandidato) {
      return {
        pessoa: null,
        motivo: this.ciclos === 0 ? "sem-rosto" : "nao-reconhecido",
        ranking: this.rankingDaMelhor(),
      };
    }
    const vencedor = this.vencedorDaSequencia();
    return {
      pessoa: null,
      motivo: this.houveDivergencia
        ? "frames-divergentes"
        : vencedor
          ? "sem-consenso"
          : "ambiguo",
      vencedor,
      ranking: this.rankingDaMelhor(),
    };
  }

  private esgotou(): boolean {
    return this.ciclos >= FaceConfig.MAX_CICLOS;
  }

  /**
   * O melhor candidato já visto, no formato de ranking.
   *
   * A tela usa isto para saber se a pessoa na frente da câmera MUDOU entre uma
   * recusa e outra — recusas seguidas da mesma pessoa levam a "procure o RH";
   * recusas de pessoas diferentes, não.
   */
  private rankingDaMelhor(): { melhor: RankItem; segundo: RankItem } | undefined {
    if (!this.melhorVista) return undefined;
    const m = this.melhorVista;
    return {
      melhor: {
        pessoa: m.pessoa,
        distancia: m.distancia,
      },
      segundo: { pessoa: null, distancia: m.segundo },
    };
  }
}
