# Modo quiosque

O TirvuTab como tela principal do tablet do posto. Liga **por aparelho**, no app, em
*Acesso restrito → ícone de tablet → Ativar modo quiosque* (login do TirvuAdm).

| Com o modo quiosque ativo | Precisa preparar o tablet? |
|---|---|
| Abre sozinho quando o tablet liga, volta pelo botão início e reabre se o Android fechar o app | Não |
| Aparece por cima da tela de bloqueio: quem aperta o botão de ligar cai no coletor, não no cadeado | Não |
| **Bloqueio total**: sem barra de notificações, sem recentes, sem sair do app, tela sempre ligada na tomada | **Sim**, uma vez (device owner) |

Não é padrão da frota de propósito. Se fosse, a atualização do app faria todo tablet já
instalado perguntar "qual tela inicial usar?".

## Tela apagada sem uso (todo tablet, com ou sem quiosque)

Com a tela inicial do coletor parada, no horário de funcionamento, a tela **apaga** e **um
toque acende** direto no coletor. É bateria, e vale para todo tablet — não depende do modo
quiosque. Fora do horário de atividade quem cuida da tela é a de descanso, que tem a própria
penumbra.

### Por que a tela não desliga de verdade

Um app **não consegue** acordar com um toque uma tela desligada. Com a tela desligada o
touch também é desligado. O "toque duplo para ligar" existe em alguns modelos, mas é
recurso de hardware do fabricante, fora do alcance do app. E desde o Android 14 ligar a
tela por código exige uma autorização especial do usuário.

Então a tela nunca desliga: ela só **parece** desligada. Uma cortina preta cobre a tela, o
brilho da janela vai ao mínimo e as barras do sistema somem. O touch continua vivo, e o
primeiro toque acende. Esse toque não "vaza": ele não aperta o botão de registrar que está
embaixo.

O descanso só acontece na tela inicial do coletor parada. Ele nunca entra durante uma
batida, um cadastro, com o menu aberto ou com um painel aberto. Enquanto a tela está
apagada, o relógio da tela inicial para de redesenhar e as animações do botão de registrar
pausam — ninguém as vê, e seriam bateria à toa.

**O tempo é o do Android:** *Configurações → Tela → Tempo limite da tela*. Com o coletor
aberto, o Android não apaga a tela sozinho (o app a mantém ligada), então é o descanso que
aplica esse tempo. Com "nunca", a tela fica sempre acesa. O painel do modo quiosque mostra
o tempo que está valendo no tablet. Depois de mudar o tempo, volte ao coletor para ele
reler a configuração.

## Ativar num tablet (sem preparo)

1. Instale uma versão do app com o modo quiosque (build nativo novo; atualização só de JS
   não traz).
2. *Acesso restrito* → login → ícone de tablet no topo → **Ativar modo quiosque**.
3. O Android pergunta qual app usar como tela inicial: escolha **TirvuTab** e confirme como
   padrão. Se a pergunta não aparecer, use o botão **Escolher como tela inicial** no painel.

Sem o bloqueio total, alguém ainda consegue puxar a barra de notificações e chegar às
configurações. Para fechar isso, siga a próxima seção.

## Bloqueio total (device owner): uma vez por tablet

O Android só deixa um app travar o aparelho se ele for o **proprietário do aparelho**
(device owner). Isso é definido pelo cabo USB, com o
[Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools)
(`adb`) instalado num computador.

1. **Remova todas as contas** do tablet: *Configurações → Contas* (Google, Samsung etc.).
   O Android recusa o passo 3 se houver alguma conta. Elas voltam no passo 5.
2. Ative a **depuração USB**: *Configurações → Sobre o tablet → toque 7 vezes em "Número da
   versão"*, depois *Opções do desenvolvedor → Depuração USB*. Conecte o cabo e aceite o
   aviso no tablet.
3. No computador:

   ```bash
   adb shell dpm set-device-owner com.dntecnologia.tirvutab/expo.modules.tirvuquiosque.TirvuQuiosqueAdminReceiver
   ```

   O esperado é `Success: Device owner set to package com.dntecnologia.tirvutab`.
4. No app: *Acesso restrito → Modo quiosque → **Ativar***. Em "O que está valendo agora",
   **Bloqueio total** fica marcado.
5. Adicione de volta a conta Google (é ela que mantém o app atualizado pela Play Store) e
   desligue a depuração USB.

### Se o comando falhar

| Mensagem | O que fazer |
|---|---|
| `...there are already some accounts on the device` | Faltou remover alguma conta (passo 1). |
| `...there are already several users on the device` | Remova os usuários extras e o convidado em *Configurações → Usuários*. |
| `...but device owner ... is already set` | Outro sistema de gestão (MDM) já é dono do tablet. Não dá para ter dois. Configure o quiosque no próprio MDM, liberando o `com.dntecnologia.tirvutab`. |
| `Unknown admin` / `Bad admin` | A versão instalada é anterior ao modo quiosque. Atualize o app. |

## Com o bloqueio total

- **Bloqueado**: barra de notificações, botões início e recentes, abrir outros apps e tela
  de bloqueio. A **Play Store** continua liberada, porque o aviso de versão desatualizada
  manda para ela.
- **Botão de ligar**: um toque curto ainda desliga a tela de verdade (o Android não deixa
  impedir). Apertar de novo volta direto no coletor. Em tablet de parede, prefira um
  suporte que cubra o botão. Segurar o botão continua abrindo o menu de desligar e
  reiniciar, de propósito, para a manutenção.
- **Tela ligada na tomada**: vale até com o coletor fora da frente (a Play Store aberta,
  por exemplo). Ao desativar, o valor anterior é restaurado.

## Manutenção

- **Ajustar algo no Android** (Wi-Fi, data e hora): *Modo quiosque → Desativar*, faça o
  ajuste e ative de novo. O preparo do tablet continua valendo.
- **Trocar o tablet de função ou desinstalar o app**: *Modo quiosque → Liberar aparelho*.
  Um app device owner não pode ser desinstalado; sem esse botão, só restaurando o tablet
  de fábrica.

## Onde está no código

| Peça | Arquivo |
|---|---|
| Lógica nativa (tela inicial, lock task, descanso) | `modules/tirvu-quiosque/android/.../Quiosque.kt` |
| Reaplicar no boot, antes do JS | `modules/tirvu-quiosque/android/.../TirvuQuiosquePackage.kt` |
| Receiver de device owner | `modules/tirvu-quiosque/android/src/main/AndroidManifest.xml` |
| Alias HOME (nasce desligado) + `lockTaskMode` | `plugins/withModoQuiosque.js` |
| Estado no JS | `services/Quiosque.ts` |
| Descanso (cortina + tempo) | `components/home/Descanso.tsx` (`tempoDeDescanso`) |
| Painel | `components/biometria/PainelQuiosque.tsx` |

Android apenas. No iPad o equivalente é o Acesso Guiado ou o modo de app único de um MDM,
que um app não liga sozinho.
