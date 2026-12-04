/**
 * Hosts do backend.
 *
 * ⚠️ A BATIDA do coletor vai para o **T-ARC** (`T_ARC`, rota `TabPonto/registrar`) →
 * RabbitMQ → T-Consumer, que decide tipo e competência pela regra do app do colaborador.
 * NUNCA para o `API` (`tab.tirvumais.com.br`, o monólito Colaborador): aquele caminho
 * decidia tudo no SQL dele, com outro contrato, e o host só continua aqui para o que ainda
 * não saiu de lá — vínculo do TAB, foto e descritor de biometria, modelo ArcFace.
 *
 * ⚠️ Diferença de AUTENTICAÇÃO em relação ao app do colaborador: lá as chamadas vão com
 * `Authorization: Bearer <jwt>` (t-credentials emite o token no login por CPF). O Tab não tem
 * login de pessoa — ele é um COLETOR. A autenticação é o header `Hash: <hash_user>` devolvido
 * por `Login/ValidarHash` a partir do TirvuID digitado; na rota de batida do T-ARC o servidor
 * confere também o dispositivo (id e código do TAB) no banco do tenant.
 */
export const Environment = {
  /**
   * Host do **Tab** — o mesmo que serve o tab web (`tab.tirvumais.com.br/indexTab.html`,
   * que chama `urlBase = 'api/'` relativo). Termina em "/api/".
   *
   * ⚠️ NÃO é o mesmo T-ARC do app do colaborador. Medido em 22/08/2026:
   *
   * | rota | tirvu-container-t-arc.xud9uj… | tab.tirvumais.com.br |
   * |---|---|---|
   * | `Login/ValidarHash` | **404** | **200** |
   * | `TirvuTab/validarTirvuTab` | 401 | 400 |
   * | `Facial/listaBiometrias` | 401 | 400 |
   *
   * O `Login/ValidarHash` (passo 1 do vínculo) simplesmente **não existe** no
   * container do easypanel — nem aparece no `json-api-documentation.txt`, que veio
   * do app do colaborador. Apontar para lá dava 404 no login do coletor.
   */
  API: "https://tab.tirvumais.com.br/api/",
  /** Host raiz do Tab (termina em "/"), p/ clientes que montam o caminho inteiro. */
  T_ARC_BASE: "https://tab.tirvumais.com.br/",
  /**
   * **T-ARC** — onde a batida do coletor é gravada. `TabPonto/registrar` sobe a foto,
   * publica numa fila PRÓPRIA do coletor e responde na hora; o T-Consumer grava.
   *
   * É o mesmo container do app do colaborador, mas rota e filas separadas das dele: a
   * rota do coletor autentica pelo `Hash` + dispositivo, e as filas processam as batidas
   * de cada pessoa na ordem, que é o que permite ao servidor decidir o tipo.
   */
  T_ARC: "https://tirvu-container-t-arc.xud9uj.easypanel.host/api/",
  /**
   * Liveness do T-ARC — a sonda de conectividade da fila de batidas. É o probe que não
   * depende de banco nem de broker: responde se o serviço está de pé e alcançável.
   */
  T_ARC_SAUDE: "https://tirvu-container-t-arc.xud9uj.easypanel.host/health/live",
  /** Raiz das imagens do portal (logo da empresa devolvida pelo ValidarHash). */
  IMAGES_BASE: "https://tirvumais.com.br/Images/",

  /**
   * **t-credentials** (Node/Express). Serve o login administrativo do painel de biometria
   * (`Login/ValidarUsuario`) e as leituras do coletor em `Tab/*`: postos, galeria, roster e,
   * para a batida, as regras de ponto e as batidas recentes (`Tab/regrasPonto`,
   * `Tab/ultimosPontos`) que o coletor usa para validar offline.
   *
   * É um host à parte: é o t-credentials quem resolve tenant por hash e fala com as ~1080
   * bases nas leituras.
   */
  T_CREDENTIALS: "https://tirvu-container-t-credentials.xud9uj.easypanel.host/api/",

  /**
   * Réplicas do t-credentials em ordem de preferência — a [0] é a primária e tem
   * que ser o MESMO host do `T_CREDENTIALS` acima.
   *
   * O coletor troca sozinho quando a preferida não responde (rede, timeout ou
   * 502/503/504) e fica na contingência por alguns minutos antes de tentar a
   * primária de novo. Ver services/ReplicaTCredentials.ts.
   *
   * ⚠️ Só entra aqui host que fale com o MESMO BANCO. Uma réplica que sobe e
   * responde /health mas não alcança o banco é PIOR que host nenhum: o coletor
   * sai do modo offline achando que tem serviço, e aí a galeria não sincroniza e
   * o autocadastro recusa gente que existe — em vez de simplesmente esperar a
   * rede voltar.
   */
  T_CREDENTIALS_REPLICAS: [
    "https://tirvu-container-t-credentials.xud9uj.easypanel.host/",
    "https://tirvu-containers-t-credentials.7hvqs4.easypanel.host/",
  ],

};
