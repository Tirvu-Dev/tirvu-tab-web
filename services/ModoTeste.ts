/**
 * ── Build de teste: só reconhecimento ───────────────────────────────────────
 *
 * Com a chave LIGADA, o coletor identifica a pessoa e MOSTRA o resultado na tela,
 * mas **não chama o backend e não registra ponto nenhum**. Serve para exercitar o
 * reconhecimento facial num aparelho real sem sujar a folha de ninguém: nenhuma
 * batida é criada, nenhuma fica pendente de envio, e as regras de negócio
 * (horário mínimo, posto, jornada, duplicidade) nem chegam a ser consultadas —
 * elas vivem no backend, e neste modo o backend não é chamado.
 *
 * O que CONTINUA acontecendo, porque é parte do reconhecimento e não do ponto:
 *
 *   • a galeria sincroniza normalmente (é dela que saem as biometrias);
 *   • a prova de vida roda e pode recusar uma foto de tela;
 *   • o aprendizado de template adaptativo roda — ou seja, o aparelho FICA melhor
 *     ao longo do teste, exatamente como ficaria em produção.
 *
 * A chave também governa o `babel.config.js`: com ela LIGADA, os `console.log` são
 * mantidos no bundle (é por eles que saem ms, ciclos, distância, folga, provedor do
 * ONNX Runtime e o resumo da galeria no `adb logcat`); com ela desligada, voltam a ser
 * removidos como em produção. É de propósito que seja a MESMA chave — um segundo
 * interruptor seria mais um para alguém esquecer ligado.
 *
 * ⚠️ Ao gerar produção DEPOIS de um build de teste, limpe o cache do Metro
 * (`node_modules/.cache`, `$TEMP/metro-cache`). O Metro guarda o resultado por arquivo
 * e a chave de cache dele não enxerga esta constante — sem limpar, o bundle de produção
 * pode sair reaproveitando módulos transformados COM os logs dentro.
 *
 * ⚠️ ESTA CHAVE TEM QUE VOLTAR PARA `false` ANTES DE QUALQUER BUILD DE PRODUÇÃO.
 * É a única linha que separa um coletor que registra ponto de um que só mostra
 * nome na tela. Enquanto ela está ligada, a Home e a tela de câmera exibem uma
 * tarja permanente — de propósito, para que ninguém instale este APK num posto
 * achando que está batendo o ponto.
 */
export const MODO_SO_RECONHECIMENTO = false;
