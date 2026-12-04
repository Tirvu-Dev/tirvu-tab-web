# Implantação do Tirvu Tab 1.1.9 — batida pelo T-ARC

Roteiro do deploy da branch `fix/credibilidade` (27/09/2026). Envolve seis repositórios e as
bases de tenant; a ordem importa.

## O que muda

| Problema relatado | Causa | O que foi feito |
|---|---|---|
| Ponto gravado com hora diferente da registrada | servidor carimbava `NOW()` na batida online e aplicava o ajuste de fuso por UF; batida drenada da fila podia sair com a hora do dreno | a hora é **sempre a do aparelho**, sem `NOW()` e sem ajuste de UF. O servidor só **recusa** relógio absurdo (mais de 2h adiantado ou mais de 45 dias atrás), e a recusa aparece no card da batida. Vale para o monólito (frota 1.1.8) e para o T-ARC (1.1.9) |
| Rosto de uma pessoa, nome de outra | no coletor, o dono de cada linha do índice facial era a POSIÇÃO na lista de pessoas, e o reprocessamento gravava com posição velha; o autocadastro deixava trocar a foto de qualquer CPF; a galeria incluía todo lotado do posto e cópias de face de aparelhos Evo/Intelbras | dono por `id_adm_colaborador` (formato 2 do cache, que força recarga limpa); trava + geração no reprocessamento; troca de foto só com conferência 1:1 (e o servidor recusa troca vinda de app < 1.1.9); galeria = vinculados em qualquer tablet do mesmo local, **uma face canônica** por pessoa, sem cópias de aparelho |
| Tela presa em "Ponto registrado em…" | `router.replace('/home')` empilhava Homes; calibração pesada no caminho da batida; laço de reconhecimento reiniciando | `dismissTo('/home')`, cães de guarda de saída, calibração em fatias fora do caminho quente |
| Batida sumia sem ninguém saber | nenhum retorno do T-Consumer chegava ao tablet | tabela `tab_rh_pontos_tab_desfecho` (gravado / duplicado / jornada_completa / conflito / nao_gravado), lida pelo coletor em `Tab/desfechoPontos`; a Home mostra "N sem confirmação do servidor" |
| Quem o rosto não reconhece | — | batida por CPF **offline**, com foto obrigatória (com rosto detectado) e a marca `via_cpf` para o RH auditar |

## Antes de tudo: segurança (trilha própria, coordenada)

- O `.env` do **t-credentials** está no git com a senha do banco e o `JWT_SECRET` (o mesmo
  segredo de JWT do T-ARC). Os `.csx` de rollout em `Adm/TirvuAdm/_scripts` têm a senha do
  banco em texto. **Rotacionar** é o que resolve — tirar do git sozinho não apaga o histórico.
  Rotacionar o JWT derruba as sessões abertas do app do colaborador; programar a janela.
- O rollout novo (`2026-09_tirvutab_rollout.csx`) lê a conexão de `TIRVU_ROLLOUT_CS` e não
  guarda senha.

## Ordem

### 1. Bases de tenant (antes de qualquer deploy)

Scripts em `Adm/TirvuAdm/_scripts` (os `.sql` de mesmo nome são a versão por base, para ler e
rodar à mão):

```bash
export TIRVU_ROLLOUT_CS='Server=…;Port=3306;Uid=…;Pwd=…;Database=information_schema'
dotnet script 2026-09_tirvutab_rollout.csx                        # checar (só leitura)
dotnet script 2026-09_tirvutab_rollout.csx -- postos aplicar
dotnet script 2026-09_tirvutab_rollout.csx -- descritor aplicar
dotnet script 2026-09_tirvutab_rollout.csx -- desfecho aplicar
dotnet script 2026-09_tirvutab_rollout.csx -- vinculos aplicar
dotnet script 2026-09_tirvutab_rollout.csx -- vinculos            # tem de dar 0
```

Requer o `dotnet-script` (`dotnet tool install -g dotnet-script`, com `~/.dotnet/tools` no PATH).

- **checar** lista as bases **sem a chave única `pk_ponto`** em `tab_rh_pontos`. É o único
  bloqueio: sem ela a reentrega do RabbitMQ duplica batida. Não aponte tablet 1.1.9 para essas
  bases antes de resolver. Base sem `tab_rh_pontos_relogio` só perde a auditoria do relógio.
- **checar** também conta, por base, quem tem **face canônica sem descritor** enquanto outra
  face da mesma pessoa tem. A galeria de hoje manda todas as faces de cada pessoa; a nova manda
  só a canônica (a mais antiga, para uma troca de identidade antiga não virar permanente). Essas
  pessoas podem deixar de ser reconhecidas no deploy do t-credentials. Onde o número não for
  zero, `2026-09_tirvutab_faces_em_risco.sql` dá os nomes, e o RH recadastra pelo TirvuAdm
  (o `SalvarFace` deixa uma face só, que vira a canônica). Até lá, a pessoa bate pelo CPF.
- **postos** cria `tab_adm_clientes_tab_locais` onde falta. A tabela do multi-posto (01/09)
  chegou por migração só a 412 das 1.107 bases, e o t-credentials a lê sem reserva desde 02/09
  (rota de postos) e 23/09 (galeria): nas outras 695 as rotas do coletor falham. Medido em 27/09:
  147 delas têm tablet, e em 11 (10 de clientes ativos) a última batida do Tab ficou entre
  02 e 05/09.
  Nasce **vazia**: sem linha 'A', o t-credentials usa o posto legado do tablet. Tem de rodar
  antes do **vinculos**, que lê essa tabela. Só Tirvu Tab; o Evo não a usa.
- **descritor** cria a coluna `descritor` na tabela de faces onde ela falta, **só nas bases com
  tablet**. A galeria do t-credentials lê essa coluna sem reserva; em 27/09 ela faltava em 571 bases
  (115 com tablet), e 6 dos clientes parados em setembro estavam entre elas. A tabela também é do
  Evo, então a alteração é a mínima: coluna `TEXT NULL` igual à da `bd_rcs`, sem tocar em linha
  nenhuma, com `ALGORITHM=INSTANT`.
- **desfecho** cria `tab_rh_pontos_tab_desfecho` (DDL idêntico ao que o T-Consumer tentaria
  criar sozinho; criar por migração evita DDL no pico e falta de permissão).
- **vinculos** vincula aos tablets do posto de lotação as faces de Tab cadastradas pelo
  TirvuAdm, que nunca gravava vínculo. Tem de rodar **antes do t-credentials**: sem isso essas
  pessoas somem das galerias no deploy. É inofensivo na galeria antiga.

### 2. Monólito (Colaborador) — alívio imediato para a frota 1.1.8

A frota em campo continua batendo no monólito até atualizar. Com este deploy, a 1.1.8 já para
de ganhar hora do servidor/ajuste de UF, a entrada bloqueada deixa de ser gravada enquanto a
tela dizia "não registrado", e a hora devolvida para a tela passa a ser a gravada.

### 3. TirvuAdm

`SalvarFace` passa a gravar o vínculo da face de Tab (ao tablet do card, ou aos tablets do
posto pela tela do colaborador).

### 4. t-credentials

Galeria por local com face canônica, `Tab/desfechoPontos`, exigência de app ≥ 1.1.9 para trocar
foto, desvínculo por local. **Depende do passo 1 (vinculos).**

> ⚠️ **Nas DUAS réplicas** (`…t-credentials.xud9uj` e `…t-credentials.7hvqs4`). O app cai na
> secundária quando a primária falha — e o restart do próprio deploy é uma falha — e fica lá
> 5 min. Réplica com código diferente serve outra galeria e troca a `versao` a cada failover
> (recarga cheia no tablet). Foi o que aconteceu em 23/09.

### 5. T-Consumer, depois T-ARC

O T-Consumer primeiro: grava os desfechos, entende `via_cpf`, não usa a foto da batida por CPF
como foto de perfil e estaciona batida presa em timeout depois de 5 tentativas (com desfecho
`nao_gravado`, visível no tablet). Depois o T-ARC: habilita `TabPonto/registrar` (hoje 404 em
produção), valida hora e foto, e devolve 503 — não 401 — quando a validação do Tirvu ID falha
por instabilidade, para o coletor segurar a batida em vez de descartá-la.

### 6. Canário

Um **local inteiro** pequeno (todos os tablets dele) em 1.1.9. Nunca metade de um local: o
monólito e o T-Consumer decidem tipo e competência por regras diferentes, e a mesma pessoa
batendo em aparelhos de versões diferentes na mesma competência pode gerar tipo errado
(`services/__testes__/convivencia.js` mapeia os casos).

Conferir no canário:

- bater ponto e, passados 15 minutos, a Home **não** mostrar "N sem confirmação do servidor"
  (o aviso conta as batidas enviadas há mais de 15 min sem desfecho);
- `SELECT status, COUNT(*) FROM tab_rh_pontos_tab_desfecho WHERE processado_em >= NOW() - INTERVAL 1 HOUR GROUP BY status;`
- a hora em `tab_rh_pontos.data_log` igual à hora mostrada na tela do tablet;
- logs do T-Consumer sem `PONTO_TAB_DESFECHO_SEM_TABELA` e sem acúmulo no parking-lot da fila
  do coletor;
- batida por CPF sem internet: fica na fila, sobe com foto, e a marca `via_cpf` chega.

### 7. Publicação da 1.1.9

Lançamento em etapas na Play Store, **por local**: todos os tablets de um local juntos. O
primeiro carregamento depois da atualização baixa a galeria inteira de novo (formato 2 do
cache) — é esperado e cura os tablets com o índice desalinhado.

### 8. Depois de estabilizar (opcional)

```bash
dotnet script 2026-09_tirvutab_rollout.csx -- dedup               # simula
dotnet script 2026-09_tirvutab_rollout.csx -- dedup aplicar
```

Deixa uma face global por pessoa, **a mais antiga** — a mesma que o coletor já usa, então
nenhum tablet muda de rosto. Não é pré-requisito: o t-credentials novo já entrega uma face
por pessoa. Faz backup das linhas removidas (`bkp_facial_tab_20260927`) e desfaz a base
inteira se alguém ficaria sem face. **Não rode a versão de 09/09 desse script** (commit
`0f8163e7`): ela apagava a única face de quem tinha `data_log` nulo. Depois disso, o índice
opcional do passo 6 do `dedup_facial_tirvutab.sql` passa a impedir duplicata no banco.

## Como voltar atrás

- **App:** pausar o lançamento na Play Store. Tablets já em 1.1.9 guardam as batidas na fila
  local enquanto o servidor não aceita: só um 400 tira a batida da fila (e ela continua
  visível no tablet como recusada, com o motivo); qualquer outra falha segura a fila inteira.
- **T-ARC / T-Consumer / t-credentials / monólito / TirvuAdm:** voltar a imagem anterior. A
  tabela de desfecho e os vínculos criados podem ficar.
- **Dedup:** `INSERT INTO tab_adm_colaboradores_facial SELECT * FROM bkp_facial_tab_20260927;`

## O que ficou de fora (conhecido)

- **Batida atrasada entre aparelhos:** batida offline num tablet que chega depois de outra
  batida da mesma pessoa noutro tablet pode virar `conflito`. Agora aparece no tablet e no
  desfecho, e o RH corrige; o re-sequenciamento automático fica para depois.
- **Autenticação do coletor:** as rotas `Tab/*` e `TabPonto` ainda confiam no hash do tenant
  (mais o dispositivo, na batida). Token por aparelho é o próximo passo de segurança.
- **TirvuAdm** ainda não mostra a marca `via_cpf` na batida.
- **Auditoria do relógio:** não há migração conhecida de `tab_rh_pontos_relogio`; onde ela
  não existe, a batida grava normalmente e só a auditoria se perde.
- Itens da auditoria que não entraram nesta leva: `id_rh_ponto_tipo_mod` no INSERT
  compartilhado do T-Consumer, sobreposição por colaborador das configurações `cfg_*`, escala
  12x12, `NO_INDEX_MERGE` e minimização de dados.
