# TirvuTab web

O coletor de ponto do tablet (**tirvu-app-tab**) rodando no navegador. É o **mesmo app** — as
mesmas telas, regras de ponto, galeria facial, fila offline, terminal de posto, i18n — gerado
para web pelo Expo (React DOM via react-native-web) e servido por nginx num container para o
Easypanel.

O código do app **não é editado aqui**: ele vem do tirvu-app-tab pela sincronização. O que é só
da web mora em `web/` e entra no lugar do nativo na hora do build.

## Como fica atualizado com o app

```bash
npm run sincronizar            # traz o código de ../tirvu-app-tab/tirvutab
npm run sincronizar:conferir   # só mostra o que mudaria
npm run sincronizar:deps       # compara as dependências com as do app
```

A sincronização copia só os arquivos versionados no git do app (sem `android/`, `ios/`,
`plugins/`, `patches/`) e apaga daqui o que saiu de lá. Nunca toca em `web/`, `scripts/web/`,
`package.json`, `metro.config.js`, `app.config.js`, `Dockerfile`, `nginx/` e neste README. O
commit do app sincronizado fica em `.sincronizado.json`.

Depois de sincronizar: `npm run typecheck`, `npm run test:ponto`, `npm run build`.

## Como roda na web

`metro.config.js` faz duas trocas, só no build web:

**Substitutos** (`web/shims/`) — pacote nativo → versão de navegador com a mesma API:

| pacote do app | na web |
|---|---|
| `expo-file-system/legacy` | IndexedDB (`tirvutab-arquivos`). Os diretórios são URLs desta origem (`/__arquivos/...`), servidas pelo Service Worker `public/sw-arquivos.js` e, sem ele, pelos desvios de `web/shims/arquivos-url.ts` (fetch, `<img>`, `<audio>`, `<video>`) |
| `@react-native-async-storage/async-storage` | IndexedDB (o padrão web usa localStorage, ~5 MB, pouco para a fila offline) |
| `onnxruntime-react-native` | onnxruntime-web (WASM) — o mesmo ArcFace `w600k_mbf.onnx`, mesmo espaço de descritor do banco |
| `react-native-fast-tflite` | @tensorflow/tfjs-tflite (WASM) — mobilefacenet, emotion, anti_spoof |
| `expo-face-detector` | @vladmandic/face-api (TinyFaceDetector + 68 pontos), com os 5 pontos do ArcFace tirados como no tab web do portal |
| `react-native-webview` | `<iframe srcdoc>` com a mesma ponte (`ReactNativeWebView.postMessage`, `injectJavaScript`) — câmera com carimbo, assinatura, vídeo do checklist |
| `expo-camera` | o próprio (tem web), com a foto em JPEG em vez de PNG |
| `expo-application` | versão/build do app.json (rótulo de versão e cabeçalho `X-TirvuTab-Versao`) |
| `expo-keep-awake` | Screen Wake Lock pedido de novo a cada volta à aba |

As bibliotecas de visão vão por `<script>` a partir de `public/vendor/` (copiadas no
`postinstall` por `scripts/web/copiar-wasm.mjs`), fora do Metro.

**Sobreposições** (`web/overrides/`) — arquivo do app com versão web, no mesmo caminho:

| arquivo | por quê |
|---|---|
| `utils/Environment.tsx` | estende o original trocando cada host pelo proxy desta origem (sem CORS) |
| `services/NativeProbe.ts` | as sondas de módulo nativo dizem "existe" para o que tem substituto |
| `modules/tirvu-imagem/index.ts` | recorte do rosto por canvas (o módulo Android) |
| `components/terminal/webviewSeguro.ts` | o original consulta o TurboModuleRegistry, que não existe na web |
| `components/AtualizarAppModal.tsx` | sem loja: detecta deploy novo e recarrega a aba fora da tela de reconhecimento |

Uma sobreposição pode importar o original (ver `Environment.tsx`).

## Backends e proxy

O navegador fala só com a própria origem; o nginx repassa:

| caminho | backend (variável no container) |
|---|---|
| `/proxy/tab/` | `UPSTREAM_TAB` — tab.tirvumais.com.br (vínculo, biometria, modelo ArcFace). Se não resolver ou der 502/503/504, cai em `UPSTREAM_TAB_ALTERNATIVO` (o balanceador da AWS) com Host/SNI `UPSTREAM_TAB_HOST` |
| `/proxy/tarc/` | `UPSTREAM_TARC` — T-ARC (batida, health) |
| `/proxy/tcred/` | `UPSTREAM_TCRED` — t-credentials primário |
| `/proxy/tcred2/` | `UPSTREAM_TCRED2` — t-credentials réplica |
| `/proxy/img/` | `UPSTREAM_IMAGES` — logos |

O `tab.tirvumais.com.br` hoje só resolve no DNS interno da Tirvu (CNAME para
`tirvu-alb-139683698.us-east-1.elb.amazonaws.com`); fora da rede, o container chega ao mesmo
site pelo balanceador. Quando o domínio tiver DNS público, o primeiro caminho passa a responder
sozinho, sem novo deploy.

Os backends são resolvidos a cada pedido (o nginx sobe mesmo sem DNS na partida).

Host novo em `utils/Environment.tsx` do app precisa de uma linha em
`web/overrides/utils/Environment.tsx` e de uma rota no `nginx/default.conf.template`.

## Deploy no Easypanel

1. App → Source: este repositório (GitHub `Tirvu-Dev/tirvu-tab-web`), branch `main`.
2. Build: **Dockerfile** (na raiz).
3. Domains: um domínio com HTTPS, porta **80**. A câmera e o Service Worker só funcionam em HTTPS.
4. (Opcional) Environment: `UPSTREAM_*` para apontar outros backends sem novo build.

Health check: `GET /saude`.

## Rodar localmente

```bash
npm install
npm run build      # gera dist/
npm run servir     # http://localhost:8080, com o mesmo proxy do nginx
```

`npm start` sobe o modo de desenvolvimento do Expo, mas sem o proxy: as chamadas de API
precisam do `npm run servir` (ou do container).

## Diferenças conhecidas do nativo

- **Modo quiosque**: não existe na web (o módulo é Android). Use o modo quiosque/kiosk do
  navegador ou do gerenciador de dispositivos; o painel de quiosque do app não aparece.
- **Atualização**: em vez da loja, a aba recarrega sozinha quando há deploy novo.
- **Primeira detecção facial**: o WebGL compila os shaders na subida (alguns segundos, em
  segundo plano, ao abrir a Home).
- **Foto de biometria no painel administrativo**: o `<Image>` web não manda o cabeçalho `Hash`,
  então a prévia da foto do servidor pode não aparecer (o reconhecimento não depende dela).
