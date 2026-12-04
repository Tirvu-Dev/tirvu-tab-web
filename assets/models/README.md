# Modelos — biometria facial offline

- **`w600k_mbf.onnx`** — **motor principal** de identidade (ArcFace 512-d, ONNX Runtime)
- **`mobilefacenet.tflite`** — motor de RESERVA (192-d), usado só se o ONNX não subir
- **`anti_spoof.tflite`** — anti-spoofing (detecta foto/tela)
- **`emotion.tflite`** — classificação de expressão facial (FER+) pro campo `expressao` do ponto

---

## 0) ArcFace `w600k_mbf.onnx` — o motor principal

### Por que ele, e não o MobileFaceNet

É **o mesmo arquivo** que o tab web já roda em
`tab.tirvumais.com.br/assets/face/arcface/w600k_mbf.onnx` (SHA-256 conferido contra o
`buffalo_s` oficial do InsightFace: `9cc6e4a7…19eb4f` — são idênticos). Isso não é
detalhe de empacotamento, é o que sustenta três coisas:

1. **A galeria vira texto.** `Facial/listaBiometrias` já devolve o `descritor` gravado
   pelo web. Mesmo espaço de embedding ⇒ o app usa direto, sem baixar uma foto. Num
   posto de milhares de pessoas, a diferença é entre segundos e horas de carga.
2. **App e web escrevem no mesmo campo e se entendem.** Um só espaço no banco.
3. **Separação.** O próprio web trocou de motor porque o anterior media 61,8% de
   sobreposição nesta população (ver o comentário no `indexTab.html`).

### Especificação
- **Input**: `1 x 3 x 112 x 112` float32 **NCHW**, RGB, normalizado `(v − 127,5)/127,5`
- **Output**: `1 x 512` float32 — L2-normalizado por `services/FaceArcFace.ts`
- **Pré-processo obrigatório**: recorte **alinhado por 5 pontos** (olhos, base do nariz,
  cantos da boca) para os pontos canônicos do ArcFace. Ver `services/FaceAlign.ts` —
  sem esse alinhamento o embedding descreve o enquadramento, não o rosto.

### Entrega
Vai **embarcado no APK** (o coletor tem que reconhecer no primeiro boot, inclusive sem
rede) e pode ser **atualizado pelo host**: `FaceArcFace.atualizarPeloHost()` compara
ETag/Last-Modified com o do servidor, baixa em segundo plano e promove no próximo
início. Nunca troca o modelo com a sessão aberta.

### Limiares
Em `FaceEngine.PERFIS.arcface`, herdados do tab web (`FaceLimiares.arcface`) — mesmo
motor, mesmo pré-processo, mesma métrica, então transferem literalmente.
`DIST_MAXIMA` ainda é apertada em campo por `FaceGaleria.calibrar()`.

### Medição em escala (30/08/2026)

**13.223 rostos reais · 5.747 identidades · galeria de 5.247 pessoas** — a mesma
ordem de grandeza da base de 6 mil que motivou esta reestruturação. Conjunto: LFW,
processado pelo pipeline REAL do app (detecção + 5 pontos + warp + `w600k_mbf`).

| medida | valor |
|---|---|
| detecção + alinhamento + descritor | 13.223 de 13.233 (99,92%) |
| portas de qualidade | 13.219 de 13.223 passam (99,97%) |
| distância entre fotos da MESMA pessoa | P05 0,654 · P50 0,884 · P95 1,099 |
| distância até o impostor mais próximo (5.247 pessoas) | P05 1,075 · P50 1,201 |
| busca 1:N | 2,4 ms/consulta · índice de 2,6 MB |
| **1:N com a política completa** | **88,1% identifica · 11,7% recusa · 0,20% identidade trocada** |
| estranho (sem biometria) aceito | 5 de 500 (1,0%) |
| 1:1 por CPF no limiar 1,2 | 98,3% passa o dono · 0,011% passa impostor |
| quantização int8 | 0 decisões diferentes do float32 em 1.500 |

⚠️ **Leia como PIOR CASO, não como expectativa.** O LFW é muito mais difícil que um
coletor de parede: fotos de anos diferentes, câmeras diferentes, pose e luz livres,
e uma biometria só por pessoa. No posto é a mesma câmera, a mesma luz, cadastro
recente e templates adaptativos acumulando. Além disso, a tabela mede UM ciclo — o
coletor exige dois concordantes e coerentes.

⚠️ E o conjunto tem **identidades duplicadas** (a mesma pessoa sob dois rótulos):
casos de "erro" a distância 0,015 e 0,202 são o modelo acertando contra um rótulo
errado. Os números acima já descontam as duplicatas detectáveis (< 0,65); parte do
resíduo de 0,20% provavelmente ainda é isso.

### Como o risco cresce com o tamanho da galeria

| galeria | identifica | estranho aceito | identidade trocada |
|---|---|---|---|
| 200 | 97,6% | 0 de 500 | 0 |
| 800 | 96,4% | 1 de 500 | 2 |
| 1.600 | 94,6% | 1 de 500 | 14 |
| 3.200 | 92,5% | 3 de 500 | 30 |
| 5.247 | 91,9% | 9 de 500 | 35 |

(com a folga de 0,12 do web; é esta curva que justificou subir a folga para 0,16 —
ver `FaceEngine.PERFIS.arcface`.)

---

## 1) MobileFaceNet (`mobilefacenet.tflite`) — reserva

### Especificação esperada
- **Input**: `1 x 112 x 112 x 3` float32, normalizado em `[-1, 1]` (`(pixel - 127.5) / 127.5`)
- **Output**: `1 x 192` float32 (vetor de embedding L2-normalizável)

Se usar um modelo com saída diferente (ex.: 128 ou 512), ajuste `EMBEDDING_SIZE` em [`services/FaceRecognition.ts`](../../services/FaceRecognition.ts).

### Onde baixar
- **MobileFaceNet (TFLite, 192-d)** — https://github.com/sirius-ai/MobileFaceNet_TF/tree/master/arch
- **MobileFaceNet quantizado (~1.5 MB)** — https://github.com/estebanuri/face_recognition/tree/master/android/face_recognition/app/src/main/assets

### Threshold
`SIMILARITY_THRESHOLD = 0.6` em `FaceRecognition.ts`. Cosseno entre dois embeddings normalizados:
- `> 0.7` — match forte
- `0.5–0.7` — zona cinza (ajuste conforme falsos positivos/negativos)
- `< 0.5` — pessoas diferentes

---

## 2) Deep Tree Learning anti-spoof (`anti_spoof.tflite`)

Modelo já incluído no projeto (~4 MB), baixado de:
https://github.com/syaringan357/Android-MobileFaceNet-MTCNN-FaceAntiSpoofing

### Especificação
- **Input**: `1 x 256 x 256 x 3` float32, normalizado em `[0, 1]` (`pixel / 255`)
- **Outputs**: dois tensores de 8 floats — `clss_pred` e `leaf_node_mask`
- **Score**: `Σ clss_pred[i] × leaf_node_mask[i]` — quanto **MAIOR**, maior a probabilidade de **ataque**
- **Decisão**: `score ≤ 0.2` → rosto real; `score > 0.2` → spoof

### Threshold
`ATTACK_THRESHOLD = 0.2` em `FaceAntiSpoof.ts`:
- `< 0.1` — rosto vivo, alta confiança
- `0.1 – 0.2` — rosto vivo (passa)
- `0.2 – 0.4` — duvidoso (bloqueia)
- `> 0.4` — fraude clara (bloqueia)

Se em produção estiver bloqueando rostos reais (falsos positivos), suba pra `0.3` ou `0.4`. Se estiver passando fotos, baixe pra `0.15` ou `0.1`.

---

## 3) Expressão facial — FER+ (`emotion.tflite`)

Modelo já incluído (~692 KB), baixado de:
https://github.com/vicksam/fer-model (`model/ferplus_model_pd_best.tflite`)

### Especificação
- **Input**: `1 x 48 x 48 x 1` float32 (**grayscale**), normalizado em `[0, 1]` (`pixel / 255`)
- **Output**: `1 x 8` float32 (probabilidades) — `argmax` = classe
- **Ordem das classes (FER+)**: `0 neutral, 1 happiness, 2 surprise, 3 sadness, 4 anger, 5 disgust, 6 fear, 7 contempt`

### Mapa classe → campo `expressao` (em [`services/FaceExpression.ts`](../../services/FaceExpression.ts))
`neutral→padrão`, `happiness→feliz`, `surprise→surpreso`, `sadness→triste`, `anger→nervoso`, `disgust→com nojo`, `fear→com medo`, `contempt→padrão` (domínio não tem "desprezo").

> Usado em `Camera.tsx` ao bater o ponto. Se o modelo não carregar (ex.: build sem nativo),
> cai num heurístico por `smilingProbability` (sorriso → `feliz`) e, por fim, `padrão`.

---

## Setup do projeto (uma vez)

```bash
npm install
npx expo prebuild --clean   # regenera android/ios com a nova lib nativa
npx expo run:android        # ou run:ios
```

> O `react-native-fast-tflite` é módulo nativo — **não funciona no Expo Go**, só em dev build.
