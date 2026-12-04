/** O que o nativo sabe do quiosque neste aparelho. */
export type EstadoNativoQuiosque = {
  /** Modo quiosque ligado neste tablet (gravado no nativo, vale antes do JS subir). */
  ativo: boolean;
  /** O TirvuTab é device owner — só assim existe o bloqueio total. */
  proprietario: boolean;
  /** Lock task rodando agora (sem barra de notificações, recentes nem saída). */
  travado: boolean;
  /** O TirvuTab é o app de tela inicial padrão. */
  telaInicial: boolean;
  /**
   * "Tempo limite da tela" do Android, em ms (0 = não deu para ler). O Android não
   * o aplica com o coletor aberto; quem apaga é o descanso, seguindo este valor.
   */
  tempoTelaMs: number;
};

export type TirvuQuiosqueModule = {
  estado: () => EstadoNativoQuiosque;
  ativar: () => Promise<EstadoNativoQuiosque>;
  desativar: () => Promise<EstadoNativoQuiosque>;
  /** Desativa e abre mão do device owner (senão o app nem pode ser desinstalado). */
  liberarAparelho: () => Promise<EstadoNativoQuiosque>;
  /**
   * Diálogo do sistema (Android 10+) ou configurações para escolher a tela inicial.
   * `viaConfiguracoes` pula o diálogo, que o Android para de mostrar após duas recusas.
   */
  pedirTelaInicial: (viaConfiguracoes: boolean) => Promise<void>;
  /** Brilho da janela no mínimo e barras do sistema escondidas — ou o contrário. */
  descansar: (dormindo: boolean) => Promise<void>;
};
