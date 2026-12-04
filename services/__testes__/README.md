# Testes da regra de ponto do coletor

```bash
npm run test:ponto
```

Sem dependência nova: o runner usa o `typescript` que já está no projeto para transpilar os
arquivos **puros** (`services/PontoRegras.ts` e, quando o repo está ao lado, o
`services/PontoJornada.ts` do app do colaborador) e roda tudo no Node.

## As três suítes

| arquivo | pergunta que responde |
|---|---|
| `cenarios.js` | A regra faz o certo? Turno **noturno**, **intervalo pré-assinalado** e as travas (10 min, tolerância de entrada, intervalo mínimo, lançamento, desligado). |
| `paridade.js` | A regra é **idêntica** à do app do colaborador? É a exigência do projeto — o coletor é um porte, não uma reimplementação. |
| `convivencia.js` | Onde o coletor **novo** e o **antigo** discordam enquanto o parque atualiza aos poucos. Levantamento, não veredito: nunca reprova. |
| `galeria.js` | A galeria facial põe o rosto no **nome certo**? Dono de cada linha do índice por identidade, a corrida do reprocessamento que punha a foto de A no nome do vizinho alfabético, o par JSON + binário com carimbo, cadastro (`jaExistia`, troca offline, cadastro offline sem fiscal só com a galeria conferida) e a verificação 1:1, o cache preso ao **vínculo** (dispositivo + empresa), a migração do formato 1 só com as âncoras provadas, a calibração que pausa em vez de desistir (e vale desde a abertura), a carga em lotes **retomável** num link fraco e a sincronização encadeada. Roda o código de verdade com dublês de Api, motor, disco e timers, num processo filho (`GALERIA_DEBUG=1` mostra os logs). |

## Por que isto existe

A batida do coletor sai pelo T-ARC → RabbitMQ → T-Consumer, e essa rota **não devolve
veredito**. Quem decide competência e tipo é o T-Consumer (`Utils/CompetenciaPonto.cs`), a
partir do `data_log` e do histórico da pessoa — o coletor **não manda a competência**. Então
a mesma regra existe em três lugares:

1. `tirvumais-app-colaborador/services/PontoJornada.ts` + `screens/Registro.tsx` — a origem;
2. `tirvutab/services/PontoRegras.ts` — o coletor, para recusar antes de a batida existir;
3. `T-Consumer/Utils/CompetenciaPonto.cs` — o servidor, que grava.

**Mudou a regra no app, muda nos três.** `paridade.js` é o alarme dos dois primeiros; o
terceiro só a suíte do T-Consumer cobre.

## O ponto mais fácil de quebrar

`descobrirCompetencia` recebe o instante por parâmetro. Esse instante tem de ser o do
**evento** (o `data_log` carimbado quando a pessoa bateu), nunca o relógio corrente de quem
está processando. O cenário `A3` mostra o estrago: a saída das 07:00 de sábado de um turno
noturno vira competência de **domingo** se a referência for o momento da sincronização.

## Paridade em outra máquina

O runner procura o app do colaborador em `../../tirvumais-app-colaborador/tirvumais`.
Noutro caminho:

```bash
APP_COLABORADOR=/caminho/para/tirvumais npm run test:ponto
```

Sem o repo, a suíte de paridade é **pulada com aviso** e as outras duas rodam normalmente.
